/**
 * Bot: no grupo (ou no privado), a pessoa manda um vídeo com a legenda /som — ou responde a um
 * vídeo com /som — e o bot devolve a figurinha animada com som.
 */
import { downloadMediaMessage, normalizeMessageContent, proto, type WAMessage, type WASocket } from 'baileys';
import pino from 'pino';
import { config } from '../config.ts';
import { createSoundSticker, MAX_INPUT_BYTES } from '../core/convert.ts';
import { ConversionError, userMessage } from '../core/errors.ts';
import { QueueFullError, RateLimiter, type WorkQueue } from '../core/queue.ts';
import { sendPlainSticker, sendSoundSticker } from '../whatsapp/sound-sticker.ts';
import { helpText, parseCommand } from './commands.ts';

const logger = pino({ level: 'silent' });
/** Mensagens mais velhas que isso (ex.: acumuladas enquanto o bot estava fora) são ignoradas. */
const MAX_AGE_MS = 10 * 60_000;
const personLimiter = new RateLimiter(6, 5 * 60_000);
const groupLimiter = new RateLimiter(30, 5 * 60_000);
const seen = new Set<string>();

type Content = proto.IMessage;

/** Texto/legenda da mensagem, qualquer que seja o tipo. */
export function messageText(content: Content | undefined | null): string | undefined {
  if (!content) return undefined;
  return content.conversation
    ?? content.extendedTextMessage?.text
    ?? content.videoMessage?.caption
    ?? content.imageMessage?.caption
    ?? content.documentMessage?.caption
    ?? content.documentWithCaptionMessage?.message?.documentMessage?.caption
    ?? undefined;
}

/** O vídeo dentro do conteúdo (vídeo, GIF, ou vídeo mandado como documento). */
function videoOf(content: Content | undefined | null): { fileLength?: number } | undefined {
  if (!content) return undefined;
  if (content.videoMessage) return { fileLength: Number(content.videoMessage.fileLength ?? 0) };
  const doc = content.documentMessage ?? content.documentWithCaptionMessage?.message?.documentMessage;
  if (doc?.mimetype?.startsWith('video/') || doc?.mimetype === 'image/gif') return { fileLength: Number(doc.fileLength ?? 0) };
  return undefined;
}

function contextInfoOf(content: Content): proto.IContextInfo | undefined {
  for (const value of Object.values(content))
    if (value && typeof value === 'object' && 'contextInfo' in value && value.contextInfo) return value.contextInfo as proto.IContextInfo;
  return undefined;
}

/** Acha a mensagem com o vídeo: a própria (vídeo com legenda /som) ou a citada (resposta com /som). */
function findVideoMessage(message: WAMessage, content: Content): { source: WAMessage; fileLength?: number } | undefined {
  const own = videoOf(content);
  if (own) return { source: message, ...own };
  const context = contextInfoOf(content);
  const quoted = normalizeMessageContent(context?.quotedMessage);
  const video = videoOf(quoted);
  if (!video || !quoted) return undefined;
  return {
    source: {
      key: { remoteJid: message.key.remoteJid, id: context?.stanzaId, participant: context?.participant, fromMe: false },
      message: quoted,
    },
    ...video,
  };
}

async function react(socket: WASocket, message: WAMessage, emoji: string): Promise<void> {
  try { await socket.sendMessage(message.key.remoteJid!, { react: { text: emoji, key: message.key } }); }
  catch { /* reação é só enfeite */ }
}

async function reply(socket: WASocket, message: WAMessage, text: string): Promise<void> {
  await socket.sendMessage(message.key.remoteJid!, { text }, { quoted: message });
}

export function createBotHandler(queue: WorkQueue) {
  return async function onMessage(message: WAMessage, socket: WASocket): Promise<void> {
    const jid = message.key.remoteJid;
    if (!message.message || !jid || jid === 'status@broadcast' || !message.key.id) return;
    const sentAt = Number(message.messageTimestamp ?? 0) * 1000;
    if (sentAt && Date.now() - sentAt > MAX_AGE_MS) return;

    const content = normalizeMessageContent(message.message);
    if (!content) return;
    const command = parseCommand(messageText(content), config.botPrefix);
    if (!command) return;
    if (seen.has(message.key.id)) return;
    seen.add(message.key.id);
    if (seen.size > 2000) seen.delete(seen.values().next().value!);

    if (command.name === 'ajuda') { await reply(socket, message, helpText(config.botPrefix, config.maxSoundSeconds)); return; }

    const found = findVideoMessage(message, content);
    if (!found) {
      await reply(socket, message, `Mande um vídeo com a legenda *${config.botPrefix}som*, ou responda a um vídeo com *${config.botPrefix}som*.`);
      return;
    }
    if (found.fileLength && found.fileLength > MAX_INPUT_BYTES) {
      await reply(socket, message, `Esse vídeo passa de ${Math.round(MAX_INPUT_BYTES / 1024 / 1024)} MB. Mande um menor ou um trecho.`);
      return;
    }

    const person = message.key.participant ?? jid;
    const isGroup = jid.endsWith('@g.us');
    if (!message.key.fromMe && (!personLimiter.hit(person) || (isGroup && !groupLimiter.hit(jid)))) {
      await react(socket, message, '🐢');
      return;
    }

    await react(socket, message, '⏳');
    const withSound = command.name === 'som';
    try {
      const video = await downloadMediaMessage(found.source, 'buffer', {}, { logger, reuploadRequest: socket.updateMediaMessage }) as Buffer;
      const result = await queue.run(() => createSoundSticker(video, {
        startSeconds: command.range?.start,
        seconds: command.range?.seconds,
        fit: command.fit,
        withAudio: withSound,
        maxSoundSeconds: config.maxSoundSeconds,
        meta: { packName: config.packName, publisher: config.publisher },
      }));

      if (withSound && result.audio && !result.audioSilent) {
        await sendSoundSticker(socket, jid, { webp: result.webp, audio: result.audio, durationMs: result.durationMs, quoted: message });
        await react(socket, message, '🔊');
      } else {
        if (result.soundOnly) throw new ConversionError('Sem som, a figurinha precisa ter até 10 s. Peça um trecho menor.', 'TRECHO');
        await sendPlainSticker(socket, jid, result.webp, message);
        await react(socket, message, '✅');
        if (withSound) await reply(socket, message, result.hasAudio
          ? 'Esse trecho está em silêncio, então mandei a figurinha sem som.'
          : 'Esse vídeo não tem áudio, então mandei a figurinha sem som.');
      }
      const where = isGroup ? 'grupo' : 'privado';
      console.log(`[bot] figurinha ${withSound ? 'com som' : 'sem som'} enviada (${where}, ${result.clipSeconds.toFixed(1)} s, ${Math.round(result.webp.length / 1024)} KB)`);
    } catch (error) {
      if (!(error instanceof ConversionError) && !(error instanceof QueueFullError)) console.error('[bot] erro:', error);
      await react(socket, message, '❌');
      await reply(socket, message, error instanceof QueueFullError ? error.message : `Não consegui: ${userMessage(error)}`);
    }
  };
}
