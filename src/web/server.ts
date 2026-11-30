/**
 * Site: o usuário sobe um vídeo, escolhe o trecho e recebe a figurinha com som.
 *
 *   POST /api/stickers            multipart: video, start, seconds, fit  → { id, ... }
 *   GET  /api/stickers/:id/sticker.webp | audio.ogg | video.mp4
 *   POST /api/stickers/:id/send   { phone }  → envia a figurinha com som pelo número do bot
 *   GET  /api/status              estado da conexão do WhatsApp
 *   GET  /admin                   QR code para conectar o número do bot (protegido)
 */
import { randomUUID } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import QRCode from 'qrcode';
import { config } from '../config.ts';
import { createSoundSticker, MAX_INPUT_BYTES, type FitMode, type SoundStickerResult } from '../core/convert.ts';
import { ConversionError, userMessage } from '../core/errors.ts';
import { QueueFullError, RateLimiter, type WorkQueue } from '../core/queue.ts';
import { sendPlainSticker, sendSoundSticker } from '../whatsapp/sound-sticker.ts';
import type { WhatsAppConnection } from '../whatsapp/connection.ts';

/** Figurinhas criadas ficam na memória por 30 minutos (para baixar/enviar), depois somem. */
const TTL_MS = 30 * 60_000;
const MAX_STORED = 200;
type Stored = { result: SoundStickerResult; createdAt: number };
const stickers = new Map<string, Stored>();

function prune(): void {
  const now = Date.now();
  for (const [id, item] of stickers) if (now - item.createdAt > TTL_MS) stickers.delete(id);
  while (stickers.size > MAX_STORED) stickers.delete(stickers.keys().next().value!);
}
setInterval(prune, 60_000).unref();

const createLimiter = new RateLimiter(20, 10 * 60_000);
const sendLimiter = new RateLimiter(5, 10 * 60_000);

const upload = multer({
  dest: join(tmpdir(), 'figurinha-som-uploads'),
  limits: { fileSize: MAX_INPUT_BYTES, files: 1 },
  // O ffprobe confere de verdade depois; aqui só barra o que claramente não é vídeo.
  fileFilter: (_req, file, done) => done(null, /^(video\/|image\/gif$|application\/octet-stream$)/.test(file.mimetype)),
});

const isLocal = (req: Request) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress ?? '');

function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  const token = (req.query.token as string | undefined) ?? req.get('x-admin-token');
  if (config.adminToken ? token === config.adminToken : isLocal(req)) { next(); return; }
  res.status(403).send(config.adminToken ? 'Token inválido.' : 'Defina ADMIN_TOKEN para abrir /admin fora do localhost.');
}

function getSticker(req: Request, res: Response): Stored | undefined {
  const item = stickers.get(String(req.params.id));
  if (!item) res.status(404).json({ error: 'Figurinha não encontrada (ela expira em 30 minutos). Crie de novo.' });
  return item;
}

export type WebServerOptions = {
  /**
   * false = só /admin (QR) e /health, sem o site público. Usado quando o bot roda sozinho num servidor
   * (ex.: Railway) e só precisa de uma página para escanear o QR.
   */
  publicSite?: boolean;
};

export function createWebServer(whatsapp: WhatsAppConnection | undefined, queue: WorkQueue, options: WebServerOptions = {}) {
  const publicSite = options.publicSite ?? true;
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');

  app.get('/health', (_req, res) => { res.json({ ok: true, whatsapp: whatsapp?.status ?? 'desligado' }); });
  if (!publicSite) {
    app.use((req, res, next) => {
      if (req.path === '/admin' || req.path === '/style.css') next();
      else res.status(404).type('text').send('Barulhinho: abra /admin?token=... para conectar o bot.');
    });
  }

  app.use(express.json({ limit: '10kb' }));
  app.use(express.static(join(import.meta.dirname, '../../public'), { extensions: ['html'] }));

  app.get('/api/status', (_req, res) => {
    res.json({
      whatsapp: whatsapp?.status ?? 'desligado',
      sendEnabled: config.webSendEnabled && !!whatsapp,
      maxSoundSeconds: config.maxSoundSeconds,
      maxUploadMb: Math.round(MAX_INPUT_BYTES / 1024 / 1024),
    });
  });

  app.post('/api/stickers', upload.single('video'), async (req, res) => {
    const file = req.file;
    try {
      if (!file) throw new ConversionError('Envie um vídeo (MP4, MOV, WebM) ou GIF.', 'SEM-ARQUIVO');
      if (!createLimiter.hit(req.ip ?? 'ip')) throw new ConversionError('Você criou muitas figurinhas seguidas. Espere alguns minutos.', 'LIMITE');
      const start = Math.max(0, Number(req.body.start) || 0);
      const seconds = Math.min(config.maxSoundSeconds, Math.max(0.2, Number(req.body.seconds) || 10));
      const fit: FitMode = req.body.fit === 'inteiro' ? 'inteiro' : 'cortar';
      const result = await queue.run(() => createSoundSticker({ path: file.path }, {
        startSeconds: start, seconds, fit, withMp4: true, maxSoundSeconds: config.maxSoundSeconds,
        meta: { packName: config.packName, publisher: config.publisher },
      }));
      const id = randomUUID();
      stickers.set(id, { result, createdAt: Date.now() });
      prune();
      res.json({
        id,
        hasSound: !!result.audio && !result.audioSilent,
        audioSilent: result.audioSilent,
        hasAudioTrack: result.hasAudio,
        startSeconds: result.startSeconds,
        clipSeconds: result.clipSeconds,
        sizes: { webp: result.webp.length, audio: result.audio?.length ?? 0, mp4: result.mp4?.length ?? 0 },
        expiresInMinutes: TTL_MS / 60_000,
      });
    } catch (error) {
      if (!(error instanceof ConversionError) && !(error instanceof QueueFullError)) console.error('[site] erro ao converter:', error);
      res.status(error instanceof QueueFullError ? 503 : 400).json({
        error: error instanceof QueueFullError ? error.message : userMessage(error),
        code: error instanceof ConversionError ? error.code : undefined,
      });
    } finally {
      if (file) await rm(file.path, { force: true });
    }
  });

  const download = (kind: 'webp' | 'audio' | 'mp4', type: string, name: string) => (req: Request, res: Response) => {
    const item = getSticker(req, res);
    if (!item) return;
    const data = item.result[kind];
    if (!data) { res.status(404).json({ error: 'Esse arquivo não existe para esta figurinha.' }); return; }
    res.type(type);
    if (req.query.download !== undefined) res.attachment(name);
    res.setHeader('Cache-Control', 'private, max-age=1800');
    res.send(data);
  };
  app.get('/api/stickers/:id/sticker.webp', download('webp', 'image/webp', 'figurinha.webp'));
  app.get('/api/stickers/:id/audio.ogg', download('audio', 'audio/ogg', 'figurinha-som.ogg'));
  app.get('/api/stickers/:id/video.mp4', download('mp4', 'video/mp4', 'figurinha-com-som.mp4'));

  app.post('/api/stickers/:id/send', async (req, res) => {
    try {
      if (!config.webSendEnabled || !whatsapp) { res.status(403).json({ error: 'O envio pelo site está desligado.' }); return; }
      const item = getSticker(req, res);
      if (!item) return;
      if (!sendLimiter.hit(req.ip ?? 'ip')) { res.status(429).json({ error: 'Muitos envios seguidos. Espere alguns minutos.' }); return; }
      const socket = whatsapp.ready();
      const jid = await whatsapp.resolvePhone(String(req.body?.phone ?? ''));
      if (!jid) { res.status(400).json({ error: 'Número inválido ou sem WhatsApp. Use DDI + DDD + número (ex.: 5511999998888).' }); return; }
      const { result } = item;
      if (result.audio && !result.audioSilent)
        await sendSoundSticker(socket, jid, { webp: result.webp, audio: result.audio, durationMs: result.durationMs });
      else await sendPlainSticker(socket, jid, result.webp);
      res.json({ ok: true, withSound: !!result.audio && !result.audioSilent });
    } catch (error) {
      console.error('[site] erro ao enviar:', error);
      res.status(502).json({ error: error instanceof Error && /não está conectado/.test(error.message)
        ? 'O bot está desconectado do WhatsApp agora. Baixe os arquivos ou tente mais tarde.'
        : 'Não consegui enviar pelo WhatsApp. Tente de novo.' });
    }
  });

  app.get('/admin', requireAdmin, async (_req, res) => {
    const status = whatsapp?.status ?? 'desligado';
    const qr = whatsapp?.qr ? await QRCode.toDataURL(whatsapp.qr, { width: 320, margin: 1 }) : undefined;
    res.type('html').send(`<!doctype html><html lang="pt-BR"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="${status === 'conectado' ? 30 : 5}">
<title>Admin · Barulhinho</title><link rel="stylesheet" href="/style.css"></head>
<body><main class="admin"><h1>Conexão do bot</h1>
<p class="status status-${status}">${{ conectado: `Conectado como +${whatsapp?.number ?? ''}`, 'aguardando-qr': 'Aguardando escanear o QR', conectando: 'Conectando…', desligado: 'Bot desligado' }[status]}</p>
${qr ? `<img class="qr" src="${qr}" alt="QR code para conectar o WhatsApp"><p>No celular: WhatsApp › <b>Aparelhos conectados</b> › <b>Conectar aparelho</b>.</p>` : ''}
${publicSite ? '<p><a href="/">← voltar ao site</a></p>' : ''}</main></body></html>`);
  });

  // Erros do multer (arquivo grande demais etc.).
  app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const tooBig = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE';
    res.status(400).json({ error: tooBig ? `O arquivo passa de ${Math.round(MAX_INPUT_BYTES / 1024 / 1024)} MB.` : 'Envio inválido.' });
  });

  return app;
}
