import { api } from './api.js';
import { state, escHtml, toast, fmtTime, calcEndTime, saveJsonKey, persistConfig, filterAndRankStreams, rememberSourcePreference, getStreamHealth, markStreamDead, getMpvAlangString, sortLiveChannels, toggleLiveTvFav, moveLiveTvChannel } from './store.js';
import { subStudio, initSubStudioForStream, renderSubtitleStageTick, renderSubStudioPanel, adjustSubOffset, resetSubStudio, loadLocalSubtitleText } from './substudio.js';
import { recordPlaybackProgress, getSeriesProgressInfo, videoIdOf } from './watched.js';
import { activateMediaSession, updateMediaSessionState, clearMediaSession } from './mediasession.js';

let pollTimer = null;
let hudIdleTimer = null;
let osdTimer = null;
let preMuteVol = 100;
let volLockUntil = 0;
let seekLockUntil = 0;
let sleepTimerHandle = null;
let sleepEndAt = 0;
let sleepOnEpisodeEnd = false;
let hold2xActive = false;
let preHoldSpeed = 1.0;
let statsOpen = false;
let shaderMenuOpen = false;
let tracksMenuOpen = false; // false | 'audio'
let playerToolsOpen = false;
let hudHovered = false;
let nightMode = false;
let cinemaZoom = false;
let pipActive = false;
let autoSkipCancelFor = '';
let autoSkipDeadline = 0;
let lastDiscordUpdateAt = 0;
let lastDiscordPaused = null;
let lastDiscordHasDur = false;
let lastRemoteSyncAt = 0;
let xrayOpen = false;
let xrayCache = {};
let episodesOpen = false;
let episodesDrawerSeason = 1;
let sourcesOpen = false;
let zapDrawerOpen = false;
let autocropActive = false;
let streamStartedAt = 0;
let failoverAttempted = false;
let clipBusy = false;
let missedReplayTimer = null;
let preMissedSpeed = 1.0;
let wpChatOpen = false;
let wpIgnoreUntil = 0;
let thumbTimer = null;
let lastThumbBucket = -1;
let preloadedNextKey = '';
let activeResolvedUrl = '';
let pictureState = { brightness: 0, contrast: 0, saturation: 0, gamma: 0 };
let introSegments = [];
let upNextShown = false;
let upNextCancelled = false;
let upNextTimer = null;
let lastSyncCloudAt = 0;
let pendingResumeSec = 0;
let resumeAttempts = 0;
let lastResumeAttemptAt = 0;
let autoAudioApplied = false;

let activeSession = null; // { meta, episode, stream, streamId, callbacks }
let mpv = {
  paused: false,
  time: 0,
  duration: 0,
  volume: 100,
  speed: 1,
  tracks: [],
  chapters: [],
  width: 0,
  height: 0,
  hwdec: '',
  video_codec: '',
  audio_codec: '',
  fps: 0,
  cache_duration: 0,
  dropped_frames: 0,
  glsl_shaders: 'off',
  aid: '1',
  sid: 'no',
};

function showPlayerOsd(text) {
  const el = document.getElementById('p-osd-pill');
  if (!el) return;
  el.textContent = text;
  el.classList.remove('hidden');
  // Force reflow so fade-in works cleanly when coming back from .hidden
  void el.offsetWidth;
  el.classList.add('show');
  clearTimeout(osdTimer);
  osdTimer = setTimeout(() => {
    el.classList.remove('show');
    osdTimer = setTimeout(() => {
      if (!el.classList.contains('show')) el.classList.add('hidden');
    }, 260);
  }, 1150);
}

function seekByDelta(deltaSec) {
  pendingResumeSec = 0;
  seekLockUntil = Date.now() + 420;
  const target = Math.max(0, Math.min(mpv.duration > 0 ? mpv.duration : 1e9, (mpv.time || 0) + deltaSec));
  mpv.time = target;
  api.mpvSeek(deltaSec, false).catch(() => {});
  const fill = document.getElementById('p-seek-fill');
  const tLabel = document.getElementById('p-time-label');
  if (fill && mpv.duration > 0) fill.style.width = `${Math.min(100, (mpv.time / mpv.duration) * 100)}%`;
  if (tLabel) tLabel.textContent = `${fmtTime(mpv.time)} / ${fmtTime(mpv.duration)}`;
  if (state.watchParty?.active && Date.now() > wpIgnoreUntil) {
    api.wpBroadcast({ kind: 'sync', paused: mpv.paused, time: target });
  }
  const sign = deltaSec > 0 ? `+${deltaSec}sn` : `${deltaSec}sn`;
  showPlayerOsd(`${deltaSec > 0 ? '⏩' : '⏪'} ${sign} · ${fmtTime(target)}`);
  resetHudIdle();
}

function updateVolumeIcon(vol = mpv.volume) {
  const btn = document.getElementById('p-mute-btn');
  if (!btn) return;
  const v = Number.isFinite(vol) ? Math.round(vol) : 100;
  const tier = v <= 0 ? 'mute' : v <= 55 ? 'low' : 'high';
  if (btn.dataset.volTier === tier) return;
  btn.dataset.volTier = tier;
  if (tier === 'mute') {
    btn.style.color = '#f87171';
    btn.title = 'Sesi Aç (M)';
    btn.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`;
  } else if (tier === 'low') {
    btn.style.color = '';
    btn.title = 'Sessize Al (M)';
    btn.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>`;
  } else {
    btn.style.color = '';
    btn.title = 'Sessize Al (M)';
    btn.innerHTML = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
  }
}

function adjustVolume(delta) {
  volLockUntil = Date.now() + 420;
  const cur = Number.isFinite(mpv.volume) ? mpv.volume : 100;
  const next = Math.max(0, Math.min(150, Math.round(cur + delta)));
  mpv.volume = next;
  if (next > 0) preMuteVol = next;
  api.mpvSet('volume', next).catch(() => {});
  const sl = document.getElementById('p-vol-slider');
  if (sl) sl.value = String(next);
  updateVolumeIcon(next);
  showPlayerOsd(next === 0 ? '🔇 Sessiz' : `🔊 Ses %${next}`);
  resetHudIdle();
}

function toggleMute() {
  volLockUntil = Date.now() + 420;
  const cur = Number.isFinite(mpv.volume) ? mpv.volume : 100;
  let target = 0;
  if (cur > 0) {
    preMuteVol = cur;
    target = 0;
  } else {
    target = preMuteVol > 0 ? preMuteVol : 100;
  }
  mpv.volume = target;
  api.mpvSet('volume', target).catch(() => {});
  const sl = document.getElementById('p-vol-slider');
  if (sl) sl.value = String(target);
  updateVolumeIcon(target);
  showPlayerOsd(target === 0 ? '🔇 Sessiz' : `🔊 Ses %${target}`);
  resetHudIdle();
}

function triggerMissedReplay() {
  if (!activeSession) return;
  const stage = document.getElementById('studio-sub-stage');
  if (!missedReplayTimer) {
    preMissedSpeed = mpv.speed || 1.0;
  }
  clearTimeout(missedReplayTimer);
  seekByDelta(-7);
  if (Math.abs(preMissedSpeed - 1.0) < 0.08) {
    mpv.speed = 0.88;
    api.mpvSet('speed', 0.88).catch(() => {});
  }
  if (stage) stage.classList.add('replay-boost');
  showPlayerOsd('↺ -7sn · Tekrar Dinleme');
  missedReplayTimer = setTimeout(() => {
    missedReplayTimer = null;
    if (stage) stage.classList.remove('replay-boost');
    if (activeSession) {
      mpv.speed = preMissedSpeed;
      api.mpvSet('speed', preMissedSpeed).catch(() => {});
    }
  }, 7500);
}

function jumpChapter(dir) {
  const chs = Array.isArray(mpv.chapters) ? mpv.chapters : [];
  if (chs.length < 2) {
    seekByDelta(dir > 0 ? 30 : -30);
    return;
  }
  const t = mpv.time || 0;
  let curIdx = 0;
  for (let i = 0; i < chs.length; i++) {
    if (Number(chs[i].time || 0) <= t + 0.5) curIdx = i;
  }
  let targetIdx;
  if (dir < 0) {
    // If more than 3.5s into current chapter, restart it; otherwise go to previous chapter
    const curStart = Number(chs[curIdx]?.time || 0);
    targetIdx = (t - curStart > 3.5) ? curIdx : Math.max(0, curIdx - 1);
  } else {
    targetIdx = Math.min(chs.length - 1, curIdx + 1);
  }
  const targetCh = chs[targetIdx];
  const targetSec = Number(targetCh?.time || 0);
  seekLockUntil = Date.now() + 500;
  mpv.time = targetSec;
  api.mpvSeek(targetSec, true).catch(() => {});
  const label = targetCh?.title || `Bölüm ${targetIdx + 1}`;
  showPlayerOsd(`${dir > 0 ? '⏭' : '⏮'} ${label} · ${fmtTime(targetSec)}`);
  resetHudIdle();
}

function isHudLocked() {
  const pop = document.getElementById('p-popover');
  const popOpen = Boolean(pop && !pop.classList.contains('hidden'));
  return Boolean(
    mpv.paused ||
    hudHovered ||
    playerToolsOpen ||
    subStudio.open ||
    shaderMenuOpen ||
    tracksMenuOpen ||
    popOpen ||
    xrayOpen ||
    episodesOpen ||
    sourcesOpen ||
    zapDrawerOpen ||
    wpChatOpen
  );
}

function resetHudIdle() {
  const pv = document.getElementById('view-player');
  if (!pv) return;
  pv.classList.remove('hud-hidden');
  clearTimeout(hudIdleTimer);
  if (isHudLocked()) return;
  hudIdleTimer = setTimeout(() => {
    if (!isHudLocked()) {
      pv.classList.add('hud-hidden');
    }
  }, 3600);
}

function bindHudHoverLock(el) {
  if (!el) return;
  el.addEventListener('mouseenter', () => {
    hudHovered = true;
    clearTimeout(hudIdleTimer);
    document.getElementById('view-player')?.classList.remove('hud-hidden');
  });
  el.addEventListener('mouseleave', () => {
    hudHovered = false;
    resetHudIdle();
  });
}

function hasActivePlayerTools() {
  return Boolean(
    Math.abs((mpv.speed || 1) - 1) > 0.05 ||
    (state.config.activeShader && state.config.activeShader !== 'off') ||
    (state.config.audioProfile && state.config.audioProfile !== 'standard') ||
    cinemaZoom ||
    nightMode ||
    sleepEndAt > 0 ||
    sleepOnEpisodeEnd ||
    pipActive ||
    statsOpen
  );
}

function syncPlayerToolsDot() {
  const dot = document.getElementById('p-tools-dot');
  if (dot) dot.classList.toggle('hidden', !hasActivePlayerTools());
  const btn = document.getElementById('p-tools-btn');
  if (btn) btn.classList.toggle('open', playerToolsOpen);
}

function closePlayerToolsMenu() {
  playerToolsOpen = false;
  document.getElementById('p-tools-dropdown')?.classList.add('hidden');
  syncPlayerToolsDot();
  resetHudIdle();
}

function getNextEpisode() {
  if (!activeSession?.meta || activeSession.meta.type !== 'series' || !activeSession.episode) return null;
  const videos = (activeSession.meta.videos || [])
    .filter(v => Number(v.season || 0) > 0)
    .sort((a, b) => (Number(a.season) - Number(b.season)) || (Number(a.episode ?? a.number) - Number(b.episode ?? b.number)));
  const curS = Number(activeSession.episode.season);
  const curE = Number(activeSession.episode.episode ?? activeSession.episode.number);
  const idx = videos.findIndex(v => Number(v.season) === curS && Number(v.episode ?? v.number) === curE);
  return idx >= 0 && idx + 1 < videos.length ? videos[idx + 1] : null;
}

async function syncProgress(force = false) {
  if (!activeSession?.meta || activeSession?.isLive || mpv.duration <= 30) return;
  // Never overwrite a saved resume timestamp with 0:00 while initial resume seek is still pending!
  if (pendingResumeSec > 0 && mpv.time < pendingResumeSec - 10) return;
  const now = Date.now();
  if (!force && now - lastSyncCloudAt < 15000) return;
  lastSyncCloudAt = now;

  const { meta, episode, streamId } = activeSession;
  const lp = {
    id: meta.id,
    type: meta.type,
    name: meta.name,
    poster: meta.poster || `https://images.metahub.space/poster/medium/${meta.id}/img`,
    season: episode ? Number(episode.season) : null,
    episode: episode ? Number(episode.episode ?? episode.number) : null,
    time: Math.floor(mpv.time),
    duration: Math.floor(mpv.duration),
  };
  state.lastPlayed = lp;
  saveJsonKey('cc_last_played', lp);
  if ((state.dismissedCw || []).includes(meta.id)) {
    state.dismissedCw = state.dismissedCw.filter(x => x !== meta.id);
    saveJsonKey('cc_dismissed_cw', state.dismissedCw);
  }
  if ((state.hiddenLibIds || []).includes(meta.id)) {
    state.hiddenLibIds = state.hiddenLibIds.filter(x => x !== meta.id);
    saveJsonKey('cc_hidden_lib', state.hiddenLibIds);
  }

  // Track watch stats locally
  if (!state.watchStats.watchedIds.includes(meta.id) && mpv.time > 60) {
    state.watchStats.watchedIds.push(meta.id);
    for (const g of meta.genres || []) {
      state.watchStats.genreCounts[g] = (state.watchStats.genreCounts[g] || 0) + 1;
    }
  }
  state.watchStats.totalMinutes = Math.round((state.watchStats.totalMinutes || 0) + 0.25);
  saveJsonKey('cc_watch_stats', state.watchStats);

  // Sync progress + Stremio Cloud watched bitfield + local SQLite mirror
  await recordPlaybackProgress(meta, episode, streamId, mpv.time, mpv.duration).catch(() => {});
}

export async function stopPlayerAndExit(skipReturnNav = false) {
  clearInterval(pollTimer);
  clearTimeout(hudIdleTimer);
  clearTimeout(sleepTimerHandle);
  clearTimeout(missedReplayTimer);
  missedReplayTimer = null;
  clearInterval(upNextTimer);
  clearMediaSession();
  if (state.traktStatus?.connected && activeSession?.meta && mpv.duration > 30) {
    const pct = Math.min(100, (mpv.time / mpv.duration) * 100);
    const ep = activeSession.episode;
    api.traktScrobble('stop', activeSession.meta.type, activeSession.meta.id, ep ? Number(ep.season) : null, ep ? Number(ep.episode ?? ep.number) : null, pct);
  }
  await syncProgress(true);
  if (pipActive) {
    pipActive = false;
    await api.setPip(false).catch(() => {});
  }
  if (state.config.discordRpc !== false) {
    api.discordSetBrowsing('ZapCine', 'Katalogda geziniyor');
  } else {
    api.discordClear();
  }
  api.remoteUpdateState({ active: false, title: 'ZapCine', subtitle: 'Menüde', paused: true, time: 0, duration: 0, volume: 100, sub_offset: 0 });
  xrayOpen = false;
  episodesOpen = false;
  sourcesOpen = false;
  zapDrawerOpen = false;
  autocropActive = false;
  wpChatOpen = false;
  playerToolsOpen = false;
  hudHovered = false;
  shaderMenuOpen = false;
  tracksMenuOpen = false;
  activeResolvedUrl = '';
  await api.mpvStop().catch(() => {});
  resetSubStudio();

  document.documentElement.classList.remove('cc-player-active');
  document.body.classList.remove('cc-player-active');
  const pv = document.getElementById('view-player');
  if (pv) {
    pv.classList.add('hidden');
    pv.classList.remove('external-mode', 'hud-hidden');
    pv.innerHTML = '';
  }

  const cb = activeSession?.callbacks;
  const meta = activeSession?.meta;
  const wasLive = Boolean(activeSession?.isLive);
  activeSession = null;
  if (!skipReturnNav) {
    if (wasLive) cb?.navigate?.('livetv');
    else if (cb && meta) cb.openDetail(meta.type, meta.id);
  }
}

async function pickHealthyStreamFromPool(rawStreams, mediaId) {
  if (!Array.isArray(rawStreams) || !rawStreams.length) return null;
  const strict = filterAndRankStreams(rawStreams, mediaId, {
    quality: state.config.streamDefaultQuality || 'all',
    onlyRd: !!state.config.streamOnlyRdCached,
  }).streams;
  const pool = strict.length
    ? strict
    : filterAndRankStreams(rawStreams, mediaId, { quality: 'all', onlyRd: false }).streams;
  if (!pool.length) return null;
  if (state.config.streamAutoProbe !== false) {
    const urls = pool
      .slice(0, 3)
      .map(s => s.url)
      .filter(u => typeof u === 'string' && (u.startsWith('http://') || u.startsWith('https://')));
    if (urls.length) {
      const hm = await api.probeStreams(urls).catch(() => ({}));
      if (hm && typeof hm === 'object') {
        if (!state.streamHealth) state.streamHealth = {};
        Object.assign(state.streamHealth, hm);
      }
    }
    return pool.find(s => getStreamHealth(s)?.status !== 'dead') || pool[0];
  }
  return pool[0];
}

async function playNextEpisodeNow() {
  const nextEp = getNextEpisode();
  if (!nextEp || !activeSession) return;
  const { meta, callbacks } = activeSession;
  const nextS = Number(nextEp.season);
  const nextE = Number(nextEp.episode ?? nextEp.number);
  const nextId = `${meta.id}:${nextS}:${nextE}`;

  // If optional Auto-Preloader already downloaded this episode to disk, launch 0ms offline!
  const offlineHit = (state.offlineDownloads || []).find(
    d => d.status === 'completed' && d.media_id === nextId
  );
  if (offlineHit?.file_path) {
    toast(`⚡ Ön-indirilen bölüm diskten anında açılıyor: S${nextS} E${nextE}`);
    await startPlayback({
      meta,
      episode: nextEp,
      stream: { url: offlineHit.file_path, filename: offlineHit.title, quality: offlineHit.quality || 'Offline', is_rd_cached: true },
      streamId: nextId,
      callbacks,
    });
    return;
  }

  toast(`Sonraki bölüm aranıyor: S${nextS} E${nextE}...`);
  try {
    let best = null;
    const res = await api.fetchStreamsProgressive(`nx-${Date.now()}`, meta.type, nextId, false).catch(() => null);
    if (res?.streams?.length) {
      best = await pickHealthyStreamFromPool(res.streams, meta.id);
    }
    if (!best) best = await api.quickPlayStream(meta.type, nextId);
    if (!best) {
      showPlayerOsd('Sonraki bölüm için kaynak bulunamadı');
      return;
    }
    rememberSourcePreference(meta.id, best);
    await startPlayback({ meta, episode: nextEp, stream: best, streamId: nextId, callbacks });
  } catch (e) {
    showPlayerOsd('Sonraki bölüm başlatılamadı');
  }
}

async function playNextQueuedItemNow() {
  if (!activeSession || !(state.watchQueue || []).length) return;
  const curId = activeSession.meta?.id;
  const idx = state.watchQueue.findIndex(x => x.id !== curId);
  if (idx < 0) return;
  const nextItem = state.watchQueue.splice(idx, 1)[0];
  await saveJsonKey('cc_watch_queue', state.watchQueue);
  const cb = activeSession.callbacks;
  toast(`🍿 Sıradaki yapım başlatılıyor: ${nextItem.name}...`);
  try {
    const [metaRes, best] = await Promise.all([
      api.fetchMeta(nextItem.type, nextItem.id),
      api.quickPlayStream(nextItem.type, nextItem.id),
    ]);
    const meta = metaRes?.meta || nextItem;
    if (best) {
      await startPlayback({ meta, episode: null, stream: best, streamId: nextItem.id, callbacks: cb });
    } else {
      await stopPlayerAndExit();
      cb?.openDetail(nextItem.type, nextItem.id, { openWatch: true });
    }
  } catch {
    await stopPlayerAndExit();
    cb?.openDetail(nextItem.type, nextItem.id);
  }
}

function triggerSleepFadeOut() {
  let vol = mpv.volume || 100;
  const step = setInterval(() => {
    vol = Math.max(0, vol - 8);
    api.mpvSet('volume', vol).catch(() => {});
    if (vol <= 0) {
      clearInterval(step);
      api.mpvSet('pause', 'yes').catch(() => {});
      api.mpvSet('volume', 100).catch(() => {});
      toast('💤 Uyku zamanlayıcısı oynatmayı duraklattı');
    }
  }, 400);
}

function buildPlayerScaffold() {
  const pv = document.getElementById('view-player');
  if (!pv || !activeSession) return;
  const { meta, episode, stream } = activeSession;
  const titleText = episode
    ? `${meta.name} — S${episode.season} E${episode.episode ?? episode.number} · ${episode.name || ''}`
    : meta.name;

  pv.innerHTML = `
    <div class="player-hud-top">
      <div class="player-top-left">
        <button class="icon-btn" id="p-back" title="Geri Dön (Esc)">←</button>
        <div style="min-width:0">
          <div class="player-title-text">${escHtml(titleText)}</div>
          <div style="font-size:11.5px;color:#d1d5db;display:flex;gap:8px;align-items:center;margin-top:2px">
            <button type="button" class="p-quality-pill" id="p-switch-src-pill" title="Videodan çıkmadan kaynak değiştir">
              <span>${escHtml(stream.quality || 'HD')}${stream.is_rd_cached ? ' · RD+' : ''}</span>
              <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
            </button>
            <span id="p-endtime-chip"></span>
          </div>
        </div>
      </div>

      <div class="player-top-tools">
        <button class="p-tool-btn" id="p-studio-btn" title="Altyazı Stüdyosu (Alt+S)">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="5" width="20" height="14" rx="2.5"/><line x1="6" y1="12" x2="11" y2="12"/><line x1="14" y1="12" x2="18" y2="12"/><line x1="6" y1="15.5" x2="10" y2="15.5"/><line x1="13" y1="15.5" x2="18" y2="15.5"/></svg>
          <span>Stüdyo</span>
        </button>
        <button class="p-tool-btn" id="p-xray-btn" title="X-Ray Oyuncu & Özet (O)">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>
          <span>X-Ray</span>
        </button>
        <button class="p-tool-btn ${state.watchParty?.active ? 'active' : ''}" id="p-wp-btn" title="Watch Party Sohbet & Senkron">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
          <span>Oda</span>
        </button>
        <div class="p-tools-wrap" id="p-tools-wrap">
          <button class="p-tool-btn p-tools-hub-btn" id="p-tools-btn" title="Oynatıcı Araçları">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="6" x2="20" y2="6"/><circle cx="9" cy="6" r="2" fill="currentColor"/><line x1="4" y1="12" x2="20" y2="12"/><circle cx="15" cy="12" r="2" fill="currentColor"/><line x1="4" y1="18" x2="20" y2="18"/><circle cx="10" cy="18" r="2" fill="currentColor"/></svg>
            <span>Araçlar</span>
            <span class="tools-active-dot hidden" id="p-tools-dot"></span>
            <svg class="p-tools-caret" viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>
          </button>
          <div id="p-tools-dropdown" class="p-tools-dropdown hidden"></div>
        </div>
      </div>
    </div>

    <div class="player-center-click" id="p-center-click">
      ${state.config.externalMpv ? `
        <div style="text-align:center;padding:24px;border-radius:16px;background:rgba(15,15,22,0.85);border:1px solid var(--crimson-border);max-width:440px">
          <div style="font-size:18px;font-weight:800;margin-bottom:6px">🎬 Bağımsız 4K HDR MPV Penceresi Aktif</div>
          <div style="font-size:12.5px;color:var(--text-muted);margin-bottom:14px">Tüm kontrolleri, Altyazı Stüdyosunu ve Shaders ayarlarını buradan yönetebilirsin.</div>
          <button class="btn btn-soft btn-sm" id="p-switch-embedded">Gömülü Moda Geç</button>
        </div>
      ` : ''}
    </div>

    <!-- Prime-Style X-Ray Side Panel -->
    <div id="p-xray-panel" class="xray-panel hidden"></div>

    <!-- Netflix-Style In-Player Episodes Drawer (E key) -->
    <div id="p-episodes-panel" class="xray-panel hidden"></div>

    <!-- In-Player Source Switcher Drawer (Opened via Quality Pill or Araçlar — zero accidental hotkey!) -->
    <div id="p-sources-panel" class="xray-panel hidden"></div>

    <!-- Watch Party Floating Chat Panel -->
    <div id="p-wp-chat" class="wp-chat-panel hidden"></div>

    <!-- Subtitle Overlay Stage -->
    <div id="studio-sub-stage" class="studio-sub-stage preset-${state.config.subPreset || 'netflix'}"></div>

    <!-- Subtitle Studio Side Drawer -->
    <div id="studio-panel" class="studio-panel hidden"></div>

    <!-- Quick Shader / Audio Popover -->
    <div id="p-popover" class="studio-panel hidden" style="width:320px;bottom:auto;max-height:66vh"></div>

    <!-- Stats for Nerds -->
    <div id="p-stats-overlay" class="stats-overlay hidden"></div>

    <!-- TheIntroDB Skip Pill -->
    <button id="p-skip-btn" class="skip-segment-btn hidden"></button>

    <!-- Up Next Card -->
    <div id="p-upnext-card" class="upnext-card hidden"></div>

    <!-- Sleek OSD Pill (Seek / Volume / Mute Feedback) -->
    <div id="p-osd-pill" class="player-osd-pill hidden"></div>

    <!-- Netflix-Clean Bottom Control Bar (Pure white icons!) -->
    <div class="player-hud-bottom">
      <div class="seek-wrap" id="p-seek-wrap">
        <div class="seek-thumb-box hidden" id="p-seek-thumb">
          <img id="p-seek-thumb-img" alt="" style="display:none" />
          <div class="seek-thumb-time" id="p-seek-tooltip">00:00</div>
        </div>
        <div class="seek-track" id="p-seek-track">
          <div id="p-seek-segments"></div>
          <div id="p-seek-chapters"></div>
          <div class="seek-fill" id="p-seek-fill" style="width:0%">
            <div class="seek-thumb"></div>
          </div>
        </div>
      </div>

      <div class="player-controls-row">
        <div class="player-controls-left">
          <button class="p-icon-btn" id="p-play-btn" title="Oynat / Duraklat (Space)">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>
          </button>
          <button class="p-icon-btn" id="p-rew-btn" title="-10sn (←)">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><polyline points="11 17 6 12 11 7"/><polyline points="18 17 13 12 18 7"/></svg>
          </button>
          <button class="p-icon-btn" id="p-missed-btn" title="Bunu Kaçırdım (-7sn Tekrar Dinle · Backspace)">
            <svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><text x="12" y="15.5" text-anchor="middle" font-size="7.5" font-weight="800" fill="currentColor" stroke="none">7</text></svg>
          </button>
          <button class="p-icon-btn" id="p-fwd-btn" title="+10sn (→)">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><polyline points="13 17 18 12 13 7"/><polyline points="6 17 11 12 6 7"/></svg>
          </button>
          ${getNextEpisode() ? `
            <button class="p-icon-btn" id="p-next-ep-btn" title="Sonraki Bölüm">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor"><polygon points="5 4 15 12 5 20 5 4"/><rect x="17" y="4" width="2.5" height="16"/></svg>
            </button>
          ` : ''}
          <button class="p-icon-btn" id="p-mute-btn" title="Sessiz (M)">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>
          </button>
          <input type="range" class="p-vol-slider" id="p-vol-slider" min="0" max="150" value="100" />
          <span class="p-time-label" id="p-time-label">00:00 / 00:00</span>
        </div>

        <div class="player-controls-right">
          ${meta.type === 'series' && Array.isArray(meta.videos) && meta.videos.length ? `
            <button class="p-icon-btn" id="p-episodes-btn" title="Bölümler (E)">
              <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="4" rx="1"/><rect x="3" y="10" width="18" height="4" rx="1"/><rect x="3" y="16" width="18" height="4" rx="1"/></svg>
            </button>
          ` : ''}
          <button class="p-icon-btn" id="p-audio-btn" title="Ses Kanalları">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3z"/><path d="M3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/></svg>
          </button>
          <button class="p-icon-btn" id="p-sub-quick-btn" title="Altyazı Stüdyosu">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="5" width="20" height="14" rx="2"/><line x1="6" y1="12" x2="12" y2="12"/><line x1="14" y1="12" x2="18" y2="12"/><line x1="6" y1="15" x2="10" y2="15"/><line x1="12" y1="15" x2="18" y2="15"/></svg>
          </button>
          <button class="p-icon-btn" id="p-fs-btn" title="Tam Ekran (F)">
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
          </button>
        </div>
      </div>
    </div>
  `;

  pv.onmousemove = resetHudIdle;
  // Bulletproof hover-lock: HUD never hides or flickers while cursor rests on bars or open drawers
  bindHudHoverLock(pv.querySelector('.player-hud-top'));
  bindHudHoverLock(pv.querySelector('.player-hud-bottom'));
  bindHudHoverLock(pv.querySelector('#p-tools-dropdown'));
  bindHudHoverLock(pv.querySelector('#p-popover'));
  bindHudHoverLock(pv.querySelector('#studio-panel'));
  bindHudHoverLock(pv.querySelector('#p-xray-panel'));
  bindHudHoverLock(pv.querySelector('#p-episodes-panel'));
  bindHudHoverLock(pv.querySelector('#p-wp-chat'));

  // Drag-and-drop local .srt/.vtt subtitle files straight onto the player!
  pv.ondragover = (e) => { e.preventDefault(); };
  pv.ondrop = (e) => {
    e.preventDefault();
    const f = e.dataTransfer?.files?.[0];
    if (f && /\.(srt|vtt)$/i.test(f.name)) {
      const reader = new FileReader();
      reader.onload = () => loadLocalSubtitleText(String(reader.result || ''), f.name);
      reader.readAsText(f, 'utf-8');
    }
  };
  pv.querySelector('#p-back').onclick = stopPlayerAndExit;

  const togglePlay = () => {
    const nextPause = !mpv.paused;
    mpv.paused = nextPause;
    api.mpvSet('pause', nextPause ? 'yes' : 'no').catch(() => {});
    updatePlayButtonIcon();
    updateMediaSessionState({ paused: nextPause, position: mpv.time, duration: mpv.duration, speed: mpv.speed });
    if (state.traktStatus?.connected && activeSession?.meta && mpv.duration > 30) {
      const pct = Math.min(100, (mpv.time / mpv.duration) * 100);
      const ep = activeSession.episode;
      api.traktScrobble(nextPause ? 'pause' : 'start', activeSession.meta.type, activeSession.meta.id, ep ? Number(ep.season) : null, ep ? Number(ep.episode ?? ep.number) : null, pct);
    }
    resetHudIdle();
    if (state.watchParty?.active && Date.now() > wpIgnoreUntil) {
      api.wpBroadcast({ kind: 'sync', paused: nextPause, time: mpv.time });
    }
    if (state.config.xrayOnPause && nextPause && !xrayOpen && !subStudio.open) {
      // Subtle non-intrusive X-Ray availability hint on pause (click X-Ray or press O)
      pv.querySelector('#p-xray-btn')?.classList.add('active');
    }
  };
  pv.querySelector('#p-play-btn').onclick = togglePlay;
  let vodClickTimer = null;
  pv.querySelector('#p-center-click').onclick = () => {
    const pop = document.getElementById('p-popover');
    const popOpen = Boolean(pop && !pop.classList.contains('hidden'));
    if (playerToolsOpen || shaderMenuOpen || tracksMenuOpen || popOpen) {
      closePlayerToolsMenu();
      shaderMenuOpen = false;
      tracksMenuOpen = false;
      pop?.classList.add('hidden');
      resetHudIdle();
      return;
    }
    clearTimeout(vodClickTimer);
    vodClickTimer = setTimeout(() => { togglePlay(); }, 185);
  };
  pv.querySelector('#p-center-click').ondblclick = () => {
    clearTimeout(vodClickTimer);
    api.toggleFullscreen().then(fs => showPlayerOsd(fs ? 'Tam Ekran' : 'Pencere Modu'));
  };
  pv.querySelector('#p-center-click').addEventListener('wheel', (e) => {
    e.preventDefault();
    adjustVolume(e.deltaY < 0 ? 5 : -5);
  }, { passive: false });

  pv.querySelector('#p-rew-btn').onclick = (e) => { e.currentTarget.blur(); seekByDelta(-10); };
  pv.querySelector('#p-missed-btn').onclick = (e) => { e.currentTarget.blur(); triggerMissedReplay(); };
  pv.querySelector('#p-fwd-btn').onclick = (e) => { e.currentTarget.blur(); seekByDelta(10); };
  pv.querySelector('#p-episodes-btn')?.addEventListener('click', (e) => { e.currentTarget.blur(); closePlayerToolsMenu(); toggleEpisodesDrawer(); });
  pv.querySelector('#p-next-ep-btn')?.addEventListener('click', (e) => { e.currentTarget.blur(); playNextEpisodeNow(); });

  pv.querySelector('#p-mute-btn').onclick = (e) => {
    e.currentTarget.blur();
    toggleMute();
  };
  const volSlider = pv.querySelector('#p-vol-slider');
  volSlider.oninput = (e) => {
    const val = Number(e.target.value);
    mpv.volume = val;
    if (val > 0) preMuteVol = val;
    api.mpvSet('volume', val).catch(() => {});
    updateVolumeIcon(val);
    showPlayerOsd(val === 0 ? '🔇 Sessiz' : `🔊 Ses %${val}`);
  };
  volSlider.onchange = (e) => e.currentTarget.blur();
  volSlider.addEventListener('mouseup', (e) => e.currentTarget.blur());
  updateVolumeIcon(mpv.volume);

  const seekWrap = pv.querySelector('#p-seek-wrap');
  const seekThumbBox = pv.querySelector('#p-seek-thumb');
  const seekThumbImg = pv.querySelector('#p-seek-thumb-img');
  const seekTip = pv.querySelector('#p-seek-tooltip');
  seekWrap.onmousemove = (e) => {
    if (!mpv.duration || !seekThumbBox || !seekTip) return;
    const rect = seekWrap.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const t = ratio * mpv.duration;
    const seg = introSegments.find(s => t >= s.start && t <= s.end);
    const chs = Array.isArray(mpv.chapters) ? mpv.chapters : [];
    let chTitle = '';
    for (let i = 0; i < chs.length; i++) {
      if (Number(chs[i].time || 0) <= t) chTitle = chs[i].title || '';
    }
    const extraLabel = seg ? seg.label.replace(' Atla', '') : chTitle;
    seekTip.textContent = extraLabel ? `${fmtTime(t)} · ${extraLabel}` : fmtTime(t);
    const clampedPct = Math.max(8, Math.min(92, ratio * 100));
    seekThumbBox.style.left = `${clampedPct}%`;
    seekThumbBox.classList.remove('hidden');

    if (state.config.seekThumbnails !== false && activeResolvedUrl) {
      const bucket = Math.round(t / 10) * 10;
      if (bucket !== lastThumbBucket) {
        clearTimeout(thumbTimer);
        thumbTimer = setTimeout(async () => {
          lastThumbBucket = bucket;
          try {
            const dataUri = await api.playerExtractThumb(bucket, activeResolvedUrl);
            if (dataUri && seekThumbImg && !seekThumbBox.classList.contains('hidden')) {
              seekThumbImg.src = dataUri;
              seekThumbImg.style.display = 'block';
            }
          } catch {}
        }, 170);
      }
    }
  };
  seekWrap.onmouseleave = () => {
    clearTimeout(thumbTimer);
    seekThumbBox?.classList.add('hidden');
  };
  seekWrap.onclick = (e) => {
    if (!mpv.duration) return;
    pendingResumeSec = 0;
    seekLockUntil = Date.now() + 450;
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const targetSec = ratio * mpv.duration;
    mpv.time = targetSec;
    api.mpvSeek(targetSec, true).catch(() => {});
    if (state.watchParty?.active && Date.now() > wpIgnoreUntil) {
      api.wpBroadcast({ kind: 'sync', paused: mpv.paused, time: targetSec });
    }
  };

  pv.querySelector('#p-xray-btn').onclick = () => { closePlayerToolsMenu(); toggleXRayPanel(); };
  pv.querySelector('#p-switch-src-pill')?.addEventListener('click', (e) => {
    e.stopPropagation();
    closePlayerToolsMenu();
    toggleSourcesDrawer();
  });
  pv.querySelector('#p-wp-btn').onclick = () => {
    closePlayerToolsMenu();
    if (state.watchParty?.active) toggleWpChatPanel();
    else activeSession?.callbacks?.openWatchParty?.();
  };

  const toggleStudio = () => {
    closePlayerToolsMenu();
    subStudio.open = !subStudio.open;
    shaderMenuOpen = false;
    tracksMenuOpen = false;
    document.getElementById('p-popover')?.classList.add('hidden');
    renderSubStudioPanel();
    pv.querySelector('#p-studio-btn')?.classList.toggle('active', subStudio.open);
    resetHudIdle();
  };
  pv.querySelector('#p-studio-btn').onclick = toggleStudio;
  pv.querySelector('#p-sub-quick-btn').onclick = toggleStudio;

  const switchMode = async () => {
    closePlayerToolsMenu();
    state.config.externalMpv = !state.config.externalMpv;
    await persistConfig();
    if (activeSession) startPlayback(activeSession);
  };

  const renderPlayerToolsMenu = () => {
    const dd = document.getElementById('p-tools-dropdown');
    if (!dd) return;
    const speedLabel = `${(mpv.speed || 1).toFixed(2).replace(/\.00$/, '.0')}x`;
    const shaderLabel = (!state.config.activeShader || state.config.activeShader === 'off') ? 'Kapalı' : state.config.activeShader;
    const eqMap = { standard: 'Standart', cinema: 'Sinema', dialogue: 'Diyalog+', night: 'Gece', bass: 'Bas+' };
    const eqLabel = eqMap[state.config.audioProfile || 'standard'] || 'Standart';
    const sleepLabel = sleepOnEpisodeEnd
      ? 'Bölüm Sonu'
      : sleepEndAt > Date.now()
        ? `${Math.max(1, Math.ceil((sleepEndAt - Date.now()) / 60000))} dk`
        : 'Kapalı';

    dd.innerHTML = `
      <button class="tools-drop-item" data-ptool="sources">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>
        <span class="tools-drop-label">Kaynak Değiştir</span>
        <span class="tools-drop-meta">${escHtml(activeSession?.stream?.quality || 'HD')}</span>
      </button>
      ${state.config.speedChip !== false ? `
        <button class="tools-drop-item" data-ptool="speed">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15.5 14"/></svg>
          <span class="tools-drop-label">Oynatma Hızı</span>
          <span class="tools-drop-meta ${Math.abs((mpv.speed || 1) - 1) > 0.05 ? 'on' : ''}">${speedLabel}</span>
        </button>
      ` : ''}
      <button class="tools-drop-item" data-ptool="shader">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
        <span class="tools-drop-label">Upscaling &amp; Shaders</span>
        <span class="tools-drop-meta ${shaderLabel !== 'Kapalı' ? 'on' : ''}">${escHtml(shaderLabel)}</span>
      </button>
      <button class="tools-drop-item" data-ptool="picture">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>
        <span class="tools-drop-label">Görüntü Kalibrasyonu</span>
        <span class="tools-drop-meta">GPU</span>
      </button>
      <button class="tools-drop-item" data-ptool="eq">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
        <span class="tools-drop-label">Ses Dengeleyici (EQ)</span>
        <span class="tools-drop-meta ${eqLabel !== 'Standart' ? 'on' : ''}">${eqLabel}</span>
      </button>
      <div class="tools-drop-sep"></div>
      ${state.config.cinemaZoom !== false ? `
        <button class="tools-drop-item" data-ptool="zoom">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="6" width="20" height="12" rx="2"/><path d="M7 10v4"/><path d="M17 10v4"/></svg>
          <span class="tools-drop-label">Sinema Zoom (21:9)</span>
          <span class="tools-drop-meta ${cinemaZoom ? 'on' : ''}">${cinemaZoom ? 'Açık' : 'Normal'}</span>
        </button>
      ` : ''}
      ${state.config.nightComfort !== false ? `
        <button class="tools-drop-item" data-ptool="night">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>
          <span class="tools-drop-label">Gece Konforu</span>
          <span class="tools-drop-meta ${nightMode ? 'on' : ''}">${nightMode ? 'Açık' : 'Kapalı'}</span>
        </button>
      ` : ''}
      ${state.config.sleepTimer !== false ? `
        <button class="tools-drop-item" data-ptool="sleep">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2"/><path d="M5 3 2 6"/><path d="m22 6-3-3"/></svg>
          <span class="tools-drop-label">Uyku Zamanlayıcısı</span>
          <span class="tools-drop-meta ${sleepLabel !== 'Kapalı' ? 'on' : ''}">${sleepLabel}</span>
        </button>
      ` : ''}
      <div class="tools-drop-sep"></div>
      <button class="tools-drop-item" data-ptool="shot">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
        <span class="tools-drop-label">4K Kare Yakala</span>
        <span class="tools-drop-meta">F12</span>
      </button>
      <button class="tools-drop-item" data-ptool="clip">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><line x1="20" y1="4" x2="8.12" y2="15.88"/><line x1="14.47" y1="14.48" x2="20" y2="20"/><line x1="8.12" y1="8.12" x2="12" y2="12"/></svg>
        <span class="tools-drop-label">Sahne Klibi (Son 15 sn)</span>
        <span class="tools-drop-meta">MP4</span>
      </button>
      ${state.config.sceneBookmarks !== false ? `
        <button class="tools-drop-item" data-ptool="bookmark">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/></svg>
          <span class="tools-drop-label">Sahne Anı Kaydet</span>
          <span class="tools-drop-meta">Shift+B</span>
        </button>
      ` : ''}
      <button class="tools-drop-item" data-ptool="pip">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><rect x="12" y="11" width="8" height="6" rx="1" fill="currentColor" opacity="0.35"/></svg>
        <span class="tools-drop-label">Mini Oynatıcı (PiP)</span>
        <span class="tools-drop-meta ${pipActive ? 'on' : ''}">${pipActive ? 'Açık' : 'Alt+P'}</span>
      </button>
      <button class="tools-drop-item" data-ptool="stats">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="20" x2="18" y2="10"/><line x1="12" y1="20" x2="12" y2="4"/><line x1="6" y1="20" x2="6" y2="14"/></svg>
        <span class="tools-drop-label">Stats &amp; Ağ Monitörü</span>
        <span class="tools-drop-meta ${statsOpen ? 'on' : ''}">${statsOpen ? 'Açık' : 'I'}</span>
      </button>
      <button class="tools-drop-item" data-ptool="mode">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2"/><line x1="8" y1="21" x2="16" y2="21"/><line x1="12" y1="17" x2="12" y2="21"/></svg>
        <span class="tools-drop-label">Pencere Modu</span>
        <span class="tools-drop-meta">${state.config.externalMpv ? 'Ayrı' : 'Gömülü'}</span>
      </button>
    `;

    dd.querySelectorAll('[data-ptool]').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const act = btn.dataset.ptool;
        if (act === 'speed') {
          cycleSpeed();
          renderPlayerToolsMenu();
          return;
        }
        if (act === 'zoom') {
          toggleCinemaZoom();
          renderPlayerToolsMenu();
          return;
        }
        if (act === 'night') {
          toggleNightComfort();
          renderPlayerToolsMenu();
          return;
        }
        if (act === 'stats') {
          toggleStatsOverlay();
          renderPlayerToolsMenu();
          return;
        }
        closePlayerToolsMenu();
        if (act === 'sources') toggleSourcesDrawer();
        else if (act === 'shader') toggleShadersPopover();
        else if (act === 'picture') openPictureCalibrationPopover();
        else if (act === 'eq') openAudioEqPopover();
        else if (act === 'sleep') openSleepMenu();
        else if (act === 'shot') take4kScreenshot();
        else if (act === 'clip') saveSceneClip(15);
        else if (act === 'bookmark') saveSceneBookmark();
        else if (act === 'pip') togglePipMode();
        else if (act === 'mode') switchMode();
      };
    });
  };

  pv.querySelector('#p-tools-btn').onclick = (e) => {
    e.stopPropagation();
    playerToolsOpen = !playerToolsOpen;
    const dd = document.getElementById('p-tools-dropdown');
    if (playerToolsOpen) {
      shaderMenuOpen = false;
      tracksMenuOpen = false;
      document.getElementById('p-popover')?.classList.add('hidden');
      renderPlayerToolsMenu();
      dd?.classList.remove('hidden');
    } else {
      dd?.classList.add('hidden');
    }
    syncPlayerToolsDot();
    resetHudIdle();
  };

  pv.querySelector('#p-audio-btn').onclick = (e) => { e.currentTarget.blur(); closePlayerToolsMenu(); toggleAudioPopover(); };
  pv.querySelector('#p-fs-btn').onclick = (e) => {
    e.stopPropagation();
    e.currentTarget.blur();
    api.toggleFullscreen().then(fs => showPlayerOsd(fs ? 'Tam Ekran' : 'Pencere Modu'));
  };
  api._syncFullscreenIcons(api.isFullscreenSync());
  pv.querySelector('#p-switch-embedded')?.addEventListener('click', switchMode);
  syncPlayerToolsDot();
}

function updatePlayButtonIcon() {
  const btn = document.getElementById('p-play-btn');
  if (!btn) return;
  btn.innerHTML = mpv.paused
    ? `<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>`
    : `<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>`;
}

export function toggleCinemaZoom() {
  cinemaZoom = !cinemaZoom;
  api.mpvSet('panscan', cinemaZoom ? '1.0' : '0.0').catch(() => {});
  syncPlayerToolsDot();
  showPlayerOsd(cinemaZoom ? 'Sinema Zoom (21:9)' : 'Standart En-Boy');
}

export function toggleNightComfort() {
  nightMode = !nightMode;
  if (nightMode) {
    api.mpvSet('brightness', '-6').catch(() => {});
    api.mpvSet('gamma', '-6').catch(() => {});
    api.mpvSet('volume', '135').catch(() => {});
  } else {
    api.mpvSet('brightness', '0').catch(() => {});
    api.mpvSet('gamma', '0').catch(() => {});
    api.mpvSet('volume', '100').catch(() => {});
  }
  syncPlayerToolsDot();
  showPlayerOsd(nightMode ? 'Gece Konforu Aktif' : 'Normal Görüntü & Ses');
}

function cycleSpeed() {
  const speeds = [1.0, 1.25, 1.5, 1.75, 2.0];
  const idx = speeds.findIndex(s => Math.abs(s - (mpv.speed || 1)) < 0.05);
  const next = speeds[(idx + 1) % speeds.length];
  api.mpvSet('speed', next).catch(() => {});
  mpv.speed = next;
  syncPlayerToolsDot();
  showPlayerOsd(`Hız: ${next}x`);
}

export async function saveSceneBookmark() {
  if (!activeSession?.meta) return;
  const tSec = Math.floor(mpv.time || 0);
  const epTag = activeSession.episode ? `S${activeSession.episode.season} E${activeSession.episode.episode ?? activeSession.episode.number} · ` : '';
  state.bookmarks.unshift({
    id: String(Date.now()),
    mediaId: activeSession.meta.id,
    type: activeSession.meta.type,
    name: activeSession.meta.name,
    season: activeSession.episode ? Number(activeSession.episode.season) : null,
    episode: activeSession.episode ? Number(activeSession.episode.episode ?? activeSession.episode.number) : null,
    time: tSec,
    note: `${epTag}An @ ${fmtTime(tSec)}`,
    date: new Date().toISOString().slice(0, 10),
  });
  await saveJsonKey('cc_bookmarks', state.bookmarks);
  showPlayerOsd(`Sahne kaydedildi · ${fmtTime(tSec)}`);
}

function openSleepMenu() {
  const pop = document.getElementById('p-popover');
  if (!pop) return;
  subStudio.open = false;
  document.getElementById('studio-panel')?.classList.add('hidden');
  pop.classList.remove('hidden');
  pop.innerHTML = `
    <div class="studio-panel-head">
      <div style="font-size:14px;font-weight:800">💤 Akıllı Uyku Zamanlayıcısı</div>
      <button class="icon-btn" style="width:28px;height:28px" id="pop-close">✕</button>
    </div>
    <div class="studio-panel-list">
      ${[
        [0, 'Kapalı'],
        [15, '15 Dakika (Yumuşak Ses Kısma)'],
        [30, '30 Dakika'],
        [45, '45 Dakika'],
        [60, '60 Dakika'],
        [-1, 'Bu Bölüm Bitince Duraklat'],
      ].map(([min, lbl]) => `<div class="sub-item" data-sleep-min="${min}">${lbl}</div>`).join('')}
    </div>
  `;
  pop.querySelector('#pop-close').onclick = () => pop.classList.add('hidden');
  pop.querySelectorAll('[data-sleep-min]').forEach(item => {
    item.onclick = () => {
      clearTimeout(sleepTimerHandle);
      sleepEndAt = 0;
      sleepOnEpisodeEnd = false;
      const m = Number(item.dataset.sleepMin);
      if (m === -1) {
        sleepOnEpisodeEnd = true;
        showPlayerOsd('Uyku: Bölüm Sonu');
      } else if (m > 0) {
        sleepEndAt = Date.now() + m * 60000;
        sleepTimerHandle = setTimeout(triggerSleepFadeOut, m * 60000);
        showPlayerOsd(`Uyku: ${m} dk`);
      } else {
        showPlayerOsd('Uyku Kapalı');
      }
      syncPlayerToolsDot();
      pop.classList.add('hidden');
      resetHudIdle();
    };
  });
}

export async function togglePipMode() {
  pipActive = !pipActive;
  try {
    await api.setPip(pipActive);
    syncPlayerToolsDot();
    showPlayerOsd(pipActive ? 'Mini PiP Açık (Alt+P)' : 'Tam Pencere');
  } catch (e) {
    pipActive = false;
    syncPlayerToolsDot();
    showPlayerOsd('PiP hatası');
  }
}

export async function take4kScreenshot() {
  const title = activeSession?.meta?.name || 'CrimsonScene';
  try {
    await api.mpvScreenshot(title, false);
    showPlayerOsd('4K Kare Kaydedildi');
  } catch (e) {
    showPlayerOsd('Kare alınamadı');
  }
}

export async function saveSceneClip(seconds = 15) {
  if (clipBusy || !activeSession) return;
  if (!activeResolvedUrl) {
    showPlayerOsd('Klip kesmek için aktif akış hazır değil');
    return;
  }
  clipBusy = true;
  const { meta, episode } = activeSession;
  const epTag = episode ? ` S${episode.season}E${episode.episode ?? episode.number}` : '';
  const title = `${meta?.name || 'Crimson'}${epTag}`;
  showPlayerOsd(`Son ${seconds} sn kayıpsız klip kesiliyor...`);
  try {
    const outPath = await api.mpvSaveClip(mpv.time || 0, seconds, title, activeResolvedUrl);
    showPlayerOsd('Kayıpsız MP4 Klip Kaydedildi');
    toast(`Klip kaydedildi: ${outPath}`, 4200);
  } catch (e) {
    toast(String(e), 3800);
  } finally {
    clipBusy = false;
  }
}

async function toggleSourcesDrawer() {
  const panel = document.getElementById('p-sources-panel');
  if (!panel || !activeSession?.meta) return;
  sourcesOpen = !sourcesOpen;
  if (sourcesOpen) {
    xrayOpen = false;
    episodesOpen = false;
    subStudio.open = false;
    document.getElementById('p-xray-panel')?.classList.add('hidden');
    document.getElementById('p-episodes-panel')?.classList.add('hidden');
    document.getElementById('studio-panel')?.classList.add('hidden');
  }
  panel.classList.toggle('hidden', !sourcesOpen);
  resetHudIdle();
  if (!sourcesOpen) return;

  const { meta, episode, stream, streamId, callbacks } = activeSession;
  panel.innerHTML = `
    <div class="studio-panel-head">
      <div style="min-width:0">
        <div style="font-size:14px;font-weight:800">Kaynak Değiştir</div>
        <div style="font-size:11px;color:var(--text-muted)">Tam kaldığın saniyeden (${fmtTime(mpv.time)}) devam eder</div>
      </div>
      <button class="icon-btn" style="width:28px;height:28px" id="src-drawer-close">✕</button>
    </div>
    <div class="studio-panel-list" id="src-drawer-body" style="padding:10px;display:flex;flex-direction:column;gap:8px">
      <div class="skeleton" style="height:62px"></div>
      <div class="skeleton" style="height:62px"></div>
      <div class="skeleton" style="height:62px"></div>
    </div>
  `;
  panel.querySelector('#src-drawer-close').onclick = () => {
    sourcesOpen = false;
    panel.classList.add('hidden');
    resetHudIdle();
  };

  try {
    const res = await api.fetchStreamsProgressive(`sw-${Date.now()}`, meta.type, streamId, false);
    const raw = res?.streams || [];
    let swQuality = 'all';

    const drawSourcesList = () => {
      const { streams: list } = filterAndRankStreams(raw, meta.id, {
        quality: swQuality,
        onlyRd: false,
        hideBroken: state.config.streamHideBroken !== false,
      });
      const body = panel.querySelector('#src-drawer-body');
      if (!body || !sourcesOpen) return;
      const filterBar = `
        <div style="display:flex;gap:5px;flex-wrap:wrap;margin-bottom:4px">
          ${[['all', 'Tümü'], ['4K', '4K'], ['2K', '2K'], ['1080p', '1080p']].map(([k, lbl]) => `
            <button type="button" class="bento-tab ${swQuality === k ? 'active' : ''}" style="padding:3px 9px;font-size:11px" data-sw-q="${k}">${lbl}</button>
          `).join('')}
        </div>
      `;
      if (!list.length) {
        body.innerHTML = `${filterBar}<div style="font-size:12px;color:var(--text-muted);padding:12px">Bu çözünürlükte alternatif sağlam kaynak bulunamadı.</div>`;
      } else {
        body.innerHTML = filterBar + list.slice(0, 35).map((s, idx) => {
          const isCur = (s.url && s.url === stream?.url) || (s.info_hash && s.info_hash === stream?.info_hash);
          const h = getStreamHealth(s);
          return `
            <div class="stream-card ${isCur ? 'pref-match' : ''}" style="padding:10px 12px" data-sw-idx="${idx}">
              <div class="stream-top" style="margin-bottom:5px">
                <div class="stream-badges">
                  ${isCur ? `<span class="sbadge pref">Aktif</span>` : ''}
                  ${h?.status === 'ok' ? `<span class="sbadge alive"><span class="alive-dot"></span>${h.latency_ms}ms</span>` : ''}
                  ${s.is_rd_cached ? `<span class="sbadge rd">RD+</span>` : ''}
                  <span class="sbadge ${s.quality === '4K' ? 'q4k' : s.quality === '2K' ? 'q2k' : 'q1080'}">${escHtml(s.quality)}</span>
                  ${s.is_dv ? `<span class="sbadge hdr">DV</span>` : s.is_hdr ? `<span class="sbadge hdr">HDR</span>` : ''}
                  ${s.size_label ? `<span class="sbadge meta">${escHtml(s.size_label)}</span>` : ''}
                </div>
                <span class="stream-addon">${escHtml(s.addon_name)}</span>
              </div>
              <div class="stream-title" style="font-size:11.8px">${escHtml(s.filename || s.title || s.name)}</div>
            </div>
          `;
        }).join('');
      }
      body.querySelectorAll('[data-sw-q]').forEach(btn => {
        btn.onclick = () => {
          swQuality = btn.dataset.swQ;
          drawSourcesList();
        };
      });
      body.querySelectorAll('[data-sw-idx]').forEach(card => {
        card.onclick = () => {
          const picked = list[Number(card.dataset.swIdx)];
          if (!picked) return;
          const resumeNow = Math.floor(mpv.time || 0);
          sourcesOpen = false;
          panel.classList.add('hidden');
          rememberSourcePreference(meta.id, picked);
          startPlayback({ meta, episode, stream: picked, streamId, callbacks, startAtSec: resumeNow });
        };
      });
    };
    drawSourcesList();
  } catch (e) {
    const body = panel.querySelector('#src-drawer-body');
    if (body) body.innerHTML = `<div style="font-size:12px;color:#fda4af;padding:12px">Kaynaklar yüklenemedi: ${escHtml(e)}</div>`;
  }
}

async function attemptAutoStreamFailover() {
  if (!activeSession?.meta) return;
  const { meta, episode, stream, streamId, callbacks } = activeSession;
  if (stream?.url) markStreamDead(stream.url, 'Yanıt Vermedi');
  showPlayerOsd('Kaynak yanıt vermedi — yedek RD+ aranıyor...');
  try {
    const res = await api.fetchStreamsProgressive(`fo-${Date.now()}`, meta.type, streamId, false);
    const { streams: pool } = filterAndRankStreams(res?.streams || [], meta.id, {
      quality: state.config.streamDefaultQuality || 'all',
      onlyRd: !!state.config.streamOnlyRdCached,
      hideBroken: true,
    });
    const next = pool.find(s => s.url && s.url !== stream?.url)
      || filterAndRankStreams(res?.streams || [], meta.id, { quality: 'all', onlyRd: false, hideBroken: true }).streams.find(s => s.url && s.url !== stream?.url);
    if (!next) {
      showPlayerOsd('Yedek kaynak bulunamadı — üstten Kaynak Değiştir deneyebilirsin');
      return;
    }
    const targetSec = pendingResumeSec > 0 ? pendingResumeSec : Math.floor(mpv.time || 0);
    rememberSourcePreference(meta.id, next);
    await startPlayback({ meta, episode, stream: next, streamId, callbacks, startAtSec: targetSec });
  } catch {}
}

function openAudioEqPopover() {
  const pop = document.getElementById('p-popover');
  if (!pop) return;
  subStudio.open = false;
  shaderMenuOpen = false;
  tracksMenuOpen = false;
  document.getElementById('studio-panel')?.classList.add('hidden');
  pop.classList.remove('hidden');

  const profiles = [
    ['standard', 'Standart (Doğal)', 'Orijinal ses akışı, filtre yok.'],
    ['cinema', '🎬 Sinema Dengeli', 'Patlamaları yumuşatır, sinema tonunu korur (dynaudnorm).'],
    ['dialogue', '🗣 Net Diyalog+', 'Konuşma frekanslarını (2–4.5 kHz) belirginleştirir.'],
    ['night', '🌙 Gece Komşu Modu', 'Derin bası kısar, fısıltı ile patlamayı eşitler.'],
    ['bass', '🔊 Bas Güçlü', '70–140 Hz alt frekanslara sıcak sinema derinliği ekler.'],
  ];

  const draw = () => {
    const cur = state.config.audioProfile || 'standard';
    pop.innerHTML = `
      <div class="studio-panel-head">
        <div>
          <div style="font-size:14px;font-weight:800">🔊 Akıllı Ses Dengeleyici</div>
          <div style="font-size:11px;color:var(--text-muted)">Donanımsal libmpv ses filtresi</div>
        </div>
        <button class="icon-btn" style="width:28px;height:28px" id="pop-close">✕</button>
      </div>
      <div class="studio-panel-list">
        ${profiles.map(([id, name, desc]) => `
          <div class="sub-item ${cur === id ? 'active' : ''}" data-eq-id="${id}">
            <div style="font-size:12.5px;font-weight:700">${name}</div>
            <div style="font-size:11px;color:var(--text-muted);margin-top:2px">${desc}</div>
          </div>
        `).join('')}
      </div>
    `;
    pop.querySelector('#pop-close').onclick = () => { pop.classList.add('hidden'); resetHudIdle(); };
    pop.querySelector('#pic-autocrop-btn')?.addEventListener('click', async () => {
      const nextState = !autocropActive;
      showPlayerOsd(nextState ? 'Siyah şeritler analiz ediliyor...' : 'Kırpma sıfırlandı');
      try {
        const res = await api.mpvToggleAutocrop(nextState, mpv.time || 0, activeResolvedUrl || null);
        autocropActive = nextState && res !== 'off';
        showPlayerOsd(autocropActive ? `Kırpma aktif: ${res}` : 'Standart çerçeve');
        renderPop();
      } catch (e) {
        autocropActive = false;
        toast(String(e));
        renderPop();
      }
    });
    pop.querySelectorAll('[data-eq-id]').forEach(el => {
      el.onclick = async () => {
        const id = el.dataset.eqId;
        state.config.audioProfile = id;
        await persistConfig();
        await api.mpvSetAudioProfile(id).catch(() => {});
        syncPlayerToolsDot();
        toast(`Ses Profili: ${el.querySelector('div').textContent}`);
        draw();
      };
    });
  };
  draw();
}

function openPictureCalibrationPopover() {
  const pop = document.getElementById('p-popover');
  if (!pop) return;
  subStudio.open = false;
  shaderMenuOpen = false;
  tracksMenuOpen = false;
  document.getElementById('studio-panel')?.classList.add('hidden');
  pop.classList.remove('hidden');

  const applyPic = (p) => {
    pictureState = { ...p };
    api.mpvSet('brightness', p.brightness).catch(() => {});
    api.mpvSet('contrast', p.contrast).catch(() => {});
    api.mpvSet('saturation', p.saturation).catch(() => {});
    api.mpvSet('gamma', p.gamma).catch(() => {});
  };

  const renderPop = () => {
    const curTm = state.config.toneMapping || 'auto';
    pop.innerHTML = `
      <div class="studio-panel-head">
        <div>
          <div style="font-size:14px;font-weight:800">Sinema Görüntü &amp; HDR</div>
          <div style="font-size:11px;color:var(--text-muted)">Anlık GPU (libmpv · %0 CPU)</div>
        </div>
        <button class="icon-btn" style="width:28px;height:28px" id="pop-close">✕</button>
      </div>
      <div class="studio-panel-list" style="gap:10px">
        <div style="font-size:10.5px;font-weight:800;letter-spacing:0.8px;color:var(--text-muted)">HDR → SDR TONE MAPPING</div>
        <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:5px">
          ${[
            ['auto', 'Otomatik'],
            ['bt2390', 'BT.2390'],
            ['spline', 'Spline'],
            ['hable', 'Hable Film'],
            ['clip', 'HDR Direkt'],
          ].map(([id, lbl]) => `
            <button class="btn btn-sm ${curTm === id ? 'btn-primary' : ''}" style="font-size:11px;padding:0 6px;height:28px" data-tm-id="${id}">${lbl}</button>
          `).join('')}
        </div>
        <div style="font-size:10.5px;font-weight:800;letter-spacing:0.8px;color:var(--text-muted);margin-top:4px">SİYAH ŞERİT KIRPMA (21:9)</div>
        <button class="btn btn-sm ${autocropActive ? 'btn-primary' : ''}" id="pic-autocrop-btn" style="width:100%;height:30px;font-size:11.5px">
          ${autocropActive ? 'Siyah Şerit Kırpma: Açık (Sıfırla)' : 'Otomatik Siyah Şerit Kırp (ffmpeg)'}
        </button>
        <div style="font-size:10.5px;font-weight:800;letter-spacing:0.8px;color:var(--text-muted);margin-top:2px">RENK PROFİLİ</div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">
          <button class="btn btn-sm" data-pic-preset="std">Standart</button>
          <button class="btn btn-sm" data-pic-preset="oled">OLED Sinema</button>
          <button class="btn btn-sm" data-pic-preset="vivid">Canlı HDR</button>
          <button class="btn btn-sm" data-pic-preset="night">Gece Yumuşak</button>
        </div>
        ${[
          ['brightness', 'Parlaklık'],
          ['contrast', 'Kontrast'],
          ['saturation', 'Doygunluk'],
          ['gamma', 'Gama'],
        ].map(([k, lbl]) => `
          <div style="display:flex;align-items:center;gap:8px;font-size:12px">
            <span style="width:72px;color:var(--text-muted)">${lbl}</span>
            <input type="range" min="-25" max="25" step="1" value="${pictureState[k]}" data-pic-slider="${k}" style="flex:1;accent-color:var(--crimson)" />
            <span style="width:28px;text-align:right;font-weight:700" id="pic-val-${k}">${pictureState[k]}</span>
          </div>
        `).join('')}
      </div>
    `;
    pop.querySelector('#pop-close').onclick = () => { pop.classList.add('hidden'); resetHudIdle(); };
    pop.querySelector('#pic-autocrop-btn')?.addEventListener('click', async () => {
      const nextState = !autocropActive;
      showPlayerOsd(nextState ? 'Siyah şeritler analiz ediliyor...' : 'Kırpma sıfırlandı');
      try {
        const res = await api.mpvToggleAutocrop(nextState, mpv.time || 0, activeResolvedUrl || null);
        autocropActive = nextState && res !== 'off';
        showPlayerOsd(autocropActive ? `Kırpma aktif: ${res}` : 'Standart çerçeve');
        renderPop();
      } catch (e) {
        autocropActive = false;
        toast(String(e));
        renderPop();
      }
    });
    pop.querySelectorAll('[data-tm-id]').forEach(b => {
      b.onclick = async () => {
        const id = b.dataset.tmId;
        state.config.toneMapping = id;
        await persistConfig();
        await api.mpvSetToneMapping(id).catch(() => {});
        showPlayerOsd(`HDR Tone Mapping: ${b.textContent}`);
        renderPop();
      };
    });
    const presets = {
      std: { brightness: 0, contrast: 0, saturation: 0, gamma: 0 },
      oled: { brightness: -2, contrast: 6, saturation: 4, gamma: -2 },
      vivid: { brightness: 2, contrast: 8, saturation: 12, gamma: 2 },
      night: { brightness: -7, contrast: -2, saturation: -4, gamma: -6 },
    };
    pop.querySelectorAll('[data-pic-preset]').forEach(b => {
      b.onclick = () => {
        applyPic(presets[b.dataset.picPreset]);
        showPlayerOsd(`Görüntü: ${b.textContent}`);
        renderPop();
      };
    });
    pop.querySelectorAll('[data-pic-slider]').forEach(sl => {
      sl.oninput = () => {
        const k = sl.dataset.picSlider;
        const v = Number(sl.value);
        pictureState[k] = v;
        api.mpvSet(k, v).catch(() => {});
        const lbl = pop.querySelector(`#pic-val-${k}`);
        if (lbl) lbl.textContent = String(v);
      };
    });
  };
  renderPop();
}

const LIVE_COLOR_PRESETS = {
  std: { label: 'Doğal', brightness: 0, contrast: 0, saturation: 0, gamma: 0 },
  vivid: { label: 'Canlı TV+', brightness: 1, contrast: 6, saturation: 10, gamma: 1 },
  sports: { label: 'Maç / Spor', brightness: 2, contrast: 8, saturation: 8, gamma: 2 },
  night: { label: 'Gece', brightness: -6, contrast: -2, saturation: -4, gamma: -5 },
};

function resolveLiveEffectiveShader(channel) {
  if (state.config.liveTvAutoCartoonAnime4k && channel?.category === 'cocuk') {
    return 'anime4k_a_fast';
  }
  return state.config.liveTvShader || 'off';
}

function syncLiveUpscaleBtnState(channel = activeSession?.channel) {
  const btn = document.getElementById('p-live-upscale-btn');
  if (!btn) return;
  const eff = resolveLiveEffectiveShader(channel);
  const anyActive = (eff && eff !== 'off')
    || !!state.config.liveTvDeband
    || !!state.config.liveTvDeinterlace
    || (state.config.liveTvColorPreset && state.config.liveTvColorPreset !== 'std');
  btn.classList.toggle('active', anyActive || shaderMenuOpen);
}

async function applyLiveVideoEnhancements(channel) {
  const effShader = resolveLiveEffectiveShader(channel);
  try {
    await api.shadersApply(effShader);
  } catch {}
  api.mpvSet('deband', state.config.liveTvDeband ? 'yes' : 'no').catch(() => {});
  api.mpvSet('deinterlace', state.config.liveTvDeinterlace ? 'yes' : 'auto').catch(() => {});
  const col = LIVE_COLOR_PRESETS[state.config.liveTvColorPreset] || LIVE_COLOR_PRESETS.std;
  api.mpvSet('brightness', col.brightness).catch(() => {});
  api.mpvSet('contrast', col.contrast).catch(() => {});
  api.mpvSet('saturation', col.saturation).catch(() => {});
  api.mpvSet('gamma', col.gamma).catch(() => {});
  syncLiveUpscaleBtnState(channel);
}

export async function toggleLiveUpscalePopover() {
  const pop = document.getElementById('p-popover');
  if (!pop || !activeSession?.isLive) return;
  if (shaderMenuOpen) {
    shaderMenuOpen = false;
    pop.classList.add('hidden');
    syncLiveUpscaleBtnState();
    resetHudIdle();
    return;
  }
  shaderMenuOpen = true;
  tracksMenuOpen = false;
  zapDrawerOpen = false;
  document.getElementById('p-live-zap-panel')?.classList.add('hidden');
  document.getElementById('p-live-zap-btn')?.classList.remove('active');
  pop.classList.remove('hidden');
  syncLiveUpscaleBtnState();

  const channel = activeSession.channel;
  const drawPop = async () => {
    const shaders = await api.shadersList().catch(() => []);
    const effShader = resolveLiveEffectiveShader(channel);
    const savedShader = state.config.liveTvShader || 'off';
    const isAutoCartoonActive = Boolean(state.config.liveTvAutoCartoonAnime4k && channel?.category === 'cocuk');
    const colKey = state.config.liveTvColorPreset || 'std';

    pop.innerHTML = `
      <div class="studio-panel-head">
        <div>
          <div style="font-size:14px;font-weight:800">Canlı TV Upscale &amp; Görüntü</div>
          <div style="font-size:11px;color:var(--text-muted)">GPU Gerçek Zamanlı · Kısayol: Ctrl+Shift+U · Stats: I</div>
        </div>
        <button class="icon-btn" style="width:28px;height:28px" id="pop-close">✕</button>
      </div>
      <div class="studio-panel-list" style="display:flex;flex-direction:column;gap:10px;padding:10px">
        <div>
          <div style="font-size:10.5px;font-weight:800;letter-spacing:0.8px;color:var(--text-muted);margin-bottom:6px">CANLI YAYIN İYİLEŞTİRMELERİ</div>
          <div style="display:flex;flex-wrap:wrap;gap:6px">
            <button type="button" class="bento-tab ${state.config.liveTvDeband ? 'active' : ''}" id="ltv-opt-deband" style="padding:5px 10px;font-size:11.5px" title="Karanlık sahnelerdeki sıkıştırma piksellenmesini temizler">Deband (Blok Temizle)</button>
            <button type="button" class="bento-tab ${state.config.liveTvDeinterlace ? 'active' : ''}" id="ltv-opt-deint" style="padding:5px 10px;font-size:11.5px" title="Spor ve haber yayınlarındaki yatay taraklanma titremesini giderir">Deinterlace</button>
            <button type="button" class="bento-tab ${state.config.liveTvAutoCartoonAnime4k ? 'active' : ''}" id="ltv-opt-cartoon" style="padding:5px 10px;font-size:11.5px" title="Çocuk &amp; Çizgi Film kanallarında otomatik Anime4K devreye girer">Çizgi Film Oto-Anime4K</button>
          </div>
        </div>

        <div>
          <div style="font-size:10.5px;font-weight:800;letter-spacing:0.8px;color:var(--text-muted);margin-bottom:6px">RENK &amp; KONTRAST PROFİLİ</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">
            ${Object.entries(LIVE_COLOR_PRESETS).map(([k, p]) => `
              <button type="button" class="btn btn-sm ${colKey === k ? 'btn-primary' : ''}" data-ltv-col="${k}" style="height:30px;font-size:11.5px">${escHtml(p.label)}</button>
            `).join('')}
          </div>
        </div>

        <div>
          <div style="font-size:10.5px;font-weight:800;letter-spacing:0.8px;color:var(--text-muted);margin-bottom:6px">
            GPU UPSCALING &amp; GLSL SHADERS${isAutoCartoonActive ? ' · <span style="color:#34d399">Çizgi Film Oto-Mod</span>' : ''}
          </div>
          <div style="display:flex;flex-direction:column;gap:5px">
            ${shaders.map(sh => {
              const isAct = effShader === sh.id;
              const isSaved = savedShader === sh.id;
              return `
                <div class="sub-item ${isAct ? 'active' : ''}" data-ltv-shader="${escHtml(sh.id)}">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
                    <span style="font-size:12.5px;font-weight:700">${escHtml(sh.name)}</span>
                    <span class="sbadge ${isAct ? 'q4k' : sh.ready ? 'rd' : 'meta'}">${isAct ? (isAutoCartoonActive && !isSaved ? 'Oto Aktif' : 'Aktif') : sh.ready ? 'Hazır' : 'İndir'}</span>
                  </div>
                  <div style="font-size:11px;color:var(--text-muted);margin-top:2px">${escHtml(sh.description)}</div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      </div>
    `;

    pop.querySelector('#pop-close').onclick = () => {
      shaderMenuOpen = false;
      pop.classList.add('hidden');
      syncLiveUpscaleBtnState();
      resetHudIdle();
    };
    pop.querySelector('#ltv-opt-deband').onclick = async () => {
      state.config.liveTvDeband = !state.config.liveTvDeband;
      await persistConfig();
      api.mpvSet('deband', state.config.liveTvDeband ? 'yes' : 'no').catch(() => {});
      syncLiveUpscaleBtnState();
      showPlayerOsd(state.config.liveTvDeband ? 'Deband: Açık' : 'Deband: Kapalı');
      drawPop();
    };
    pop.querySelector('#ltv-opt-deint').onclick = async () => {
      state.config.liveTvDeinterlace = !state.config.liveTvDeinterlace;
      await persistConfig();
      api.mpvSet('deinterlace', state.config.liveTvDeinterlace ? 'yes' : 'auto').catch(() => {});
      syncLiveUpscaleBtnState();
      showPlayerOsd(state.config.liveTvDeinterlace ? 'Deinterlace: Açık' : 'Deinterlace: Otomatik');
      drawPop();
    };
    pop.querySelector('#ltv-opt-cartoon').onclick = async () => {
      state.config.liveTvAutoCartoonAnime4k = !state.config.liveTvAutoCartoonAnime4k;
      await persistConfig();
      await applyLiveVideoEnhancements(channel);
      showPlayerOsd(state.config.liveTvAutoCartoonAnime4k ? 'Çizgi Film Oto-Anime4K: Açık' : 'Çizgi Film Oto-Anime4K: Kapalı');
      drawPop();
    };
    pop.querySelectorAll('[data-ltv-col]').forEach(btn => {
      btn.onclick = async () => {
        const k = btn.dataset.ltvCol;
        state.config.liveTvColorPreset = k;
        await persistConfig();
        const col = LIVE_COLOR_PRESETS[k] || LIVE_COLOR_PRESETS.std;
        api.mpvSet('brightness', col.brightness).catch(() => {});
        api.mpvSet('contrast', col.contrast).catch(() => {});
        api.mpvSet('saturation', col.saturation).catch(() => {});
        api.mpvSet('gamma', col.gamma).catch(() => {});
        syncLiveUpscaleBtnState();
        showPlayerOsd(`Renk Profili: ${col.label}`);
        drawPop();
      };
    });
    pop.querySelectorAll('[data-ltv-shader]').forEach(el => {
      el.onclick = async () => {
        const id = el.dataset.ltvShader;
        showPlayerOsd('GPU Shader uygulanıyor...');
        try {
          if (state.config.liveTvAutoCartoonAnime4k && channel?.category === 'cocuk' && id !== 'anime4k_a_fast') {
            state.config.liveTvAutoCartoonAnime4k = false;
          }
          await api.shadersApply(id);
          state.config.liveTvShader = id;
          await persistConfig();
          syncLiveUpscaleBtnState();
          const picked = shaders.find(s => s.id === id);
          showPlayerOsd(id === 'off' ? 'Upscale: Kapalı (Orijinal)' : `Upscale Aktif: ${picked?.name || id}`);
          drawPop();
        } catch (e) {
          toast('Shader hatası: ' + e);
        }
      };
    });
  };
  await drawPop();
}

export async function toggleShadersPopover() {
  if (activeSession?.isLive) {
    return toggleLiveUpscalePopover();
  }
  const pop = document.getElementById('p-popover');
  if (!pop) return;
  if (shaderMenuOpen) {
    shaderMenuOpen = false;
    pop.classList.add('hidden');
    return;
  }
  shaderMenuOpen = true;
  tracksMenuOpen = false;
  subStudio.open = false;
  document.getElementById('studio-panel')?.classList.add('hidden');
  pop.classList.remove('hidden');

  const shaders = await api.shadersList().catch(() => []);
  const activeId = state.config.activeShader || 'off';
  pop.innerHTML = `
    <div class="studio-panel-head">
      <div>
        <div style="font-size:14px;font-weight:800">Upscaling & GLSL Shaders</div>
        <div style="font-size:11px;color:var(--text-muted)">Kısayol: Ctrl+Shift+U</div>
      </div>
      <button class="icon-btn" style="width:28px;height:28px" id="pop-close">✕</button>
    </div>
    <div class="studio-panel-list">
      ${shaders.map(sh => `
        <div class="sub-item ${activeId === sh.id ? 'active' : ''}" data-live-shader="${escHtml(sh.id)}">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:6px">
            <span style="font-size:12.5px;font-weight:700">${escHtml(sh.name)}</span>
            <span class="sbadge ${activeId === sh.id ? 'q4k' : sh.ready ? 'rd' : 'meta'}">${activeId === sh.id ? 'Aktif' : sh.ready ? 'Hazır' : 'İndir'}</span>
          </div>
          <div style="font-size:11px;color:var(--text-muted);margin-top:2px">${escHtml(sh.description)}</div>
        </div>
      `).join('')}
    </div>
  `;
  pop.querySelector('#pop-close').onclick = () => { shaderMenuOpen = false; pop.classList.add('hidden'); resetHudIdle(); };
  pop.querySelectorAll('[data-live-shader]').forEach(el => {
    el.onclick = async () => {
      const id = el.dataset.liveShader;
      toast('Shader uygulanıyor...');
      try {
        await api.shadersApply(id);
        state.config.activeShader = id;
        await persistConfig();
        syncPlayerToolsDot();
        toast(`Shader aktif: ${id}`);
        shaderMenuOpen = false;
        toggleShadersPopover();
      } catch (e) {
        toast('Shader hatası: ' + e);
      }
    };
  });
}

function matchesPreferredAudioTrack(track, pref) {
  const lang = String(track?.lang || '').toLowerCase().trim();
  const title = String(track?.title || '').toLowerCase().trim();
  if (/(commentary|director|audio\s*desc|visually\s*impaired|descriptive)/i.test(title)) {
    return false;
  }
  if (pref === 'tur' || pref === 'tr') {
    return lang === 'tur' || lang === 'tr' || lang.startsWith('tr-') || /\b(turkish|türkçe|turkce)\b/.test(title);
  }
  if (pref === 'jpn' || pref === 'ja') {
    return lang === 'jpn' || lang === 'ja' || lang === 'jap' || /\b(japanese|japonca)\b/.test(title);
  }
  // Default: English ('eng')
  return lang === 'eng' || lang === 'en' || lang.startsWith('en-') || lang.startsWith('en_') || /\b(english|ingilizce)\b/.test(title);
}

function enforcePreferredAudioTrack(tracks, currentAid) {
  const pref = String(state.config.preferredAudioLang || 'eng').toLowerCase();
  if (pref === 'orig') return;
  const audioTracks = (tracks || []).filter(t => t.type === 'audio');
  if (audioTracks.length < 2) return;

  const active = audioTracks.find(t => String(t.id) === String(currentAid) || t.selected);
  if (active && matchesPreferredAudioTrack(active, pref)) return;

  const candidates = audioTracks
    .filter(t => matchesPreferredAudioTrack(t, pref))
    .sort((a, b) => Number(b['demux-channel-count'] || 0) - Number(a['demux-channel-count'] || 0));

  if (candidates.length) {
    const pick = candidates[0];
    api.mpvSet('aid', String(pick.id)).catch(() => {});
    mpv.aid = String(pick.id);
    const lbl = (pick.lang || pref).toUpperCase();
    showPlayerOsd(`Ses Kanalı: ${lbl}`);
  }
}

function toggleAudioPopover() {
  const pop = document.getElementById('p-popover');
  if (!pop) return;
  if (tracksMenuOpen === 'audio') {
    tracksMenuOpen = false;
    pop.classList.add('hidden');
    return;
  }
  tracksMenuOpen = 'audio';
  shaderMenuOpen = false;
  subStudio.open = false;
  document.getElementById('studio-panel')?.classList.add('hidden');
  pop.classList.remove('hidden');

  const audioTracks = (mpv.tracks || []).filter(t => t.type === 'audio');
  const rawDevices = Array.isArray(mpv.audio_device_list) ? mpv.audio_device_list : [];
  const audioDevices = rawDevices.filter(d => {
    const nm = String(d?.name || '');
    return nm === 'auto' || nm.startsWith('wasapi/');
  }).slice(0, 8);
  const prefMap = { eng: 'İngilizce (ENG)', tur: 'Türkçe (TR)', jpn: 'Japonca (JPN)', orig: 'Dosya Varsayılanı' };
  const prefLbl = prefMap[state.config.preferredAudioLang || 'eng'] || 'İngilizce (ENG)';
  pop.innerHTML = `
    <div class="studio-panel-head">
      <div>
        <div style="font-size:14px;font-weight:800">Ses &amp; Çıkış Aygıtı</div>
        <div style="font-size:11px;color:var(--text-muted)">Tercih: ${escHtml(prefLbl)}</div>
      </div>
      <button class="icon-btn" style="width:28px;height:28px" id="pop-close">✕</button>
    </div>
    <div class="studio-panel-list">
      <div style="font-size:10px;font-weight:800;letter-spacing:0.8px;color:var(--text-muted);padding:2px 4px">SES KANALLARI</div>
      ${!audioTracks.length
        ? `<div style="font-size:12px;color:var(--text-muted);padding:10px">Ses kanalı bilgisi yükleniyor...</div>`
        : audioTracks.map(t => {
          const langUpper = t.lang ? t.lang.toUpperCase() : '';
          const titleClean = t.title && t.title.toUpperCase() !== langUpper ? t.title : '';
          const heading = langUpper && titleClean ? `${langUpper} · ${titleClean}` : (titleClean || langUpper || `Ses #${t.id}`);
          return `
          <div class="sub-item ${String(mpv.aid) === String(t.id) ? 'active' : ''}" data-aid="${t.id}">
            <div style="font-size:12.5px;font-weight:700">${escHtml(heading)}</div>
            <div style="font-size:11px;color:var(--text-muted)">${escHtml((t.codec || '').toUpperCase())} ${t['demux-channel-count'] ? `· ${t['demux-channel-count']}ch` : ''}</div>
          </div>
        `;
        }).join('')}
      ${audioDevices.length ? `
        <div style="font-size:10px;font-weight:800;letter-spacing:0.8px;color:var(--text-muted);padding:8px 4px 2px">SES ÇIKIŞ AYGITI</div>
        ${audioDevices.map(d => {
          const activeDev = (mpv.audio_device || 'auto') === d.name;
          const cleanDesc = d.name === 'auto' ? 'Sistem Varsayılanı (Otomatik)' : (d.description || d.name);
          return `
            <div class="sub-item ${activeDev ? 'active' : ''}" data-adev="${escHtml(d.name)}">
              <div style="font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(cleanDesc)}</div>
            </div>
          `;
        }).join('')}
      ` : ''}
      <div style="padding-top:6px;margin-top:4px;border-top:1px solid rgba(255,255,255,0.08)">
        <button type="button" class="btn btn-sm ${state.config.hdmiPassthrough ? 'btn-primary' : ''}" id="pop-hdmi-pass" style="width:100%;height:30px;font-size:11.5px">
          HDMI Passthrough (Atmos/DTS): ${state.config.hdmiPassthrough ? 'Açık' : 'Kapalı'}
        </button>
      </div>
    </div>
  `;
  pop.querySelector('#pop-close').onclick = () => { tracksMenuOpen = false; pop.classList.add('hidden'); };
  pop.querySelectorAll('[data-aid]').forEach(el => {
    el.onclick = () => {
      api.mpvSet('aid', el.dataset.aid).catch(() => {});
      mpv.aid = el.dataset.aid;
      toast('Ses kanalı değiştirildi');
      tracksMenuOpen = false;
      pop.classList.add('hidden');
    };
  });
  pop.querySelectorAll('[data-adev]').forEach(el => {
    el.onclick = () => {
      const dev = el.dataset.adev;
      api.mpvSet('audio-device', dev).catch(() => {});
      mpv.audio_device = dev;
      showPlayerOsd(`Ses Çıkışı: ${el.textContent.trim().slice(0, 32)}`);
      tracksMenuOpen = false;
      pop.classList.add('hidden');
    };
  });
  pop.querySelector('#pop-hdmi-pass')?.addEventListener('click', async () => {
    state.config.hdmiPassthrough = !state.config.hdmiPassthrough;
    await persistConfig();
    await api.mpvSetPassthrough(state.config.hdmiPassthrough).catch(() => {});
    showPlayerOsd(state.config.hdmiPassthrough ? 'HDMI Bitstream Passthrough Açık' : 'HDMI Passthrough Kapalı');
    tracksMenuOpen = false;
    toggleAudioPopover();
  });
}

export function toggleStatsOverlay() {
  statsOpen = !statsOpen;
  document.getElementById('p-stats-overlay')?.classList.toggle('hidden', !statsOpen);
  syncPlayerToolsDot();
}

function renderChaptersBar() {
  const host = document.getElementById('p-seek-chapters');
  const chs = Array.isArray(mpv.chapters) ? mpv.chapters : [];
  if (!host || !mpv.duration || chs.length < 2) return;
  const sig = `${chs.length}:${Math.round(mpv.duration)}`;
  if (host.dataset.sig === sig) return;
  host.dataset.sig = sig;
  host.innerHTML = chs
    .filter(c => Number(c.time || 0) > 2 && Number(c.time || 0) < mpv.duration - 2)
    .map(c => {
      const pct = Math.max(0.5, Math.min(99.5, (Number(c.time) / mpv.duration) * 100));
      return `<div class="seek-chapter-tick" style="left:${pct}%" title="${escHtml(c.title || 'Sahne')}"></div>`;
    })
    .join('');
}

function renderIntroSegmentsBar() {
  const host = document.getElementById('p-seek-segments');
  if (!host || !mpv.duration || !introSegments.length) return;
  host.innerHTML = introSegments
    .map(seg => {
      const l = Math.max(0, Math.min(100, (seg.start / mpv.duration) * 100));
      const w = Math.max(0.5, Math.min(100 - l, ((seg.end - seg.start) / mpv.duration) * 100));
      return `<div class="seek-segment" style="left:${l}%;width:${w}%" title="${escHtml(seg.label)}"></div>`;
    })
    .join('');
}

function tickPlayerUi() {
  const fill = document.getElementById('p-seek-fill');
  const tLabel = document.getElementById('p-time-label');
  const endChip = document.getElementById('p-endtime-chip');
  const skipBtn = document.getElementById('p-skip-btn');

  if (fill && mpv.duration > 0) {
    fill.style.width = `${Math.min(100, (mpv.time / mpv.duration) * 100)}%`;
  }
  if (tLabel) {
    tLabel.textContent = `${fmtTime(mpv.time)} / ${fmtTime(mpv.duration)}`;
  }
  const volEl = document.getElementById('p-vol-slider');
  if (volEl && document.activeElement !== volEl && Number.isFinite(mpv.volume)) {
    volEl.value = String(Math.round(mpv.volume));
  }
  updateVolumeIcon(mpv.volume);
  if (endChip && state.config.liveEndTime && mpv.duration > mpv.time) {
    const et = calcEndTime((mpv.duration - mpv.time) / (mpv.speed || 1));
    endChip.textContent = et ? `· Bitiş ${et}` : '';
  }

  // Stats for Nerds + Live Network/Cache Telemetry
  if (statsOpen) {
    const so = document.getElementById('p-stats-overlay');
    if (so) {
      const bufPct = Math.min(100, Math.round(((mpv.cache_duration || 0) / 30) * 100));
      const estMbps = mpv.height >= 2000 ? '18–45 Mbps (4K)' : mpv.height >= 1350 ? '10–22 Mbps (2K QHD)' : mpv.height >= 1000 ? '6–14 Mbps (1080p)' : '2–5 Mbps';
      so.innerHTML = `
        <div style="font-weight:800;color:var(--crimson);margin-bottom:6px">CRIMSON STATS & AĞ MONİTÖRÜ (libmpv)</div>
        <div><b>Çözünürlük:</b> ${mpv.width}×${mpv.height} @ ${mpv.fps ? mpv.fps.toFixed(2) : '--'} fps</div>
        <div><b>Video:</b> ${escHtml(mpv.video_codec || '--')} · <b>HWDec:</b> ${escHtml(mpv.hwdec || '--')} · <b>Renk:</b> ${escHtml(mpv.primaries || 'SDR')}</div>
        <div><b>Ses:</b> ${escHtml(mpv.audio_codec || '--')} · <b>Akış:</b> ${activeSession?.stream?.is_rd_cached ? '<span style="color:#34d399">Real-Debrid RD+</span>' : 'Direct/P2P'} · ${estMbps}</div>
        <div style="margin:6px 0">
          <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:3px"><span><b>Tampon Önbellek:</b> ${mpv.cache_duration ? mpv.cache_duration.toFixed(1) + 's' : '--'}</span><span><b>Dropped:</b> ${mpv.dropped_frames}</span></div>
          <div style="height:5px;border-radius:99px;background:rgba(255,255,255,0.12);overflow:hidden"><div style="height:100%;width:${bufPct}%;background:linear-gradient(90deg,var(--crimson),#34d399)"></div></div>
        </div>
        <div><b>Aktif GLSL Shader:</b> <span style="color:#34d399;font-weight:700">${escHtml(state.config.activeShader || 'off')}</span></div>
      `;
    }
  }

  // Mobile QR Remote live state update (every 1.2s)
  if (activeSession?.meta && Date.now() - lastRemoteSyncAt > 1200) {
    lastRemoteSyncAt = Date.now();
    const { meta, episode, stream } = activeSession;
    api.remoteUpdateState({
      active: true,
      title: meta.name || 'ZapCine',
      subtitle: episode ? `S${episode.season} E${episode.episode ?? episode.number} · ${stream.quality || ''}` : (stream.quality || 'HD'),
      paused: !!mpv.paused,
      time: mpv.time || 0,
      duration: mpv.duration || 0,
      volume: mpv.volume ?? 100,
      sub_offset: subStudio.offset || 0,
    });
  }

  // Optional Smart Next-Episode Background Pre-Downloader (STRICTLY OFF unless user turns ON in Settings!)
  if (state.config.autoPreloadNext && mpv.duration > 180 && (mpv.time / mpv.duration) > 0.25) {
    const nextEpPre = getNextEpisode();
    if (nextEpPre && activeSession?.meta) {
      const nKey = `${activeSession.meta.id}:${nextEpPre.season}:${nextEpPre.episode ?? nextEpPre.number}`;
      if (preloadedNextKey !== nKey) {
        preloadedNextKey = nKey;
        const already = (state.offlineDownloads || []).some(d => d.media_id === nKey && (d.status === 'completed' || d.status === 'downloading'));
        if (!already) {
          api.quickPlayStream(activeSession.meta.type, nKey).then(best => {
            if (best?.url && best.is_rd_cached) {
              api.downloadStart(
                nKey,
                activeSession.meta.type,
                `${activeSession.meta.name} S${nextEpPre.season} E${nextEpPre.episode ?? nextEpPre.number}`,
                activeSession.meta.poster || '',
                best.quality || 'HD',
                best.url,
              ).then(item => {
                state.offlineDownloads.unshift(item);
                toast(`⚡ Sonraki bölüm arka planda hazırlanıyor (S${nextEpPre.season} E${nextEpPre.episode ?? nextEpPre.number})`, 2600);
              }).catch(() => {});
            }
          }).catch(() => {});
        }
      }
    }
  }

  // TheIntroDB Skip Button + A3: Optional 1.5s Auto-Skip Binge Mode!
  if (skipBtn) {
    const hit = introSegments.find(s => mpv.time >= s.start && mpv.time < s.end - 1);
    if (hit) {
      const segKey = `${hit.label}:${hit.start}`;
      if (state.config.autoSkipIntro && autoSkipCancelFor !== segKey) {
        if (!autoSkipDeadline) autoSkipDeadline = Date.now() + 1500;
        const leftMs = autoSkipDeadline - Date.now();
        if (leftMs <= 0) {
          autoSkipDeadline = 0;
          api.mpvSeek(hit.end, true).catch(() => {});
          toast(`⏭ ${hit.label} (Otomatik)`, 1500);
        } else {
          skipBtn.textContent = `⏭ ${(leftMs / 1000).toFixed(1)}s · ${hit.label} (İptal için tıkla)`;
          skipBtn.classList.remove('hidden');
          skipBtn.onclick = () => {
            autoSkipCancelFor = segKey;
            autoSkipDeadline = 0;
            skipBtn.textContent = `⏭ ${hit.label}`;
          };
        }
      } else {
        autoSkipDeadline = 0;
        skipBtn.textContent = `⏭ ${hit.label}`;
        skipBtn.classList.remove('hidden');
        skipBtn.onclick = () => api.mpvSeek(hit.end, true).catch(() => {});
      }
    } else {
      autoSkipDeadline = 0;
      skipBtn.classList.add('hidden');
    }
  }

  // C1: Discord Rich Presence live update (fires immediately when duration arrives or pause changes, then every 30s!)
  const hasDurNow = mpv.duration > 30;
  const discordNeedsPush = (lastDiscordUpdateAt === 0)
    || (hasDurNow && !lastDiscordHasDur)
    || (lastDiscordPaused !== !!mpv.paused)
    || (Date.now() - lastDiscordUpdateAt > 30000);
  if (state.config.discordRpc !== false && activeSession?.meta && discordNeedsPush) {
    lastDiscordUpdateAt = Date.now();
    lastDiscordPaused = !!mpv.paused;
    lastDiscordHasDur = hasDurNow;
    const { meta, episode, stream } = activeSession;
    const qTags = [
      stream.quality || 'HD',
      stream.is_dv ? 'DV' : stream.is_hdr ? 'HDR' : null,
      stream.is_rd_cached ? 'RD+' : null,
    ].filter(Boolean).join(' ');
    const epPart = episode
      ? `S${episode.season} E${episode.episode ?? episode.number}${episode.name ? ` · ${episode.name}` : ''}`
      : null;
    const wpPrefix = state.watchParty?.active ? 'Watch Party · ' : '';
    const sub = epPart
      ? `${wpPrefix}${epPart} · ${qTags}`
      : `${wpPrefix}${qTags} · ZapCine`;
    const elapsed = mpv.time > 0 ? Math.floor(mpv.time) : 0;
    const rem = mpv.duration > mpv.time ? Math.floor((mpv.duration - mpv.time) / (mpv.speed || 1)) : null;
    const posterUrl = meta.poster || (String(meta.id || '').startsWith('tt') ? `https://images.metahub.space/poster/medium/${meta.id}/img` : null);
    const hoverLbl = `${meta.name}${meta.imdbRating ? ` · ★ IMDb ${meta.imdbRating}` : ''}`;
    api.discordSetWatching(meta.name, sub, posterUrl, elapsed, rem, !!mpv.paused, meta.id, hoverLbl);
  }

  // Sleep on Episode End
  if (sleepOnEpisodeEnd && mpv.duration > 60 && mpv.duration - mpv.time < 4) {
    sleepOnEpisodeEnd = false;
    triggerSleepFadeOut();
  }

  // Up Next Card (25s before end — Next Episode OR Next Queued Movie!)
  const nextEp = getNextEpisode();
  const nextQueued = !nextEp ? (state.watchQueue || []).find(x => x.id !== activeSession?.meta?.id) : null;
  if (state.config.upNext && (nextEp || nextQueued) && !upNextShown && !upNextCancelled && mpv.duration > 120 && mpv.duration - mpv.time <= 25) {
    upNextShown = true;
    let countdown = 10;
    const card = document.getElementById('p-upnext-card');
    if (card) {
      const renderUp = () => {
        card.innerHTML = `
          <div style="font-size:11px;font-weight:800;color:var(--crimson);margin-bottom:4px">${nextEp ? 'SONRAKİ BÖLÜM' : '🍿 İZLEME SIRASI'} (${countdown}s)</div>
          <div style="font-size:14px;font-weight:700;margin-bottom:10px">${nextEp ? `S${nextEp.season} E${nextEp.episode ?? nextEp.number} · ${escHtml(nextEp.name || '')}` : escHtml(nextQueued.name)}</div>
          <div style="display:flex;gap:8px">
            <button class="btn btn-primary btn-sm" style="flex:1" id="un-play">▶ Hemen Oynat</button>
            <button class="btn btn-sm" id="un-cancel">İptal</button>
          </div>
        `;
        card.querySelector('#un-play').onclick = () => { clearInterval(upNextTimer); card.classList.add('hidden'); nextEp ? playNextEpisodeNow() : playNextQueuedItemNow(); };
        card.querySelector('#un-cancel').onclick = () => { clearInterval(upNextTimer); upNextCancelled = true; card.classList.add('hidden'); };
      };
      card.classList.remove('hidden');
      renderUp();
      upNextTimer = setInterval(() => {
        countdown--;
        if (countdown <= 0) {
          clearInterval(upNextTimer);
          card.classList.add('hidden');
          nextEp ? playNextEpisodeNow() : playNextQueuedItemNow();
        } else {
          renderUp();
        }
      }, 1000);
    }
  }

  renderSubtitleStageTick(mpv.time, mpv.paused);
}

export async function startLivePlayback({ channel, allChannels = [], callbacks }) {
  if (!channel) return;
  clearInterval(pollTimer);
  clearInterval(upNextTimer);
  resetSubStudio();
  activeSession = { isLive: true, channel, allChannels, callbacks, meta: { name: channel.name } };
  xrayOpen = false;
  episodesOpen = false;
  sourcesOpen = false;
  zapDrawerOpen = false;
  wpChatOpen = false;
  playerToolsOpen = false;
  hudHovered = false;
  shaderMenuOpen = false;
  tracksMenuOpen = false;
  pendingResumeSec = 0;
  failoverAttempted = true; // live resolver already does multi-source fallback!
  mpv.time = 0;
  mpv.duration = 0;
  mpv.tracks = [];

  const pv = document.getElementById('view-player');
  if (!pv) return;
  if (!state.config.externalMpv) {
    document.documentElement.classList.add('cc-player-active');
    document.body.classList.add('cc-player-active');
    pv.classList.remove('external-mode');
  } else {
    document.documentElement.classList.remove('cc-player-active');
    document.body.classList.remove('cc-player-active');
    pv.classList.add('external-mode');
  }
  pv.classList.remove('hidden');
  pv.setAttribute('tabindex', '-1');

  const zapBy = (delta) => {
    const ordered = sortLiveChannels(allChannels);
    if (!ordered.length) return;
    const idx = ordered.findIndex(c => c.id === channel.id);
    const nextIdx = ((idx < 0 ? 0 : idx) + delta + ordered.length) % ordered.length;
    startLivePlayback({ channel: ordered[nextIdx], allChannels, callbacks });
  };

  pv.innerHTML = `
    <div class="player-hud-top">
      <div class="player-top-left">
        <button class="icon-btn" id="p-back" title="Canlı TV'ye Dön (Esc)">←</button>
        <img id="p-live-thumb" class="player-live-thumb hidden" alt="" />
        <div style="min-width:0">
          <div class="player-title-text" style="display:flex;align-items:center;gap:9px">
            <span>${escHtml(channel.name)}</span>
            <span class="livetv-live-pill"><span class="livetv-live-dot"></span>CANLI</span>
          </div>
          <div id="p-live-sub" style="font-size:11.5px;color:#d1d5db;margin-top:2px">Yayın akışı çözülüyor...</div>
        </div>
      </div>
      <div class="player-top-tools">
        <button class="p-tool-btn" id="p-live-zap-btn" title="Kanallar Arası Hızlı Geçiş">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="7" width="20" height="14" rx="2"/><polyline points="17 2 12 7 7 2"/></svg>
          <span>Kanallar</span>
        </button>
        <button class="p-tool-btn" id="p-live-upscale-btn" title="Canlı TV GPU Upscaling &amp; Görüntü (Ctrl+Shift+U)">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
          <span>Upscale</span>
        </button>
        <button class="p-tool-btn" id="p-live-pip-btn" title="Mini Oynatıcı (Alt+P)">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="4" width="20" height="16" rx="2"/><rect x="12" y="11" width="8" height="6" rx="1" fill="currentColor" opacity="0.35"/></svg>
          <span>PiP</span>
        </button>
        <button class="p-tool-btn" id="p-live-audio-btn" title="Ses Çıkış Aygıtı &amp; Kanallar">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 18v-6a9 9 0 0 1 18 0v6"/><path d="M21 19a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3zM3 19a2 2 0 0 0 2 2h1a2 2 0 0 0 2-2v-3a2 2 0 0 0-2-2H3z"/></svg>
          <span>Ses</span>
        </button>
        <button class="p-tool-btn" id="p-live-shot-btn" title="Kare Yakala (F12)">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/></svg>
        </button>
      </div>
    </div>

    <div class="player-center-click" id="p-center-click"></div>
    <div id="p-live-zap-panel" class="xray-panel hidden"></div>
    <div id="p-popover" class="studio-panel hidden" style="width:348px;bottom:auto;max-height:74vh"></div>
    <div id="p-stats-overlay" class="stats-overlay hidden"></div>
    <div id="p-osd-pill" class="player-osd-pill hidden"></div>

    <div class="player-hud-bottom">
      <div class="player-controls-row" style="padding-top:4px">
        <div class="player-controls-left">
          <button class="icon-btn" id="p-play-btn" title="Duraklat / Devam Et (Boşluk)">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/></svg>
          </button>
          <button class="icon-btn" id="p-live-prev" title="Önceki Kanal">‹</button>
          <button class="icon-btn" id="p-live-next" title="Sonraki Kanal">›</button>
          <button class="icon-btn" id="p-mute-btn" title="Sessize Al (M)">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/></svg>
          </button>
          <input type="range" id="p-vol-slider" class="p-vol-slider" min="0" max="150" value="${Math.round(mpv.volume ?? 100)}" />
          <span class="livetv-live-pill" style="margin-left:6px"><span class="livetv-live-dot"></span>CANLI YAYIN</span>
        </div>
        <div class="player-controls-right">
          <button class="icon-btn" id="p-live-refresh" title="Yayını Yenile / Yeniden Bağlan">↻</button>
          <button class="icon-btn" id="p-fs-btn" title="Tam Ekran (F)">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
          </button>
        </div>
      </div>
    </div>
  `;

  bindHudHoverLock(pv.querySelector('.player-hud-top'));
  bindHudHoverLock(pv.querySelector('.player-hud-bottom'));
  bindHudHoverLock(pv.querySelector('#p-popover'));
  bindHudHoverLock(pv.querySelector('#p-live-zap-panel'));
  pv.onmousemove = resetHudIdle;
  pv.querySelector('#p-back').onclick = stopPlayerAndExit;
  pv.querySelector('#p-live-prev').onclick = () => zapBy(-1);
  pv.querySelector('#p-live-next').onclick = () => zapBy(1);
  pv.querySelector('#p-live-refresh').onclick = () => startLivePlayback({ channel, allChannels, callbacks });
  pv.querySelector('#p-live-upscale-btn').onclick = (e) => { e.currentTarget.blur(); toggleLiveUpscalePopover(); };
  pv.querySelector('#p-live-pip-btn').onclick = (e) => { e.currentTarget.blur(); togglePipMode(); };
  pv.querySelector('#p-live-audio-btn').onclick = (e) => { e.currentTarget.blur(); toggleAudioPopover(); };
  pv.querySelector('#p-live-shot-btn').onclick = (e) => { e.currentTarget.blur(); take4kScreenshot(); };
  pv.querySelector('#p-fs-btn').onclick = (e) => {
    e.stopPropagation();
    e.currentTarget.blur();
    api.toggleFullscreen().then(fs => showPlayerOsd(fs ? 'Tam Ekran' : 'Pencere Modu'));
  };
  api._syncFullscreenIcons(api.isFullscreenSync());
  pv.querySelector('#p-play-btn').onclick = (e) => {
    e.currentTarget.blur();
    mpv.paused = !mpv.paused;
    api.mpvSet('pause', mpv.paused ? 'yes' : 'no').catch(() => {});
    updatePlayButtonIcon();
  };
  let liveClickTimer = null;
  pv.querySelector('#p-center-click').onclick = () => {
    const pop = document.getElementById('p-popover');
    const popOpen = Boolean(pop && !pop.classList.contains('hidden'));
    if (zapDrawerOpen || popOpen || shaderMenuOpen || tracksMenuOpen) {
      zapDrawerOpen = false;
      shaderMenuOpen = false;
      tracksMenuOpen = false;
      pv.querySelector('#p-live-zap-panel')?.classList.add('hidden');
      pv.querySelector('#p-live-zap-btn')?.classList.remove('active');
      pop?.classList.add('hidden');
      syncLiveUpscaleBtnState(channel);
      resetHudIdle();
      return;
    }
    clearTimeout(liveClickTimer);
    liveClickTimer = setTimeout(() => {
      mpv.paused = !mpv.paused;
      api.mpvSet('pause', mpv.paused ? 'yes' : 'no').catch(() => {});
      updatePlayButtonIcon();
    }, 185);
  };
  pv.querySelector('#p-center-click').ondblclick = () => {
    clearTimeout(liveClickTimer);
    api.toggleFullscreen().then(fs => showPlayerOsd(fs ? 'Tam Ekran' : 'Pencere Modu'));
  };
  pv.querySelector('#p-center-click').addEventListener('wheel', (e) => {
    e.preventDefault();
    adjustVolume(e.deltaY < 0 ? 5 : -5);
  }, { passive: false });
  pv.querySelector('#p-mute-btn').onclick = (e) => { e.currentTarget.blur(); toggleMute(); };
  const volSl = pv.querySelector('#p-vol-slider');
  volSl.oninput = (e) => {
    const v = Number(e.target.value);
    mpv.volume = v;
    if (v > 0) preMuteVol = v;
    api.mpvSet('volume', v).catch(() => {});
    updateVolumeIcon(v);
    showPlayerOsd(v === 0 ? '🔇 Sessiz' : `🔊 Ses %${v}`);
  };
  volSl.onchange = (e) => e.currentTarget.blur();
  volSl.addEventListener('mouseup', (e) => e.currentTarget.blur());
  updateVolumeIcon(mpv.volume);

  const toggleZap = () => {
    const panel = pv.querySelector('#p-live-zap-panel');
    if (!panel) return;
    zapDrawerOpen = !zapDrawerOpen;
    panel.classList.toggle('hidden', !zapDrawerOpen);
    pv.querySelector('#p-live-zap-btn')?.classList.toggle('active', zapDrawerOpen);
    resetHudIdle();
    if (!zapDrawerOpen) return;

    let zapQ = '';
    let zapOnlyFav = false;
    const drawZap = () => {
      const favSet = new Set(state.liveTvFavs || []);
      const ordered = sortLiveChannels(allChannels);
      const favTotal = ordered.filter(c => favSet.has(c.id)).length;
      const list = ordered.filter(c => {
        if (zapOnlyFav && !favSet.has(c.id)) return false;
        if (!zapQ) return true;
        const epgT = state.liveTvEpg?.[c.id]?.current?.title || '';
        return `${c.name} ${c.short_code} ${epgT}`.toLowerCase().includes(zapQ);
      });
      const canReorder = !zapQ;
      panel.innerHTML = `
        <div class="studio-panel-head">
          <div style="font-size:14px;font-weight:800">Canlı Kanallar (${ordered.length})</div>
          <button class="icon-btn" style="width:28px;height:28px" id="zap-close">✕</button>
        </div>
        <div style="padding:8px 10px;border-bottom:1px solid var(--border);display:flex;flex-direction:column;gap:7px">
          <input class="text-input" id="zap-search" style="height:32px;font-size:12px" value="${escHtml(zapQ)}" placeholder="Kanal veya program ara..." />
          <div style="display:flex;gap:6px;align-items:center">
            <button type="button" class="bento-tab ${!zapOnlyFav ? 'active' : ''}" style="padding:3px 10px;font-size:11px" id="zap-tab-all">Tümü (${ordered.length})</button>
            <button type="button" class="bento-tab ${zapOnlyFav ? 'active' : ''}" style="padding:3px 10px;font-size:11px" id="zap-tab-fav">Favoriler (${favTotal})</button>
          </div>
        </div>
        <div class="studio-panel-list" style="padding:8px 10px;display:flex;flex-direction:column;gap:5px">
          ${!list.length ? `<div style="font-size:12px;color:var(--text-muted);padding:14px 6px">Eşleşen kanal bulunamadı.</div>` : list.map((c, idx) => {
            const isFav = favSet.has(c.id);
            const ce = state.liveTvEpg?.[c.id]?.current;
            const subTxt = ce ? `${ce.title} · ${ce.start_hm}–${ce.end_hm}` : `${c.quality} · Canlı`;
            const showDivider = !zapOnlyFav && !zapQ && idx > 0 && !isFav && favSet.has(list[idx - 1].id);
            return `
            ${showDivider ? `<div class="zap-divider">Diğer Kanallar</div>` : ''}
            <div class="zap-row ${c.id === channel.id ? 'active' : ''} ${isFav ? 'is-fav' : ''}" data-zap-id="${escHtml(c.id)}">
              <div class="zap-badge" style="background:${escHtml(c.accent)}">${escHtml(c.short_code)}</div>
              <div style="min-width:0;flex:1">
                <div style="font-size:12.5px;font-weight:700;display:flex;align-items:center;gap:5px;min-width:0">
                  <span style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(c.name)}</span>
                  ${c.quality === '2K' ? `<span class="sbadge q2k" style="font-size:9px;padding:1px 4px">2K</span>` : ''}
                </div>
                <div style="font-size:10.5px;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(subTxt)}</div>
              </div>
              <div class="zap-row-actions">
                ${canReorder ? `
                  <button type="button" class="zap-act-btn" data-zap-move="-1" data-zap-cid="${escHtml(c.id)}" title="Yukarı Taşı">↑</button>
                  <button type="button" class="zap-act-btn" data-zap-move="1" data-zap-cid="${escHtml(c.id)}" title="Aşağı Taşı">↓</button>
                ` : ''}
                <button type="button" class="zap-star-btn ${isFav ? 'on' : ''}" data-zap-fav="${escHtml(c.id)}" title="${isFav ? 'Favoriden Çıkar' : 'Favorilere Ekle (Üste Sabitle)'}">
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="${isFav ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
                </button>
              </div>
              ${c.id === channel.id ? `<span class="livetv-live-dot"></span>` : ''}
            </div>
          `;
          }).join('')}
        </div>
      `;
      panel.querySelector('#zap-close').onclick = () => {
        zapDrawerOpen = false;
        panel.classList.add('hidden');
        pv.querySelector('#p-live-zap-btn')?.classList.remove('active');
        resetHudIdle();
      };
      panel.querySelector('#zap-tab-all').onclick = () => { zapOnlyFav = false; drawZap(); };
      panel.querySelector('#zap-tab-fav').onclick = () => { zapOnlyFav = true; drawZap(); };
      const sinp = panel.querySelector('#zap-search');
      sinp.oninput = (e) => {
        zapQ = e.target.value.trim().toLowerCase();
        drawZap();
        const ni = panel.querySelector('#zap-search');
        if (ni) { ni.focus(); ni.setSelectionRange(ni.value.length, ni.value.length); }
      };
      panel.querySelectorAll('[data-zap-fav]').forEach(btn => {
        btn.onclick = async (e) => {
          e.stopPropagation();
          await toggleLiveTvFav(btn.dataset.zapFav);
          drawZap();
        };
      });
      panel.querySelectorAll('[data-zap-move]').forEach(btn => {
        btn.onclick = async (e) => {
          e.stopPropagation();
          await moveLiveTvChannel(allChannels, btn.dataset.zapCid, Number(btn.dataset.zapMove));
          drawZap();
        };
      });
      panel.querySelectorAll('[data-zap-id]').forEach(row => {
        row.onclick = () => {
          const picked = allChannels.find(x => x.id === row.dataset.zapId);
          if (picked && picked.id !== channel.id) {
            startLivePlayback({ channel: picked, allChannels, callbacks });
          }
        };
      });
    };
    drawZap();
    // Fill live EPG program titles in Zap drawer if not loaded yet
    const missingEpg = allChannels.filter(c => !state.liveTvEpg?.[c.id]).map(c => [c.id, c.name]);
    if (missingEpg.length) {
      api.livetvFetchEpgBatch(missingEpg).then(map => {
        if (map && typeof map === 'object') {
          if (!state.liveTvEpg) state.liveTvEpg = {};
          Object.assign(state.liveTvEpg, map);
          if (zapDrawerOpen && activeSession?.isLive) drawZap();
        }
      }).catch(() => {});
    }
  };
  pv.querySelector('#p-live-zap-btn').onclick = toggleZap;

  try { pv.focus({ preventScroll: true }); } catch {}
  resetHudIdle();
  showPlayerOsd(`${channel.name} bağlanıyor...`);

  let liveEpg = state.liveTvEpg?.[channel.id] || null;
  let liveStreamMeta = `${channel.quality} · Canlı Akış`;
  let lastLiveDiscordSig = '';
  let lastEpgRefreshAt = 0;

  const renderLiveTopbarSub = () => {
    const subEl = pv.querySelector('#p-live-sub');
    const thumbEl = pv.querySelector('#p-live-thumb');
    const cur = liveEpg?.current;
    const nxt = liveEpg?.next;
    if (thumbEl) {
      const art = liveEpg?.program_image || null;
      if (art) {
        if (thumbEl.getAttribute('src') !== art) thumbEl.src = art;
        thumbEl.classList.remove('hidden');
        thumbEl.onerror = () => thumbEl.classList.add('hidden');
      } else {
        thumbEl.classList.add('hidden');
      }
    }
    if (!subEl) return;
    if (cur?.title) {
      const nextPart = nxt?.title && nxt.title !== cur.title ? ` · Sonraki: ${nxt.title} (${nxt.start_hm})` : '';
      subEl.textContent = `${cur.title} · ${cur.start_hm}–${cur.end_hm}${nextPart} · ${liveStreamMeta}`;
    } else {
      subEl.textContent = liveStreamMeta;
    }
  };

  const syncLiveDiscord = (force = false) => {
    if (state.config.discordRpc === false || !activeSession?.isLive || activeSession.channel?.id !== channel.id) return;
    const cur = liveEpg?.current;
    const nxt = liveEpg?.next;
    const artUrl = liveEpg?.program_image || liveEpg?.channel_logo || null;
    const paused = !!mpv.paused;
    const sig = `${channel.id}|${cur?.title || ''}|${cur?.start_unix || 0}|${nxt?.title || ''}|${artUrl || ''}|${paused ? 1 : 0}`;
    if (!force && sig === lastLiveDiscordSig) return;
    lastLiveDiscordSig = sig;

    const nowSec = Math.floor(Date.now() / 1000);
    if (cur?.title) {
      const details = `${channel.name} · ${cur.title}`;
      const nextBit = nxt?.title && nxt.title !== cur.title
        ? `Sonraki: ${nxt.title}`
        : (cur.genre || 'ZapCine');
      const subtitle = `Canlı Yayın · ${cur.start_hm}–${cur.end_hm} · ${nextBit}`;
      const elapsed = cur.start_unix > 0 && nowSec >= cur.start_unix ? (nowSec - cur.start_unix) : 0;
      const remaining = cur.end_unix > nowSec ? (cur.end_unix - nowSec) : null;
      const hoverLbl = `${channel.name} (${channel.quality}) · ${cur.title}`;
      api.discordSetWatching(details, subtitle, artUrl, elapsed, remaining, paused, null, hoverLbl);
    } else {
      api.discordSetWatching(
        `${channel.name} · Canlı Yayın`,
        'Canlı TV · ZapCine',
        artUrl,
        0,
        null,
        paused,
        null,
        `${channel.name} (${channel.quality}) · Canlı TV`,
      );
    }
  };

  const refreshLiveEpg = async (forceSync = false) => {
    lastEpgRefreshAt = Date.now();
    const fetched = await api.livetvFetchEpgChannel(channel.id, channel.name);
    if (!activeSession?.isLive || activeSession.channel?.id !== channel.id) return;
    if (fetched) {
      liveEpg = fetched;
      if (!state.liveTvEpg) state.liveTvEpg = {};
      state.liveTvEpg[channel.id] = fetched;
    }
    renderLiveTopbarSub();
    syncLiveDiscord(forceSync);
  };

  // Resolve HLS stream AND fetch real-time Turkish TV EPG concurrently!
  delete pv.dataset.liveResSet;
  const epgPromise = refreshLiveEpg(false);
  try {
    const resolved = await api.livetvResolveChannel(channel.id, channel.sources || []);
    if (!activeSession?.isLive || activeSession.channel?.id !== channel.id) return;
    activeResolvedUrl = resolved.url;
    await api.mpvPlayLive(resolved.url, resolved.referer || null, !!state.config.externalMpv);
    await applyLiveVideoEnhancements(channel);
    liveStreamMeta = `${channel.quality} · ${resolved.latency_ms}ms · Canlı Akış`;
    renderLiveTopbarSub();
    const curNow = liveEpg?.current;
    const effSh = resolveLiveEffectiveShader(channel);
    const shTag = effSh && effSh !== 'off' ? ` · Upscale` : '';
    showPlayerOsd(curNow?.title ? `${channel.name} · ${curNow.title}${shTag}` : `${channel.name} · Canlı${shTag}`);
    syncLiveDiscord(true);
    epgPromise.catch(() => {});
  } catch (e) {
    const subEl = pv.querySelector('#p-live-sub');
    if (subEl) subEl.textContent = `Bağlantı hatası: ${e}`;
    toast(`${channel.name} açılamadı: ${e}`, 4200);
    return;
  }

  pollTimer = setInterval(async () => {
    if (!activeSession?.isLive) return;
    try {
      const st = await api.mpvState();
      const prevVol = mpv.volume;
      const prevPaused = !!mpv.paused;
      mpv = st;
      if (Date.now() < volLockUntil) mpv.volume = prevVol;
      const liveVolEl = document.getElementById('p-vol-slider');
      if (liveVolEl && document.activeElement !== liveVolEl && Number.isFinite(mpv.volume)) {
        liveVolEl.value = String(Math.round(mpv.volume));
      }
      updateVolumeIcon(mpv.volume);
      updatePlayButtonIcon();
      if (prevPaused !== !!mpv.paused) {
        syncLiveDiscord(false);
      }
      if (mpv.width > 0 && mpv.height > 0 && !pv.dataset.liveResSet) {
        pv.dataset.liveResSet = '1';
        liveStreamMeta = `${mpv.width}×${mpv.height}${mpv.fps > 1 ? ` · ${Math.round(mpv.fps)} fps` : ''}`;
        renderLiveTopbarSub();
      }
      // Live TV Stats for Nerds (I key) — shows real resolution, codec, HWDec & active GPU upscale shader!
      if (statsOpen) {
        const so = document.getElementById('p-stats-overlay');
        if (so) {
          const effSh = resolveLiveEffectiveShader(channel);
          const bufPct = Math.min(100, Math.round(((mpv.cache_duration || 0) / 10) * 100));
          so.innerHTML = `
            <div style="font-weight:800;color:var(--crimson);margin-bottom:6px">CRIMSON CANLI TV STATS (libmpv GPU)</div>
            <div><b>Kanal:</b> ${escHtml(channel.name)} · <b>Çözünürlük:</b> ${mpv.width}×${mpv.height} @ ${mpv.fps ? mpv.fps.toFixed(2) : '--'} fps</div>
            <div><b>Video:</b> ${escHtml(mpv.video_codec || '--')} · <b>HWDec:</b> ${escHtml(mpv.hwdec || '--')} · <b>Ses:</b> ${escHtml(mpv.audio_codec || '--')}</div>
            <div style="margin:6px 0">
              <div style="display:flex;justify-content:space-between;font-size:11px;margin-bottom:3px"><span><b>Canlı Tampon:</b> ${mpv.cache_duration ? mpv.cache_duration.toFixed(1) + 's' : '--'}</span><span><b>Dropped:</b> ${mpv.dropped_frames}</span></div>
              <div style="height:5px;border-radius:99px;background:rgba(255,255,255,0.12);overflow:hidden"><div style="height:100%;width:${bufPct}%;background:linear-gradient(90deg,var(--crimson),#34d399)"></div></div>
            </div>
            <div><b>GPU Upscale Shader:</b> <span style="color:#34d399;font-weight:700">${escHtml(effSh)}</span></div>
            <div><b>Deband:</b> ${state.config.liveTvDeband ? '<span style="color:#34d399">Açık</span>' : 'Kapalı'} · <b>Deinterlace:</b> ${state.config.liveTvDeinterlace ? '<span style="color:#34d399">Açık</span>' : 'Oto'}</div>
          `;
        }
      }
      // Auto-advance program title in HUD & Discord whenever current show ends or every 60s
      const nowSec = Math.floor(Date.now() / 1000);
      const curEnd = liveEpg?.current?.end_unix || 0;
      if ((curEnd > 0 && nowSec >= curEnd) || Date.now() - lastEpgRefreshAt > 60_000) {
        refreshLiveEpg(false);
      }
    } catch {}
  }, 450);
}

export async function startPlayback({ meta, episode, stream, streamId, callbacks, startAtSec = 0 }) {
  clearInterval(pollTimer);
  clearInterval(upNextTimer);
  activeSession = { meta, episode, stream, streamId, callbacks };
  introSegments = [];
  upNextShown = false;
  upNextCancelled = false;
  nightMode = false;
  cinemaZoom = false;
  episodesOpen = false;
  sourcesOpen = false;
  autocropActive = false;
  streamStartedAt = Date.now();
  failoverAttempted = false;
  clearTimeout(missedReplayTimer);
  missedReplayTimer = null;
  mpv.time = 0;
  mpv.duration = 0;
  mpv.tracks = [];
  mpv.chapters = [];
  pendingResumeSec = startAtSec > 2 ? Math.floor(startAtSec) : 0;
  resumeAttempts = 0;
  lastResumeAttemptAt = 0;
  autoAudioApplied = false;
  lastSyncCloudAt = Date.now();
  playerToolsOpen = false;
  hudHovered = false;
  shaderMenuOpen = false;
  tracksMenuOpen = false;

  const pv = document.getElementById('view-player');
  if (!pv) return;

  if (!state.config.externalMpv) {
    document.documentElement.classList.add('cc-player-active');
    document.body.classList.add('cc-player-active');
    pv.classList.remove('external-mode');
  } else {
    document.documentElement.classList.remove('cc-player-active');
    document.body.classList.remove('cc-player-active');
    pv.classList.add('external-mode');
  }
  pv.classList.remove('hidden');
  pv.setAttribute('tabindex', '-1');
  buildPlayerScaffold();
  try { pv.focus({ preventScroll: true }); } catch {}
  resetHudIdle();

  // Dual Monitor Target Auto-Placement (Update D)
  if (!state.config.externalMpv && Number(state.config.targetMonitor) >= 0) {
    api.moveToMonitor(Number(state.config.targetMonitor), true).catch(() => {});
  }

  showPlayerOsd(pendingResumeSec > 0 ? `Kaldığın yerden başlatılıyor (${fmtTime(pendingResumeSec)})...` : '4K HDR Oynatıcı Başlatılıyor...');
  let resolvedUrl = stream.url || '';
  try {
    const alangPref = getMpvAlangString(state.config.preferredAudioLang);
    resolvedUrl = await api.mpvPlay(
      stream.url || null,
      stream.info_hash || null,
      stream.file_idx ?? null,
      !!state.config.externalMpv,
      pendingResumeSec,
      alangPref,
    );
    activeResolvedUrl = resolvedUrl || stream.url || '';
    lastThumbBucket = -1;
    preloadedNextKey = '';
    if (state.config.audioProfile && state.config.audioProfile !== 'standard') {
      api.mpvSetAudioProfile(state.config.audioProfile).catch(() => {});
    }
    if (state.config.toneMapping && state.config.toneMapping !== 'auto') {
      api.mpvSetToneMapping(state.config.toneMapping).catch(() => {});
    }
    if (state.config.hdmiPassthrough) {
      api.mpvSetPassthrough(true).catch(() => {});
    }
    // Restore clean VOD shader & broadcast flags (so Live TV deband/deinterlace/color never leak into movies/series)
    api.mpvSet('deband', 'no').catch(() => {});
    api.mpvSet('deinterlace', 'auto').catch(() => {});
    api.mpvSet('brightness', pictureState.brightness).catch(() => {});
    api.mpvSet('contrast', pictureState.contrast).catch(() => {});
    api.mpvSet('saturation', pictureState.saturation).catch(() => {});
    api.mpvSet('gamma', pictureState.gamma).catch(() => {});
    api.shadersApply(state.config.activeShader || 'off').catch(() => {});

    // Windows 11 SMTC Media Card + Hardware Media Keys (Play/Pause/Next/Prev/Headset)
    const smtcArtist = episode
      ? `S${episode.season} E${episode.episode ?? episode.number}${episode.name ? ` · ${episode.name}` : ''}`
      : (stream.quality || 'ZapCine');
    const smtcPoster = meta.poster || (String(meta.id || '').startsWith('tt') ? `https://images.metahub.space/poster/medium/${meta.id}/img` : '');
    activateMediaSession({
      title: meta.name || 'ZapCine',
      artist: smtcArtist,
      poster: smtcPoster,
      handlers: {
        onPlay: () => { mpv.paused = false; api.mpvSet('pause', 'no').catch(() => {}); updatePlayButtonIcon(); },
        onPause: () => { mpv.paused = true; api.mpvSet('pause', 'yes').catch(() => {}); updatePlayButtonIcon(); },
        onSeekBy: (d) => seekByDelta(d),
        onSeekTo: (s) => { seekLockUntil = Date.now() + 450; mpv.time = s; api.mpvSeek(s, true).catch(() => {}); },
        onNext: () => { if (getNextEpisode()) playNextEpisodeNow(); else jumpChapter(1); },
        onPrev: () => jumpChapter(-1),
        onStop: () => stopPlayerAndExit(),
      },
    });
    if (state.traktStatus?.connected && meta.id) {
      api.traktScrobble('start', meta.type, meta.id, episode ? Number(episode.season) : null, episode ? Number(episode.episode ?? episode.number) : null, 0);
    }
    lastDiscordUpdateAt = 0; // force immediate Discord RPC update
    lastDiscordPaused = null;
    lastDiscordHasDur = false;
    if (state.watchParty?.active && state.watchParty.isHost) {
      api.wpBroadcast({
        kind: 'media',
        imdbId: meta.id,
        mediaType: meta.type,
        title: meta.name,
        season: episode ? Number(episode.season) : null,
        episode: episode ? Number(episode.episode ?? episode.number) : null,
      });
    }
  } catch (e) {
    if (stream?.url) markStreamDead(stream.url, 'Oynatılamadı');
    toast('Oynatma hatası (kaynak bozuk işaretlendi): ' + e, 5000);
    return;
  }

  // Fetch TheIntroDB segments in parallel
  const seasonNum = episode ? Number(episode.season) : null;
  const epNum = episode ? Number(episode.episode ?? episode.number) : null;
  api.introdbFetch(meta.id, seasonNum, epNum).then(data => {
    const segs = [];
    const pushSeg = (obj, label) => {
      if (!obj) return;
      const arr = Array.isArray(obj) ? obj : [obj];
      for (const s of arr) {
        const st = Number(s.start_sec ?? (s.start_ms ? s.start_ms / 1000 : NaN));
        const en = Number(s.end_sec ?? (s.end_ms ? s.end_ms / 1000 : NaN));
        if (!isNaN(st) && !isNaN(en) && en > st) segs.push({ start: st, end: en, label });
      }
    };
    pushSeg(data?.intro, 'İntroyu Atla');
    pushSeg(data?.recap, 'Özeti Atla');
    pushSeg(data?.outro || data?.credits, 'Jeneriği Atla');
    introSegments = segs;
    renderIntroSegmentsBar();
  }).catch(() => {});

  // Init Altyazı Stüdyosu v5 (64-bit Hash + Piecewise Act Sync + MKV Extract + Sentence-Stitched EN->TR!)
  initSubStudioForStream({
    mediaType: meta.type,
    imdbId: meta.id,
    title: meta.name || '',
    season: seasonNum,
    episode: epNum,
    streamName: stream.filename || stream.title || stream.name || '',
    streamUrl: resolvedUrl,
    getCurrentTime: () => mpv.time,
    isPaused: () => mpv.paused,
    getVideoFps: () => mpv.container_fps || mpv.fps || 0,
    getVideoHeight: () => mpv.height || 0,
    onTracksRequest: () => mpv.tracks || [],
    onEmbeddedSelect: (sid) => api.mpvSet('sid', sid).catch(() => {}),
  });

  // Start live MPV state polling
  pollTimer = setInterval(async () => {
    if (!activeSession) return;
    try {
      const st = await api.mpvState();
      const prevVol = mpv.volume;
      const prevTime = mpv.time;
      mpv = st;
      if (Date.now() < volLockUntil) mpv.volume = prevVol;
      if (Date.now() < seekLockUntil) mpv.time = prevTime;

      // 1) Enforce preferred audio track (e.g. ENG over default ITA) as soon as track-list arrives!
      if (!autoAudioApplied && Array.isArray(mpv.tracks) && mpv.tracks.some(t => t.type === 'audio')) {
        autoAudioApplied = true;
        enforcePreferredAudioTrack(mpv.tracks, mpv.aid);
      }

      // 2) Guaranteed Resume verification once media duration is actually loaded!
      if (pendingResumeSec > 0 && mpv.duration > 30) {
        const target = Math.min(pendingResumeSec, Math.max(0, mpv.duration - 10));
        if (Math.abs(mpv.time - target) <= 8) {
          showPlayerOsd(`▶ Kaldığın yerden: ${fmtTime(target)}`);
          pendingResumeSec = 0;
        } else if (resumeAttempts < 4 && (Date.now() - lastResumeAttemptAt > 1100)) {
          resumeAttempts++;
          lastResumeAttemptAt = Date.now();
          seekLockUntil = Date.now() + 700;
          mpv.time = target;
          api.mpvSeek(target, true).catch(() => {});
          showPlayerOsd(`▶ Kaldığın yere gidiliyor: ${fmtTime(target)}`);
        } else if (resumeAttempts >= 4) {
          pendingResumeSec = 0;
        }
      }

      // 3) Smart Auto-Failover: if stream hasn't opened after 11s (dead link / stalled host), try next healthy RD+ source!
      if (!failoverAttempted && mpv.duration <= 0 && activeSession?.stream?.url && (Date.now() - streamStartedAt) > 11000) {
        failoverAttempted = true;
        attemptAutoStreamFailover();
      }

      updatePlayButtonIcon();
      updateMediaSessionState({ paused: mpv.paused, position: mpv.time, duration: mpv.duration, speed: mpv.speed });
      renderIntroSegmentsBar();
      renderChaptersBar();
      tickPlayerUi();
      syncProgress(false);
    } catch {}
  }, 250);
}

export function isPlayerActive() {
  return Boolean(activeSession);
}

function isTypingElement(el) {
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'TEXTAREA') return true;
  if (el.tagName === 'INPUT') {
    const t = String(el.type || 'text').toLowerCase();
    return !['range', 'button', 'checkbox', 'radio', 'submit'].includes(t);
  }
  return false;
}

export function handlePlayerKeyDown(e) {
  if (!activeSession) return false;
  if (isTypingElement(document.activeElement) || isTypingElement(e.target)) return false;

  if (e.key === 'Escape') {
    e.preventDefault();
    if (playerToolsOpen) { closePlayerToolsMenu(); return true; }
    const pop = document.getElementById('p-popover');
    if (pop && !pop.classList.contains('hidden')) {
      shaderMenuOpen = false;
      tracksMenuOpen = false;
      pop.classList.add('hidden');
      syncLiveUpscaleBtnState();
      resetHudIdle();
      return true;
    }
    if (xrayOpen) { toggleXRayPanel(); return true; }
    if (episodesOpen) { toggleEpisodesDrawer(); return true; }
    if (sourcesOpen) { toggleSourcesDrawer(); return true; }
    if (zapDrawerOpen) {
      zapDrawerOpen = false;
      document.getElementById('p-live-zap-panel')?.classList.add('hidden');
      document.getElementById('p-live-zap-btn')?.classList.remove('active');
      resetHudIdle();
      return true;
    }
    if (wpChatOpen) { toggleWpChatPanel(); return true; }
    if (subStudio.open) { subStudio.open = false; renderSubStudioPanel(); resetHudIdle(); return true; }
    if (api.isFullscreenSync()) {
      api.toggleFullscreen(false).then(() => showPlayerOsd('Pencere Modu'));
      return true;
    }
    stopPlayerAndExit();
    return true;
  }
  if (e.code === 'Space' || e.key === 'MediaPlayPause' || (!e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k')) {
    e.preventDefault();
    e.stopPropagation();
    mpv.paused = !mpv.paused;
    api.mpvSet('pause', mpv.paused ? 'yes' : 'no').catch(() => {});
    updatePlayButtonIcon();
    updateMediaSessionState({ paused: mpv.paused, position: mpv.time, duration: mpv.duration, speed: mpv.speed });
    showPlayerOsd(mpv.paused ? '⏸ Duraklatıldı' : '▶ Devam Ediyor');
    resetHudIdle();
    return true;
  }
  if (e.key === 'MediaTrackNext') { e.preventDefault(); if (getNextEpisode()) playNextEpisodeNow(); else jumpChapter(1); return true; }
  if (e.key === 'MediaTrackPrevious') { e.preventDefault(); jumpChapter(-1); return true; }
  if (e.key === 'MediaStop') { e.preventDefault(); stopPlayerAndExit(); return true; }
  if (e.key === 'ArrowRight') {
    e.preventDefault();
    e.stopPropagation();
    seekByDelta(e.shiftKey ? 30 : 10);
    return true;
  }
  if (e.key === 'ArrowLeft') {
    e.preventDefault();
    e.stopPropagation();
    seekByDelta(e.shiftKey ? -30 : -10);
    return true;
  }
  if (!e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'l') {
    e.preventDefault();
    seekByDelta(10);
    return true;
  }
  if (!e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'j') {
    e.preventDefault();
    seekByDelta(-10);
    return true;
  }
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    e.stopPropagation();
    adjustVolume(5);
    return true;
  }
  if (e.key === 'ArrowDown') {
    e.preventDefault();
    e.stopPropagation();
    adjustVolume(-5);
    return true;
  }
  if (!e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'm') {
    e.preventDefault();
    toggleMute();
    return true;
  }
  if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    e.stopPropagation();
    triggerMissedReplay();
    return true;
  }
  if (!e.ctrlKey && !e.altKey && e.key === '[') {
    e.preventDefault();
    jumpChapter(-1);
    return true;
  }
  if (!e.ctrlKey && !e.altKey && e.key === ']') {
    e.preventDefault();
    jumpChapter(1);
    return true;
  }
  if (!e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'e') {
    e.preventDefault();
    toggleEpisodesDrawer();
    return true;
  }
  if (e.key === 'F12') { e.preventDefault(); take4kScreenshot(); return true; }
  if (e.altKey && e.key.toLowerCase() === 'p') { e.preventDefault(); togglePipMode(); return true; }
  if (!e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'f') {
    e.preventDefault();
    e.stopPropagation();
    if (!e.repeat) api.toggleFullscreen().then(fs => showPlayerOsd(fs ? 'Tam Ekran' : 'Pencere Modu'));
    return true;
  }
  if (e.key.toLowerCase() === 'i' && !e.ctrlKey && !e.altKey) { e.preventDefault(); toggleStatsOverlay(); return true; }
  if (e.key.toLowerCase() === 'o' && !e.ctrlKey && !e.altKey) { e.preventDefault(); toggleXRayPanel(); return true; }
  if (e.altKey && e.key.toLowerCase() === 's') { e.preventDefault(); subStudio.open = !subStudio.open; renderSubStudioPanel(); return true; }
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'u') { e.preventDefault(); toggleShadersPopover(); return true; }
  if (e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); toggleCinemaZoom(); return true; }
  if (e.shiftKey && e.key.toLowerCase() === 'g') { e.preventDefault(); toggleNightComfort(); return true; }
  if (e.shiftKey && e.key.toLowerCase() === 'b') { e.preventDefault(); saveSceneBookmark(); return true; }
  if (!e.shiftKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'g') { e.preventDefault(); adjustSubOffset(-0.1, false); return true; }
  if (!e.shiftKey && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'h') { e.preventDefault(); adjustSubOffset(0.1, false); return true; }
  if (!e.repeat && !e.ctrlKey && !e.altKey && e.key.toLowerCase() === 'x' && state.config.speedChip) {
    e.preventDefault();
    hold2xActive = true;
    preHoldSpeed = mpv.speed || 1.0;
    api.mpvSet('speed', 2.0).catch(() => {});
    showPlayerOsd('⏩ 2.0x Hızlı (X basılı)');
    return true;
  }
  return false;
}

export function handlePlayerKeyUp(e) {
  if (hold2xActive && e.key.toLowerCase() === 'x') {
    hold2xActive = false;
    api.mpvSet('speed', preHoldSpeed).catch(() => {});
    showPlayerOsd(`▶ ${preHoldSpeed}x`);
  }
}

/* ---------------- NETFLIX-STYLE IN-PLAYER EPISODES DRAWER (E KEY) ---------------- */
async function playSpecificEpisodeFromPlayer(ep) {
  if (!activeSession?.meta || !ep) return;
  const { meta, callbacks } = activeSession;
  const s = Number(ep.season);
  const e = Number(ep.episode ?? ep.number);
  const epId = `${meta.id}:${s}:${e}`;
  episodesOpen = false;
  document.getElementById('p-episodes-panel')?.classList.add('hidden');
  document.getElementById('p-episodes-btn')?.classList.remove('active');

  const offlineHit = (state.offlineDownloads || []).find(
    d => d.status === 'completed' && d.media_id === epId
  );
  if (offlineHit?.file_path) {
    showPlayerOsd(`S${s} E${e} Açılıyor...`);
    await startPlayback({
      meta,
      episode: ep,
      stream: { url: offlineHit.file_path, filename: offlineHit.title, quality: offlineHit.quality || 'Offline', is_rd_cached: true },
      streamId: epId,
      callbacks,
    });
    return;
  }

  showPlayerOsd(`S${s} E${e} Kaynağı Doğrulanıyor...`);
  try {
    let best = null;
    const res = await api.fetchStreamsProgressive(`ep-${Date.now()}`, meta.type, epId, false).catch(() => null);
    if (res?.streams?.length) {
      best = await pickHealthyStreamFromPool(res.streams, meta.id);
    }
    if (!best) best = await api.quickPlayStream(meta.type, epId);
    if (!best) {
      await stopPlayerAndExit();
      callbacks?.openDetail?.(meta.type, meta.id, { openWatch: true });
      return;
    }
    rememberSourcePreference(meta.id, best);
    await startPlayback({ meta, episode: ep, stream: best, streamId: epId, callbacks });
  } catch {
    showPlayerOsd('Kaynak bulunamadı');
  }
}

export async function toggleEpisodesDrawer() {
  const panel = document.getElementById('p-episodes-panel');
  if (!panel || !activeSession?.meta || activeSession.meta.type !== 'series') return;
  const { meta, episode } = activeSession;
  const allEps = (meta.videos || []).filter(v => Number(v.season || 0) > 0);
  if (!allEps.length) return;

  episodesOpen = !episodesOpen;
  if (episodesOpen) {
    xrayOpen = false;
    document.getElementById('p-xray-panel')?.classList.add('hidden');
    document.getElementById('p-xray-btn')?.classList.remove('active');
    subStudio.open = false;
    document.getElementById('studio-panel')?.classList.add('hidden');
    episodesDrawerSeason = episode ? Number(episode.season) : Number(allEps[0].season);
  }
  panel.classList.toggle('hidden', !episodesOpen);
  document.getElementById('p-episodes-btn')?.classList.toggle('active', episodesOpen);
  resetHudIdle();
  if (!episodesOpen) return;

  const seasons = [...new Set(allEps.map(v => Number(v.season)))].sort((a, b) => a - b);
  const progress = await getSeriesProgressInfo(meta).catch(() => null);
  const curS = episode ? Number(episode.season) : 0;
  const curE = episode ? Number(episode.episode ?? episode.number) : 0;

  const drawDrawer = () => {
    const sEps = allEps
      .filter(v => Number(v.season) === episodesDrawerSeason)
      .sort((a, b) => Number(a.episode ?? a.number) - Number(b.episode ?? b.number));

    panel.innerHTML = `
      <div class="studio-panel-head">
        <div style="min-width:0">
          <div style="font-size:14px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">Bölümler · ${escHtml(meta.name)}</div>
          <div style="font-size:11px;color:var(--text-muted)">Videodan çıkmadan geçiş yap (E)</div>
        </div>
        <button class="icon-btn" style="width:28px;height:28px" id="ep-drawer-close">✕</button>
      </div>
      <div style="display:flex;gap:6px;padding:10px 12px 6px;overflow-x:auto;border-bottom:1px solid var(--border)">
        ${seasons.map(s => `<button class="bento-tab ${s === episodesDrawerSeason ? 'active' : ''}" style="padding:4px 10px;font-size:11.5px;flex-shrink:0" data-epd-s="${s}">S${s}</button>`).join('')}
      </div>
      <div class="studio-panel-list" style="padding:10px;display:flex;flex-direction:column;gap:8px">
        ${sEps.map(ep => {
          const n = Number(ep.episode ?? ep.number);
          const isCur = Number(ep.season) === curS && n === curE;
          const vid = videoIdOf(meta.id, ep);
          const isW = Boolean(progress?.watchedSet?.has(vid));
          const thumb = ep.thumbnail || meta.background || meta.poster || '';
          const trKey = `ep:${meta.id}:${ep.season}:${n}`;
          const desc = state.trTextCache?.[trKey] || ep.overview || ep.description || '';
          return `
            <div class="p-ep-row ${isCur ? 'current' : ''} ${isW ? 'watched' : ''}" data-play-s="${ep.season}" data-play-e="${n}">
              <div class="p-ep-thumb-wrap">
                ${thumb ? `<img src="${escHtml(thumb)}" alt="" loading="lazy" />` : ''}
                ${isCur ? `<span class="p-ep-badge cur">▶ Şu An</span>` : isW ? `<span class="p-ep-badge done">✓</span>` : ''}
              </div>
              <div style="min-width:0;flex:1">
                <div style="font-size:12.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">E${n} · ${escHtml(ep.name || `Bölüm ${n}`)}</div>
                ${desc ? `<div style="font-size:11px;color:var(--text-muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin-top:2px;line-height:1.35">${escHtml(desc)}</div>` : ''}
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;
    panel.querySelector('#ep-drawer-close').onclick = () => {
      episodesOpen = false;
      panel.classList.add('hidden');
      document.getElementById('p-episodes-btn')?.classList.remove('active');
      resetHudIdle();
    };
    panel.querySelectorAll('[data-epd-s]').forEach(b => {
      b.onclick = () => { episodesDrawerSeason = Number(b.dataset.epdS); drawDrawer(); };
    });
    panel.querySelectorAll('[data-play-s]').forEach(row => {
      row.onclick = () => {
        const s = Number(row.dataset.playS);
        const n = Number(row.dataset.playE);
        const hit = sEps.find(v => Number(v.season) === s && Number(v.episode ?? v.number) === n);
        if (hit) playSpecificEpisodeFromPlayer(hit);
      };
    });
    requestAnimationFrame(() => {
      panel.querySelector('.p-ep-row.current')?.scrollIntoView({ block: 'center' });
    });
  };
  drawDrawer();
}

/* ---------------- UPDATE A: PRIME VIDEO STYLE EPISODE-SPECIFIC X-RAY SIDE PANEL ---------------- */
export async function toggleXRayPanel() {
  const panel = document.getElementById('p-xray-panel');
  if (!panel || !activeSession?.meta) return;
  xrayOpen = !xrayOpen;
  panel.classList.toggle('hidden', !xrayOpen);
  document.getElementById('p-xray-btn')?.classList.toggle('active', xrayOpen);
  resetHudIdle();
  if (!xrayOpen) return;

  const { meta, episode } = activeSession;
  const epS = episode ? Number(episode.season) : null;
  const epE = episode ? Number(episode.episode ?? episode.number) : null;
  const epTag = epS && epE ? `S${epS} E${epE}` : '';
  const epSub = episode?.name ? `${epTag} · ${episode.name}` : (epTag || 'Oyuncular, Yönetmen & Türkçe Özet');

  panel.innerHTML = `
    <div class="studio-panel-head">
      <div style="min-width:0">
        <div style="font-size:14px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">X-Ray · ${escHtml(meta.name)}</div>
        <div id="xray-sub-lbl" style="font-size:11px;color:var(--text-muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(epSub)}</div>
      </div>
      <button class="icon-btn" style="width:28px;height:28px" id="xray-close">✕</button>
    </div>
    <div class="studio-panel-list" id="xray-body" style="padding:12px;display:flex;flex-direction:column;gap:10px">
      <div class="skeleton" style="height:64px"></div>
      <div class="skeleton" style="height:56px"></div>
      <div class="skeleton" style="height:56px"></div>
    </div>
  `;
  panel.querySelector('#xray-close').onclick = () => {
    xrayOpen = false;
    panel.classList.add('hidden');
    document.getElementById('p-xray-btn')?.classList.remove('active');
    resetHudIdle();
  };

  const xrayKey = epS && epE ? `${meta.id}:s${epS}e${epE}` : meta.id;
  const fallbackDesc = episode?.overview || episode?.description || meta.description || '';
  let data = xrayCache[xrayKey];
  if (!data) {
    try {
      data = await api.xrayFetch(meta.id, meta.type, fallbackDesc, epS, epE);
      xrayCache[xrayKey] = data;
    } catch {
      data = {
        id: meta.id,
        episode_title: episode?.name || null,
        rating: episode?.rating || meta.imdbRating || null,
        director: meta.director || [],
        writers: [],
        cast: [],
        guest_cast: [],
        tr_plot: fallbackDesc,
      };
    }
  }
  const body = panel.querySelector('#xray-body');
  if (!body || !xrayOpen) return;

  const subEl = panel.querySelector('#xray-sub-lbl');
  if (subEl && data.episode_title && epTag) {
    subEl.textContent = `${epTag} · ${data.episode_title}`;
  }

  const renderActorRow = (a, isGuest = false) => `
    <div class="xray-actor-row" data-xray-actor="${escHtml(a.name)}" data-xray-nmid="${escHtml(a.imdb_name_id || '')}" title="${escHtml(a.name)} — Tüm dizi ve filmlerini gör">
      ${a.photo
        ? `<img class="xray-actor-photo" src="${escHtml(a.photo)}" alt="" onerror="this.style.display='none'" />`
        : `<div class="xray-actor-photo">${escHtml((a.name || '?')[0].toUpperCase())}</div>`}
      <div style="min-width:0;flex:1">
        <div style="display:flex;align-items:center;gap:6px">
          <span style="font-size:13px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(a.name)}</span>
          ${isGuest ? `<span class="xray-guest-tag">Konuk</span>` : ''}
        </div>
        ${a.character ? `<div style="font-size:11.5px;color:#fda4af;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(a.character)}</div>` : ''}
      </div>
      <span style="color:var(--text-muted);font-size:16px;font-weight:600;opacity:0.65;flex-shrink:0">›</span>
    </div>
  `;

  const guests = data.guest_cast || [];
  const mains = data.cast || [];

  body.innerHTML = `
    <div style="display:flex;gap:7px;flex-wrap:wrap;align-items:center">
      ${data.rating ? `<span class="imdb-pill">★ IMDb ${escHtml(data.rating)}</span>` : ''}
      ${epTag ? `<span class="meta-chip">${escHtml(epTag)}</span>` : ''}
      ${(data.director || []).slice(0, 2).map(d => `<button type="button" class="meta-chip" data-xray-actor="${escHtml(d)}" data-xray-nmid="" style="cursor:pointer;border:1px solid rgba(255,255,255,0.12)" title="${escHtml(d)} filmografisi">Yön: ${escHtml(d)}</button>`).join('')}
      <button class="btn btn-soft btn-sm" style="margin-left:auto;height:26px;padding:0 10px;font-size:11.5px" id="xray-ost-btn">🎵 OST</button>
    </div>
    ${data.tr_plot ? `<div style="font-size:12px;line-height:1.5;color:#d1d5db;background:rgba(255,255,255,0.04);padding:10px;border-radius:10px">${escHtml(data.tr_plot)}</div>` : ''}
    ${guests.length ? `
      <div style="font-size:10.5px;font-weight:800;letter-spacing:0.9px;color:#fda4af;margin-top:4px">BU BÖLÜMÜN KONUK OYUNCULARI (${guests.length})</div>
      ${guests.map(a => renderActorRow(a, true)).join('')}
    ` : ''}
    <div style="font-size:10.5px;font-weight:800;letter-spacing:0.9px;color:var(--text-muted);margin-top:4px">${guests.length ? `ANA KADRO (${mains.length})` : `OYUNCU KADROSU (${mains.length})`}</div>
    ${!mains.length && !guests.length
      ? `<div style="font-size:12px;color:var(--text-muted)">Bu bölüm için oyuncu detayı bulunamadı.</div>`
      : mains.map(a => renderActorRow(a, false)).join('')}
  `;

  body.querySelector('#xray-ost-btn')?.addEventListener('click', () => {
    activeSession?.callbacks?.openOstModal?.(meta);
  });
  body.querySelectorAll('[data-xray-actor]').forEach(row => {
    row.onclick = () => {
      activeSession?.callbacks?.openCastModal?.(row.dataset.xrayActor, row.dataset.xrayNmid || null);
    };
  });
}

/* ---------------- UPDATE 1: WATCH PARTY FLOATING CHAT & LIVE SYNC ---------------- */
export function toggleWpChatPanel() {
  const panel = document.getElementById('p-wp-chat');
  if (!panel) return;
  wpChatOpen = !wpChatOpen;
  panel.classList.toggle('hidden', !wpChatOpen);
  if (wpChatOpen) renderWpChatBody();
}

export function renderWpChatBody() {
  const panel = document.getElementById('p-wp-chat');
  if (!panel || !wpChatOpen) return;
  const wp = state.watchParty || { roomCode: '', messages: [] };
  panel.innerHTML = `
    <div class="studio-panel-head">
      <div>
        <div style="font-size:13.5px;font-weight:800">🤝 Oda: ${escHtml(wp.roomCode)}</div>
        <div style="font-size:11px;color:#34d399">Canlı Senkron Aktif</div>
      </div>
      <div style="display:flex;gap:6px">
        <button class="btn btn-sm" style="height:26px;padding:0 8px;font-size:11px" id="wp-sync-now" title="Herkesi benim saniyeme çek">↻ Senkron</button>
        <button class="icon-btn" style="width:26px;height:26px" id="wp-chat-close">✕</button>
      </div>
    </div>
    <div class="wp-chat-msgs" id="wp-msgs-list">
      ${(wp.messages || []).map(m => `
        <div class="wp-msg ${m.sys ? 'sys' : ''}">
          ${m.sys ? escHtml(m.text) : `<b style="color:#fda4af">${escHtml(m.user)}:</b> ${escHtml(m.text)}`}
        </div>
      `).join('')}
    </div>
    <div style="padding:10px;border-top:1px solid var(--border);display:flex;gap:6px">
      <input class="text-input" id="wp-chat-inp" style="flex:1;height:34px;font-size:12.5px" placeholder="Mesaj yaz..." />
      <button class="btn btn-primary btn-sm" style="height:34px;padding:0 12px" id="wp-chat-send">Gönder</button>
    </div>
  `;
  const list = panel.querySelector('#wp-msgs-list');
  if (list) list.scrollTop = list.scrollHeight;
  panel.querySelector('#wp-chat-close').onclick = () => { wpChatOpen = false; panel.classList.add('hidden'); };
  panel.querySelector('#wp-sync-now').onclick = () => {
    api.wpBroadcast({ kind: 'sync', paused: mpv.paused, time: mpv.time });
    toast('↻ Oda konumu arkadaşlarınla eşitlendi');
  };
  const sendChat = () => {
    const inp = panel.querySelector('#wp-chat-inp');
    const txt = inp?.value.trim();
    if (!txt) return;
    inp.value = '';
    const me = (state.profiles || []).find(p => p.id === state.activeProfileId)?.name || 'Ben';
    state.watchParty.messages.push({ user: me, text: txt, sys: false });
    api.wpBroadcast({ kind: 'chat', text: txt });
    renderWpChatBody();
  };
  panel.querySelector('#wp-chat-send').onclick = sendChat;
  panel.querySelector('#wp-chat-inp').onkeydown = (e) => { if (e.key === 'Enter') sendChat(); };
}

export function handleWatchPartyEvent(ev, callbacks) {
  if (!ev || !state.watchParty?.active) return;
  const user = ev.user || 'Arkadaş';
  if (ev.kind === 'join') {
    state.watchParty.messages.push({ sys: true, text: `👋 ${user} odaya katıldı` });
    toast(`🤝 ${user} Watch Party odasına katıldı!`);
    renderWpChatBody();
  } else if (ev.kind === 'leave') {
    state.watchParty.messages.push({ sys: true, text: `🚪 ${user} odadan ayrıldı` });
    renderWpChatBody();
  } else if (ev.kind === 'chat' && ev.text) {
    state.watchParty.messages.push({ user, text: ev.text, sys: false });
    if (!wpChatOpen && activeSession) {
      toast(`💬 ${user}: ${ev.text}`, 3200);
    }
    renderWpChatBody();
  } else if (ev.kind === 'sync' && activeSession) {
    wpIgnoreUntil = Date.now() + 1800;
    if (typeof ev.time === 'number' && Math.abs((mpv.time || 0) - ev.time) > 1.8) {
      api.mpvSeek(ev.time, true).catch(() => {});
    }
    if (typeof ev.paused === 'boolean' && mpv.paused !== ev.paused) {
      mpv.paused = ev.paused;
      api.mpvSet('pause', ev.paused ? 'yes' : 'no').catch(() => {});
      updatePlayButtonIcon();
    }
    toast(`🤝 ${user}: ${ev.paused ? 'Duraklattı' : 'Oynattı'} (${fmtTime(ev.time || 0)})`, 1600);
  } else if (ev.kind === 'media' && ev.imdbId && callbacks) {
    toast(`🤝 ${user} başlattı: ${ev.title || ev.imdbId}`, 3500);
    callbacks.openDetail(ev.mediaType || 'movie', ev.imdbId, { openWatch: true });
  }
}

/* ---------------- UPDATE 2: MOBILE QR REMOTE COMMAND HANDLER ---------------- */
export function handleRemotePlayerCommand(cmd, callbacks) {
  if (!cmd?.action) return;
  const { action, value } = cmd;
  if (action === 'play_pause' && activeSession) {
    mpv.paused = !mpv.paused;
    api.mpvSet('pause', mpv.paused ? 'yes' : 'no').catch(() => {});
    updatePlayButtonIcon();
    resetHudIdle();
  } else if (action === 'seek' && activeSession) {
    api.mpvSeek(Number(value) || 0, false).catch(() => {});
    resetHudIdle();
  } else if (action === 'volume' && activeSession) {
    const v = Math.max(0, Math.min(150, Number(value) || 0));
    api.mpvSet('volume', v).catch(() => {});
    const sl = document.getElementById('p-vol-slider');
    if (sl) sl.value = v;
  } else if (action === 'sub_offset' && activeSession) {
    adjustSubOffset(Number(value) || 0, false);
  } else if (action === 'next_ep' && activeSession) {
    playNextEpisodeNow();
  } else if (action === 'xray' && activeSession) {
    toggleXRayPanel();
  } else if (action === 'fullscreen') {
    api.toggleFullscreen();
  } else if (action === 'tv_mode') {
    state.config.tvMode = !state.config.tvMode;
    persistConfig();
    toast(state.config.tvMode ? '📺 Koltuk / TV Modu Açıldı' : 'Masaüstü Moduna Dönüldü');
  } else if (action === 'nav' && value) {
    if (activeSession) stopPlayerAndExit().then(() => callbacks?.navigate(String(value)));
    else callbacks?.navigate(String(value));
  } else if (action === 'search' && value) {
    const inp = document.getElementById('global-search');
    if (inp) inp.value = String(value);
    if (activeSession) {
      stopPlayerAndExit().then(() => callbacks?.openSearch?.(String(value)));
    } else {
      callbacks?.openSearch?.(String(value));
    }
  }
}
