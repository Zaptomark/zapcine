import { api } from './api.js';

/**
 * Pure Native HTML5 <video> Trailer Player.
 * Tier 1: Official IMDb Studio-Master 1080p/4K MP4 (direct CloudFront HTTPS, muxed audio+video, zero 403, full seek!).
 * Tier 2: Rust local bounded-chunk proxy fallback.
 * ZERO YouTube <iframe>, ZERO pause/prev/next overlay, ZERO black sidebars!
 */
export async function mountNativeTrailer(containerEl, opts = {}) {
  const imdbId = opts.imdbId || null;
  const ytId = opts.ytId || null;
  if (!containerEl || (!imdbId && !ytId)) return null;

  let destroyed = false;
  let muted = opts.muted !== false;
  let volume = typeof opts.volume === 'number' ? opts.volume : 70;
  const startAtSec = Number(opts.startAtSec || 0);
  const showTurkishSubs = Boolean(opts.showTurkishVtt);

  let videoEl = null;
  let audioEl = null;
  let subOverlayEl = null;
  let cues = [];

  const controller = {
    setMuted(m) {
      muted = !!m;
      if (audioEl) {
        if (muted || volume <= 0) {
          audioEl.pause();
          audioEl.muted = true;
        } else {
          audioEl.muted = false;
          audioEl.volume = Math.max(0, Math.min(1, volume / 100));
          if (videoEl && !videoEl.paused) {
            if (Math.abs(audioEl.currentTime - videoEl.currentTime) > 0.25) {
              audioEl.currentTime = videoEl.currentTime;
            }
            audioEl.play().catch(() => {});
          }
        }
      } else if (videoEl) {
        videoEl.muted = muted || volume <= 0;
        if (!videoEl.muted) {
          videoEl.volume = Math.max(0, Math.min(1, volume / 100));
        }
      }
    },
    setVolume(vol0to100) {
      volume = Math.max(0, Math.min(100, Number(vol0to100) || 0));
      muted = volume === 0;
      this.setMuted(muted);
    },
    destroy() {
      destroyed = true;
      if (audioEl) {
        try { audioEl.pause(); audioEl.src = ''; audioEl.load(); } catch {}
        audioEl.remove();
        audioEl = null;
      }
      if (videoEl) {
        try { videoEl.pause(); videoEl.src = ''; videoEl.load(); } catch {}
        videoEl.remove();
        videoEl = null;
      }
      if (subOverlayEl) {
        subOverlayEl.remove();
        subOverlayEl = null;
      }
      containerEl.innerHTML = '';
      containerEl.classList.remove('playing');
    },
  };

  let info;
  try {
    info = await api.trailerResolve(imdbId, ytId, showTurkishSubs);
  } catch {
    return null;
  }
  if (destroyed || !info?.video_url) return null;

  cues = Array.isArray(info.cues) ? info.cues : [];
  containerEl.innerHTML = '';

  videoEl = document.createElement('video');
  videoEl.className = 'native-trailer-video';
  // NOTE: Do NOT set crossOrigin on direct IMDb CloudFront MP4s (ACAO=NONE); pure native <video> plays directly!
  videoEl.src = info.video_url;
  videoEl.autoplay = true;
  videoEl.muted = info.is_muxed ? (muted || volume <= 0) : true;
  if (info.is_muxed && !videoEl.muted) {
    videoEl.volume = Math.max(0, Math.min(1, volume / 100));
  }
  videoEl.loop = true;
  videoEl.playsInline = true;
  videoEl.preload = 'auto';
  videoEl.disablePictureInPicture = true;
  videoEl.setAttribute('controlsList', 'nodownload nofullscreen noremoteplayback');
  containerEl.appendChild(videoEl);

  if (!info.is_muxed && info.audio_url) {
    audioEl = document.createElement('audio');
    audioEl.src = info.audio_url;
    audioEl.loop = true;
    audioEl.preload = 'metadata';
    audioEl.muted = true;
    containerEl.appendChild(audioEl);
  }

  if (showTurkishSubs && cues.length) {
    subOverlayEl = document.createElement('div');
    subOverlayEl.className = 'native-trailer-subs';
    containerEl.appendChild(subOverlayEl);
  }

  let jumped = false;
  videoEl.onloadedmetadata = () => {
    if (destroyed) return;
    if (startAtSec > 0 && !jumped && Number.isFinite(videoEl.duration) && videoEl.duration > startAtSec + 10) {
      jumped = true;
      videoEl.currentTime = startAtSec;
    }
    videoEl.play().catch(() => {
      // If unmuted autoplay was blocked by policy, start muted seamlessly
      if (!destroyed && videoEl) {
        videoEl.muted = true;
        videoEl.play().catch(() => {});
      }
    });
  };

  videoEl.onplaying = () => {
    if (destroyed) return;
    containerEl.classList.add('playing');
    if (!muted && audioEl) {
      controller.setMuted(false);
    }
    opts.onReady?.(info);
  };

  videoEl.ontimeupdate = () => {
    if (destroyed || !videoEl) return;
    const t = videoEl.currentTime;
    if (audioEl && !muted && !audioEl.paused) {
      if (Math.abs(audioEl.currentTime - t) > 0.35) {
        audioEl.currentTime = t;
      }
    }
    if (subOverlayEl && cues.length) {
      const active = cues.find(c => t >= c.start && t <= c.end);
      const txt = active ? (active.raw_text || active.text || '') : '';
      if (subOverlayEl.textContent !== txt) {
        subOverlayEl.textContent = txt;
        subOverlayEl.style.opacity = txt ? '1' : '0';
      }
    }
  };

  return controller;
}
