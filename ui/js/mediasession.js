// Windows 11 System Media Transport Controls (SMTC) & Hardware Media Keys Bridge
// WebView2 natively bridges navigator.mediaSession + an inaudible silent loop directly into Win11 SMTC!

let silentAudioEl = null;

// Generates a tiny 1-second 8kHz mono silent PCM WAV blob URL (0% CPU, 0dB pure silence)
function ensureSilentAudio() {
  if (silentAudioEl) return silentAudioEl;
  const sampleRate = 8000;
  const numSamples = sampleRate;
  const buf = new ArrayBuffer(44 + numSamples * 2);
  const view = new DataView(buf);
  const writeStr = (off, s) => { for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i)); };
  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + numSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, numSamples * 2, true);

  const blob = new Blob([buf], { type: 'audio/wav' });
  const a = document.createElement('audio');
  a.src = URL.createObjectURL(blob);
  a.loop = true;
  a.volume = 0.0001;
  a.setAttribute('aria-hidden', 'true');
  silentAudioEl = a;
  return a;
}

export function activateMediaSession({ title, artist, poster, handlers }) {
  if (!('mediaSession' in navigator)) return;
  try {
    const a = ensureSilentAudio();
    a.play().catch(() => {});

    const artwork = poster
      ? [
          { src: poster, sizes: '256x256', type: 'image/jpeg' },
          { src: poster, sizes: '512x512', type: 'image/jpeg' },
        ]
      : [];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: title || 'Crimson Cinema',
      artist: artist || 'Crimson Cinema',
      album: 'Crimson Cinema',
      artwork,
    });
    navigator.mediaSession.playbackState = 'playing';

    const bind = (act, fn) => {
      try { navigator.mediaSession.setActionHandler(act, fn || null); } catch {}
    };
    bind('play', handlers?.onPlay);
    bind('pause', handlers?.onPause);
    bind('seekbackward', (d) => handlers?.onSeekBy?.(-(d?.seekOffset || 10)));
    bind('seekforward', (d) => handlers?.onSeekBy?.(d?.seekOffset || 10));
    bind('seekto', (d) => { if (typeof d?.seekTime === 'number') handlers?.onSeekTo?.(d.seekTime); });
    bind('nexttrack', handlers?.onNext);
    bind('previoustrack', handlers?.onPrev);
    bind('stop', handlers?.onStop);
  } catch {}
}

export function updateMediaSessionState({ paused, position, duration, speed }) {
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.playbackState = paused ? 'paused' : 'playing';
    if (silentAudioEl) {
      if (paused && !silentAudioEl.paused) silentAudioEl.pause();
      else if (!paused && silentAudioEl.paused) silentAudioEl.play().catch(() => {});
    }
    if (typeof navigator.mediaSession.setPositionState === 'function' && duration > 1 && position >= 0) {
      navigator.mediaSession.setPositionState({
        duration,
        playbackRate: speed > 0 ? speed : 1,
        position: Math.min(duration, Math.max(0, position)),
      });
    }
  } catch {}
}

export function clearMediaSession() {
  if (silentAudioEl) {
    try { silentAudioEl.pause(); } catch {}
  }
  if (!('mediaSession' in navigator)) return;
  try {
    navigator.mediaSession.metadata = null;
    navigator.mediaSession.playbackState = 'none';
    for (const act of ['play', 'pause', 'seekbackward', 'seekforward', 'seekto', 'nexttrack', 'previoustrack', 'stop']) {
      try { navigator.mediaSession.setActionHandler(act, null); } catch {}
    }
  } catch {}
}
