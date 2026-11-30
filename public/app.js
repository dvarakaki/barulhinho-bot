const $ = (id) => document.getElementById(id);
const steps = ['step-pick', 'step-edit', 'step-wait', 'step-done'];
const show = (step) => steps.forEach((s) => { $(s).hidden = s !== step; });

const state = { file: null, duration: 0, maxSound: 30, sendEnabled: false, stickerBlob: null, stickerUrl: null };

const fmtTime = (t) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;
const fmtSec = (s) => `${s.toFixed(1).replace('.', ',')} s`;
const fmtKb = (b) => `${Math.round(b / 1024)} KB`;

// ---- estado do servidor -------------------------------------------------
async function loadStatus() {
  try {
    const s = await (await fetch('/api/status')).json();
    state.maxSound = s.maxSoundSeconds;
    state.sendEnabled = s.sendEnabled && s.whatsapp === 'conectado';
    document.querySelectorAll('[data-max-seconds]').forEach((el) => { el.textContent = s.maxSoundSeconds; });
    document.querySelectorAll('[data-max-mb]').forEach((el) => { el.textContent = s.maxUploadMb; });
    const pill = $('bot-status');
    pill.hidden = !s.sendEnabled;
    pill.textContent = s.whatsapp === 'conectado' ? '● bot online' : '○ bot offline';
    pill.classList.toggle('on', s.whatsapp === 'conectado');
  } catch { /* o site funciona mesmo sem o status */ }
}

// ---- 1. escolher vídeo --------------------------------------------------
const video = $('video');
const startIn = $('start');
const secondsIn = $('seconds');

function pick(file) {
  if (!file) return;
  if (!/^video\/|^image\/gif$/.test(file.type) && file.type) {
    alert('Esse arquivo não parece ser um vídeo.');
    return;
  }
  state.file = file;
  if (video.src) URL.revokeObjectURL(video.src);
  video.src = URL.createObjectURL(file);
  $('edit-error').hidden = true;
  show('step-edit');
}

$('file').addEventListener('change', (e) => pick(e.target.files[0]));
const drop = $('drop');
['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
drop.addEventListener('drop', (e) => pick(e.dataTransfer.files[0]));
document.addEventListener('paste', (e) => {
  const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('video/'));
  if (file) pick(file);
});

// ---- 2. ajustar trecho --------------------------------------------------
function clampSeconds() {
  const room = Math.max(0.5, state.duration - Number(startIn.value));
  secondsIn.max = String(Math.min(state.maxSound, Math.max(1, room)));
  if (Number(secondsIn.value) > Number(secondsIn.max)) secondsIn.value = secondsIn.max;
  $('start-out').textContent = fmtTime(Number(startIn.value));
  $('seconds-out').textContent = fmtSec(Math.min(Number(secondsIn.value), room));
}

video.addEventListener('loadedmetadata', () => {
  state.duration = Number.isFinite(video.duration) ? video.duration : state.maxSound;
  startIn.max = String(Math.max(0, state.duration - 0.5).toFixed(1));
  startIn.value = '0';
  secondsIn.value = String(Math.min(10, state.duration));
  clampSeconds();
  video.currentTime = 0;
});
startIn.addEventListener('input', () => { clampSeconds(); stopPreview(); video.currentTime = Number(startIn.value); });
secondsIn.addEventListener('input', clampSeconds);

document.querySelectorAll('input[name="fit"]').forEach((r) => r.addEventListener('change', () => {
  $('frame').className = `frame fit-${r.value}`;
}));

let previewing = false;
function stopPreview() {
  previewing = false;
  video.pause();
  $('play').textContent = '▶ Ouvir o trecho';
}
$('play').addEventListener('click', () => {
  if (previewing) { stopPreview(); return; }
  previewing = true;
  video.currentTime = Number(startIn.value);
  video.play();
  $('play').textContent = '■ Parar';
});
video.addEventListener('timeupdate', () => {
  if (previewing && video.currentTime >= Number(startIn.value) + Number(secondsIn.value)) video.currentTime = Number(startIn.value);
});

$('change').addEventListener('click', () => { stopPreview(); $('file').value = ''; show('step-pick'); });

// ---- 3. criar -----------------------------------------------------------
$('create').addEventListener('click', async () => {
  stopPreview();
  const body = new FormData();
  body.append('start', startIn.value);
  body.append('seconds', secondsIn.value);
  body.append('fit', document.querySelector('input[name="fit"]:checked').value);
  body.append('video', state.file);
  show('step-wait');
  try {
    const res = await fetch('/api/stickers', { method: 'POST', body });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Não consegui criar a figurinha.');
    await showResult(data);
  } catch (error) {
    show('step-edit');
    $('edit-error').textContent = error.message;
    $('edit-error').hidden = false;
  }
});

// ---- 4. resultado -------------------------------------------------------
const audio = $('sticker-audio');

async function showResult(data) {
  const base = `/api/stickers/${data.id}`;
  state.stickerBlob = await (await fetch(`${base}/sticker.webp`)).blob();
  restartSticker();

  const oggOk = audio.canPlayType('audio/ogg; codecs=opus') !== '';
  audio.src = data.hasSound ? (oggOk ? `${base}/audio.ogg` : `${base}/video.mp4`) : '';
  $('sound-badge').hidden = !data.hasSound;

  $('dl-mp4').href = `${base}/video.mp4?download`;
  $('dl-webp').href = `${base}/sticker.webp?download`;
  $('dl-ogg').href = `${base}/audio.ogg?download`;
  $('dl-ogg').hidden = !data.sizes.audio;

  const note = data.hasSound
    ? `Trecho de ${fmtSec(data.clipSeconds)} com som · figurinha ${fmtKb(data.sizes.webp)}. Toque nela para ouvir.`
    : data.hasAudioTrack
      ? 'Esse trecho está em silêncio, então a figurinha saiu sem som.'
      : 'Esse vídeo não tem áudio, então a figurinha saiu sem som.';
  $('result-note').textContent = `${note} Os arquivos ficam disponíveis por ${data.expiresInMinutes} minutos.`;

  $('send-form').hidden = !state.sendEnabled;
  $('send-form').dataset.id = data.id;
  $('send-msg').textContent = '';
  show('step-done');
}

function restartSticker() {
  if (state.stickerUrl) URL.revokeObjectURL(state.stickerUrl);
  state.stickerUrl = URL.createObjectURL(state.stickerBlob); // URL nova = animação recomeça do início
  $('sticker').src = state.stickerUrl;
}

$('sticker-play').addEventListener('click', () => {
  restartSticker();
  if (audio.src) { audio.currentTime = 0; audio.play().catch(() => {}); }
});

$('send-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const button = e.target.querySelector('button');
  const msg = $('send-msg');
  button.disabled = true;
  msg.textContent = 'Enviando…';
  try {
    const res = await fetch(`/api/stickers/${e.target.dataset.id}/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: $('phone').value }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Não consegui enviar.');
    msg.textContent = data.withSound ? '✅ Enviada! Abra o WhatsApp.' : '✅ Enviada (sem som).';
  } catch (error) {
    msg.textContent = `❌ ${error.message}`;
  } finally {
    button.disabled = false;
  }
});

$('again').addEventListener('click', () => { audio.pause(); $('file').value = ''; show('step-pick'); });

loadStatus();
