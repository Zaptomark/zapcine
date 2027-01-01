import { api } from './api.js';

export const DEFAULT_CONFIG = {
  palette: 'netflix',
  externalMpv: false,
  autoTrSub: true,
  dualSub: true,
  liveTranslate: true,
  cleanSdh: true,
  vocabDeck: true,
  upNext: true,
  cinemaZoom: true,
  nightComfort: true,
  speedChip: true,
  sleepTimer: true,
  liveEndTime: true,
  sceneBookmarks: true,
  cmdPalette: true,
  resumeDock: true,
  hoverCards: true,
  roulette: true,
  collectionsRow: true,
  airingStrip: true,
  forYouRow: true,
  episodeHeatmap: true,
  franchiseGuide: true,
  cinemaDiary: true,
  castExplorer: true,
  iconicSources: true,
  quickPlay: true,
  ambilight: true,
  uiSounds: false,
  autoSkipIntro: false,
  turkishSynopsis: true,
  discordRpc: true,
  closeToTray: false,
  gamepadMode: true,
  autoPreloadNext: false, // Default OFF: user can toggle ON in Settings!
  xrayOnPause: true,
  seekThumbnails: true,
  targetMonitor: -1, // -1 = current monitor, 0/1/.. = specific monitor index
  tvMode: false,
  homeRowOrder: ['cw', 'queue', 'airing', 'collections', 'pop-movies', 'pop-series', 'for-you', 'top-movies', 'top-series'],
  hiddenHomeRows: [],
  audioProfile: 'standard',
  toneMapping: 'auto',
  subPreset: 'netflix',
  subFont: 'jakarta',
  subColor: '#ffffff',
  subBgOpacity: 55,
  subSize: 100,
  subPos: 11,
  subProvOpensubtitles: true,                // Core: OpenSubtitles v3 + 64-bit MovieHash
  subProvSubtitledb: true,                   // Core: SubtitleDB
  subProvGestdown: false,                    // Optional opt-in plugin: Gestdown / Addic7ed Official JSON API
  activeShader: 'off',
  // Stream Quality, Real-Debrid & Language Preferences (configurable in Settings!)
  streamDefaultQuality: 'all',               // 'all' | '4K' | '2K' | '1080p'
  streamOnlyRdCached: false,                 // true = ONLY Real-Debrid+ / instant cached streams
  streamAllowedLangs: ['EN', 'TR', 'MULTI'], // Allowed stream languages (excludes ES/RU/FR/DE/IT/PT/PL/IN dubs by default!)
  streamHideCam: true,                       // Hide CAM/TS cinema recordings
  streamHideBroken: true,                    // Hide dead/uncached/HTTP-error/0-peer sources automatically
  streamAutoProbe: true,                     // Parallel Rust HTTP Range health verification on Watch Drawer
  streamDedupe: true,                        // Deduplicate identical filenames across multiple addons
  streamMaxSizeGb: 0,                        // 0 = unlimited, or 15 / 30 / 50
  preferredAudioLang: 'eng',                 // 'eng' | 'tur' | 'jpn' | 'orig' (preferred MKV audio track)
  hdmiPassthrough: false,                    // AC3/EAC3/DTS/TrueHD HDMI bitstream passthrough
  liveTv: false,                             // Optional BYO M3U/M3U8 Live TV Player module (default OFF; toggle in Settings!)
  liveTvShader: 'off',                       // Independent Live TV GLSL GPU upscaling shader
  liveTvAutoCartoonAnime4k: false,           // Auto-switch to Anime4K on Kids & Cartoon channels
  liveTvDeband: false,                       // Clean HLS/satellite dark-scene compression banding
  liveTvDeinterlace: false,                  // Fix interlaced broadcast combing on sports/news
  liveTvColorPreset: 'std',                  // 'std' | 'vivid' | 'sports' | 'night'
};

const GENRE_TR_MAP = {
  action: 'Aksiyon',
  adventure: 'Macera',
  animation: 'Animasyon',
  comedy: 'Komedi',
  crime: 'Suç',
  documentary: 'Belgesel',
  drama: 'Dram',
  family: 'Aile',
  fantasy: 'Fantastik',
  history: 'Tarih',
  horror: 'Korku',
  music: 'Müzikal',
  musical: 'Müzikal',
  mystery: 'Gizem',
  romance: 'Romantik',
  'sci-fi': 'Bilim Kurgu',
  'science fiction': 'Bilim Kurgu',
  thriller: 'Gerilim',
  war: 'Savaş',
  western: 'Western',
  biography: 'Biyografi',
  sport: 'Spor',
};

export function getMpvAlangString(pref) {
  const p = String(pref || state.config?.preferredAudioLang || 'eng').toLowerCase();
  if (p === 'orig') return '';
  if (p === 'tur' || p === 'tr') return 'tur,tr,tr-TR,eng,en,orig,und';
  if (p === 'jpn' || p === 'ja') return 'jpn,ja,jap,eng,en,orig,und';
  return 'eng,en,en-US,en-GB,en-us,en-gb,orig,und,tur,tr';
}

export function trGenre(g) {
  if (!g) return '';
  return GENRE_TR_MAP[String(g).trim().toLowerCase()] || g;
}

export const state = {
  route: 'home',
  history: [],
  session: null,
  addons: [],
  disabledAddons: [],
  addonBenchmarks: {},
  addonStoreCache: null,
  library: [],
  metaEnrich: {},     // { [imdbId]: { imdbRating, releaseInfo, runtime, description, genres, background, trailerYtId } }
  dismissedCw: [],    // ids removed from Continue Watching
  hiddenLibIds: [],   // ids permanently removed from Library & Watch History
  watchedLocal: {},   // local + offline episode/movie watched & progress mirror
  sourcePrefs: {},    // smart per-series/global release group & quality memory
  streamHealth: {},   // live Rust probe & failed-playback map: { [url]: { status: 'ok'|'dead'|'slow', latency_ms, reason } }
  localFolders: [],   // user local disk / NAS folders
  localItems: [],     // scanned local media files
  traktStatus: { connected: false, username: '', client_id: '' },
  watchQueue: [],     // Marathon Queue: [{ id, type, name, poster, imdbRating, year }]
  watchAlerts: [],    // 4K Quality Drop & New Episode Tracker: [{ id, type, name, poster, has4k, bestLabel, checkedAt }]
  liveTvFavs: [],         // Favorite Live TV channel IDs (persisted in SQLite)
  liveTvOrder: [],        // Custom channel order IDs (persisted in SQLite!)
  liveTvEpg: {},          // { [channelId]: { current, next, upcoming } } live TV program guide cache
  trTextCache: {},    // { [key]: turkishText }
  resolvedPosters: {},// { [imdbId]: url | '__NONE__' }
  watchParty: { active: false, roomCode: '', isHost: false, messages: [] },
  offlineDownloads: [],
  profiles: [{ id: 'default', name: 'Ana Profil', color: '#dc1a28', avatar: null }],
  activeProfileId: 'default',
  config: { ...DEFAULT_CONFIG },
  avatar: null,
  collections: [],   // [{ id, name, items: [{ id, type, name, poster, imdbRating, year }] }]
  diary: {},         // { [id]: { id, type, name, poster, rating, note, date } }
  bookmarks: [],     // [{ id, mediaId, type, name, season, episode, time, note, date }]
  vocab: [],         // [{ word, translation, context, date }]
  subOffsets: {},    // { [imdbId]: seconds }
  watchStats: { totalMinutes: 0, watchedIds: [], genreCounts: {} },
  lastPlayed: null,  // { id, type, name, poster, season, episode, time, duration }
  catalogCache: {
    popularMovies: [],
    popularSeries: [],
    topMovies: [],
    topSeries: [],
    airing: [],
  },
  currentMeta: null,
  currentDetailParams: null,
  selectedEpisode: null,
  currentStreams: [],
  crimsonAccount: null,
};

let autoVaultSyncTimer = null;
let autoVaultSyncBusy = false;

export function scheduleAutoVaultSync() {
  if (!state.crimsonAccount?.signed_in || !state.crimsonAccount?.auto_sync) return;
  clearTimeout(autoVaultSyncTimer);
  autoVaultSyncTimer = setTimeout(async () => {
    if (autoVaultSyncBusy || !state.crimsonAccount?.signed_in || !state.crimsonAccount?.auto_sync) return;
    autoVaultSyncBusy = true;
    try {
      const res = await api.accountSync('push');
      if (res && state.crimsonAccount) {
        state.crimsonAccount.rev = res.rev;
        state.crimsonAccount.last_sync_at = res.synced_at;
      }
    } catch {
      // Silent retry on next mutation or manual sync
    } finally {
      autoVaultSyncBusy = false;
    }
  }, 15000);
}

// Soft WebAudio UI sound synthesizer (optional PS5-style micro ticks)
let audioCtx = null;
export function playUiSound(type = 'click') {
  if (!state.config.uiSounds) return;
  try {
    if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    const now = audioCtx.currentTime;
    if (type === 'click') {
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.exponentialRampToValueAtTime(280, now + 0.045);
      gain.gain.setValueAtTime(0.03, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.045);
      osc.start(now);
      osc.stop(now + 0.05);
    } else if (type === 'open') {
      osc.frequency.setValueAtTime(340, now);
      osc.frequency.exponentialRampToValueAtTime(640, now + 0.07);
      gain.gain.setValueAtTime(0.028, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.07);
      osc.start(now);
      osc.stop(now + 0.075);
    }
  } catch {}
}

let activeToastTimer = null;
export function toast(msg, duration = 2200) {
  const root = document.getElementById('toast-root');
  if (!root || !msg) return;
  // Executive clean UX: never stack multiple noisy popups — replace gracefully in a single sleek slot!
  clearTimeout(activeToastTimer);
  root.innerHTML = '';
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = String(msg);
  root.appendChild(el);
  activeToastTimer = setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.22s ease';
    setTimeout(() => el.remove(), 230);
  }, duration);
}

export function escHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function fmtTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export function calcEndTime(remainingSeconds) {
  if (!remainingSeconds || remainingSeconds <= 30) return null;
  const d = new Date(Date.now() + remainingSeconds * 1000);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function parseRuntimeMinutes(runtimeStr) {
  if (!runtimeStr) return 0;
  const m = String(runtimeStr).match(/(\d+)/);
  return m ? parseInt(m[1], 10) : 0;
}

export function applyThemePalette(palette) {
  document.body.dataset.palette = palette || 'netflix';
  api.setTitlebarTheme(palette || 'netflix').catch(() => {});
  const ambi = document.getElementById('ambilight-bar');
  if (ambi) ambi.classList.toggle('off', !state.config.ambilight);
  document.body.classList.toggle('cc-tv-mode', !!state.config.tvMode);
  const liveNav = document.getElementById('nav-livetv');
  if (liveNav) liveNav.classList.toggle('hidden', !state.config.liveTv);
}

export async function toggleWatchQueue(item) {
  if (!item?.id) return false;
  const idx = (state.watchQueue || []).findIndex(x => x.id === item.id);
  if (idx >= 0) {
    state.watchQueue.splice(idx, 1);
    await saveJsonKey('cc_watch_queue', state.watchQueue);
    toast(`🍿 "${item.name}" izleme sırasından çıkarıldı`);
    return false;
  } else {
    state.watchQueue.push({
      id: item.id,
      type: item.type || 'movie',
      name: item.name || item.id,
      poster: item.poster || `https://images.metahub.space/poster/medium/${item.id}/img`,
      imdbRating: item.imdbRating || '',
      year: item.year || '',
    });
    await saveJsonKey('cc_watch_queue', state.watchQueue);
    toast(`🍿 "${item.name}" izleme sırasına eklendi (#${state.watchQueue.length})`);
    return true;
  }
}

export async function toggleWatchAlert(item) {
  if (!item?.id) return false;
  const idx = (state.watchAlerts || []).findIndex(x => x.id === item.id);
  if (idx >= 0) {
    state.watchAlerts.splice(idx, 1);
    await saveJsonKey('cc_watch_alerts', state.watchAlerts);
    toast(`🔕 "${item.name}" 4K takibinden çıkarıldı`);
    return false;
  } else {
    state.watchAlerts.unshift({
      id: item.id,
      type: item.type || 'movie',
      name: item.name || item.id,
      poster: item.poster || `https://images.metahub.space/poster/medium/${item.id}/img`,
      has4k: false,
      bestLabel: 'Kontrol ediliyor...',
      checkedAt: 0,
    });
    await saveJsonKey('cc_watch_alerts', state.watchAlerts);
    toast(`🔔 "${item.name}" 4K düştüğünde haber verilmek üzere takibe alındı!`);
    return true;
  }
}

const trInFlight = new Set();
export function requestTurkishTranslations(pairs, onReady) {
  if (state.config.turkishSynopsis === false) return;
  const todo = [];
  for (const p of pairs || []) {
    if (!p?.key || !p?.text || !p.text.trim()) continue;
    if (state.trTextCache[p.key] || trInFlight.has(p.key)) continue;
    trInFlight.add(p.key);
    todo.push({ key: p.key, text: p.text });
  }
  if (!todo.length) return;
  api.translateBatch(todo).then((map) => {
    let changed = false;
    if (map && typeof map === 'object') {
      for (const [k, v] of Object.entries(map)) {
        if (v && v.trim()) {
          state.trTextCache[k] = v;
          changed = true;
        }
      }
    }
    todo.forEach(t => trInFlight.delete(t.key));
    if (changed) onReady?.();
  }).catch(() => {
    todo.forEach(t => trInFlight.delete(t.key));
  });
}

export function setAmbilightForGenres(genres = []) {
  const ambi = document.getElementById('ambilight-bar');
  if (!ambi) return;
  if (!state.config.ambilight) {
    ambi.classList.add('off');
    return;
  }
  ambi.classList.remove('off');
  const g = (genres || []).join(' ').toLowerCase();
  let color = 'rgba(229, 9, 20, 0.34)';
  if (g.includes('sci-fi') || g.includes('science')) color = 'rgba(220, 38, 80, 0.32)';
  else if (g.includes('horror') || g.includes('thriller')) color = 'rgba(159, 18, 57, 0.38)';
  else if (g.includes('comedy') || g.includes('animation')) color = 'rgba(235, 65, 55, 0.28)';
  ambi.style.setProperty('--ambilight-color', color);
}

async function readJsonKey(key, fallback) {
  try {
    const raw = await api.dbGet(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export async function saveJsonKey(key, val) {
  try {
    await api.dbSet(key, JSON.stringify(val));
    scheduleAutoVaultSync();
  } catch (e) {
    console.error('DB save failed:', key, e);
  }
}

export async function persistConfig() {
  applyThemePalette(state.config.palette);
  api.discordSetEnabled(!!state.config.discordRpc);
  await api.dbSet('cc_close_to_tray', state.config.closeToTray ? 'true' : 'false').catch(() => {});
  await saveJsonKey('cc_config', state.config);
}

function profilePrefix(key) {
  return state.activeProfileId && state.activeProfileId !== 'default'
    ? `p:${state.activeProfileId}:${key}`
    : key;
}

export async function saveProfileJsonKey(key, val) {
  return saveJsonKey(profilePrefix(key), val);
}

export async function switchProfile(profileId) {
  state.activeProfileId = profileId || 'default';
  await api.dbSet('cc_active_profile', state.activeProfileId);
  await loadProfileScopedState();
  renderTopbarAvatar();
}

async function loadProfileScopedState() {
  const [cols, diary, bms, vocab, stats, last, avatar] = await Promise.all([
    readJsonKey(profilePrefix('cc_collections'), []),
    readJsonKey(profilePrefix('cc_diary'), {}),
    readJsonKey(profilePrefix('cc_bookmarks'), []),
    readJsonKey(profilePrefix('cc_vocab'), []),
    readJsonKey(profilePrefix('cc_watch_stats'), { totalMinutes: 0, watchedIds: [], genreCounts: {} }),
    readJsonKey(profilePrefix('cc_last_played'), null),
    api.dbGet(profilePrefix('cc_avatar')).catch(() => null),
  ]);
  state.collections = Array.isArray(cols) ? cols : [];
  state.diary = diary || {};
  state.bookmarks = Array.isArray(bms) ? bms : [];
  state.vocab = Array.isArray(vocab) ? vocab : [];
  state.watchStats = stats || { totalMinutes: 0, watchedIds: [], genreCounts: {} };
  state.lastPlayed = last;
  state.avatar = avatar;
}

export function extractReleaseGroup(filename = '') {
  const s = String(filename || '');
  const known = ['FLUX', 'NTb', 'NTG', 'KOGi', 'TEPES', 'SMURF', 'PECULATE', 'SYNCOPY', 'PlayWEB', 'CMRG', 'HONE', 'EDITH', 'SPARKS', 'YTS', 'RARBG', 'PSA', 'QxR', 'Tigole', 'FraMeSToR', 'EPSiLON', 'BHDStudio', 'CtrlHD', 'DON', 'D-Z0N3', 'SiCFoI', 'MiNX', 'ETHEL', 'ELiTE', 'SuccessfulCrab'];
  for (const g of known) {
    if (new RegExp(`(?:^|[\\s.\\-_\\[])${g}(?:$|[\\s.\\-_\\]])`, 'i').test(s)) return g;
  }
  const m = s.match(/-([A-Za-z0-9]{2,14})(?:\.[a-z0-9]{2,4})?$/);
  return m ? m[1] : '';
}

export async function rememberSourcePreference(mediaId, stream) {
  if (!mediaId || !stream) return;
  const pref = {
    quality: stream.quality || '',
    is_rd_cached: !!stream.is_rd_cached,
    is_hdr: !!(stream.is_hdr || stream.is_dv),
    group: extractReleaseGroup(stream.filename || stream.title || ''),
    addon: stream.addon_name || '',
    updatedAt: Date.now(),
  };
  if (!state.sourcePrefs) state.sourcePrefs = {};
  state.sourcePrefs[mediaId] = pref;
  state.sourcePrefs.__global = pref;
  await saveJsonKey('cc_source_prefs', state.sourcePrefs);
}

export function parseStreamSizeGb(sizeLabel) {
  if (!sizeLabel) return 0;
  const m = String(sizeLabel).match(/(\d+(?:\.\d+)?)\s*(GB|MB)/i);
  if (!m) return 0;
  const v = parseFloat(m[1]);
  return m[2].toUpperCase() === 'GB' ? v : v / 1024;
}

export function streamMatchesAllowedLangs(stream, allowedLangs) {
  if (!Array.isArray(allowedLangs) || !allowedLangs.length) return true;
  const allowed = new Set(allowedLangs.map(x => String(x).toUpperCase()));
  const langs = (Array.isArray(stream?.languages) && stream.languages.length)
    ? stream.languages.map(x => String(x).toUpperCase())
    : [stream?.lang_badge ? String(stream.lang_badge).toUpperCase() : 'EN'];
  return langs.some(l => allowed.has(l));
}

export function markStreamDead(url, reason = 'Oynatılamadı') {
  if (!url) return;
  if (!state.streamHealth) state.streamHealth = {};
  state.streamHealth[url] = { status: 'dead', latency_ms: 0, reason };
}

export function getStreamHealth(stream) {
  if (stream?.is_broken) {
    return { status: 'dead', latency_ms: 0, reason: stream.broken_reason || 'Bozuk' };
  }
  if (stream?.url && state.streamHealth?.[stream.url]) {
    return state.streamHealth[stream.url];
  }
  return null;
}

export function filterAndRankStreams(streams, mediaId, overrides = {}) {
  const cfg = state.config || {};
  const onlyRd = overrides.onlyRd ?? !!cfg.streamOnlyRdCached;
  const quality = overrides.quality ?? 'all';
  const hdrOnly = !!overrides.hdrOnly;
  const trOnly = !!overrides.trOnly;
  const ignoreLangFilter = !!overrides.ignoreLangFilter;
  const hideBroken = overrides.hideBroken ?? (cfg.streamHideBroken !== false);
  const allowedLangs = overrides.allowedLangs ?? (Array.isArray(cfg.streamAllowedLangs) ? cfg.streamAllowedLangs : ['EN', 'TR', 'MULTI']);
  const hideCam = overrides.hideCam ?? (cfg.streamHideCam !== false);
  const maxGb = Number(overrides.maxGb ?? cfg.streamMaxSizeGb ?? 0);
  const dedupe = overrides.dedupe ?? (cfg.streamDedupe !== false);

  let ranked = rankStreamsWithPreference(streams || [], mediaId);

  // Place non-dead mirrors ahead of dead ones BEFORE deduplication so a working mirror
  // from another addon survives if an earlier mirror failed a live probe!
  ranked.sort((a, b) => {
    const deadA = getStreamHealth(a)?.status === 'dead' ? 1 : 0;
    const deadB = getStreamHealth(b)?.status === 'dead' ? 1 : 0;
    return deadA - deadB;
  });

  // Deduplicate identical files served by multiple addons, keeping highest-ranked working RD+ one!
  if (dedupe) {
    const seenFiles = new Set();
    ranked = ranked.filter(s => {
      const rawName = (s.filename || s.title || '').split('\n')[0].trim().toLowerCase().replace(/\s+/g, ' ');
      const dedupeKey = rawName.length >= 12 ? `${rawName}|${s.size_label || ''}` : (s.url || s.info_hash || rawName);
      if (seenFiles.has(dedupeKey)) return false;
      seenFiles.add(dedupeKey);
      return true;
    });
  }

  let hiddenByLangCount = 0;
  let hiddenByBrokenCount = 0;
  const out = ranked.filter(s => {
    const h = getStreamHealth(s);
    if (hideBroken && h?.status === 'dead') {
      hiddenByBrokenCount++;
      return false;
    }
    if (hideCam && (s.is_cam || s.quality === 'CAM')) return false;
    if (onlyRd && !s.is_rd_cached) return false;
    if (quality === '4K' && s.quality !== '4K') return false;
    if (quality === '2K' && s.quality !== '2K') return false;
    if (quality === '1080p' && s.quality !== '1080p') return false;
    if (hdrOnly && !(s.is_hdr || s.is_dv)) return false;
    if (trOnly) {
      const ls = Array.isArray(s.languages) ? s.languages : [s.lang_badge || ''];
      if (!ls.includes('TR') && s.lang_badge !== 'TR') return false;
    }
    if (maxGb > 0) {
      const gb = parseStreamSizeGb(s.size_label);
      if (gb > maxGb) return false;
    }
    if (!ignoreLangFilter && !streamMatchesAllowedLangs(s, allowedLangs)) {
      hiddenByLangCount++;
      return false;
    }
    return true;
  });

  // Sort verified alive streams subtly ahead of unverified/dead ones within same quality tier
  const prefQ = cfg.streamDefaultQuality || 'all';
  out.sort((a, b) => {
    const ha = getStreamHealth(a);
    const hb = getStreamHealth(b);
    const deadA = ha?.status === 'dead' ? 1 : 0;
    const deadB = hb?.status === 'dead' ? 1 : 0;
    if (deadA !== deadB) return deadA - deadB;
    if (quality === 'all' && prefQ !== 'all') {
      const qa = a.quality === prefQ ? 1 : 0;
      const qb = b.quality === prefQ ? 1 : 0;
      if (qa !== qb) return qb - qa;
    }
    return 0;
  });

  return { streams: out, hiddenByLangCount, hiddenByBrokenCount, totalAfterDedupe: ranked.length };
}

export function rankStreamsWithPreference(streams, mediaId) {
  const arr = Array.isArray(streams) ? streams : [];
  const pref = state.sourcePrefs?.[mediaId] || null;
  if (!pref || !arr.length) return arr;
  return [...arr]
    .map((s, idx) => {
      let bonus = 0;
      const grp = extractReleaseGroup(s.filename || s.title || '');
      if (pref.group && grp && grp.toLowerCase() === pref.group.toLowerCase()) bonus += 40;
      if (pref.quality && s.quality === pref.quality) bonus += 25;
      if (pref.is_rd_cached && s.is_rd_cached) bonus += 16;
      if (pref.addon && s.addon_name === pref.addon) bonus += 10;
      return { s: { ...s, _prefMatch: bonus >= 40 }, score: (s.rank_score || 0) + bonus, idx };
    })
    .sort((a, b) => (b.score - a.score) || (a.idx - b.idx))
    .map(x => x.s);
}

export function sortLiveChannels(channels) {
  const arr = Array.isArray(channels) ? [...channels] : [];
  const favSet = new Set(state.liveTvFavs || []);
  const orderMap = new Map();
  (state.liveTvOrder || []).forEach((id, idx) => orderMap.set(id, idx));
  const origIdx = new Map();
  arr.forEach((c, idx) => origIdx.set(c.id, idx));

  return arr.sort((a, b) => {
    const fa = favSet.has(a.id) ? 0 : 1;
    const fb = favSet.has(b.id) ? 0 : 1;
    if (fa !== fb) return fa - fb;
    const oa = orderMap.has(a.id) ? orderMap.get(a.id) : 100000 + (origIdx.get(a.id) || 0);
    const ob = orderMap.has(b.id) ? orderMap.get(b.id) : 100000 + (origIdx.get(b.id) || 0);
    return oa - ob;
  });
}

export async function toggleLiveTvFav(channelId) {
  const cur = new Set(state.liveTvFavs || []);
  let added = false;
  if (cur.has(channelId)) {
    cur.delete(channelId);
  } else {
    cur.add(channelId);
    added = true;
  }
  state.liveTvFavs = [...cur];
  await saveJsonKey('cc_livetv_favs', state.liveTvFavs);
  return added;
}

export async function moveLiveTvChannel(channels, channelId, delta) {
  const sorted = sortLiveChannels(channels);
  const favSet = new Set(state.liveTvFavs || []);
  const isFav = favSet.has(channelId);
  // Keep reorder within the same section (favorites with favorites, non-favorites with non-favorites)
  const group = sorted.filter(c => favSet.has(c.id) === isFav).map(c => c.id);
  const idx = group.indexOf(channelId);
  const target = idx + delta;
  if (idx < 0 || target < 0 || target >= group.length) return false;
  const tmp = group[idx];
  group[idx] = group[target];
  group[target] = tmp;

  const other = sorted.filter(c => favSet.has(c.id) !== isFav).map(c => c.id);
  state.liveTvOrder = isFav ? [...group, ...other] : [...other, ...group];
  await saveJsonKey('cc_livetv_order', state.liveTvOrder);
  return true;
}

export async function loadPersistentState() {
  const [cfg, offsets, session, crimsonAccount, addons, disabledAddons, dismissedCw, hiddenLibIds, watchedLocal, sourcePrefs, watchQueue, watchAlerts, liveTvFavs, liveTvOrder, profiles, activeProf, downloads, localFolders, localItems, traktStatus] = await Promise.all([
    readJsonKey('cc_config', {}),
    readJsonKey('cc_sub_offsets', {}),
    api.getSession().catch(() => null),
    api.accountStatus().catch(() => null),
    api.getCachedAddons().catch(() => []),
    readJsonKey('cc_disabled_addons', []),
    readJsonKey('cc_dismissed_cw', []),
    readJsonKey('cc_hidden_lib', []),
    readJsonKey('cc_watched_local', {}),
    readJsonKey('cc_source_prefs', {}),
    readJsonKey('cc_watch_queue', []),
    readJsonKey('cc_watch_alerts', []),
    readJsonKey('cc_livetv_favs', []),
    readJsonKey('cc_livetv_order', []),
    readJsonKey('cc_profiles', [{ id: 'default', name: 'Ana Profil', color: '#dc1a28' }]),
    api.dbGet('cc_active_profile').catch(() => 'default'),
    api.downloadList().catch(() => []),
    api.localFoldersGet().catch(() => []),
    api.localLibGetCached().catch(() => []),
    api.traktStatus().catch(() => ({ connected: false, username: '', client_id: '' })),
  ]);

  state.config = { ...DEFAULT_CONFIG, ...(cfg || {}) };
  state.subOffsets = offsets || {};
  state.session = session;
  state.crimsonAccount = crimsonAccount || { signed_in: false, username: '', mode: 'none', rev: 0, last_sync_at: 0 };
  state.addons = Array.isArray(addons) ? addons : [];
  state.disabledAddons = Array.isArray(disabledAddons) ? disabledAddons : [];
  state.dismissedCw = Array.isArray(dismissedCw) ? dismissedCw : [];
  state.hiddenLibIds = Array.isArray(hiddenLibIds) ? hiddenLibIds : [];
  state.watchedLocal = (watchedLocal && typeof watchedLocal === 'object') ? watchedLocal : {};
  state.sourcePrefs = (sourcePrefs && typeof sourcePrefs === 'object') ? sourcePrefs : {};
  state.localFolders = Array.isArray(localFolders) ? localFolders : [];
  state.localItems = Array.isArray(localItems) ? localItems : [];
  state.traktStatus = traktStatus || { connected: false, username: '', client_id: '' };
  state.watchQueue = Array.isArray(watchQueue) ? watchQueue : [];
  state.watchAlerts = Array.isArray(watchAlerts) ? watchAlerts : [];
  state.liveTvFavs = Array.isArray(liveTvFavs) ? liveTvFavs : [];
  state.liveTvOrder = Array.isArray(liveTvOrder) ? liveTvOrder : [];
  state.profiles = Array.isArray(profiles) && profiles.length ? profiles : [{ id: 'default', name: 'Ana Profil', color: '#dc1a28' }];
  state.activeProfileId = activeProf || 'default';
  state.offlineDownloads = Array.isArray(downloads) ? downloads : [];

  await loadProfileScopedState();
  applyThemePalette(state.config.palette);
  api.discordSetEnabled(!!state.config.discordRpc);
  renderTopbarAvatar();
}

export function renderTopbarAvatar() {
  const btn = document.getElementById('btn-profile');
  const img = document.getElementById('topbar-avatar-img');
  const letter = document.getElementById('topbar-avatar-letter');
  if (!img || !letter) return;
  const activeP = (state.profiles || []).find(p => p.id === state.activeProfileId) || state.profiles?.[0];
  if (btn) {
    btn.title = `${activeP?.name || 'Ana Profil'} — Profil Değiştir / Düzenle`;
    btn.style.background = activeP?.color || 'var(--crimson)';
  }
  const src = state.avatar || (state.activeProfileId === 'default' ? state.session?.avatar : null);
  if (src) {
    img.src = src;
    img.classList.remove('hidden');
    letter.classList.add('hidden');
  } else {
    img.classList.add('hidden');
    letter.classList.remove('hidden');
    letter.textContent = (activeP?.name?.[0] || state.session?.email?.[0] || 'C').toUpperCase();
  }
}

/**
 * Enhances a horizontal strip (.episodes-track / .row-track) with:
 * - Zero clunky scrollbar drag bar (hidden via CSS)
 * - Silky rAF-interpolated mouse-wheel horizontal scrolling (releases at start/end edges so vertical page scroll never traps)
 * - Floating translucent Left / Right edge arrow buttons on hover
 */
export function enhanceHorizontalTrack(trackEl, { wheelHorizontal = false } = {}) {
  if (!trackEl || trackEl.dataset.hEnhanced === '1') return;
  trackEl.dataset.hEnhanced = '1';

  const parent = trackEl.parentNode;
  if (!parent) return;

  const wrap = document.createElement('div');
  wrap.className = 'h-track-wrap';
  parent.insertBefore(wrap, trackEl);
  wrap.appendChild(trackEl);

  const mkArrow = (dir) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `h-track-arrow ${dir < 0 ? 'left' : 'right'} is-edge`;
    btn.title = dir < 0 ? 'Sola Kaydır' : 'Sağa Kaydır';
    btn.innerHTML = dir < 0
      ? `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 18 9 12 15 6"/></svg>`
      : `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="9 18 15 12 9 6"/></svg>`;
    return btn;
  };

  const leftBtn = mkArrow(-1);
  const rightBtn = mkArrow(1);
  wrap.appendChild(leftBtn);
  wrap.appendChild(rightBtn);

  const syncEdges = () => {
    const maxScroll = Math.max(0, trackEl.scrollWidth - trackEl.clientWidth);
    const hasOverflow = maxScroll > 6;
    leftBtn.classList.toggle('is-edge', !hasOverflow || trackEl.scrollLeft <= 3);
    rightBtn.classList.toggle('is-edge', !hasOverflow || trackEl.scrollLeft >= maxScroll - 3);
  };

  let targetX = trackEl.scrollLeft;
  let rafId = 0;

  const stepSmooth = () => {
    const diff = targetX - trackEl.scrollLeft;
    if (Math.abs(diff) < 0.8) {
      trackEl.scrollLeft = targetX;
      rafId = 0;
      syncEdges();
      return;
    }
    trackEl.scrollLeft += diff * 0.24;
    syncEdges();
    rafId = requestAnimationFrame(stepSmooth);
  };

  const glideBy = (deltaPx) => {
    const maxScroll = Math.max(0, trackEl.scrollWidth - trackEl.clientWidth);
    if (!rafId) targetX = trackEl.scrollLeft;
    targetX = Math.max(0, Math.min(maxScroll, targetX + deltaPx));
    const prevBehavior = trackEl.style.scrollBehavior;
    trackEl.style.scrollBehavior = 'auto';
    if (!rafId) {
      rafId = requestAnimationFrame(() => {
        stepSmooth();
        if (!rafId) trackEl.style.scrollBehavior = prevBehavior;
      });
    }
  };

  leftBtn.onclick = (e) => {
    e.stopPropagation();
    const jump = Math.max(460, Math.round(trackEl.clientWidth * 0.78));
    glideBy(-jump);
  };
  rightBtn.onclick = (e) => {
    e.stopPropagation();
    const jump = Math.max(460, Math.round(trackEl.clientWidth * 0.78));
    glideBy(jump);
  };

  trackEl.addEventListener('wheel', (e) => {
    const maxScroll = trackEl.scrollWidth - trackEl.clientWidth;
    if (maxScroll <= 6) return;

    // Honor native horizontal trackpad gestures directly
    if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && Math.abs(e.deltaX) > 2) return;

    const useWheel = wheelHorizontal || e.shiftKey;
    if (!useWheel) return;

    const dy = e.deltaY;
    if (!dy) return;
    const atLeft = (rafId ? targetX : trackEl.scrollLeft) <= 2;
    const atRight = (rafId ? targetX : trackEl.scrollLeft) >= maxScroll - 2;

    // Release back to normal vertical page scroll once at either end so user is never trapped!
    if ((dy < 0 && atLeft) || (dy > 0 && atRight)) return;

    e.preventDefault();
    glideBy(dy * 1.65);
  }, { passive: false });

  trackEl.addEventListener('scroll', syncEdges, { passive: true });
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(syncEdges);
    ro.observe(trackEl);
  }
  requestAnimationFrame(syncEdges);
  setTimeout(syncEdges, 220);
}
