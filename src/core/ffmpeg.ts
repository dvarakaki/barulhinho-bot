import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ConversionError, ToolError } from './errors.ts';

const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

export type RunResult = { stdout: string; stderr: string };

/** Roda um executável sem shell (nada de injeção de comando), com tempo limite. */
export function run(file: string, args: string[], timeoutMs = 60_000): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        if (!error) { resolve({ stdout, stderr }); return; }
        const code = (error as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') reject(new ToolError(`"${file}" não foi encontrado. Instale o FFmpeg e coloque-o no PATH.`));
        else if ((error as { killed?: boolean }).killed) reject(new ToolError(`${file} passou do tempo limite (${timeoutMs / 1000} s).`));
        else reject(new ToolError(`${file} falhou: ${String(stderr || error.message).trim().slice(-500)}`));
      });
  });
}

export const ffmpeg = (args: string[], timeoutMs?: number) =>
  run(FFMPEG, ['-hide_banner', '-nostdin', '-y', ...args], timeoutMs);

/** Cria uma pasta temporária, entrega para `work` e apaga tudo no final. */
export async function withTempDir<T>(work: (dir: string) => Promise<T>): Promise<T> {
  const dir = await mkdtemp(join(tmpdir(), 'figurinha-som-'));
  try { return await work(dir); }
  finally { await rm(dir, { recursive: true, force: true, maxRetries: 3 }); }
}

export type MediaInfo = {
  hasVideo: boolean;
  hasAudio: boolean;
  durationSec?: number;
  width?: number;
  height?: number;
  fps?: number;
};

export async function probe(path: string): Promise<MediaInfo> {
  let out: string;
  try {
    out = (await run(FFPROBE, ['-v', 'error', '-show_entries',
      'format=duration:stream=codec_type,width,height,avg_frame_rate', '-of', 'json', path], 20_000)).stdout;
  } catch (error) {
    if (error instanceof ToolError && /não foi encontrado/.test(error.message)) throw error;
    throw new ConversionError('Não consegui ler esse arquivo. Ele pode estar corrompido ou num formato não suportado.', 'ARQUIVO-ILEGIVEL');
  }
  const data = JSON.parse(out) as {
    streams?: { codec_type?: string; width?: number; height?: number; avg_frame_rate?: string }[];
    format?: { duration?: string };
  };
  const video = data.streams?.find(s => s.codec_type === 'video');
  const duration = Number(data.format?.duration);
  const [num, den] = (video?.avg_frame_rate ?? '').split('/').map(Number);
  const fps = num && den ? num / den : undefined;
  return {
    hasVideo: !!video,
    hasAudio: !!data.streams?.some(s => s.codec_type === 'audio'),
    durationSec: Number.isFinite(duration) && duration > 0 ? duration : undefined,
    width: video?.width,
    height: video?.height,
    fps: fps && Number.isFinite(fps) && fps > 0 && fps < 1000 ? fps : undefined,
  };
}

/** Confere se o FFmpeg instalado tem os encoders necessários. Devolve a lista de problemas (vazia = ok). */
export async function checkTools(): Promise<string[]> {
  const problems: string[] = [];
  try {
    const { stdout } = await run(FFMPEG, ['-hide_banner', '-encoders'], 20_000);
    for (const encoder of ['libwebp_anim', 'libwebp', 'libopus', 'libx264', 'aac'])
      if (!new RegExp(`\\s${encoder}\\s`).test(stdout)) problems.push(`O FFmpeg instalado não tem o encoder "${encoder}".`);
  } catch (error) { problems.push(error instanceof Error ? error.message : String(error)); }
  try { await run(FFPROBE, ['-version'], 20_000); }
  catch (error) { problems.push(error instanceof Error ? error.message : String(error)); }
  return problems;
}
