/**
 * Vídeo → figurinha animada com som.
 *
 * Saídas:
 *  - `webp`: WebP animado 512×512 em loop (a "imagem" da figurinha);
 *  - `audio`: Ogg/Opus mono 48 kHz do mesmo trecho (o "som" da figurinha);
 *  - `mp4` (opcional): vídeo 512×512 com som, para quem quer criar a figurinha pelo próprio
 *    WhatsApp (Criar figurinha → escolher vídeo da galeria) ou só compartilhar.
 *
 * O pipeline (intermediário único + degraus de qualidade estimados por amostras) é adaptado de
 * coelhobugado/whatsapp-figurinhas-com-som (MIT).
 */
import { readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ConversionError, ToolError } from './errors.ts';
import { ffmpeg, probe, withTempDir } from './ffmpeg.ts';
import { addStickerMetadata, inspectWebp, type StickerMetadata } from './webp.ts';

export const STICKER_SIZE = 512;
/** Figurinha animada comum (sem som): limites oficiais do WhatsApp. */
export const MAX_ANIMATED_BYTES = 500_000;
export const MAX_SECONDS = 10;
/**
 * Figurinha COM SOM: o WhatsApp aceita mais que a figurinha comum. Medições de nov/2026
 * (Android) tocaram até 60 s e ~1,36 MB; ficamos com folga em 1 MB.
 */
export const MAX_SOUND_BYTES = 1_000_000;
export const DEFAULT_SECONDS = 10;
export const MAX_INPUT_BYTES = 64 * 1024 * 1024;
const MAX_VIDEO_PIXELS = 4096 * 2304;
const METADATA_RESERVE = 2_000;
/** Volume máximo abaixo disso (dBFS) conta como "sem som audível". */
const SILENCE_DB = -50;

/**
 * Como o vídeo ocupa o quadrado 512×512:
 * - `cortar`: preenche o quadrado cortando o excesso no centro (sem bordas);
 * - `inteiro`: mostra o quadro todo, com bordas transparentes.
 */
export type FitMode = 'cortar' | 'inteiro';

export type SoundStickerOptions = {
  /** Início do trecho, em segundos (padrão 0). */
  startSeconds?: number;
  /** Duração desejada (padrão 10 s). Limitada a `maxSoundSeconds` com som ou 10 s sem som. */
  seconds?: number;
  fit?: FitMode;
  meta?: StickerMetadata;
  /** Extrai o áudio junto (padrão true). */
  withAudio?: boolean;
  /** Também gera um MP4 512×512 com som (padrão false). */
  withMp4?: boolean;
  /** Teto de duração quando há som (padrão 30). */
  maxSoundSeconds?: number;
  /** Recebe o tempo de cada etapa (para medir desempenho). */
  onStep?: (step: string, ms: number) => void;
};

export type SoundStickerResult = {
  webp: Buffer;
  audio?: Buffer;
  mp4?: Buffer;
  durationMs: number;
  startSeconds: number;
  clipSeconds: number;
  /** Duração total do vídeo de origem. */
  sourceSeconds?: number;
  /** O arquivo de origem tem faixa de áudio. */
  hasAudio: boolean;
  /** A faixa de áudio existe, mas está em silêncio. */
  audioSilent: boolean;
  /** Passou dos limites da figurinha comum (500 KB / 10 s): só funciona enviada com som. */
  soundOnly: boolean;
};

export type VideoInput = Buffer | { path: string };

/** Degraus de qualidade, do melhor para o mais leve: [quadros/s, qualidade WebP, resolução de trabalho]. */
const LADDER: readonly (readonly [number, number, number])[] = [
  [15, 60, 512], [12, 50, 512], [10, 45, 448], [10, 35, 384], [8, 30, 320], [6, 25, 256], [5, 20, 192],
];

const seekArgs = (start: number) => (start > 0 ? ['-ss', start.toFixed(3)] : []);

function formatSeconds(seconds: number): string {
  const s = Math.floor(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Enquadramento em 512×512 (primeira etapa). */
function framingFilter(fit: FitMode, fps?: number): string {
  const S = STICKER_SIZE;
  const steps = [fps ? `fps=${fps}` : ''];
  if (fit === 'cortar') steps.push(`scale=${S}:${S}:force_original_aspect_ratio=increase:flags=lanczos`, `crop=${S}:${S}`);
  else steps.push(`scale=${S}:${S}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos`);
  steps.push('setsar=1');
  return steps.filter(Boolean).join(',');
}

/** Filtro de um degrau, aplicado sobre o intermediário já enquadrado (w × h). */
function stepFilter(fit: FitMode, [fps, , detail]: readonly [number, number, number], w: number, h: number, prefix = ''): string {
  const S = STICKER_SIZE;
  const steps = [prefix, `fps=${fps}`];
  if (detail < S) {
    // Reduz e amplia de volta: arquivo menor, figurinha continua 512×512 na tela.
    const dw = Math.max(2, Math.round(w * detail / S / 2) * 2), dh = Math.max(2, Math.round(h * detail / S / 2) * 2);
    steps.push(`scale=${dw}:${dh}:flags=area`, `scale=${w}:${h}:flags=bicubic`);
  }
  if (fit === 'inteiro') steps.push('format=rgba', `pad=${S}:${S}:(ow-iw)/2:(oh-ih)/2:color=black@0`, 'format=yuva420p');
  else steps.push('format=yuv420p');
  return steps.filter(Boolean).join(',');
}

async function encodeWebp(source: string, output: string, filter: string, quality: number, timeoutMs = 120_000): Promise<number> {
  await ffmpeg(['-loglevel', 'error', '-i', source, '-an', '-vf', filter,
    '-c:v', 'libwebp_anim', '-lossless', '0', '-quality', String(quality), '-compression_level', '4',
    '-loop', '0', '-f', 'webp', output], timeoutMs);
  return (await stat(output)).size;
}

/**
 * Áudio do trecho: Ogg/Opus mono 48 kHz (formato das mensagens de voz, toca em todos os aparelhos),
 * com fade curto nas pontas para não estalar no loop. `first_pts=0` garante que o Ogg começa no zero
 * (há aparelhos que recusam tocar áudio com início deslocado).
 */
async function extractAudio(source: string, start: number, seconds: number, output: string): Promise<{ audio: Buffer; silent: boolean }> {
  const fadeOut = Math.max(0, seconds - 0.12).toFixed(3);
  const { stderr } = await ffmpeg(['-loglevel', 'info', ...seekArgs(start), '-t', seconds.toFixed(3), '-i', source,
    '-map', '0:a:0', '-vn', '-sn', '-dn', '-ac', '1', '-ar', '48000',
    '-af', `aresample=async=1:first_pts=0,afade=t=in:d=0.02,afade=t=out:st=${fadeOut}:d=0.12,volumedetect`,
    '-c:a', 'libopus', '-b:a', '64k', '-application', 'audio', '-map_metadata', '-1', '-f', 'ogg', output], 60_000);
  const audio = await readFile(output);
  if (!audio.length) throw new ConversionError('O áudio saiu vazio.', 'AUDIO');
  const raw = /max_volume:\s*(-?[\d.]+|-inf) dB/.exec(stderr)?.[1];
  const maxVolume = raw === '-inf' ? -Infinity : Number(raw);
  return { audio, silent: raw !== undefined && maxVolume <= SILENCE_DB };
}

/** MP4 512×512 com som (H.264 + AAC), para baixar/compartilhar. */
async function exportMp4(source: string, start: number, seconds: number, fit: FitMode, hasAudio: boolean, output: string): Promise<Buffer> {
  const S = STICKER_SIZE;
  const vf = fit === 'cortar'
    ? `scale=${S}:${S}:force_original_aspect_ratio=increase:flags=lanczos,crop=${S}:${S},setsar=1`
    : `scale=${S}:${S}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,pad=${S}:${S}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1`;
  await ffmpeg(['-loglevel', 'error', ...seekArgs(start), '-t', seconds.toFixed(3), '-i', source,
    '-map', '0:v:0', ...(hasAudio ? ['-map', '0:a:0', '-c:a', 'aac', '-b:a', '128k', '-ac', '2'] : ['-an']),
    '-vf', `${vf},fps=30`, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p',
    '-movflags', '+faststart', '-map_metadata', '-1', output], 120_000);
  return readFile(output);
}

/** Converte um vídeo (ou GIF) numa figurinha animada com som. */
export async function createSoundSticker(input: VideoInput, options: SoundStickerOptions = {}): Promise<SoundStickerResult> {
  const fit = options.fit ?? 'cortar';
  const timed = async <T>(step: string, work: () => Promise<T>): Promise<T> => {
    const t = performance.now();
    try { return await work(); } finally { options.onStep?.(step, performance.now() - t); }
  };

  return withTempDir(async dir => {
    let source: string;
    if (Buffer.isBuffer(input)) {
      if (!input.length) throw new ConversionError('O arquivo veio vazio.', 'ARQUIVO-VAZIO');
      if (input.length > MAX_INPUT_BYTES) throw new ConversionError('O arquivo passa de 64 MB.', 'TAMANHO');
      source = join(dir, 'entrada');
      await writeFile(source, input);
    } else {
      const size = (await stat(input.path)).size;
      if (!size) throw new ConversionError('O arquivo veio vazio.', 'ARQUIVO-VAZIO');
      if (size > MAX_INPUT_BYTES) throw new ConversionError('O arquivo passa de 64 MB.', 'TAMANHO');
      source = input.path;
    }

    const info = await timed('analisar', () => probe(source));
    if (!info.hasVideo) throw new ConversionError('Não encontrei vídeo nesse arquivo.', 'SEM-VIDEO');
    const { width = 0, height = 0 } = info;
    if (width * height > MAX_VIDEO_PIXELS || Math.max(width, height) > 16384)
      throw new ConversionError(`Esse vídeo tem resolução alta demais (${width}×${height}). Mande em 4K ou menos.`, 'RESOLUCAO');

    const start = Math.max(0, options.startSeconds ?? 0);
    const total = info.durationSec;
    if (total !== undefined && start > 0 && start > total - 0.2)
      throw new ConversionError(`O vídeo tem só ${formatSeconds(total)}. Escolha um início antes disso.`, 'TRECHO');

    const sound = (options.withAudio ?? true) && info.hasAudio;
    const maxSound = options.maxSoundSeconds ?? 30;
    const limit = (sound ? MAX_SOUND_BYTES : MAX_ANIMATED_BYTES) - METADATA_RESERVE;
    const wanted = Math.min(sound ? maxSound : MAX_SECONDS, options.seconds ?? DEFAULT_SECONDS);
    const seconds = Math.min(wanted, (total ?? start + wanted) - start);
    if (seconds < 0.2) throw new ConversionError('O trecho é curto demais (mínimo 0,2 s).', 'TRECHO');

    // Áudio e MP4 em paralelo com o trabalho da imagem.
    const audioTask = sound ? timed('áudio', () => extractAudio(source, start, seconds, join(dir, 'audio.ogg'))) : undefined;
    const mp4Task = options.withMp4
      ? timed('mp4', () => exportMp4(source, start, seconds, fit, info.hasAudio, join(dir, 'video.mp4')))
      : undefined;
    // Evita "unhandled rejection" se a imagem falhar antes de esperarmos essas tarefas.
    audioTask?.catch(() => {});
    mp4Task?.catch(() => {});

    // 1. Intermediário enquadrado em 512, no máximo 15 quadros/s, só o trecho escolhido.
    const base = join(dir, 'base.mkv');
    const baseFps = Math.min(15, Math.round(info.fps ?? 15)) || 15;
    await timed('decodificar', () => ffmpeg(['-loglevel', 'error', ...seekArgs(start), '-t', seconds.toFixed(3), '-i', source,
      '-map', '0:v:0', '-an', '-sn', '-dn', '-vf', framingFilter(fit, baseFps),
      '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '10', '-pix_fmt', 'yuv444p', base], 120_000)
      .catch((error: unknown) => {
        throw error instanceof ToolError && !/não foi encontrado/.test(error.message)
          ? new ConversionError('Não consegui ler o vídeo. Ele pode estar corrompido ou num formato não suportado.', 'ARQUIVO-ILEGIVEL')
          : error;
      }));
    const baseInfo = await probe(base);
    const w = baseInfo.width ?? STICKER_SIZE, h = baseInfo.height ?? STICKER_SIZE;

    // 2. Estimativa com 3 janelas curtas (começo, meio, fim) para escolher o melhor degrau que cabe.
    let first = 0;
    if (seconds > 3) {
      const win = 0.5, mid = seconds / 2 - win / 2, end = seconds - win;
      const select = `select='between(t,0,${win})+between(t,${mid.toFixed(2)},${(mid + win).toFixed(2)})+between(t,${end.toFixed(2)},${seconds.toFixed(2)})',setpts=N/${baseFps}/TB`;
      const fits = async (i: number) => {
        const size = await encodeWebp(base, join(dir, `amostra-${i}.webp`), stepFilter(fit, LADDER[i]!, w, h, select), LADDER[i]![1], 60_000);
        return size * seconds / (3 * win) <= limit * 0.85;
      };
      first = await timed('estimar', async () => {
        const [top, middle] = await Promise.all([fits(0), fits(3)]);
        if (top) return 0;
        const [a, b] = await Promise.all(middle ? [fits(1), fits(2)] : [fits(4), fits(5)]);
        if (middle) return a ? 1 : b ? 2 : 3;
        return a ? 4 : b ? 5 : 6;
      });
    }

    // 3. Codificação final; se a estimativa errou, desce um degrau.
    let webp: Buffer | undefined;
    for (let i = first; i < LADDER.length && !webp; i++) {
      const output = join(dir, `final-${i}.webp`), step = LADDER[i]!;
      const size = await timed(`codificar (degrau ${i + 1})`, () => encodeWebp(base, output, stepFilter(fit, step, w, h), step[1]));
      if (size <= limit) {
        const raw = await readFile(output);
        webp = options.meta?.packName ? addStickerMetadata(raw, options.meta) : raw;
      }
    }
    if (!webp) throw new ConversionError(
      `Não consegui deixar a animação abaixo de ${sound ? '1 MB' : '500 KB'}. Tente um trecho mais curto.`, 'LIMITE-TAMANHO');

    const parsed = inspectWebp(webp);
    if (!parsed.animated || parsed.frames < 2) throw new ConversionError('Esse vídeo é curto ou parado demais para virar animação.', 'ANIMACAO');
    if (parsed.width !== STICKER_SIZE || parsed.height !== STICKER_SIZE) throw new ToolError(`Figurinha saiu com ${parsed.width}×${parsed.height}.`);

    let audio: Buffer | undefined, audioSilent = false;
    if (audioTask) {
      try { ({ audio, silent: audioSilent } = await audioTask); }
      catch { audio = undefined; } // sem áudio a figurinha ainda sai (sem som)
    }
    const mp4 = mp4Task ? await mp4Task : undefined;

    return {
      webp, audio, mp4,
      durationMs: parsed.durationMs,
      startSeconds: start,
      clipSeconds: seconds,
      sourceSeconds: total,
      hasAudio: info.hasAudio,
      audioSilent,
      soundOnly: webp.length > MAX_ANIMATED_BYTES || seconds > MAX_SECONDS + 0.05,
    };
  });
}
