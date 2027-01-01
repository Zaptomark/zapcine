import { api, listen } from './api.js';
import {
  state, escHtml, toast, playUiSound, calcEndTime, parseRuntimeMinutes, fmtTime,
  setAmbilightForGenres, trGenre, saveJsonKey, toggleWatchQueue, toggleWatchAlert,
  requestTurkishTranslations, rememberSourcePreference, filterAndRankStreams,
  getStreamHealth, markStreamDead, scheduleAutoVaultSync, enhanceHorizontalTrack,
} from './store.js';
import {
  videoIdOf, getSeriesProgressInfo, getMovieProgressInfo,
  toggleEpisodeWatched, markSeasonWatched, markUpToEpisodeWatched, toggleMovieWatched,
} from './watched.js';
import { posterCardHtml, attachPosterCardEvents } from './home.js';
import { mountNativeTrailer } from './trailer.js';

let trailerMuted = true;
let trailerVolume = 70;
let trailerFocus = false;
let detailTrailerCtrl = null;
let currentSeason = 1;
let streamQualityFilter = 'all'; // 'all' | '4K' | '2K' | '1080p'
let streamRdOnly = false;
let streamHdrOnly = false;
let streamTrOnly = false;
let streamIgnoreLangFilter = false;
let streamHideBroken = true;
let streamProbing = false;
let activeProbeToken = 0;
let maxSizeGbFilter = 0; // 0 = no limit (optional filter only!), 15, 30
let showOriginalEnDesc = false;
let trSynopsisCache = {};
let extrasVideosCache = {};

let activeStreamReqId = '';
let streamLoadingDone = true;
let streamTimings = [];
let streamFromCache = false;
let activeDrawerContext = null; // { mediaType, streamId, titleLabel, callbacks }
let eventsBound = false;
let drawDetailRef = null;
let refreshProgressRef = null;

export function refreshActiveDetailProgress(followNext = false) {
  if (state.route === 'detail' && refreshProgressRef) {
    refreshProgressRef(followNext);
  }
}

function ensureDetailListeners() {
  if (eventsBound) return;
  eventsBound = true;

  listen('streams-chunk', (payload) => {
    if (!payload || payload.request_id !== activeStreamReqId) return;
    state.currentStreams = payload.streams || [];
    streamLoadingDone = !!payload.done;
    streamFromCache = !!payload.from_cache;
    if (payload.timing) {
      streamTimings.push(payload.timing);
    }
    if (activeDrawerContext) {
      renderWatchDrawerContent(activeDrawerContext);
      if (streamLoadingDone && state.config.streamAutoProbe !== false) {
        triggerLiveStreamProbe(activeDrawerContext, false);
      }
    }
  });

  listen('meta-ratings-ready', (payload) => {
    if (!payload || !state.currentMeta || state.currentMeta.id !== payload.id) return;
    if (Array.isArray(payload.tvmazeEpisodes)) {
      state.currentMeta.tvmazeEpisodes = payload.tvmazeEpisodes;
    }
    if (Array.isArray(payload.tvmazeSeasons)) {
      state.currentMeta.tvmazeSeasons = payload.tvmazeSeasons;
    }
    if (payload.showStatus) {
      state.currentMeta.showStatus = payload.showStatus;
    }
    mergeTvmazeScheduleIntoMeta(state.currentMeta);
    if (refreshProgressRef) refreshProgressRef(false);
    else drawDetailRef?.();
  });
}

const TR_MONTHS_SHORT = ['Oca', 'Şub', 'Mar', 'Nis', 'May', 'Haz', 'Tem', 'Ağu', 'Eyl', 'Eki', 'Kas', 'Ara'];
const TR_MONTHS_FULL = ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'];

function parseReleaseMs(dateStr) {
  if (!dateStr) return 0;
  const s = String(dateStr).trim();
  const dateOnly = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (dateOnly) {
    return new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]), 12, 0, 0).getTime();
  }
  const ts = Date.parse(s);
  return Number.isFinite(ts) ? ts : 0;
}

function getEpReleaseStr(ep) {
  return ep?.airstamp || ep?.released || ep?.airdate || ep?.firstAired || '';
}

function isEpisodeUpcoming(ep) {
  const ms = parseReleaseMs(getEpReleaseStr(ep));
  return ms > Date.now();
}

function formatTrDate(dateStr, short = true) {
  const ms = parseReleaseMs(dateStr);
  if (!ms) return '';
  const d = new Date(ms);
  const day = d.getDate();
  const month = (short ? TR_MONTHS_SHORT : TR_MONTHS_FULL)[d.getMonth()];
  const year = d.getFullYear();
  const curYear = new Date().getFullYear();
  return short && year === curYear ? `${day} ${month}` : `${day} ${month} ${year}`;
}

function formatCountdownTr(dateStr) {
  const ms = parseReleaseMs(dateStr);
  if (!ms) return '';
  const diffMs = ms - Date.now();
  if (diffMs <= 0) return 'Bugün';
  const hrs = diffMs / 3600000;
  if (hrs < 24) return 'Bugün';
  const days = Math.ceil(diffMs / 86400000);
  if (days === 1) return 'Yarın';
  if (days < 60) return `${days} gün sonra`;
  const months = Math.round(days / 30);
  if (months < 12) return `${months} ay sonra`;
  const years = (days / 365).toFixed(1).replace(/\.0$/, '');
  return `${years} yıl sonra`;
}

function mergeTvmazeScheduleIntoMeta(meta) {
  if (!meta || meta.type !== 'series') return;
  if (!Array.isArray(meta.videos)) meta.videos = [];
  if (!Array.isArray(meta.tvmazeEpisodes) || !meta.tvmazeEpisodes.length) return;

  const byKey = new Map();
  for (const v of meta.videos) {
    const s = Number(v.season || 0);
    const e = Number(v.episode ?? v.number ?? 0);
    if (s > 0 && e > 0) byKey.set(`${s}:${e}`, v);
  }

  for (const te of meta.tvmazeEpisodes) {
    const s = Number(te.season || 0);
    const e = Number(te.number ?? te.episode ?? 0);
    if (s <= 0 || e <= 0) continue;
    const key = `${s}:${e}`;
    const existing = byKey.get(key);
    const tvRating = te.rating?.average ? String(te.rating.average) : null;
    const tvDate = te.airstamp || te.airdate || null;
    const tvThumb = te.thumbnail || te.image?.medium || te.image?.original || null;
    const tvSummary = typeof te.summary === 'string'
      ? te.summary.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim()
      : '';

    if (existing) {
      const curR = parseFloat(existing.rating);
      if ((!curR || curR <= 0) && tvRating) existing.rating = tvRating;
      if (tvDate && (!existing.released || parseReleaseMs(tvDate) > 0)) {
        existing.airstamp = te.airstamp || existing.airstamp;
        existing.airdate = te.airdate || existing.airdate;
        if (!existing.released) existing.released = tvDate;
      }
      if (!existing.thumbnail && tvThumb) existing.thumbnail = tvThumb;
      if (!existing.overview && !existing.description && tvSummary) existing.overview = tvSummary;
    } else {
      const newEp = {
        id: `${meta.id}:${s}:${e}`,
        season: s,
        episode: e,
        number: e,
        name: te.name || `Bölüm ${e}`,
        released: tvDate || '',
        airdate: te.airdate || '',
        airstamp: te.airstamp || '',
        rating: tvRating || '',
        thumbnail: tvThumb || '',
        overview: tvSummary,
      };
      meta.videos.push(newEp);
      byKey.set(key, newEp);
    }
  }
}

function formatRuntimeTr(mins, raw) {
  if (mins >= 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `${h} sa ${m} dk` : `${h} sa`;
  }
  if (mins > 0) return `${mins} dk`;
  return raw || '';
}

const SVG_VOL_OFF = `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`;
const SVG_VOL_ON = `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;

export function clearDetailBackground() {
  document.body.classList.remove('cc-trailer-focus');
  trailerFocus = false;
  drawDetailRef = null;
  refreshProgressRef = null;
  if (detailTrailerCtrl) {
    detailTrailerCtrl.destroy();
    detailTrailerCtrl = null;
  }
  const bgLayer = document.getElementById('detail-bg-layer');
  const wrap = document.getElementById('detail-trailer-wrap');
  if (wrap) {
    wrap.innerHTML = '';
    wrap.classList.remove('playing');
  }
  if (bgLayer) bgLayer.classList.add('hidden');
  closeWatchDrawer();
}

async function setupDetailTrailer(meta) {
  if (detailTrailerCtrl) {
    detailTrailerCtrl.destroy();
    detailTrailerCtrl = null;
  }
  const bgLayer = document.getElementById('detail-bg-layer');
  const bgImg = document.getElementById('detail-bg-img');
  const wrap = document.getElementById('detail-trailer-wrap');
  if (!bgLayer || !bgImg || !wrap) return;

  bgLayer.classList.remove('hidden');
  bgImg.src = meta.background || meta.poster || `https://images.metahub.space/background/medium/${meta.id}/img`;
  wrap.innerHTML = '';
  wrap.classList.remove('playing');

  const imdbId = String(meta.id || '').startsWith('tt') ? meta.id : null;
  const ytId = meta.trailers?.[0]?.source || meta.trailerStreams?.[0]?.ytId || null;
  if (!imdbId && !ytId) return;

  trailerMuted = true;
  detailTrailerCtrl = await mountNativeTrailer(wrap, {
    imdbId,
    ytId,
    muted: true,
    volume: trailerVolume,
    startAtSec: 0,
    showTurkishVtt: true,
  });
}

export function closeWatchDrawer() {
  activeStreamReqId = '';
  activeProbeToken++;
  streamProbing = false;
  activeDrawerContext = null;
  document.getElementById('watch-drawer')?.classList.add('hidden');
  document.getElementById('watch-drawer-backdrop')?.classList.add('hidden');
}

async function triggerLiveStreamProbe(ctx, forceManual = false) {
  if (!ctx || !activeDrawerContext || activeDrawerContext !== ctx) return;
  const baseId = state.currentMeta?.id || String(ctx.streamId).split(':')[0];
  const { streams: candidates } = filterAndRankStreams(state.currentStreams || [], baseId, {
    quality: streamQualityFilter,
    onlyRd: streamRdOnly,
    hdrOnly: streamHdrOnly,
    trOnly: streamTrOnly,
    maxGb: maxSizeGbFilter,
    ignoreLangFilter: streamIgnoreLangFilter,
    hideBroken: false,
  });

  const urls = [];
  const seen = new Set();
  for (const s of candidates) {
    if (!s?.url || s.is_broken) continue;
    if (!s.url.startsWith('http://') && !s.url.startsWith('https://')) continue;
    if (seen.has(s.url)) continue;
    if (!forceManual && state.streamHealth?.[s.url]) continue;
    seen.add(s.url);
    urls.push(s.url);
    if (urls.length >= 16) break;
  }

  if (!urls.length) {
    if (forceManual) toast('Görünen kaynakların tümü zaten test edildi');
    return;
  }

  const token = ++activeProbeToken;
  streamProbing = true;
  renderWatchDrawerContent(ctx);

  try {
    const res = await api.probeStreams(urls);
    if (res && typeof res === 'object') {
      if (!state.streamHealth) state.streamHealth = {};
      for (const [u, info] of Object.entries(res)) {
        state.streamHealth[u] = info;
      }
    }
  } catch {}

  if (token !== activeProbeToken) return;
  streamProbing = false;
  if (activeDrawerContext === ctx) {
    renderWatchDrawerContent(ctx);
  }
}

export async function openWatchDrawer(mediaType, streamId, titleLabel, callbacks, forceRefresh = false, startAtSec = 0) {
  ensureDetailListeners();
  const drawer = document.getElementById('watch-drawer');
  const backdrop = document.getElementById('watch-drawer-backdrop');
  if (!drawer || !backdrop) return;

  backdrop.classList.remove('hidden');
  drawer.classList.remove('hidden');
  backdrop.onclick = closeWatchDrawer;

  // Initialize drawer filters from user's Settings preferences!
  streamQualityFilter = state.config.streamDefaultQuality || 'all';
  streamRdOnly = !!state.config.streamOnlyRdCached;
  streamHdrOnly = false;
  streamTrOnly = false;
  streamIgnoreLangFilter = false;
  streamHideBroken = state.config.streamHideBroken !== false;
  streamProbing = false;
  activeProbeToken++;
  maxSizeGbFilter = Number(state.config.streamMaxSizeGb || 0);
  streamTimings = [];
  streamLoadingDone = false;
  streamFromCache = false;
  state.currentStreams = [];

  const reqId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  activeStreamReqId = reqId;
  activeDrawerContext = { mediaType, streamId, titleLabel, callbacks, startAtSec };

  renderWatchDrawerContent(activeDrawerContext);

  try {
    const initial = await api.fetchStreamsProgressive(reqId, mediaType, streamId, forceRefresh);
    if (activeStreamReqId !== reqId) return;
    if (initial?.done) {
      state.currentStreams = initial.streams || [];
      streamLoadingDone = true;
      streamFromCache = !!initial.from_cache;
      renderWatchDrawerContent(activeDrawerContext);
      if (state.config.streamAutoProbe !== false) {
        triggerLiveStreamProbe(activeDrawerContext, false);
      }
    }
  } catch (e) {
    streamLoadingDone = true;
    drawer.querySelector('.drawer-list').innerHTML = `<div style="color:#fda4af">Kaynaklar çekilemedi: ${escHtml(e)}</div>`;
  }
}

function parseSizeGb(sizeLabel) {
  if (!sizeLabel) return 0;
  const m = String(sizeLabel).match(/(\d+(?:\.\d+)?)\s*(GB|MB)/i);
  if (!m) return 0;
  const v = parseFloat(m[1]);
  return m[2].toUpperCase() === 'GB' ? v : v / 1024;
}

function renderWatchDrawerContent(ctx) {
  const drawer = document.getElementById('watch-drawer');
  if (!drawer || !ctx) return;

  const { mediaType, streamId, titleLabel, callbacks, startAtSec = 0 } = ctx;
  const baseId = state.currentMeta?.id || String(streamId).split(':')[0];
  const rawCount = (state.currentStreams || []).length;
  const { streams: filtered, hiddenByLangCount, hiddenByBrokenCount, totalAfterDedupe } = filterAndRankStreams(
    state.currentStreams || [],
    baseId,
    {
      quality: streamQualityFilter,
      onlyRd: streamRdOnly,
      hdrOnly: streamHdrOnly,
      trOnly: streamTrOnly,
      maxGb: maxSizeGbFilter,
      ignoreLangFilter: streamIgnoreLangFilter,
      hideBroken: streamHideBroken,
    },
  );

  const okTimings = streamTimings.filter(t => t.ok && t.count > 0).slice(0, 4);
  const hiddenNotes = [
    hiddenByBrokenCount > 0 ? `${hiddenByBrokenCount} bozuk gizli` : null,
    hiddenByLangCount > 0 ? `${hiddenByLangCount} yabancı dil gizli` : null,
    streamProbing ? 'canlı test ediliyor...' : null,
  ].filter(Boolean).join(' · ');

  const statusLine = streamFromCache
    ? `Önbellekten yüklendi · ${filtered.length}/${totalAfterDedupe} kaynak${hiddenNotes ? ` · ${hiddenNotes}` : ''}`
    : !streamLoadingDone
      ? `Canlı akıyor (${filtered.length} uygun / ${rawCount} toplam) · Diğer eklentiler taranıyor...`
      : `${filtered.length} uygun kaynak${hiddenNotes ? ` · ${hiddenNotes}` : ''}${!hiddenNotes && okTimings.length ? ' · ' + okTimings.map(t => `${t.addon_name} (${t.ms}ms)`).join(', ') : ''}`;

  drawer.innerHTML = `
    <div class="drawer-head">
      <div style="min-width:0;flex:1">
        <div style="font-size:15.5px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(titleLabel)}</div>
        <div style="font-size:11.5px;color:${streamFromCache && !streamProbing ? '#34d399' : 'var(--text-muted)'};margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(statusLine)}</div>
      </div>
      <div style="display:flex;gap:6px;flex-shrink:0">
        <button class="icon-btn ${streamProbing ? 'probing' : ''}" style="width:32px;height:32px" id="drawer-probe-btn" title="Görünen Kaynakları Canlı Test Et (Çalışmayanları Ayıkla)">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
        </button>
        <button class="icon-btn" style="width:32px;height:32px" id="drawer-settings-btn" title="Kaynak &amp; Dil Ayarları">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>
        </button>
        <button class="icon-btn" style="width:32px;height:32px" id="drawer-refresh-btn" title="Yeniden Tara">↻</button>
        <button class="icon-btn" style="width:32px;height:32px" id="drawer-close-btn">✕</button>
      </div>
    </div>
    <div class="drawer-filters">
      ${[
        ['all', 'Tümü'],
        ['4K', '4K UHD'],
        ['2K', '2K QHD'],
        ['1080p', '1080p'],
      ].map(([k, lbl]) => `
        <button class="bento-tab ${streamQualityFilter === k ? 'active' : ''}" style="padding:4px 10px;font-size:11px" data-qfilter="${k}">${lbl}</button>
      `).join('')}
      <button class="bento-tab ${streamRdOnly ? 'active' : ''}" style="padding:4px 10px;font-size:11px" id="f-rd-only">RD+</button>
      <button class="bento-tab ${streamHdrOnly ? 'active' : ''}" style="padding:4px 10px;font-size:11px" id="f-hdr-only">HDR / DV</button>
      <button class="bento-tab ${streamTrOnly ? 'active' : ''}" style="padding:4px 10px;font-size:11px" id="f-tr-only">TR</button>
      <button class="bento-tab ${maxSizeGbFilter === 15 ? 'active' : ''}" style="padding:4px 9px;font-size:11px" data-gb-limit="15">&lt; 15 GB</button>
      <button class="bento-tab ${maxSizeGbFilter === 30 ? 'active' : ''}" style="padding:4px 9px;font-size:11px" data-gb-limit="30">&lt; 30 GB</button>
      <button class="bento-tab ${streamHideBroken ? 'active' : ''}" style="padding:4px 9px;font-size:11px" id="f-hide-broken" title="Çalışmayan, önbelleksiz veya 404/hata dönen kaynakları gizler">Sağlam${hiddenByBrokenCount > 0 ? ` (${hiddenByBrokenCount})` : ''}</button>
      <button class="bento-tab ${!streamIgnoreLangFilter ? 'active' : ''}" style="padding:4px 9px;font-size:11px" id="f-lang-guard" title="Ayarlardaki izinli dil filtresi (İspanyolca/Rusça dublajları gizler)">Dil Filtresi</button>
    </div>
    <div class="drawer-list" id="drawer-stream-list">
      ${!filtered.length && !streamLoadingDone
        ? Array.from({ length: 4 }).map(() => `<div class="skeleton" style="height:76px;flex-shrink:0"></div>`).join('')
        : !filtered.length
          ? `<div style="color:var(--text-muted);font-size:13px;padding:18px 6px;display:flex;flex-direction:column;gap:10px">
              <div>
                ${!state.addons.length
                  ? 'Henüz kurulu stream eklentin yok. Sol menüden Eklentiler mağazasından kurabilirsin.'
                  : 'Aktif filtrelere uygun çalışan kaynak bulunamadı.'}
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap">
                ${streamQualityFilter !== 'all' ? `<button class="btn btn-sm" id="f-reset-q">Tüm Çözünürlükleri Göster</button>` : ''}
                ${streamRdOnly ? `<button class="btn btn-sm" id="f-reset-rd">RD+ Dışındakileri de Göster</button>` : ''}
                ${hiddenByBrokenCount > 0 ? `<button class="btn btn-sm" id="f-show-broken">Gizlenen ${hiddenByBrokenCount} Çalışmayan Kaynağı Göster</button>` : ''}
                ${hiddenByLangCount > 0 ? `<button class="btn btn-sm" id="f-show-foreign">Gizlenen ${hiddenByLangCount} Yabancı Dil Kaynağını Göster</button>` : ''}
              </div>
            </div>`
          : filtered.slice(0, 80).map((s, idx) => {
            const h = getStreamHealth(s);
            const isDead = h?.status === 'dead';
            const isOk = h?.status === 'ok';
            const isSlow = h?.status === 'slow';
            return `
            <div class="stream-card ${s._prefMatch ? 'pref-match' : ''} ${isDead ? 'dead' : ''}" data-stream-idx="${idx}">
              <div class="stream-top">
                <div class="stream-badges">
                  ${s._prefMatch ? `<span class="sbadge pref">Tercihin</span>` : ''}
                  ${isDead ? `<span class="sbadge dead">Bozuk${h.reason ? ` · ${escHtml(h.reason)}` : ''}</span>` : ''}
                  ${isOk ? `<span class="sbadge alive" title="Canlı Rust HTTP testi doğrulandı"><span class="alive-dot"></span>${h.latency_ms}ms</span>` : ''}
                  ${isSlow ? `<span class="sbadge meta" title="Sunucu yavaş yanıt verdi">${h.latency_ms}ms</span>` : ''}
                  ${s.is_rd_cached ? `<span class="sbadge rd">RD+</span>` : ''}
                  <span class="sbadge ${s.quality === '4K' ? 'q4k' : s.quality === '2K' ? 'q2k' : 'q1080'}">${escHtml(s.quality)}</span>
                  ${s.is_dv ? `<span class="sbadge hdr">DV</span>` : s.is_hdr ? `<span class="sbadge hdr">HDR</span>` : ''}
                  ${s.is_atmos ? `<span class="sbadge meta">ATMOS</span>` : ''}
                  ${s.size_label ? `<span class="sbadge meta">${escHtml(s.size_label)}</span>` : ''}
                  ${s.seeders != null ? `<span class="sbadge meta">${s.seeders} peer</span>` : ''}
                  ${s.lang_badge ? `<span class="sbadge ${s.is_foreign_dub ? 'warn' : 'tr'}">${escHtml(s.lang_badge)}</span>` : ''}
                </div>
                <div style="display:flex;align-items:center;gap:6px">
                  <span class="stream-addon">${escHtml(s.addon_name)}</span>
                  ${s.url && !isDead ? `<button class="icon-btn" style="width:26px;height:26px" data-dl-idx="${idx}" title="Çevrimdışı İndir"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg></button>` : ''}
                </div>
              </div>
              <div class="stream-title">${escHtml(s.filename || s.title || s.name)}</div>
            </div>
          `;
          }).join('')}
    </div>
  `;

  drawer.querySelector('#drawer-close-btn').onclick = closeWatchDrawer;
  drawer.querySelector('#drawer-probe-btn').onclick = () => {
    triggerLiveStreamProbe(ctx, true);
  };
  drawer.querySelector('#drawer-settings-btn').onclick = () => {
    closeWatchDrawer();
    clearDetailBackground();
    callbacks.navigate?.('settings');
  };
  drawer.querySelector('#drawer-refresh-btn').onclick = () => {
    openWatchDrawer(mediaType, streamId, titleLabel, callbacks, true, startAtSec);
  };
  const rerenderAndMaybeProbe = () => {
    renderWatchDrawerContent(ctx);
    if (streamLoadingDone && state.config.streamAutoProbe !== false) {
      triggerLiveStreamProbe(ctx, false);
    }
  };
  drawer.querySelectorAll('[data-qfilter]').forEach(btn => {
    btn.onclick = () => {
      streamQualityFilter = btn.dataset.qfilter;
      rerenderAndMaybeProbe();
    };
  });
  drawer.querySelector('#f-rd-only').onclick = () => { streamRdOnly = !streamRdOnly; rerenderAndMaybeProbe(); };
  drawer.querySelector('#f-hdr-only').onclick = () => { streamHdrOnly = !streamHdrOnly; rerenderAndMaybeProbe(); };
  drawer.querySelector('#f-tr-only').onclick = () => { streamTrOnly = !streamTrOnly; rerenderAndMaybeProbe(); };
  drawer.querySelector('#f-hide-broken').onclick = () => { streamHideBroken = !streamHideBroken; renderWatchDrawerContent(ctx); };
  drawer.querySelector('#f-lang-guard').onclick = () => { streamIgnoreLangFilter = !streamIgnoreLangFilter; rerenderAndMaybeProbe(); };
  drawer.querySelector('#f-reset-q')?.addEventListener('click', () => { streamQualityFilter = 'all'; rerenderAndMaybeProbe(); });
  drawer.querySelector('#f-reset-rd')?.addEventListener('click', () => { streamRdOnly = false; rerenderAndMaybeProbe(); });
  drawer.querySelector('#f-show-broken')?.addEventListener('click', () => { streamHideBroken = false; renderWatchDrawerContent(ctx); });
  drawer.querySelector('#f-show-foreign')?.addEventListener('click', () => { streamIgnoreLangFilter = true; rerenderAndMaybeProbe(); });
  drawer.querySelectorAll('[data-gb-limit]').forEach(btn => {
    btn.onclick = () => {
      const lim = Number(btn.dataset.gbLimit);
      maxSizeGbFilter = maxSizeGbFilter === lim ? 0 : lim;
      rerenderAndMaybeProbe();
    };
  });
  drawer.querySelectorAll('[data-dl-idx]').forEach(btn => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      const s = filtered[Number(btn.dataset.dlIdx)];
      if (!s?.url) return;
      try {
        const item = await api.downloadStart(
          state.currentMeta?.id || streamId,
          mediaType,
          titleLabel,
          state.currentMeta?.poster || '',
          s.quality || 'HD',
          s.url,
        );
        state.offlineDownloads.unshift(item);
        toast(`⬇ Çevrimdışı indirme başladı (Rust 4-Parça): ${titleLabel}`);
      } catch (err) {
        toast('İndirme hatası: ' + err);
      }
    };
  });
  drawer.querySelectorAll('[data-stream-idx]').forEach(card => {
    card.onclick = () => {
      const stream = filtered[Number(card.dataset.streamIdx)];
      if (!stream) return;
      rememberSourcePreference(state.currentMeta?.id || baseId, stream);
      closeWatchDrawer();
      clearDetailBackground();
      callbacks.startPlayback({
        meta: state.currentMeta,
        episode: state.selectedEpisode,
        stream,
        streamId,
        startAtSec,
      });
    };
  });
}

async function handleQuickPlay(mediaType, streamId, callbacks, startAtSec = 0) {
  toast('Sağlam ve en uygun kaynak doğrulanıyor...');
  try {
    const baseId = state.currentMeta?.id || String(streamId).split(':')[0];
    let best = null;
    const reqId = `qp-${Date.now()}`;
    const res = await api.fetchStreamsProgressive(reqId, mediaType, streamId, false).catch(() => null);
    if (res?.streams?.length) {
      const strict = filterAndRankStreams(res.streams, baseId, {
        quality: state.config.streamDefaultQuality || 'all',
        onlyRd: !!state.config.streamOnlyRdCached,
      }).streams;
      const pool = strict.length
        ? strict
        : filterAndRankStreams(res.streams, baseId, { quality: 'all', onlyRd: false }).streams;

      if (pool.length && state.config.streamAutoProbe !== false) {
        const probeUrls = pool
          .slice(0, 4)
          .map(s => s.url)
          .filter(u => typeof u === 'string' && (u.startsWith('http://') || u.startsWith('https://')));
        if (probeUrls.length) {
          const healthMap = await api.probeStreams(probeUrls).catch(() => ({}));
          if (healthMap && typeof healthMap === 'object') {
            if (!state.streamHealth) state.streamHealth = {};
            Object.assign(state.streamHealth, healthMap);
          }
        }
        best = pool.find(s => getStreamHealth(s)?.status !== 'dead') || pool[0] || null;
      } else {
        best = pool[0] || null;
      }
    }
    if (!best) best = await api.quickPlayStream(mediaType, streamId);
    if (!best) {
      toast('Hızlı izleme için çalışan kaynak bulunamadı');
      return;
    }
    rememberSourcePreference(baseId, best);
    clearDetailBackground();
    callbacks.startPlayback({
      meta: state.currentMeta,
      episode: state.selectedEpisode,
      stream: best,
      streamId,
      startAtSec,
    });
  } catch (e) {
    toast('Hızlı izleme hatası: ' + e);
  }
}

export async function renderDetail(mediaType, id, callbacks, opts = {}) {
  ensureDetailListeners();
  const el = document.getElementById('view-detail');
  if (!el) return;

  state.currentDetailParams = { mediaType, id };
  state.selectedEpisode = null;

  // Immediate skeleton only if not cached
  el.innerHTML = `<div style="padding:120px 0;color:var(--text-muted);font-size:15px">İçerik yükleniyor...</div>`;

  // Start prefetching movie streams IN PARALLEL with meta fetch!
  if (mediaType === 'movie') {
    api.prefetch(mediaType, id, true);
  }

  let meta;
  try {
    const res = await api.fetchMeta(mediaType, id);
    meta = res?.meta;
  } catch (e) {
    el.innerHTML = `<div style="color:#fda4af;padding:60px 0">Detay yüklenemedi: ${escHtml(e)}</div>`;
    return;
  }
  if (!meta) {
    el.innerHTML = `<div style="color:var(--text-muted);padding:60px 0">İçerik bilgisi bulunamadı.</div>`;
    return;
  }

  if (state.route !== 'detail' || state.currentDetailParams?.id !== id) return;
  state.currentMeta = meta;
  setAmbilightForGenres(meta.genres || []);
  setupDetailTrailer(meta);
  if (state.config.discordRpc !== false) {
    const posterUrl = meta.poster || (String(meta.id || '').startsWith('tt') ? `https://images.metahub.space/poster/medium/${meta.id}/img` : null);
    const yr = (meta.releaseInfo || '').toString().slice(0, 4);
    const bits = [
      meta.imdbRating ? `★ IMDb ${meta.imdbRating}` : null,
      yr || null,
      'Detay inceliyor',
    ].filter(Boolean);
    const hoverLbl = `${meta.name || 'ZapCine'}${meta.imdbRating ? ` · ★ IMDb ${meta.imdbRating}` : ''}`;
    api.discordSetBrowsing(meta.name || 'ZapCine', bits.join(' · '), posterUrl, meta.id, hoverLbl);
  }

  mergeTvmazeScheduleIntoMeta(meta);

  const isSeries = meta.type === 'series' && (
    (Array.isArray(meta.videos) && meta.videos.length > 0) ||
    (Array.isArray(meta.tvmazeSeasons) && meta.tvmazeSeasons.length > 0)
  );
  const initialSeasons = isSeries
    ? [...new Set([
        ...(meta.videos || []).map(v => Number(v.season || 0)),
        ...(meta.tvmazeSeasons || []).map(s => Number(s.number || 0)),
      ].filter(s => s > 0))].sort((a, b) => a - b)
    : [];

  let seriesProgress = isSeries ? await getSeriesProgressInfo(meta) : null;
  let movieProgress = !isSeries ? getMovieProgressInfo(meta) : null;

  if (initialSeasons.length) {
    const targetEp = seriesProgress?.activeEp || (meta.videos || []).find(v => Number(v.season) === initialSeasons[0]);
    currentSeason = targetEp ? Number(targetEp.season) : initialSeasons[0];
    if (targetEp) {
      state.selectedEpisode = targetEp;
      api.prefetch(meta.type, `${meta.id}:${targetEp.season}:${targetEp.episode ?? targetEp.number}`, true);
    }
  }
  let shouldScrollToActive = true;

  const runtimeMin = parseRuntimeMinutes(meta.runtime);
  const endTime = runtimeMin > 0 ? calcEndTime(runtimeMin * 60) : null;
  const inLib = (state.library || []).some(x => x._id === meta.id && !x.removed);
  const diaryEntry = state.diary?.[meta.id];
  const castList = [...(meta.director || []).slice(0, 2), ...(meta.cast || []).slice(0, 6)];
  const hasTrailer = Boolean(meta.trailers?.[0]?.source || meta.trailerStreams?.[0]?.ytId);
  showOriginalEnDesc = false;

  // B1: Compute local "Bunu Sevenler Şunları da Sevdi" Similar Titles instantly
  const metaGenres = new Set((meta.genres || []).map(g => g.toLowerCase()));
  const catalogPool = meta.type === 'series'
    ? [...(state.catalogCache.popularSeries || []), ...(state.catalogCache.topSeries || [])]
    : [...(state.catalogCache.popularMovies || []), ...(state.catalogCache.topMovies || [])];
  const seenSim = new Set([meta.id]);
  const similarItems = catalogPool
    .filter(x => x.id && !seenSim.has(x.id) && seenSim.add(x.id))
    .map(x => {
      const overlap = (x.genres || []).filter(g => metaGenres.has(g.toLowerCase())).length;
      return { x, score: overlap * 10 + (parseFloat(x.imdbRating) || 0) };
    })
    .filter(o => o.score >= 10)
    .sort((a, b) => b.score - a.score)
    .slice(0, 12)
    .map(o => o.x);

  // Background fetch Official Trailers & Extras strip (IMDb GraphQL, 7d SQLite cached)
  if (String(meta.id || '').startsWith('tt') && !extrasVideosCache[meta.id]) {
    api.extrasVideosFetch(meta.id).then(vids => {
      if (Array.isArray(vids) && vids.length && state.currentMeta?.id === meta.id) {
        extrasVideosCache[meta.id] = vids;
        drawDetailRef?.();
      }
    }).catch(() => {});
  }

  // B1: Background fetch Turkish Synopsis (SQLite cached 30 days!)
  if (state.config.turkishSynopsis && meta.description && !trSynopsisCache[meta.id]) {
    api.localizeMeta(meta.id, meta.type, meta.description).then(loc => {
      if (loc?.trDescription && state.currentMeta?.id === meta.id) {
        trSynopsisCache[meta.id] = loc.trDescription;
        drawDetailRef?.();
      }
    }).catch(() => {});
  }

  const refreshProgressAndDraw = async (followNextEp = false) => {
    if (isSeries) {
      seriesProgress = await getSeriesProgressInfo(meta);
      if (followNextEp && seriesProgress?.activeEp) {
        currentSeason = Number(seriesProgress.activeEp.season);
        state.selectedEpisode = seriesProgress.activeEp;
        shouldScrollToActive = true;
      }
    } else {
      movieProgress = getMovieProgressInfo(meta);
    }
    drawDetail();
  };

  const drawDetail = () => {
    const curStreamId = isSeries && state.selectedEpisode
      ? `${meta.id}:${state.selectedEpisode.season}:${state.selectedEpisode.episode ?? state.selectedEpisode.number}`
      : meta.id;
    const curTitle = isSeries && state.selectedEpisode
      ? `${meta.name} — S${state.selectedEpisode.season} E${state.selectedEpisode.episode ?? state.selectedEpisode.number}`
      : meta.name;

    const selVid = isSeries && state.selectedEpisode ? videoIdOf(meta.id, state.selectedEpisode) : meta.id;
    const selProg = isSeries ? seriesProgress?.epProgressMap?.get(selVid) : null;
    const selResumeSec = isSeries
      ? ((selProg && selProg.timeSec > 10 && selProg.pct < 88) ? Math.floor(selProg.timeSec) : 0)
      : (movieProgress?.resumeSec || 0);

    const watchBtnLabel = isSeries && state.selectedEpisode
      ? (selResumeSec > 10
          ? `Devam Et · S${state.selectedEpisode.season} E${state.selectedEpisode.episode ?? state.selectedEpisode.number} (${fmtTime(selResumeSec)})`
          : seriesProgress?.isContinuing
            ? `Sıradaki · S${state.selectedEpisode.season} E${state.selectedEpisode.episode ?? state.selectedEpisode.number}`
            : `İzle · S${state.selectedEpisode.season} E${state.selectedEpisode.episode ?? state.selectedEpisode.number}`)
      : (selResumeSec > 10
          ? `Devam Et · ${fmtTime(selResumeSec)}`
          : movieProgress?.watched
            ? 'Tekrar İzle'
            : 'İzle');

    const directorsList = (meta.director || []).slice(0, 2);
    const actorsList = (meta.cast || []).filter(p => !directorsList.includes(p)).slice(0, 5);
    const runtimeLabel = formatRuntimeTr(runtimeMin, meta.runtime);
    const genresText = (meta.genres || []).slice(0, 3).map(g => (state.config.turkishSynopsis !== false ? trGenre(g) : g)).join(', ');
    const metaParts = [
      meta.releaseInfo ? String(meta.releaseInfo) : null,
      runtimeLabel || null,
      state.config.liveEndTime && endTime ? `Bitiş ${endTime}` : null,
      genresText || null,
    ].filter(Boolean);

    const seasonMetaMap = new Map();
    for (const sm of (meta.tvmazeSeasons || [])) {
      const n = Number(sm.number || 0);
      if (n > 0) seasonMetaMap.set(n, sm);
    }
    const seasons = isSeries
      ? [...new Set([
          ...(meta.videos || []).map(v => Number(v.season || 0)),
          ...seasonMetaMap.keys(),
        ].filter(s => s > 0))].sort((a, b) => a - b)
      : [];

    // Compute upcoming episodes & announced future seasons across the entire series
    const allUpcomingEps = isSeries
      ? (meta.videos || [])
          .filter(v => Number(v.season || 0) > 0 && isEpisodeUpcoming(v))
          .sort((a, b) => parseReleaseMs(getEpReleaseStr(a)) - parseReleaseMs(getEpReleaseStr(b)))
      : [];
    const nextUpcomingEp = allUpcomingEps[0] || null;

    const airedSeasonNums = new Set(
      (meta.videos || [])
        .filter(v => Number(v.season || 0) > 0 && !isEpisodeUpcoming(v))
        .map(v => Number(v.season))
    );
    const announcedSeasons = seasons.filter(s => !airedSeasonNums.has(s));
    const nextAnnouncedSeasonNum = announcedSeasons[0] || null;
    const nextAnnouncedSeasonMeta = nextAnnouncedSeasonNum ? seasonMetaMap.get(nextAnnouncedSeasonNum) : null;

    let heroUpcomingNote = '';
    if (nextUpcomingEp) {
      const uS = nextUpcomingEp.season;
      const uE = nextUpcomingEp.episode ?? nextUpcomingEp.number;
      const uStr = getEpReleaseStr(nextUpcomingEp);
      heroUpcomingNote = `Sıradaki Yayın: S${uS} E${uE} · ${formatTrDate(uStr, true)} (${formatCountdownTr(uStr)})`;
    } else if (nextAnnouncedSeasonNum) {
      const prem = nextAnnouncedSeasonMeta?.premiereDate;
      if (prem && parseReleaseMs(prem) > Date.now()) {
        heroUpcomingNote = `Sezon ${nextAnnouncedSeasonNum} Duyuruldu · ${formatTrDate(prem, true)} (${formatCountdownTr(prem)})`;
      } else {
        const ord = nextAnnouncedSeasonMeta?.episodeOrder ? ` · ${nextAnnouncedSeasonMeta.episodeOrder} Bölüm` : '';
        heroUpcomingNote = `Sezon ${nextAnnouncedSeasonNum} Duyuruldu${ord}`;
      }
    }

    const seasonEps = isSeries
      ? (meta.videos || [])
          .filter(v => Number(v.season) === currentSeason)
          .sort((a, b) => Number(a.episode ?? a.number ?? 0) - Number(b.episode ?? b.number ?? 0))
      : [];
    const curSeasonMeta = seasonMetaMap.get(currentSeason) || null;
    const curSeasonAiredCount = seasonEps.filter(ep => !isEpisodeUpcoming(ep)).length;
    const curSeasonUpcomingCount = seasonEps.filter(ep => isEpisodeUpcoming(ep)).length;
    const curSeasonIsAnnouncedOnly = curSeasonAiredCount === 0;
    const curSeasonPlannedTotal = Number(curSeasonMeta?.episodeOrder || 0);
    const curSeasonRemainingUnlisted = curSeasonPlannedTotal > seasonEps.length
      ? (curSeasonPlannedTotal - seasonEps.length)
      : 0;
    const curSeasonStat = isSeries ? (seriesProgress?.seasonStats?.get(currentSeason) || { watched: 0, total: curSeasonAiredCount, allWatched: false }) : null;

    const trDesc = trSynopsisCache[meta.id] || state.trTextCache[`desc:${meta.id}`];
    const displayDesc = (state.config.turkishSynopsis !== false && trDesc && !showOriginalEnDesc) ? trDesc : (meta.description || '');
    const inQueue = (state.watchQueue || []).some(x => x.id === meta.id);
    const in4kTrack = (state.watchAlerts || []).some(x => x.id === meta.id);
    const moreHasActive = Boolean(in4kTrack || diaryEntry);

    // Automatically translate visible season episode summaries into Turkish (SQLite cached!)
    if (isSeries && state.config.turkishSynopsis !== false && !showOriginalEnDesc && seasonEps.length) {
      const epPairs = seasonEps
        .filter(ep => (ep.overview || ep.description || '').trim().length > 8)
        .map(ep => {
          const epNum = ep.episode ?? ep.number ?? 0;
          return { key: `ep:${meta.id}:${ep.season}:${epNum}`, text: ep.overview || ep.description };
        });
      requestTurkishTranslations(epPairs, () => {
        if (state.route === 'detail' && state.currentMeta?.id === meta.id) {
          el.querySelectorAll('.ep-card').forEach(card => {
            const k = `ep:${meta.id}:${card.dataset.epSeason}:${card.dataset.epNum}`;
            const dEl = card.querySelector('.ep-desc');
            if (dEl && state.trTextCache[k]) dEl.textContent = state.trTextCache[k];
          });
        }
      });
    }

    el.innerHTML = `
      <div class="detail-ui-fade">
        <div class="detail-hero-box">
          ${meta.logo
            ? `<img class="detail-logo" src="${escHtml(meta.logo)}" alt="${escHtml(meta.name)}" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='block'" /><h1 class="detail-title-fallback" style="display:none">${escHtml(meta.name)}</h1>`
            : `<h1 class="detail-title-fallback">${escHtml(meta.name)}</h1>`}

          <div class="detail-meta-line">
            ${meta.imdbRating ? `
              <span class="detail-meta-imdb">
                <svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
                ${escHtml(meta.imdbRating)}
              </span>
            ` : ''}
            ${metaParts.map(p => `<span class="detail-meta-sep">·</span><span>${escHtml(p)}</span>`).join('')}
            ${isSeries && seriesProgress?.totalWatched > 0
              ? `<span class="detail-meta-sep">·</span><span class="detail-meta-watched">${seriesProgress.totalWatched}/${seriesProgress.totalEpisodes} izlendi</span>`
              : ''}
            ${heroUpcomingNote
              ? `<span class="detail-meta-sep">·</span><span class="detail-meta-upcoming">${escHtml(heroUpcomingNote)}</span>`
              : ''}
            ${!isSeries && movieProgress?.watched
              ? `<span class="detail-meta-sep">·</span><span class="detail-meta-watched">İzlendi</span>`
              : !isSeries && movieProgress?.pct > 2
                ? `<span class="detail-meta-sep">·</span><span class="detail-meta-resume">%${movieProgress.pct} izlendi</span>`
                : ''}
            ${diaryEntry ? `<span class="detail-meta-sep">·</span><span class="detail-meta-imdb">Puanın ${diaryEntry.rating}/10</span>` : ''}
          </div>

          <p class="detail-synopsis">
            ${escHtml(displayDesc)}${trDesc ? ` <button type="button" class="detail-lang-inline" id="btn-toggle-desc-lang" title="Özet Dilini Değiştir">${showOriginalEnDesc ? 'Türkçe' : 'Orijinal'}</button>` : ''}
          </p>

          ${state.config.castExplorer && (directorsList.length || actorsList.length) ? `
            <div class="detail-credits-line">
              ${directorsList.length ? `
                <span class="detail-credit-group">
                  <span class="detail-credit-lbl">Yönetmen</span>
                  ${directorsList.map(p => `<button type="button" class="detail-credit-link" data-person="${escHtml(p)}">${escHtml(p)}</button>`).join('<span class="detail-credit-comma">, </span>')}
                </span>
              ` : ''}
              ${directorsList.length && actorsList.length ? `<span class="detail-meta-sep">·</span>` : ''}
              ${actorsList.length ? `
                <span class="detail-credit-group">
                  <span class="detail-credit-lbl">Oyuncular</span>
                  ${actorsList.map(p => `<button type="button" class="detail-credit-link" data-person="${escHtml(p)}">${escHtml(p)}</button>`).join('<span class="detail-credit-comma">, </span>')}
                </span>
              ` : ''}
            </div>
          ` : ''}

          <div class="detail-actions">
            <button type="button" class="d-btn-primary" id="btn-watch-drawer">
              <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>
              <span>${escHtml(watchBtnLabel)}</span>
            </button>
            ${state.config.quickPlay ? `
              <button type="button" class="d-btn-secondary" id="btn-quick-play" title="En hızlı kaynağı anında oynat">
                <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/></svg>
                <span>Hızlı İzle</span>
              </button>
            ` : ''}

            <div class="d-action-circles">
              <button type="button" class="d-circle-btn ${inLib ? 'is-on' : ''}" id="btn-lib-toggle" title="${inLib ? 'Kitaplıktan Çıkar' : 'Kitaplığa Ekle'}">
                ${inLib
                  ? `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>`
                  : `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/></svg>`}
              </button>

              ${!isSeries ? `
                <button type="button" class="d-circle-btn ${movieProgress?.watched ? 'is-watched' : ''}" id="btn-movie-watched" title="${movieProgress?.watched ? 'İzlendi (Geri Al)' : 'İzlendi İşaretle'}">
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
                </button>
              ` : ''}

              <button type="button" class="d-circle-btn ${inQueue ? 'is-on' : ''}" id="btn-queue-toggle" title="${inQueue ? 'İzleme Sırasından Çıkar' : 'İzleme Sırasına Ekle'}">
                ${inQueue
                  ? `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="14" y2="18"/><polyline points="17 17 19 19 23 15"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>`
                  : `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="14" y2="18"/><line x1="19" y1="15" x2="19" y2="21"/><line x1="16" y1="18" x2="22" y2="18"/><line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/></svg>`}
              </button>

              <div class="d-more-wrap" id="d-more-wrap">
                <button type="button" class="d-circle-btn" id="btn-detail-more" title="Diğer Seçenekler">
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>
                  ${moreHasActive ? `<span class="d-more-dot"></span>` : ''}
                </button>
                <div class="d-more-menu hidden" id="detail-more-menu">
                  <button type="button" class="tools-drop-item" id="btn-col-pick">
                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
                    <span class="tools-drop-label">Koleksiyona Ekle</span>
                  </button>
                  <button type="button" class="tools-drop-item" id="btn-4k-alert">
                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
                    <span class="tools-drop-label">4K Kalite Takibi</span>
                    <span class="tools-drop-meta ${in4kTrack ? 'on' : ''}">${in4kTrack ? 'Aktif' : ''}</span>
                  </button>
                  ${state.config.cinemaDiary ? `
                    <button type="button" class="tools-drop-item" id="btn-diary">
                      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
                      <span class="tools-drop-label">Puanla &amp; Günlük</span>
                      <span class="tools-drop-meta ${diaryEntry ? 'on' : ''}">${diaryEntry ? `${diaryEntry.rating}/10` : ''}</span>
                    </button>
                  ` : ''}
                  <div class="tools-drop-sep"></div>
                  ${isSeries && state.config.episodeHeatmap ? `
                    <button type="button" class="tools-drop-item" id="btn-heatmap">
                      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>
                      <span class="tools-drop-label">Bölüm Puan Haritası</span>
                    </button>
                  ` : ''}
                  ${!isSeries && state.config.franchiseGuide ? `
                    <button type="button" class="tools-drop-item" id="btn-franchise">
                      <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="2" width="20" height="20" rx="2.18"/><line x1="7" y1="2" x2="7" y2="22"/><line x1="17" y1="2" x2="17" y2="22"/><line x1="2" y1="12" x2="22" y2="12"/></svg>
                      <span class="tools-drop-label">Seri &amp; Kronoloji</span>
                    </button>
                  ` : ''}
                  <button type="button" class="tools-drop-item" id="btn-ost-open">
                    <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg>
                    <span class="tools-drop-label">Soundtrack (OST)</span>
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>

        ${isSeries ? `
          <div class="episodes-section">
            <div class="season-bar-row">
              <div class="season-pills">
                ${seasons.map(s => {
                  const st = seriesProgress?.seasonStats?.get(s);
                  const sMeta = seasonMetaMap.get(s);
                  const sUpcomingEps = (meta.videos || []).filter(v => Number(v.season) === s && isEpisodeUpcoming(v));
                  const isAnnouncedOnly = !airedSeasonNums.has(s);
                  let badge = '';
                  if (isAnnouncedOnly) {
                    const firstDate = sUpcomingEps[0]
                      ? getEpReleaseStr(sUpcomingEps[0])
                      : (sMeta?.premiereDate && parseReleaseMs(sMeta.premiereDate) > Date.now() ? sMeta.premiereDate : '');
                    badge = firstDate
                      ? `<span class="season-cnt upcoming">${escHtml(formatTrDate(firstDate, true))}</span>`
                      : `<span class="season-cnt upcoming">Duyuruldu</span>`;
                  } else if (st && st.total > 0) {
                    const wTag = st.allWatched
                      ? `<span class="season-cnt done">✓ ${st.watched}/${st.total}</span>`
                      : st.watched > 0 ? `<span class="season-cnt">${st.watched}/${st.total}</span>` : '';
                    const uTag = sUpcomingEps.length > 0
                      ? `<span class="season-cnt upcoming">+${sUpcomingEps.length} yakında</span>`
                      : '';
                    badge = `${wTag}${uTag}`;
                  } else if (sUpcomingEps.length > 0) {
                    badge = `<span class="season-cnt upcoming">+${sUpcomingEps.length} yakında</span>`;
                  }
                  return `<button class="season-pill ${s === currentSeason ? 'active' : ''} ${st?.allWatched && !isAnnouncedOnly ? 'completed' : ''} ${isAnnouncedOnly ? 'upcoming' : ''}" data-season="${s}">Sezon ${s} ${badge}</button>`;
                }).join('')}
              </div>
              <div class="season-actions">
                ${curSeasonPlannedTotal > 0 && (curSeasonUpcomingCount > 0 || curSeasonIsAnnouncedOnly) ? `
                  <span class="season-schedule-note">
                    ${curSeasonIsAnnouncedOnly
                      ? `${curSeasonPlannedTotal} bölüm planlandı`
                      : `${curSeasonAiredCount}/${curSeasonPlannedTotal} yayınlandı${curSeasonUpcomingCount > 0 ? ` · ${curSeasonUpcomingCount} tarihli` : ''}`}
                  </span>
                ` : ''}
                ${!curSeasonIsAnnouncedOnly ? `
                  <button class="season-action-btn ${curSeasonStat?.allWatched ? 'done' : ''}" id="btn-mark-season" title="Bu sezondaki tüm bölümleri işaretle / sıfırla">
                    ${curSeasonStat?.allWatched ? `✕ Sezon ${currentSeason} Sıfırla` : `✓ Sezon ${currentSeason}'i İzlendi İşaretle`}
                  </button>
                  ${state.selectedEpisode && (Number(state.selectedEpisode.season) > 1 || Number(state.selectedEpisode.episode ?? state.selectedEpisode.number) > 1) ? `
                    <button class="season-action-btn" id="btn-mark-upto" title="S1 E1'den seçili bölüme kadar hepsini izlendi işaretle">
                      ✓ S${state.selectedEpisode.season} E${state.selectedEpisode.episode ?? state.selectedEpisode.number}'e Kadar İşaretle
                    </button>
                  ` : ''}
                ` : ''}
              </div>
            </div>
            <div class="episodes-track" id="episodes-track">
              ${seasonEps.length === 0 ? (() => {
                const prem = curSeasonMeta?.premiereDate || '';
                const premMs = parseReleaseMs(prem);
                const hasFuturePrem = premMs > Date.now();
                const art = curSeasonMeta?.image || meta.background || meta.poster || `https://images.metahub.space/background/medium/${meta.id}/img`;
                const statusTr = meta.showStatus === 'Running' ? 'Devam Ediyor'
                  : meta.showStatus === 'In Development' ? 'Geliştirme Aşamasında'
                  : meta.showStatus === 'To Be Determined' ? 'Tarih Bekleniyor'
                  : 'Resmi Duyuru';
                const sumText = curSeasonMeta?.summary || 'Bu sezon resmi olarak onaylandı. Bölüm isimleri ve yayın tarihleri açıklandıkça bu alanda otomatik olarak listelenecek.';
                return `
                  <div class="upcoming-season-card">
                    <div class="upcoming-season-art">
                      <img src="${escHtml(art)}" alt="Sezon ${currentSeason}" onerror="this.style.opacity='0.2'" />
                      <span class="upcoming-season-tag">SEZON ${currentSeason}</span>
                    </div>
                    <div class="upcoming-season-body">
                      <div class="upcoming-season-eyebrow">
                        <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
                        <span>${hasFuturePrem ? `YAKLAŞAN SEZON · ${escHtml(formatCountdownTr(prem).toUpperCase())}` : 'YENİ SEZON DUYURULDU'}</span>
                      </div>
                      <div class="upcoming-season-title">${escHtml(meta.name)} — Sezon ${currentSeason}${curSeasonMeta?.name ? ` · ${escHtml(curSeasonMeta.name)}` : ''}</div>
                      <div class="upcoming-season-chips">
                        <span class="meta-chip">${hasFuturePrem ? `Başlangıç: ${escHtml(formatTrDate(prem, false))}` : 'Yayın Tarihi: Henüz Açıklanmadı'}</span>
                        ${curSeasonPlannedTotal > 0 ? `<span class="meta-chip">${curSeasonPlannedTotal} Bölüm Planlandı</span>` : ''}
                        <span class="meta-chip">${escHtml(statusTr)}</span>
                      </div>
                      <p class="upcoming-season-desc">${escHtml(sumText)}</p>
                    </div>
                  </div>
                `;
              })() : `
                ${seasonEps.map(ep => {
                  const epNum = ep.episode ?? ep.number ?? 0;
                  const vid = videoIdOf(meta.id, ep);
                  const epRelStr = getEpReleaseStr(ep);
                  const upcoming = isEpisodeUpcoming(ep);
                  const isWatched = !upcoming && Boolean(seriesProgress?.watchedSet?.has(vid));
                  const prog = !upcoming ? seriesProgress?.epProgressMap?.get(vid) : null;
                  const pct = (!isWatched && prog && prog.pct > 0) ? prog.pct : 0;
                  const isResume = !upcoming && !isWatched && prog && prog.timeSec > 10 && prog.pct < 88;
                  const isNextUp = !upcoming && !isWatched && !isResume && seriesProgress?.isContinuing && seriesProgress?.activeVid === vid;
                  const isSel = !upcoming && state.selectedEpisode && Number(state.selectedEpisode.season) === Number(ep.season) && Number(state.selectedEpisode.episode ?? state.selectedEpisode.number) === Number(epNum);
                  const fallbackThumb = meta.background || meta.poster || `https://images.metahub.space/background/medium/${meta.id}/img`;
                  const thumb = ep.thumbnail || fallbackThumb;
                  const epTrKey = `ep:${meta.id}:${ep.season}:${epNum}`;
                  const epDesc = (state.config.turkishSynopsis !== false && !showOriginalEnDesc && state.trTextCache[epTrKey])
                    ? state.trTextCache[epTrKey]
                    : (ep.overview || ep.description || '');
                  const airDateShort = upcoming ? formatTrDate(epRelStr, true) : '';
                  const airDateFull = upcoming ? formatTrDate(epRelStr, false) : '';
                  const airCountdown = upcoming ? formatCountdownTr(epRelStr) : '';
                  return `
                    <div class="ep-card ${isSel ? 'selected' : ''} ${isWatched ? 'watched' : ''} ${isResume ? 'in-progress' : ''} ${upcoming ? 'upcoming' : ''}" data-ep-season="${ep.season}" data-ep-num="${epNum}" data-ep-upcoming="${upcoming ? '1' : '0'}" data-ep-release="${escHtml(epRelStr)}">
                      <div class="ep-thumb-wrap">
                        <img src="${escHtml(thumb)}" loading="lazy" alt=""
                             onerror="if(!this.dataset.ef){this.dataset.ef='1';this.src='${escHtml(fallbackThumb)}';}else{this.style.opacity='0.18';}" />
                        ${upcoming ? `
                          <span class="ep-upcoming-pill">
                            <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>
                            <span>${escHtml(airCountdown)}</span>
                          </span>
                          <span class="ep-date-badge">${escHtml(airDateShort)}</span>
                        ` : `
                          <button type="button" class="ep-watch-toggle ${isWatched ? 'on' : ''}" data-toggle-s="${ep.season}" data-toggle-e="${epNum}" title="${isWatched ? 'İzlenmedi olarak işaretle' : 'İzlendi olarak işaretle'}">
                            ${isWatched ? '✓ İzlendi' : '○ İzlendi'}
                          </button>
                          ${isResume
                            ? `<span class="ep-status-pill resume">● ${fmtTime(prog.timeSec)}</span>`
                            : isNextUp
                              ? `<span class="ep-status-pill next">▶ Kaldığın Yer</span>`
                              : ''}
                          ${parseFloat(ep.rating) > 0 ? `<span class="ep-rating-badge">★ ${escHtml(ep.rating)}</span>` : ''}
                          ${pct > 0 ? `<div class="ep-progress-bar"><div class="ep-progress-fill" style="width:${Math.min(100, Math.max(4, pct))}%"></div></div>` : ''}
                        `}
                        <span class="ep-num-badge">S${ep.season} E${epNum}</span>
                      </div>
                      <div class="ep-body">
                        <div class="ep-title">${escHtml(ep.name || ep.title || `Bölüm ${epNum}`)}</div>
                        ${upcoming ? `<div class="ep-airdate-line">Yayın: ${escHtml(airDateFull)} · ${escHtml(airCountdown)}</div>` : ''}
                        <div class="ep-desc">${escHtml(epDesc || (upcoming ? 'Bölüm özeti yayın tarihine yaklaşınca eklenecek.' : ''))}</div>
                      </div>
                    </div>
                  `;
                }).join('')}
                ${curSeasonRemainingUnlisted > 0 && (curSeasonUpcomingCount > 0 || meta.showStatus === 'Running') ? `
                  <div class="ep-card upcoming-tail-card">
                    <div class="upcoming-tail-inner">
                      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
                      <div class="upcoming-tail-title">+${curSeasonRemainingUnlisted} Bölüm Daha</div>
                      <div class="upcoming-tail-sub">Sezon ${currentSeason} toplam ${curSeasonPlannedTotal} bölüm planlandı. Kalan tarihler açıklandıkça eklenecek.</div>
                    </div>
                  </div>
                ` : ''}
              `}
            </div>
          </div>
        ` : ''}
        ${(extrasVideosCache[meta.id] || []).length ? `
          <div class="episodes-section" style="margin-top:22px">
            <h2 class="row-title" style="margin-bottom:12px"><span class="row-title-accent"></span>Fragmanlar &amp; Ekstralar</h2>
            <div class="episodes-track" id="detail-extras-track">
              ${(extrasVideosCache[meta.id] || []).map((v, i) => `
                <div class="extras-video-card" data-extra-idx="${i}">
                  <div class="ep-thumb-wrap">
                    <img src="${escHtml(v.thumbnail || meta.background || meta.poster || '')}" loading="lazy" alt="" />
                    <div class="extras-play-circle">
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>
                    </div>
                    <span class="ep-num-badge">${escHtml(v.kind)}</span>
                    ${v.duration_sec > 0 ? `<span class="ep-rating-badge">${fmtTime(v.duration_sec)}</span>` : ''}
                  </div>
                  <div class="ep-body" style="padding:10px 12px">
                    <div class="ep-title">${escHtml(v.title)}</div>
                  </div>
                </div>
              `).join('')}
            </div>
          </div>
        ` : ''}
        ${similarItems.length ? `
          <div class="episodes-section" style="margin-top:22px">
            <h2 class="row-title" style="margin-bottom:12px"><span class="row-title-accent"></span>Bunu Sevenler Şunları da Sevdi</h2>
            <div class="row-track" id="detail-similar-track">
              ${similarItems.map(it => posterCardHtml(it)).join('')}
            </div>
          </div>
        ` : ''}
      </div>

      ${hasTrailer ? `
        <div class="trailer-controls">
          <div class="trailer-vol-pill" title="Fragman Sesi">
            <button class="icon-btn" style="width:28px;height:28px;border:none;background:transparent" id="tr-mute-btn">${trailerMuted ? SVG_VOL_OFF : SVG_VOL_ON}</button>
            <input type="range" class="trailer-vol-slider" id="tr-vol-slider" min="0" max="100" value="${trailerMuted ? 0 : trailerVolume}" />
          </div>
          <button class="trailer-ctrl-btn ${trailerFocus ? 'active' : ''}" id="tr-focus-btn" title="Fragmana Odaklan">
            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>
          </button>
        </div>
      ` : ''}
    `;

    el.querySelector('#btn-toggle-desc-lang')?.addEventListener('click', () => {
      showOriginalEnDesc = !showOriginalEnDesc;
      drawDetail();
    });
    const simTrack = el.querySelector('#detail-similar-track');
    if (simTrack) attachPosterCardEvents(simTrack, callbacks);

    // Smooth mouse-wheel horizontal scrolling + hover arrows on Episodes, Trailers & Similar tracks
    enhanceHorizontalTrack(el.querySelector('#episodes-track'), { wheelHorizontal: true });
    enhanceHorizontalTrack(el.querySelector('#detail-extras-track'), { wheelHorizontal: true });
    enhanceHorizontalTrack(simTrack, { wheelHorizontal: true });

    // Official Trailers & Extras inline cinema lightbox
    el.querySelectorAll('[data-extra-idx]').forEach(card => {
      card.onclick = () => {
        const vid = (extrasVideosCache[meta.id] || [])[Number(card.dataset.extraIdx)];
        if (!vid?.mp4_url) return;
        playUiSound('open');
        const bgVid = document.querySelector('#detail-trailer-wrap video');
        if (bgVid) try { bgVid.pause(); } catch {}
        const lb = document.createElement('div');
        lb.className = 'extras-lightbox';
        lb.innerHTML = `
          <div class="extras-lightbox-box">
            <div class="extras-lightbox-head">
              <div style="min-width:0">
                <div style="font-size:14.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(vid.title)}</div>
                <div style="font-size:11.5px;color:var(--text-muted)">${escHtml(vid.kind)}${vid.duration_sec ? ` · ${fmtTime(vid.duration_sec)}` : ''}</div>
              </div>
              <button type="button" class="icon-btn" id="lb-close" style="width:34px;height:34px">✕</button>
            </div>
            <video src="${escHtml(vid.mp4_url)}" controls autoplay playsinline class="extras-lightbox-video"></video>
          </div>
        `;
        const closeLb = () => {
          lb.remove();
          document.removeEventListener('keydown', onEsc);
          if (bgVid) try { bgVid.play().catch(() => {}); } catch {}
        };
        const onEsc = (ev) => { if (ev.key === 'Escape') closeLb(); };
        document.addEventListener('keydown', onEsc);
        lb.onclick = (ev) => { if (ev.target === lb) closeLb(); };
        lb.querySelector('#lb-close').onclick = closeLb;
        document.body.appendChild(lb);
      };
    });

    el.querySelector('#btn-watch-drawer').onclick = () => {
      playUiSound('open');
      openWatchDrawer(meta.type, curStreamId, curTitle, callbacks, false, selResumeSec);
    };
    el.querySelector('#btn-quick-play')?.addEventListener('click', () => {
      playUiSound('open');
      handleQuickPlay(meta.type, curStreamId, callbacks, selResumeSec);
    });
    el.querySelector('#btn-movie-watched')?.addEventListener('click', async () => {
      playUiSound('click');
      const nowW = await toggleMovieWatched(meta);
      toast(nowW ? `✓ "${meta.name}" izlendi olarak işaretlendi` : `"${meta.name}" izlenmedi olarak işaretlendi`);
      await refreshProgressAndDraw(false);
    });
    el.querySelector('#btn-lib-toggle').onclick = async () => {
      const nowRemoved = (state.library || []).some(x => x._id === meta.id && !x.removed);
      const item = {
        _id: meta.id,
        name: meta.name,
        type: meta.type,
        poster: meta.poster || `https://images.metahub.space/poster/medium/${meta.id}/img`,
        removed: nowRemoved,
        temp: false,
        _ctime: new Date().toISOString(),
        _mtime: new Date().toISOString(),
        state: { lastWatched: new Date().toISOString(), timeWatched: 0, timeOffset: 0, duration: 0, flaggedWatched: 0 },
      };
      try {
        await api.updateLibrary(item);
        const idx = state.library.findIndex(x => x._id === meta.id);
        if (idx >= 0) state.library[idx] = item;
        else state.library.unshift(item);
        if (!nowRemoved && (state.hiddenLibIds || []).includes(meta.id)) {
          state.hiddenLibIds = state.hiddenLibIds.filter(x => x !== meta.id);
          saveJsonKey('cc_hidden_lib', state.hiddenLibIds);
        }
        toast(nowRemoved ? 'Kitaplıktan çıkarıldı' : 'Kitaplığa eklendi');
        scheduleAutoVaultSync();
        renderDetail(mediaType, id, callbacks);
      } catch (e) {
        toast('Kitaplık güncellenemedi: ' + e);
      }
    };
    const moreBtn = el.querySelector('#btn-detail-more');
    const moreMenu = el.querySelector('#detail-more-menu');
    const closeMore = () => {
      moreMenu?.classList.add('hidden');
      moreBtn?.classList.remove('open');
    };
    if (moreBtn && moreMenu) {
      moreBtn.onclick = (e) => {
        e.stopPropagation();
        playUiSound('click');
        const opening = moreMenu.classList.contains('hidden');
        moreMenu.classList.toggle('hidden', !opening);
        moreBtn.classList.toggle('open', opening);
        if (opening) {
          const onOutside = (ev) => {
            if (!el.querySelector('#d-more-wrap')?.contains(ev.target)) {
              closeMore();
              document.removeEventListener('click', onOutside);
            }
          };
          setTimeout(() => document.addEventListener('click', onOutside), 0);
        }
      };
    }

    el.querySelector('#btn-queue-toggle')?.addEventListener('click', async () => {
      await toggleWatchQueue({
        id: meta.id, type: meta.type, name: meta.name, poster: meta.poster,
        imdbRating: meta.imdbRating, year: (meta.releaseInfo || '').slice(0, 4),
      });
      drawDetail();
    });
    el.querySelector('#btn-4k-alert')?.addEventListener('click', async () => {
      closeMore();
      await toggleWatchAlert({
        id: meta.id, type: meta.type, name: meta.name, poster: meta.poster,
      });
      drawDetail();
    });
    el.querySelector('#btn-ost-open')?.addEventListener('click', () => {
      closeMore();
      callbacks.openOstModal?.(meta);
    });
    el.querySelector('#btn-col-pick')?.addEventListener('click', () => {
      closeMore();
      callbacks.openCollectionPicker({
        id: meta.id, type: meta.type, name: meta.name, poster: meta.poster, imdbRating: meta.imdbRating, year: (meta.releaseInfo || '').slice(0, 4),
      });
    });
    el.querySelector('#btn-diary')?.addEventListener('click', () => { closeMore(); callbacks.openDiaryModal(meta); });
    el.querySelector('#btn-heatmap')?.addEventListener('click', () => {
      closeMore();
      callbacks.openHeatmapModal(meta, (s, e) => {
        currentSeason = s;
        const found = meta.videos.find(v => Number(v.season) === s && Number(v.episode ?? v.number) === e);
        if (found) state.selectedEpisode = found;
        drawDetail();
        openWatchDrawer(meta.type, `${meta.id}:${s}:${e}`, `${meta.name} — S${s} E${e}`, callbacks);
      });
    });
    el.querySelector('#btn-franchise')?.addEventListener('click', () => { closeMore(); callbacks.openFranchiseModal(meta); });

    el.querySelectorAll('[data-person]').forEach(chip => {
      chip.onclick = () => callbacks.openCastModal(chip.dataset.person);
    });

    el.querySelectorAll('[data-season]').forEach(pill => {
      pill.onclick = () => {
        playUiSound('click');
        currentSeason = Number(pill.dataset.season);
        const sEps = (meta.videos || [])
          .filter(v => Number(v.season) === currentSeason && !isEpisodeUpcoming(v))
          .sort((a, b) => Number(a.episode ?? a.number ?? 0) - Number(b.episode ?? b.number ?? 0));
        const pick = sEps.find(v => !seriesProgress?.watchedSet?.has(videoIdOf(meta.id, v))) || sEps[0];
        if (pick) {
          state.selectedEpisode = pick;
          api.prefetch(meta.type, `${meta.id}:${pick.season}:${pick.episode ?? pick.number}`, true);
        }
        shouldScrollToActive = true;
        drawDetail();
      };
    });

    el.querySelector('#btn-mark-season')?.addEventListener('click', async () => {
      playUiSound('click');
      const mark = !(curSeasonStat?.allWatched);
      const res = await markSeasonWatched(meta, currentSeason, mark);
      toast(mark
        ? `✓ Sezon ${currentSeason} (${res.count} bölüm) izlendi işaretlendi`
        : `Sezon ${currentSeason} izlenme durumu sıfırlandı`);
      await refreshProgressAndDraw(mark);
    });

    el.querySelector('#btn-mark-upto')?.addEventListener('click', async () => {
      if (!state.selectedEpisode) return;
      playUiSound('click');
      const s = Number(state.selectedEpisode.season);
      const e = Number(state.selectedEpisode.episode ?? state.selectedEpisode.number);
      const res = await markUpToEpisodeWatched(meta, s, e);
      toast(`✓ S${s} E${e} dahil ${res.count} bölüm izlendi işaretlendi`);
      await refreshProgressAndDraw(true);
    });

    el.querySelectorAll('.ep-watch-toggle').forEach(btn => {
      btn.onclick = async (ev) => {
        ev.stopPropagation();
        playUiSound('click');
        const s = Number(btn.dataset.toggleS);
        const n = Number(btn.dataset.toggleE);
        const { nowWatched } = await toggleEpisodeWatched(meta, s, n);
        toast(nowWatched ? `✓ S${s} E${n} izlendi işaretlendi` : `S${s} E${n} izlenmedi yapıldı`, 2000);
        await refreshProgressAndDraw(nowWatched);
      };
    });

    el.querySelectorAll('.ep-card[data-ep-season]').forEach(card => {
      card.onmouseenter = () => {
        if (card.dataset.epUpcoming === '1') return;
        const s = Number(card.dataset.epSeason);
        const n = Number(card.dataset.epNum);
        api.prefetch(meta.type, `${meta.id}:${s}:${n}`, true);
      };
      card.onclick = () => {
        const s = Number(card.dataset.epSeason);
        const n = Number(card.dataset.epNum);
        const found = (meta.videos || []).find(v => Number(v.season) === s && Number(v.episode ?? v.number) === n);
        if (card.dataset.epUpcoming === '1') {
          const relStr = card.dataset.epRelease || '';
          const diffHrs = (parseReleaseMs(relStr) - Date.now()) / 3600000;
          // If more than 24h away, clearly announce its release date instead of opening empty streams!
          if (diffHrs > 24) {
            playUiSound('click');
            toast(`S${s} E${n}${found?.name ? ` · ${found.name}` : ''} — Yayın tarihi: ${formatTrDate(relStr, false)} (${formatCountdownTr(relStr)})`, 3200);
            return;
          }
        }
        playUiSound('open');
        if (found) state.selectedEpisode = found;
        const vid = found ? videoIdOf(meta.id, found) : `${meta.id}:${s}:${n}`;
        const p = seriesProgress?.epProgressMap?.get(vid);
        const rSec = (p && p.timeSec > 10 && p.pct < 88 && !seriesProgress?.watchedSet?.has(vid)) ? Math.floor(p.timeSec) : 0;
        drawDetail();
        openWatchDrawer(meta.type, `${meta.id}:${s}:${n}`, `${meta.name} — S${s} E${n}`, callbacks, false, rSec);
      };
    });

    if (shouldScrollToActive) {
      shouldScrollToActive = false;
      requestAnimationFrame(() => {
        const selCard = el.querySelector('.ep-card.selected');
        if (selCard) {
          selCard.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
        }
      });
    }

    const muteBtn = el.querySelector('#tr-mute-btn');
    const volSlider = el.querySelector('#tr-vol-slider');
    const focusBtn = el.querySelector('#tr-focus-btn');
    if (muteBtn && volSlider) {
      muteBtn.onclick = () => {
        trailerMuted = !trailerMuted;
        muteBtn.innerHTML = trailerMuted ? SVG_VOL_OFF : SVG_VOL_ON;
        volSlider.value = trailerMuted ? 0 : trailerVolume;
        detailTrailerCtrl?.setMuted(trailerMuted);
      };
      volSlider.oninput = (e) => {
        const v = Number(e.target.value);
        trailerVolume = v;
        trailerMuted = v === 0;
        muteBtn.innerHTML = trailerMuted ? SVG_VOL_OFF : SVG_VOL_ON;
        detailTrailerCtrl?.setVolume(v);
      };
    }
    if (focusBtn) {
      focusBtn.onclick = () => {
        trailerFocus = !trailerFocus;
        document.body.classList.toggle('cc-trailer-focus', trailerFocus);
        focusBtn.classList.toggle('active', trailerFocus);
      };
    }
  };

  const safeDrawDetail = () => {
    try {
      drawDetail();
    } catch (err) {
      console.error('Detail render error:', err);
      el.innerHTML = `<div style="padding:80px 0;color:#fda4af">Sayfa çizilirken hata oluştu: ${escHtml(err?.message || err)}</div>`;
    }
  };
  drawDetailRef = safeDrawDetail;
  refreshProgressRef = async (follow = false) => {
    if (isSeries) {
      seriesProgress = await getSeriesProgressInfo(meta);
      if (follow && seriesProgress?.activeEp) {
        currentSeason = Number(seriesProgress.activeEp.season);
        state.selectedEpisode = seriesProgress.activeEp;
        shouldScrollToActive = true;
      }
    } else {
      movieProgress = getMovieProgressInfo(meta);
    }
    safeDrawDetail();
  };
  safeDrawDetail();

  if (opts.openWatch) {
    const sid = isSeries && state.selectedEpisode
      ? `${meta.id}:${state.selectedEpisode.season}:${state.selectedEpisode.episode ?? state.selectedEpisode.number}`
      : meta.id;
    const lbl = isSeries && state.selectedEpisode
      ? `${meta.name} — S${state.selectedEpisode.season} E${state.selectedEpisode.episode ?? state.selectedEpisode.number}`
      : meta.name;
    const selVid = isSeries && state.selectedEpisode ? videoIdOf(meta.id, state.selectedEpisode) : meta.id;
    const selProg = isSeries ? seriesProgress?.epProgressMap?.get(selVid) : null;
    const openResumeSec = isSeries
      ? ((selProg && selProg.timeSec > 10 && selProg.pct < 88) ? Math.floor(selProg.timeSec) : 0)
      : (movieProgress?.resumeSec || 0);
    openWatchDrawer(meta.type, sid, lbl, callbacks, false, openResumeSec);
  }
}
