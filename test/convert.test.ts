import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { proto } from 'baileys';
import { createSoundSticker, MAX_SOUND_BYTES } from '../src/core/convert.ts';
import { ConversionError } from '../src/core/errors.ts';
import { ffmpeg, probe, withTempDir } from '../src/core/ffmpeg.ts';
import { inspectWebp, readStickerMetadata } from '../src/core/webp.ts';
import { buildSoundStickerWrapper } from '../src/whatsapp/sound-sticker.ts';

/** Vídeo sintético 640×360 com tom de 440 Hz (ou mudo). */
async function makeVideo(seconds: number, audio: 'tom' | 'mudo' | 'sem'): Promise<Buffer> {
  return withTempDir(async dir => {
    const out = join(dir, 'v.mp4');
    const audioIn = audio === 'tom' ? ['-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`]
      : audio === 'mudo' ? ['-f', 'lavfi', '-i', `anullsrc=r=48000:cl=mono:d=${seconds}`] : [];
    await ffmpeg(['-loglevel', 'error', '-f', 'lavfi', '-i', `testsrc=size=640x360:rate=25:duration=${seconds}`, ...audioIn,
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', ...(audio === 'sem' ? [] : ['-c:a', 'aac', '-shortest']), out]);
    return readFile(out);
  });
}

test('vídeo com som vira WebP 512×512 animado + Ogg/Opus + MP4', async () => {
  const result = await createSoundSticker(await makeVideo(6, 'tom'), {
    startSeconds: 1, seconds: 4, withMp4: true, meta: { packName: 'Teste', publisher: 'eu' },
  });
  const webp = inspectWebp(result.webp);
  assert.equal(webp.width, 512);
  assert.equal(webp.height, 512);
  assert.ok(webp.animated && webp.frames > 10);
  assert.ok(result.webp.length <= MAX_SOUND_BYTES);
  assert.equal(readStickerMetadata(result.webp)?.['sticker-pack-name'], 'Teste');
  assert.ok(result.audio && result.audio.subarray(0, 4).toString('ascii') === 'OggS');
  assert.equal(result.audioSilent, false);
  assert.ok(Math.abs(result.clipSeconds - 4) < 0.01);
  assert.ok(result.mp4 && result.mp4.length > 1000);

  await withTempDir(async dir => {
    const { writeFile } = await import('node:fs/promises');
    const ogg = join(dir, 'a.ogg');
    await writeFile(ogg, result.audio!);
    const info = await probe(ogg);
    assert.ok(info.hasAudio && Math.abs((info.durationSec ?? 0) - 4) < 0.3);
  });
});

test('trecho em silêncio é detectado', async () => {
  const result = await createSoundSticker(await makeVideo(3, 'mudo'), { seconds: 3 });
  assert.equal(result.audioSilent, true);
});

test('vídeo sem faixa de áudio sai sem som', async () => {
  const result = await createSoundSticker(await makeVideo(3, 'sem'), { seconds: 3 });
  assert.equal(result.hasAudio, false);
  assert.equal(result.audio, undefined);
});

test('início depois do fim do vídeo dá erro amigável', async () => {
  await assert.rejects(createSoundSticker(await makeVideo(2, 'tom'), { startSeconds: 30 }), ConversionError);
});

test('envelope da figurinha sonora: 134 → 1 → 26 (sticker) → 26 (áudio)', () => {
  const sticker = { url: 'https://x/s', mimetype: 'image/webp', isAnimated: true };
  const audio = { url: 'https://x/a', mimetype: 'audio/ogg; codecs=opus', seconds: 4 };
  const wrapper = buildSoundStickerWrapper(sticker, audio);
  // FutureProofMessage { message (1): Message { stickerMessage (26): ... } }
  const inner = proto.Message.FutureProofMessage.decode(wrapper).message;
  assert.equal(inner?.stickerMessage?.url, 'https://x/s');
  assert.equal(inner?.stickerMessage?.isAnimated, true);
  // O áudio vai no campo 26 do StickerMessage, que o proto do Baileys não conhece: confere os bytes.
  const stickerBytes = Buffer.from(proto.Message.StickerMessage.encode(sticker).finish());
  const tail = wrapper.subarray(wrapper.indexOf(stickerBytes) + stickerBytes.length);
  assert.deepEqual([...tail.subarray(0, 2)], [0xd2, 0x01]); // tag do campo 26, wire type 2 (26*8+2 = 210)
  const decodedAudio = proto.Message.AudioMessage.decode(tail.subarray(3, 3 + tail[2]!));
  assert.equal(decodedAudio.url, 'https://x/a');
  assert.equal(decodedAudio.seconds, 4);
});
