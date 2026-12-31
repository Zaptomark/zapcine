// Stremio Cloud-compatible Watched Bitfield Codec + Local/Cloud Episode Progress Engine
// Format: "{anchorVideoId}:{anchorLen1Based}:{base64(zlib(bitfield))}" (exact match to stremio-watched-bitfield)
import { api } from './api.js';
import { state, saveJsonKey } from './store.js';

export function videoIdOf(metaId, v) {
  if (!v) return '';
  if (v.id && String(v.id).includes(':')) return String(v.id);
  const s = Number(v.season ?? 0);
  const e = Number(v.episode ?? v.number ?? 0);
  return `${metaId}:${s}:${e}`;
}

export function getOrderedVideos(meta) {
  if (!meta || !Array.isArray(meta.videos)) return [];
  // Keep Season 0 specials first (exact Cinemeta/Stremio order), then Season 1, 2, ...
  return [...meta.videos].sort((a, b) => {
    const sa = Number(a.season ?? 0);
    const sb = Number(b.season ?? 0);
    if (sa !== sb) return sa - sb;
    const ea = Number(a.episode ?? a.number ?? 0);
    const eb = Number(b.episode ?? b.number ?? 0);
    return ea - eb;
  });
}

export function getOrderedVideoIds(meta) {
  return getOrderedVideos(meta).map(v => videoIdOf(meta.id, v));
}

function base64ToBytes(b64) {
  const bin = atob(b64.replace(/\s+/g, ''));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

async function zlibDecompress(bytes) {
  for (const fmt of ['deflate', 'deflate-raw']) {
    try {
      const ds = new DecompressionStream(fmt);
      const writer = ds.writable.getWriter();
      writer.write(bytes);
      writer.close();
      const buf = await new Response(ds.readable).arrayBuffer();
      return new Uint8Array(buf);
    } catch {}
  }
  return null;
}

async function zlibCompress(bytes) {
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  writer.write(bytes);
  writer.close();
  const buf = await new Response(cs.readable).arrayBuffer();
  return new Uint8Array(buf);
}

export async function decodeStremioWatched(watchedStr, videoIds) {
  const set = new Set();
  if (!watchedStr || typeof watchedStr !== 'string' || !videoIds.length) return set;

  const parts = watchedStr.split(':');
  if (parts.length < 3) return set;
  const b64 = parts[parts.length - 1];
  const anchorLen = parseInt(parts[parts.length - 2], 10);
  const anchorId = parts.slice(0, -2).join(':');
  if (!b64 || !Number.isFinite(anchorLen) || anchorLen < 1) return set;

  try {
    const raw = await zlibDecompress(base64ToBytes(b64));
    if (!raw || !raw.length) return set;

    let anchorPos = videoIds.indexOf(anchorId);
    if (anchorPos < 0) {
      // Fallback: match by :season:episode suffix
      const ap = anchorId.split(':');
      if (ap.length >= 3) {
        const suffix = `:${ap[ap.length - 2]}:${ap[ap.length - 1]}`;
        anchorPos = videoIds.findIndex(id => id.endsWith(suffix));
      }
    }
    const offset = anchorPos >= 0 ? (anchorLen - 1 - anchorPos) : 0;

    for (let i = 0; i < videoIds.length; i++) {
      const bitIdx = i + offset;
      if (bitIdx < 0) continue;
      const byteIdx = bitIdx >> 3;
      if (byteIdx >= raw.length) break;
      if ((raw[byteIdx] >> (bitIdx & 7)) & 1) {
        set.add(videoIds[i]);
      }
    }
  } catch (e) {
    console.warn('Watched bitfield decode error:', e);
  }
  return set;
}

export async function encodeStremioWatched(watchedSet, videoIds) {
  if (!watchedSet || !watchedSet.size || !videoIds.length) return '';
  let lastIdx = -1;
  for (let i = 0; i < videoIds.length; i++) {
    if (watchedSet.has(videoIds[i])) lastIdx = i;
  }
  if (lastIdx < 0) return '';

  const byteLen = Math.max(1, Math.ceil(videoIds.length / 8));
  const raw = new Uint8Array(byteLen);
  for (let i = 0; i < videoIds.length; i++) {
    if (watchedSet.has(videoIds[i])) {
      raw[i >> 3] |= (1 << (i & 7));
    }
  }
  try {
    const compressed = await zlibCompress(raw);
    return `${videoIds[lastIdx]}:${lastIdx + 1}:${bytesToBase64(compressed)}`;
  } catch (e) {
    console.warn('Watched bitfield encode error:', e);
    return '';
  }
}

export function getLibraryItem(mediaId) {
  return (state.library || []).find(x => x._id === mediaId) || null;
}

function getLocalRecord(mediaId) {
  if (!state.watchedLocal) state.watchedLocal = {};
  return state.watchedLocal[mediaId] || null;
}

async function saveLocalRecord(mediaId, rec) {
  if (!state.watchedLocal) state.watchedLocal = {};
  state.watchedLocal[mediaId] = { ...rec, updatedAt: Date.now() };
  await saveJsonKey('cc_watched_local', state.watchedLocal);
}

function parseMsToSec(val, refDuration = 0) {
  const n = Number(val || 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  // Stremio Cloud stores timeOffset & duration in milliseconds; if reference duration is >18000 (ms), timeOffset is also ms even if <18s!
  if (Number(refDuration) > 18000) return n / 1000;
  return n > 18000 ? n / 1000 : n;
}

function findEpisodeByVideoId(meta, videoId) {
  if (!videoId || !Array.isArray(meta?.videos)) return null;
  let hit = meta.videos.find(v => videoIdOf(meta.id, v) === videoId);
  if (hit) return hit;
  const parts = String(videoId).split(':');
  if (parts.length >= 3) {
    const s = Number(parts[parts.length - 2]);
    const e = Number(parts[parts.length - 1]);
    hit = meta.videos.find(v => Number(v.season) === s && Number(v.episode ?? v.number) === e);
  }
  return hit || null;
}

function isEpisodeAired(v) {
  if (!v?.released) return true;
  const ts = Date.parse(v.released);
  return isNaN(ts) || ts <= Date.now() + 86400000;
}

export async function getSeriesProgressInfo(meta) {
  const libItem = getLibraryItem(meta.id);
  const ordered = getOrderedVideos(meta);
  const videoIds = ordered.map(v => videoIdOf(meta.id, v));
  const regularEps = ordered.filter(v => Number(v.season || 0) > 0);

  // 1) Decode Stremio Cloud watched bitfield
  const watchedSet = await decodeStremioWatched(libItem?.state?.watched || '', videoIds);

  // 2) Merge local explicit overrides (if newer than cloud _mtime, or offline)
  const local = getLocalRecord(meta.id);
  const cloudMtime = Date.parse(libItem?._mtime || libItem?.state?.lastWatched || '') || 0;
  if (local) {
    const localNewer = (local.updatedAt || 0) >= cloudMtime;
    for (const id of local.watched || []) {
      if (localNewer || !libItem) watchedSet.add(id);
    }
    if (localNewer) {
      for (const id of local.unwatched || []) watchedSet.delete(id);
    }
  }

  // 3) Collect per-episode playback progress (in seconds & percentage)
  const epProgressMap = new Map(); // videoId -> { timeSec, durationSec, pct }
  if (local?.progress) {
    for (const [vid, p] of Object.entries(local.progress)) {
      if (p && p.duration > 30 && p.time > 0) {
        epProgressMap.set(vid, {
          timeSec: p.time,
          durationSec: p.duration,
          pct: Math.min(100, Math.round((p.time / p.duration) * 100)),
        });
      }
    }
  }
  const st = libItem?.state || {};
  if (st.video_id) {
    const dSec = parseMsToSec(st.duration);
    const tSec = parseMsToSec(st.timeOffset, st.duration);
    if (dSec > 30 && tSec > 0) {
      const existing = epProgressMap.get(st.video_id);
      if (!existing || cloudMtime >= (local?.updatedAt || 0)) {
        epProgressMap.set(st.video_id, {
          timeSec: tSec,
          durationSec: dSec,
          pct: Math.min(100, Math.round((tSec / dSec) * 100)),
        });
      }
    }
  }
  if (state.lastPlayed?.id === meta.id && state.lastPlayed.season && state.lastPlayed.episode) {
    const lpVid = `${meta.id}:${state.lastPlayed.season}:${state.lastPlayed.episode}`;
    if (state.lastPlayed.duration > 30 && state.lastPlayed.time > 0) {
      epProgressMap.set(lpVid, {
        timeSec: state.lastPlayed.time,
        durationSec: state.lastPlayed.duration,
        pct: Math.min(100, Math.round((state.lastPlayed.time / state.lastPlayed.duration) * 100)),
      });
    }
  }

  // 4) Determine the smart active/resume episode!
  let activeEp = null;
  const candidateVid = (local && (local.updatedAt || 0) > cloudMtime && local.lastVideoId)
    ? local.lastVideoId
    : (st.video_id || (state.lastPlayed?.id === meta.id && state.lastPlayed.season ? `${meta.id}:${state.lastPlayed.season}:${state.lastPlayed.episode}` : ''));

  if (candidateVid) {
    const candEp = findEpisodeByVideoId(meta, candidateVid);
    if (candEp && Number(candEp.season || 0) > 0) {
      const candVid = videoIdOf(meta.id, candEp);
      const prog = epProgressMap.get(candVid);
      const inMidWatch = prog && prog.timeSec > 10 && prog.pct < 88;
      if (!watchedSet.has(candVid) || inMidWatch) {
        activeEp = candEp;
      } else {
        // Already watched this episode -> advance to next unwatched regular episode!
        const idx = regularEps.findIndex(v => videoIdOf(meta.id, v) === candVid);
        if (idx >= 0) {
          activeEp = regularEps.slice(idx + 1).find(v => !watchedSet.has(videoIdOf(meta.id, v)) && isEpisodeAired(v))
            || regularEps[idx + 1]
            || candEp;
        }
      }
    }
  }

  if (!activeEp && watchedSet.size > 0 && regularEps.length) {
    // Find highest watched regular episode, then pick next unwatched after it
    let lastWatchedIdx = -1;
    for (let i = 0; i < regularEps.length; i++) {
      if (watchedSet.has(videoIdOf(meta.id, regularEps[i]))) lastWatchedIdx = i;
    }
    if (lastWatchedIdx >= 0) {
      activeEp = regularEps.slice(lastWatchedIdx + 1).find(v => !watchedSet.has(videoIdOf(meta.id, v)) && isEpisodeAired(v))
        || regularEps.find(v => !watchedSet.has(videoIdOf(meta.id, v)) && isEpisodeAired(v))
        || regularEps[lastWatchedIdx];
    }
  }

  if (!activeEp && regularEps.length) {
    activeEp = regularEps[0];
  }

  const activeVid = activeEp ? videoIdOf(meta.id, activeEp) : '';
  const activeProg = activeVid ? epProgressMap.get(activeVid) : null;
  const activeResumeSec = (activeProg && activeProg.timeSec > 10 && activeProg.pct < 88) ? Math.floor(activeProg.timeSec) : 0;
  const activePct = activeProg ? activeProg.pct : 0;

  // 5) Compute per-season stats
  const seasonStats = new Map();
  let totalWatched = 0;
  let totalEpisodes = 0;
  for (const ep of regularEps) {
    const s = Number(ep.season);
    const vid = videoIdOf(meta.id, ep);
    const aired = isEpisodeAired(ep);
    const isW = watchedSet.has(vid);
    if (!seasonStats.has(s)) seasonStats.set(s, { watched: 0, total: 0, allWatched: false });
    const stat = seasonStats.get(s);
    if (aired || isW) {
      stat.total++;
      totalEpisodes++;
    }
    if (isW) {
      stat.watched++;
      totalWatched++;
    }
  }
  for (const stat of seasonStats.values()) {
    stat.allWatched = stat.total > 0 && stat.watched >= stat.total;
  }

  return {
    libItem,
    watchedSet,
    epProgressMap,
    activeEp,
    activeVid,
    activeResumeSec,
    activePct,
    isResuming: activeResumeSec > 10,
    isContinuing: watchedSet.size > 0 || activeResumeSec > 10,
    seasonStats,
    totalWatched,
    totalEpisodes,
  };
}

export function getMovieProgressInfo(meta) {
  const libItem = getLibraryItem(meta.id);
  const st = libItem?.state || {};
  const local = getLocalRecord(meta.id);
  const cloudMtime = Date.parse(libItem?._mtime || st.lastWatched || '') || 0;
  const localNewer = Boolean(local && (local.updatedAt || 0) >= cloudMtime);

  let watched = Boolean(st.flaggedWatched === 1 || (st.timesWatched || 0) > 0);
  if (localNewer) {
    if ((local.watched || []).includes('__MOVIE__')) watched = true;
    if ((local.unwatched || []).includes('__MOVIE__')) watched = false;
  } else if (!libItem && local) {
    if ((local.watched || []).includes('__MOVIE__')) watched = true;
  }

  let durationSec = parseMsToSec(st.duration);
  let timeSec = parseMsToSec(st.timeOffset, st.duration);
  const localProg = local?.progress?.[meta.id];
  if (localProg && localProg.duration > 30 && (!durationSec || localNewer)) {
    timeSec = localProg.time;
    durationSec = localProg.duration;
  }
  if (state.lastPlayed?.id === meta.id && state.lastPlayed.duration > 30) {
    timeSec = state.lastPlayed.time;
    durationSec = state.lastPlayed.duration;
  }

  const pct = durationSec > 30 ? Math.min(100, Math.round((timeSec / durationSec) * 100)) : 0;
  const resumeSec = (!watched && timeSec > 15 && pct < 88) ? Math.floor(timeSec) : 0;
  return { watched, resumeSec, durationSec, pct };
}

async function persistSeriesLibraryPatch(meta, watchedSet, nextVideoId, progressOverride = null) {
  const videoIds = getOrderedVideoIds(meta);
  const encodedWatched = await encodeStremioWatched(watchedSet, videoIds);
  const existing = getLibraryItem(meta.id);
  const nowIso = new Date().toISOString();

  // Save local override first (instant & offline-safe)
  const prevLocal = getLocalRecord(meta.id) || { watched: [], unwatched: [], progress: {} };
  const unwatchedList = videoIds.filter(id => !watchedSet.has(id));
  const nextProgress = { ...(prevLocal.progress || {}) };
  if (progressOverride?.videoId) {
    nextProgress[progressOverride.videoId] = {
      time: Math.floor(progressOverride.timeSec),
      duration: Math.floor(progressOverride.durationSec),
      updatedAt: Date.now(),
    };
  }
  await saveLocalRecord(meta.id, {
    watched: [...watchedSet],
    unwatched: unwatchedList,
    progress: nextProgress,
    lastVideoId: nextVideoId || prevLocal.lastVideoId || '',
  });

  // Update in-memory state.library & push to Stremio Cloud
  const prevState = existing?.state || {};
  const libItem = {
    ...(existing || {}),
    _id: meta.id,
    name: meta.name || existing?.name || meta.id,
    type: meta.type || 'series',
    poster: meta.poster || existing?.poster || `https://images.metahub.space/poster/medium/${meta.id}/img`,
    posterShape: existing?.posterShape || 'poster',
    removed: existing ? Boolean(existing.removed) : false,
    temp: existing ? Boolean(existing.temp) : true,
    _ctime: existing?._ctime || nowIso,
    _mtime: nowIso,
    state: {
      ...prevState,
      lastWatched: nowIso,
      video_id: nextVideoId !== undefined ? nextVideoId : (prevState.video_id || ''),
      timeOffset: progressOverride ? Math.floor(progressOverride.timeSec * 1000) : (nextVideoId && nextVideoId !== prevState.video_id ? 0 : (prevState.timeOffset || 0)),
      duration: progressOverride ? Math.floor(progressOverride.durationSec * 1000) : (nextVideoId && nextVideoId !== prevState.video_id ? 0 : (prevState.duration || 0)),
      flaggedWatched: 0,
      watched: encodedWatched,
    },
  };

  const idx = (state.library || []).findIndex(x => x._id === meta.id);
  if (idx >= 0) state.library[idx] = libItem;
  else state.library.unshift(libItem);

  if (state.session) {
    api.updateLibrary(libItem).catch(() => {});
  }
  return libItem;
}

function findNextUnwatchedVideoId(meta, watchedSet, afterVideoId = '') {
  const regularEps = getOrderedVideos(meta).filter(v => Number(v.season || 0) > 0);
  if (!regularEps.length) return '';
  if (afterVideoId) {
    const idx = regularEps.findIndex(v => videoIdOf(meta.id, v) === afterVideoId);
    if (idx >= 0) {
      const next = regularEps.slice(idx + 1).find(v => !watchedSet.has(videoIdOf(meta.id, v)) && isEpisodeAired(v));
      if (next) return videoIdOf(meta.id, next);
    }
  }
  const firstUnwatched = regularEps.find(v => !watchedSet.has(videoIdOf(meta.id, v)) && isEpisodeAired(v));
  return firstUnwatched ? videoIdOf(meta.id, firstUnwatched) : videoIdOf(meta.id, regularEps[regularEps.length - 1]);
}

export async function toggleEpisodeWatched(meta, season, epNum) {
  const info = await getSeriesProgressInfo(meta);
  const targetEp = (meta.videos || []).find(v => Number(v.season) === Number(season) && Number(v.episode ?? v.number) === Number(epNum));
  const vid = targetEp ? videoIdOf(meta.id, targetEp) : `${meta.id}:${season}:${epNum}`;
  const watchedSet = new Set(info.watchedSet);
  const nowWatched = !watchedSet.has(vid);
  if (nowWatched) watchedSet.add(vid);
  else watchedSet.delete(vid);

  const nextVid = nowWatched ? findNextUnwatchedVideoId(meta, watchedSet, vid) : vid;
  await persistSeriesLibraryPatch(meta, watchedSet, nextVid);
  if (state.traktStatus?.connected) {
    api.traktMarkHistory('series', meta.id, Number(season), Number(epNum), nowWatched);
  }
  return { nowWatched, nextVid };
}

export async function markSeasonWatched(meta, season, markAsWatched = true) {
  const info = await getSeriesProgressInfo(meta);
  const watchedSet = new Set(info.watchedSet);
  const seasonEps = getOrderedVideos(meta).filter(v => Number(v.season) === Number(season) && (isEpisodeAired(v) || !markAsWatched));
  let lastVid = '';
  for (const ep of seasonEps) {
    const vid = videoIdOf(meta.id, ep);
    lastVid = vid;
    if (markAsWatched) watchedSet.add(vid);
    else watchedSet.delete(vid);
  }
  const nextVid = markAsWatched
    ? findNextUnwatchedVideoId(meta, watchedSet, lastVid)
    : (seasonEps[0] ? videoIdOf(meta.id, seasonEps[0]) : '');
  await persistSeriesLibraryPatch(meta, watchedSet, nextVid);
  return { count: seasonEps.length, markAsWatched, nextVid };
}

export async function markUpToEpisodeWatched(meta, season, epNum) {
  const info = await getSeriesProgressInfo(meta);
  const watchedSet = new Set(info.watchedSet);
  const regularEps = getOrderedVideos(meta).filter(v => Number(v.season || 0) > 0);
  let lastVid = '';
  let count = 0;
  for (const ep of regularEps) {
    const s = Number(ep.season);
    const e = Number(ep.episode ?? ep.number);
    if (s < Number(season) || (s === Number(season) && e <= Number(epNum))) {
      const vid = videoIdOf(meta.id, ep);
      watchedSet.add(vid);
      lastVid = vid;
      count++;
    }
  }
  const nextVid = findNextUnwatchedVideoId(meta, watchedSet, lastVid);
  await persistSeriesLibraryPatch(meta, watchedSet, nextVid);
  return { count, nextVid };
}

export async function toggleMovieWatched(meta) {
  const cur = getMovieProgressInfo(meta);
  const nowWatched = !cur.watched;
  const existing = getLibraryItem(meta.id);
  const nowIso = new Date().toISOString();

  await saveLocalRecord(meta.id, {
    watched: nowWatched ? ['__MOVIE__'] : [],
    unwatched: nowWatched ? [] : ['__MOVIE__'],
    progress: nowWatched ? {} : (getLocalRecord(meta.id)?.progress || {}),
    lastVideoId: '',
  });

  const prevState = existing?.state || {};
  const libItem = {
    ...(existing || {}),
    _id: meta.id,
    name: meta.name || existing?.name || meta.id,
    type: 'movie',
    poster: meta.poster || existing?.poster || `https://images.metahub.space/poster/medium/${meta.id}/img`,
    posterShape: existing?.posterShape || 'poster',
    removed: existing ? Boolean(existing.removed) : false,
    temp: existing ? Boolean(existing.temp) : true,
    _ctime: existing?._ctime || nowIso,
    _mtime: nowIso,
    state: {
      ...prevState,
      lastWatched: nowIso,
      timeOffset: nowWatched ? 0 : (prevState.timeOffset || 0),
      flaggedWatched: nowWatched ? 1 : 0,
      timesWatched: nowWatched ? Math.max(1, (prevState.timesWatched || 0) + 1) : 0,
    },
  };
  const idx = (state.library || []).findIndex(x => x._id === meta.id);
  if (idx >= 0) state.library[idx] = libItem;
  else state.library.unshift(libItem);
  if (state.session) api.updateLibrary(libItem).catch(() => {});
  if (state.traktStatus?.connected) {
    api.traktMarkHistory('movie', meta.id, null, null, nowWatched);
  }
  return nowWatched;
}

export async function recordPlaybackProgress(meta, episode, streamId, timeSec, durationSec) {
  if (!meta?.id || durationSec <= 30) return;
  const finished = (timeSec / durationSec) >= 0.85;

  if (meta.type === 'series' && Array.isArray(meta.videos) && meta.videos.length && episode) {
    const info = await getSeriesProgressInfo(meta);
    const watchedSet = new Set(info.watchedSet);
    const vid = videoIdOf(meta.id, episode);
    let nextVid = vid;
    if (finished) {
      watchedSet.add(vid);
      nextVid = findNextUnwatchedVideoId(meta, watchedSet, vid);
    }
    await persistSeriesLibraryPatch(
      meta,
      watchedSet,
      nextVid,
      finished ? null : { videoId: vid, timeSec, durationSec },
    );
    return;
  }

  // Movie playback progress
  const existing = getLibraryItem(meta.id);
  const nowIso = new Date().toISOString();
  const prevLocal = getLocalRecord(meta.id) || { watched: [], unwatched: [], progress: {} };
  await saveLocalRecord(meta.id, {
    watched: finished ? ['__MOVIE__'] : (prevLocal.watched || []),
    unwatched: finished ? [] : (prevLocal.unwatched || []),
    progress: finished
      ? {}
      : { ...(prevLocal.progress || {}), [meta.id]: { time: Math.floor(timeSec), duration: Math.floor(durationSec), updatedAt: Date.now() } },
    lastVideoId: '',
  });

  const prevState = existing?.state || {};
  const libItem = {
    ...(existing || {}),
    _id: meta.id,
    name: meta.name || existing?.name || meta.id,
    type: meta.type || 'movie',
    poster: meta.poster || existing?.poster || `https://images.metahub.space/poster/medium/${meta.id}/img`,
    removed: existing ? Boolean(existing.removed) : false,
    temp: existing ? Boolean(existing.temp) : true,
    _ctime: existing?._ctime || nowIso,
    _mtime: nowIso,
    state: {
      ...prevState,
      lastWatched: nowIso,
      timeOffset: finished ? 0 : Math.floor(timeSec * 1000),
      duration: Math.floor(durationSec * 1000),
      video_id: streamId,
      flaggedWatched: finished ? 1 : 0,
      timesWatched: finished ? Math.max(1, (prevState.timesWatched || 0) + 1) : (prevState.timesWatched || 0),
    },
  };
  const idx = (state.library || []).findIndex(x => x._id === meta.id);
  if (idx >= 0) state.library[idx] = libItem;
  else state.library.unshift(libItem);
  if (state.session) api.updateLibrary(libItem).catch(() => {});
}
