/**
 * Converte um vídeo localmente, sem WhatsApp (útil para testar).
 *   npm run converter -- video.mp4 [inicio] [duracao] [pasta-de-saida]
 * Gera figurinha.webp, figurinha.ogg e figurinha.mp4.
 */
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createSoundSticker } from './core/convert.ts';
import { parseTime } from './core/time.ts';

const [input, start, seconds, outDir = 'saida'] = process.argv.slice(2);
if (!input) {
  console.error('uso: npm run converter -- video.mp4 [inicio] [duracao] [pasta]');
  process.exit(1);
}
const t = performance.now();
const result = await createSoundSticker({ path: input }, {
  startSeconds: start ? parseTime(start) : undefined,
  seconds: seconds ? parseTime(seconds) : undefined,
  withMp4: true,
  onStep: (step, ms) => console.log(`  ${step}: ${Math.round(ms)} ms`),
});
await mkdir(outDir, { recursive: true });
await writeFile(join(outDir, 'figurinha.webp'), result.webp);
if (result.audio) await writeFile(join(outDir, 'figurinha.ogg'), result.audio);
if (result.mp4) await writeFile(join(outDir, 'figurinha.mp4'), result.mp4);
console.log(`pronto em ${Math.round(performance.now() - t)} ms → ${outDir}/`);
console.log(`  webp ${Math.round(result.webp.length / 1024)} KB · áudio ${result.audio ? Math.round(result.audio.length / 1024) + ' KB' : 'nenhum'}` +
  `${result.audioSilent ? ' (silêncio)' : ''} · trecho ${result.clipSeconds.toFixed(1)} s a partir de ${result.startSeconds} s`);
