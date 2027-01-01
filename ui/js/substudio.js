import { api } from './api.js';
import { state, escHtml, toast, persistConfig, saveJsonKey } from './store.js';

const FPS_PRESETS = [
  { id: '1:1', label: '1:1', ratio: 1.0 },
  { id: '25_23', label: '25→23.976', ratio: 23.976023976 / 25.0 },
  { id: '23_25', label: '23.976→25', ratio: 25.0 / 23.976023976 },
  { id: '24_23', label: '24→23.976', ratio: 23.976023976 / 24.0 },
  { id: '23_24', label: '23.976→24', ratio: 24.0 / 23.976023976 },
];

export const subStudio = {
  open: false,
  entries: [],
  filterLang: 'tr', // tr | en | all | embedded
  searchQuery: '',
  activeEntry: null,
  primaryCues: [],
  secondaryCues: [],
  dualEnabled: false,
  liveTranslateActive: false,
  translateCache: new Map(),
  inFlightTranslate: new Set(),
  offset: 0,      // b in t_video = fpsScale * t_sub + offset
  fpsScale: 1.0,  // a in t_video = fpsScale * t_sub + offset
  syncNote: '',
  syncBusy: false,
  movieHash: null,      // { hash, byte_size, elapsed_ms }
  currentStreamUrl: '',
  currentStreamName: '',
  currentImdbId: '',
  currentTitle: '',
  currentMediaType: 'movie',
  currentSeason: null,
  currentEpisode: null,
  twoTapStep: 0,
  twoTapVideoTime: 0,
  driftCalibPoint1: null, // { subT, videoT }
  triedUrls: new Set(),
  lastRenderedKey: '',
  getCurrentTime: () => 0,
  isPaused: () => false,
  getVideoFps: () => 0,
  getVideoHeight: () => 0,
  onTracksRequest: () => [],
  onEmbeddedSelect: () => {},
};

function syncMemoryKey() {
  if (subStudio.movieHash?.hash) return `hash:${subStudio.movieHash.hash}`;
  if (subStudio.currentStreamName) return `file:${subStudio.currentImdbId}:${subStudio.currentStreamName.slice(0, 48)}`;
  return subStudio.currentImdbId;
}

function saveSyncMemory() {
  const key = syncMemoryKey();
  if (!key) return;
  state.subOffsets[key] = { offset: subStudio.offset, fpsScale: subStudio.fpsScale };
  saveJsonKey('cc_sub_offsets', state.subOffsets);
}

function restoreSyncMemory() {
  const keys = [
    subStudio.movieHash?.hash ? `hash:${subStudio.movieHash.hash}` : null,
    subStudio.currentStreamName ? `file:${subStudio.currentImdbId}:${subStudio.currentStreamName.slice(0, 48)}` : null,
    subStudio.currentImdbId,
  ].filter(Boolean);

  for (const k of keys) {
    const saved = state.subOffsets?.[k];
    if (saved != null) {
      if (typeof saved === 'number') {
        subStudio.offset = saved;
        subStudio.fpsScale = 1.0;
      } else if (typeof saved === 'object') {
        subStudio.offset = Number(saved.offset || 0);
        subStudio.fpsScale = Number(saved.fpsScale || 1.0);
      }
      return true;
    }
  }
  return false;
}

export function resetSubStudio() {
  subStudio.open = false;
  subStudio.entries = [];
  subStudio.activeEntry = null;
  subStudio.primaryCues = [];
  subStudio.secondaryCues = [];
  subStudio.dualEnabled = false;
  subStudio.liveTranslateActive = false;
  subStudio.translateCache.clear();
  subStudio.inFlightTranslate.clear();
  subStudio.offset = 0;
  subStudio.fpsScale = 1.0;
  subStudio.syncNote = '';
  subStudio.syncBusy = false;
  subStudio.movieHash = null;
  subStudio.twoTapStep = 0;
  subStudio.driftCalibPoint1 = null;
  subStudio.triedUrls.clear();
  subStudio.lastRenderedKey = '';
}

function currentProviderPrefs() {
  return {
    opensubtitles: state.config.subProvOpensubtitles !== false,
    subtitledb: state.config.subProvSubtitledb !== false,
    gestdown: !!state.config.subProvGestdown,
  };
}

function pickBestRefEn(excludeUrl = null) {
  return subStudio.entries.find(e => e.lang === 'en' && e.hash_match && e.url !== excludeUrl)
    || subStudio.entries.find(e => e.lang === 'en' && e.score >= 58 && e.url !== excludeUrl)
    || subStudio.entries.find(e => e.lang === 'en' && e.url !== excludeUrl);
}

export async function refreshSubStudioSources() {
  if (!subStudio.currentImdbId) return;
  await api.subsClearCache().catch(() => {});
  toast('Altyazı kaynakları yenileniyor...');
  try {
    const list = await api.subsSearch(
      subStudio.currentMediaType,
      subStudio.currentImdbId,
      subStudio.currentSeason,
      subStudio.currentEpisode,
      subStudio.currentStreamName || '',
      subStudio.movieHash?.hash || null,
      subStudio.movieHash?.byte_size || null,
      subStudio.currentTitle || null,
      currentProviderPrefs(),
    );
    subStudio.entries = Array.isArray(list) ? list : [];
    const trC = subStudio.entries.filter(e => e.lang === 'tr').length;
    toast(`${trC} Türkçe · ${subStudio.entries.length} toplam altyazı bulundu`);
    if (subStudio.open) renderSubStudioPanel();
  } catch (e) {
    toast('Altyazı araması başarısız: ' + e);
  }
}

export async function initSubStudioForStream({
  mediaType,
  imdbId,
  title,
  season,
  episode,
  streamName,
  streamUrl,
  getCurrentTime,
  isPaused,
  getVideoFps,
  getVideoHeight,
  onTracksRequest,
  onEmbeddedSelect,
}) {
  resetSubStudio();
  subStudio.currentMediaType = mediaType;
  subStudio.currentImdbId = imdbId;
  subStudio.currentTitle = title || '';
  subStudio.currentSeason = season ?? null;
  subStudio.currentEpisode = episode ?? null;
  subStudio.currentStreamName = streamName || '';
  subStudio.currentStreamUrl = streamUrl || '';
  subStudio.getCurrentTime = getCurrentTime;
  subStudio.isPaused = isPaused;
  subStudio.getVideoFps = getVideoFps || (() => 0);
  subStudio.getVideoHeight = getVideoHeight || (() => 0);
  subStudio.onTracksRequest = onTracksRequest;
  subStudio.onEmbeddedSelect = onEmbeddedSelect;

  // Phase 1: Compute 64-bit OpenSubtitles moviehash via HTTP Range (~80 ms, 128 KB only!)
  if (streamUrl && (streamUrl.startsWith('http://') || streamUrl.startsWith('https://'))) {
    try {
      subStudio.movieHash = await api.subsComputeHash(streamUrl);
    } catch {
      subStudio.movieHash = null;
    }
  }

  const hadSavedSync = restoreSyncMemory();

  try {
    const list = await api.subsSearch(
      mediaType,
      imdbId,
      season,
      episode,
      streamName || '',
      subStudio.movieHash?.hash || null,
      subStudio.movieHash?.byte_size || null,
      title || null,
      currentProviderPrefs(),
    );
    subStudio.entries = Array.isArray(list) ? list : [];

    // Phase 2 & 3: Smart 4K Auto-Load + Automatic Rust Piecewise Sync & Hybrid Recap Patcher!
    if (state.config.autoTrSub) {
      const bestTr = subStudio.entries.find(e => e.lang === 'tr');
      const refEn = pickBestRefEn(bestTr?.url);

      if (bestTr) {
        const ok = await loadSubtitleEntry(bestTr, false, { keepOffset: hadSavedSync });
        if (ok) {
          const firstTrStart = subStudio.primaryCues.length ? subStudio.primaryCues[0].start : 0;
          if (bestTr.hash_match && firstTrStart < 18) {
            subStudio.syncNote = `🎯 %100 Dosya Hash Eşleşti (${subStudio.movieHash?.elapsed_ms ?? 80}ms)`;
            toast('🎯 %100 Hash eşleşmeli Türkçe altyazı yüklendi!');
          } else if (refEn && (!hadSavedSync || firstTrStart >= 18)) {
            // AUTO-SYNC in <20 ms against EN reference + auto-patch missing opening recap!
            runReferenceAutoSync(refEn.url, true);
          } else if (hadSavedSync) {
            subStudio.syncNote = `💾 Kayıtlı senkron geri yüklendi (${subStudio.offset >= 0 ? '+' : ''}${subStudio.offset.toFixed(2)}s)`;
          }
        }
      } else if (state.config.liveTranslate) {
        const bestEn = refEn || subStudio.entries.find(e => e.lang === 'en');
        if (bestEn) {
          await activateLiveEnToTr(bestEn, false);
          toast('TR bulunamadı — uyumlu EN üzerinden Canlı Türkçe Çeviri aktif!');
        }
      }
    }
    if (subStudio.open) renderSubStudioPanel();
  } catch (e) {
    console.warn('Subtitle search error:', e);
  }
}

export async function loadSubtitleEntry(entry, showToast = true, opts = {}) {
  try {
    const cues = await api.subsDownload(entry.url, state.config.cleanSdh);
    subStudio.activeEntry = entry;
    subStudio.primaryCues = cues;
    subStudio.triedUrls.add(entry.url);
    subStudio.lastRenderedKey = '';
    // Always reset stale offset from a previously selected subtitle!
    if (!opts.keepOffset) {
      subStudio.offset = 0;
      subStudio.fpsScale = 1.0;
      subStudio.syncNote = '';
    }
    if (entry.lang === 'tr') {
      subStudio.liveTranslateActive = false;
    }
    if (entry.hash_match) {
      subStudio.offset = 0;
      subStudio.fpsScale = 1.0;
      subStudio.syncNote = '🎯 %100 Hash Eşleşmesi (Sıfır Kayma)';
    }
    api.mpvSet('sid', 'no').catch(() => {});
    if (subStudio.liveTranslateActive && cues.length) {
      const subT = (subStudio.getCurrentTime() - subStudio.offset) / (subStudio.fpsScale || 1.0);
      const nearIdx = findNearestCueIndex(cues, subT);
      prefetchLookaheadTranslations(cues, nearIdx, true);
    }
    renderSubtitleStageTick(subStudio.getCurrentTime(), subStudio.isPaused());
    if (showToast) toast(`Altyazı yüklendi (${cues.length} satır): ${entry.name.slice(0, 44)}`);
    if (subStudio.open) renderSubStudioPanel();
    return true;
  } catch (e) {
    if (showToast) toast('Altyazı yüklenemedi: ' + e);
    return false;
  }
}

export async function activateLiveEnToTr(forcedEnEntry = null, showToast = true) {
  let targetEn = forcedEnEntry;
  if (!targetEn) {
    if (subStudio.activeEntry?.lang === 'en' && subStudio.primaryCues.length) {
      targetEn = subStudio.activeEntry;
    } else {
      targetEn = subStudio.entries.find(e => e.lang === 'en' && e.hash_match)
        || subStudio.entries.find(e => e.lang === 'en');
    }
  }
  if (!targetEn) {
    if (showToast) toast('Canlı çeviri için İngilizce altyazı bulunamadı');
    return false;
  }

  subStudio.liveTranslateActive = true;
  if (subStudio.activeEntry?.url !== targetEn.url || !subStudio.primaryCues.length) {
    const ok = await loadSubtitleEntry(targetEn, false);
    if (!ok) {
      subStudio.liveTranslateActive = false;
      return false;
    }
  }

  subStudio.syncNote = targetEn.hash_match
    ? 'EN → TR Canlı Çeviri (%100 Hash Uyumlu)'
    : `EN → TR Canlı Çeviri (${targetEn.name.slice(0, 32)})`;
  subStudio.lastRenderedKey = '';
  const subT = (subStudio.getCurrentTime() - subStudio.offset) / (subStudio.fpsScale || 1.0);
  const nearIdx = findNearestCueIndex(subStudio.primaryCues, subT);
  prefetchLookaheadTranslations(subStudio.primaryCues, nearIdx, true);
  if (showToast) toast(`EN → TR Canlı Çeviri aktif (${targetEn.name.slice(0, 36)})`);
  if (subStudio.open) renderSubStudioPanel();
  return true;
}

/* ---------------- PHASE 3 & 5: PIECEWISE PER-ACT SYNC + HYBRID RECAP PATCH + AUDIO-VAD ---------------- */
async function runReferenceAutoSync(refUrl, silent = false, refCuesDirect = null) {
  if (!subStudio.primaryCues.length || subStudio.syncBusy) return false;
  subStudio.syncBusy = true;
  if (subStudio.open) renderSubStudioPanel();
  try {
    const res = await api.subsSyncPiecewise(
      subStudio.primaryCues,
      refCuesDirect ? null : refUrl,
      refCuesDirect || null,
      state.config.cleanSdh,
      true,
      subStudio.currentTitle || null,
    );
    if (Array.isArray(res?.adjusted_cues) && res.adjusted_cues.length) {
      subStudio.primaryCues = res.adjusted_cues;
      subStudio.offset = 0;
      subStudio.fpsScale = 1.0;
    } else {
      subStudio.offset = Number(res?.base_offset || 0);
      subStudio.fpsScale = Number(res?.base_fps_scale || 1.0);
    }
    subStudio.syncNote = `${res.detail} (${res.elapsed_ms}ms)`;
    subStudio.lastRenderedKey = '';
    renderSubtitleStageTick(subStudio.getCurrentTime(), subStudio.isPaused());
    if (!silent) {
      toast(`Perde Senkronu (${res.elapsed_ms}ms): ${res.detail}`, 3600);
    }
    return true;
  } catch (e) {
    if (!silent) toast('Referans senkron hatası: ' + e);
    return false;
  } finally {
    subStudio.syncBusy = false;
    if (subStudio.open) renderSubStudioPanel();
  }
}

export async function extractMkvTrackForStudio(subStreamIdx, trackLabel, translateToTr = true) {
  if (subStudio.syncBusy) return;
  subStudio.syncBusy = true;
  subStudio.syncNote = 'MKV gömülü altyazı çıkarılıyor (Rust/ffmpeg)...';
  if (subStudio.open) renderSubStudioPanel();
  toast('MKV gömülü metin altyazı çıkarılıyor...', 2600);
  try {
    const cues = await api.subsExtractMkv(subStreamIdx, state.config.cleanSdh, subStudio.currentStreamUrl || null);
    if (translateToTr) {
      subStudio.activeEntry = {
        id: `mkv-ext-${subStreamIdx}`,
        url: `mkv://sub/${subStreamIdx}`,
        lang: 'en',
        name: `MKV Gömülü · ${trackLabel}`,
        provider: 'MKV GÖMÜLÜ',
        score: 100,
        hash_match: true,
      };
      subStudio.primaryCues = cues;
      subStudio.offset = 0;
      subStudio.fpsScale = 1.0;
      subStudio.liveTranslateActive = true;
      subStudio.syncNote = `MKV %100 Kare-Uyumlu → Canlı Türkçe (${cues.length} satır)`;
      subStudio.lastRenderedKey = '';
      api.mpvSet('sid', 'no').catch(() => {});
      const nearIdx = findNearestCueIndex(cues, subStudio.getCurrentTime());
      prefetchLookaheadTranslations(cues, nearIdx, true);
      toast(`MKV gömülü altyazı çıkarıldı (${cues.length} satır) — Canlı TR aktif!`);
    } else if (subStudio.primaryCues.length) {
      // Use MKV embedded English as 100% frame-accurate reference for current TR subtitle!
      subStudio.syncBusy = false;
      await runReferenceAutoSync(null, false, cues);
      return;
    }
  } catch (e) {
    subStudio.syncNote = '';
    toast(String(e), 4200);
  } finally {
    subStudio.syncBusy = false;
    if (subStudio.open) renderSubStudioPanel();
  }
}

export async function exportActiveSubAsSrt() {
  if (!subStudio.primaryCues.length) {
    toast('Dışa aktarılacak aktif altyazı yok');
    return;
  }
  try {
    // If liveTranslateActive is on, bake cached Turkish lines into exported cues!
    const cuesToExport = subStudio.liveTranslateActive
      ? subStudio.primaryCues.map(c => {
          const tr = subStudio.translateCache.get(c.raw_text?.trim());
          return tr ? { ...c, raw_text: tr, html: escHtml(tr) } : c;
        })
      : subStudio.primaryCues;
    const epTag = subStudio.currentSeason && subStudio.currentEpisode
      ? ` S${subStudio.currentSeason}E${subStudio.currentEpisode}`
      : '';
    const title = `${subStudio.currentTitle || subStudio.currentImdbId || 'CrimsonSub'}${epTag}`;
    const savedPath = await api.subsExportSrt(cuesToExport, subStudio.offset, subStudio.fpsScale, title);
    toast(`SRT kaydedildi: ${savedPath}`, 4200);
  } catch (e) {
    toast('SRT kaydetme hatası: ' + e);
  }
}

export async function runAudioVadAutoSync() {
  if (!subStudio.primaryCues.length) {
    toast('Önce bir Türkçe altyazı seçmelisin');
    return;
  }
  if (subStudio.syncBusy) return;
  subStudio.syncBusy = true;
  subStudio.syncNote = '🎙 4K ses akışı analiz ediliyor (Rust Audio-VAD)...';
  if (subStudio.open) renderSubStudioPanel();
  toast('🎙 4K ses dalgasından konuşmalar okunuyor (~2–3 sn)...', 3000);

  try {
    const res = await api.subsSyncAudioVad(
      subStudio.primaryCues,
      subStudio.getCurrentTime(),
      subStudio.fpsScale,
      subStudio.currentStreamUrl || null,
    );
    subStudio.offset = Number(res.offset_b || 0);
    subStudio.fpsScale = Number(res.fps_scale_a || subStudio.fpsScale);
    subStudio.syncNote = `🎙 ${res.detail} (${res.elapsed_ms}ms)`;
    subStudio.lastRenderedKey = '';
    saveSyncMemory();
    toast(`✓ Rust Sesten Senkron (${res.elapsed_ms}ms): ${res.offset_b >= 0 ? '+' : ''}${res.offset_b.toFixed(2)}s`, 3800);
  } catch (e) {
    subStudio.syncNote = '';
    toast('Sesten senkron hatası: ' + e, 4500);
  } finally {
    subStudio.syncBusy = false;
    if (subStudio.open) renderSubStudioPanel();
  }
}

export async function runSmartAutoSync() {
  if (!subStudio.primaryCues.length) {
    toast('Önce bir Türkçe altyazı seç');
    return;
  }
  // Prefer Mod A (<20 ms pure Rust piecewise alignment + auto recap patcher) whenever an EN reference exists!
  const refEn = pickBestRefEn(subStudio.activeEntry?.url);
  if (refEn) {
    const ok = await runReferenceAutoSync(refEn.url, false);
    if (ok) return;
  }
  // Otherwise use Mod B (overlap-weighted 4K Audio-VAD straight from the stream's spoken voices!)
  await runAudioVadAutoSync();
}

export async function loadSecondaryEnglish() {
  const bestEn = subStudio.entries.find(e => e.lang === 'en' && e.hash_match)
    || subStudio.entries.find(e => e.lang === 'en');
  if (!bestEn) {
    toast('Çift altyazı için İngilizce kaynak bulunamadı');
    return;
  }
  try {
    subStudio.secondaryCues = await api.subsDownload(bestEn.url, state.config.cleanSdh);
    subStudio.dualEnabled = true;
    subStudio.lastRenderedKey = '';
    toast('Çift altyazı (TR + EN) aktif! Duraklatıp kelimelere tıkla.');
    if (subStudio.open) renderSubStudioPanel();
  } catch (e) {
    toast('EN altyazı indirilemedi: ' + e);
  }
}

export async function tryNextSubtitle() {
  const lang = subStudio.filterLang === 'en' ? 'en' : 'tr';
  const next = subStudio.entries.find(e => e.lang === lang && !subStudio.triedUrls.has(e.url))
    || subStudio.entries.find(e => !subStudio.triedUrls.has(e.url));
  if (!next) {
    toast('Denenebilecek başka altyazı kalmadı');
    return;
  }
  await loadSubtitleEntry(next, true);
}

export async function loadLocalSubtitleText(text, filename) {
  try {
    const cues = await api.subsParseLocal(text, state.config.cleanSdh);
    if (!cues?.length) {
      toast('Geçersiz veya boş .srt/.vtt dosyası');
      return;
    }
    subStudio.activeEntry = { id: 'local', name: filename, lang: 'tr', provider: 'YEREL DOSYA', score: 100, hash_match: false };
    subStudio.primaryCues = cues;
    subStudio.lastRenderedKey = '';
    api.mpvSet('sid', 'no').catch(() => {});
    toast(`Yerel altyazı yüklendi (${cues.length} satır): ${filename}`);
    if (subStudio.open) renderSubStudioPanel();
  } catch (e) {
    toast('Yerel altyazı okunamadı: ' + e);
  }
}

export function adjustSubOffset(delta, absolute = false) {
  subStudio.offset = absolute ? delta : Math.round((subStudio.offset + delta) * 100) / 100;
  saveSyncMemory();
  subStudio.lastRenderedKey = '';
  toast(`Altyazı senkronu: ${subStudio.offset >= 0 ? '+' : ''}${subStudio.offset.toFixed(2)}s`, 1500);
  if (subStudio.open) renderSubStudioPanel();
}

export function setFpsScale(ratio, label) {
  subStudio.fpsScale = ratio;
  subStudio.syncNote = ratio === 1.0 ? '' : `🎞 FPS Ölçek: ${label}`;
  saveSyncMemory();
  subStudio.lastRenderedKey = '';
  toast(`FPS Dönüşümü: ${label}`, 1800);
  if (subStudio.open) renderSubStudioPanel();
}

export function handleTwoTapSync() {
  const t = subStudio.getCurrentTime();
  if (subStudio.twoTapStep === 0) {
    subStudio.twoTapStep = 1;
    subStudio.twoTapVideoTime = t;
    toast('1/2: Oyuncu konuştuğu an kaydedildi! Şimdi o replik ekranda çıkınca tekrar bas.', 3500);
  } else {
    const subLookupT = (t - subStudio.offset) / (subStudio.fpsScale || 1.0);
    const activeCue = findActiveCue(subStudio.primaryCues, subLookupT);
    if (activeCue) {
      const neededOffset = Math.round((subStudio.twoTapVideoTime - activeCue.start * subStudio.fpsScale) * 100) / 100;
      adjustSubOffset(neededOffset, true);
      toast(`✓ 2-Dokunuş Senkron: ${neededOffset >= 0 ? '+' : ''}${neededOffset.toFixed(2)}s`);
    } else {
      const diff = Math.round((subStudio.twoTapVideoTime - t) * 100) / 100;
      adjustSubOffset(diff, false);
    }
    subStudio.twoTapStep = 0;
  }
  if (subStudio.open) renderSubStudioPanel();
}

async function handleTwoPointDriftCalib() {
  const videoT = subStudio.getCurrentTime();
  const subT = (videoT - subStudio.offset) / (subStudio.fpsScale || 1.0);
  const cue = findActiveCue(subStudio.primaryCues, subT);
  const anchorSubT = cue ? cue.start : subT;

  if (!subStudio.driftCalibPoint1) {
    subStudio.driftCalibPoint1 = { subT: anchorSubT, videoT };
    toast('📍 Nokta 1 kaydedildi! 10–20 dk ileri sar, kayma oluşunca Nokta 2\'ye bas.', 4000);
    if (subStudio.open) renderSubStudioPanel();
    return;
  }

  try {
    const p1 = subStudio.driftCalibPoint1;
    const res = await api.subsSolveTwoPoint(p1.subT, p1.videoT, anchorSubT, videoT);
    subStudio.offset = Number(res.offset_b);
    subStudio.fpsScale = Number(res.fps_scale_a);
    subStudio.syncNote = `📐 ${res.detail}`;
    subStudio.driftCalibPoint1 = null;
    subStudio.lastRenderedKey = '';
    saveSyncMemory();
    toast(`✓ FPS Kayması Çözüldü: ${res.detail}`, 4000);
  } catch (e) {
    toast(String(e), 4000);
    subStudio.driftCalibPoint1 = null;
  }
  if (subStudio.open) renderSubStudioPanel();
}

function findActiveCueIndex(cues, subTimeSec) {
  if (!cues?.length) return -1;
  let lo = 0;
  let hi = cues.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const c = cues[mid];
    if (subTimeSec < c.start) hi = mid - 1;
    else if (subTimeSec > c.end) lo = mid + 1;
    else return mid;
  }
  return -1;
}

function findActiveCue(cues, subTimeSec) {
  const idx = findActiveCueIndex(cues, subTimeSec);
  return idx >= 0 ? cues[idx] : null;
}

function findNearestCueIndex(cues, subTimeSec) {
  if (!cues?.length) return -1;
  let lo = 0;
  let hi = cues.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cues[mid].end < subTimeSec) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function prefetchLookaheadTranslations(cues, startIdx, forceRender = false) {
  if (!cues?.length || startIdx < 0) return;
  const cueSlice = [];
  const winStart = Math.max(0, startIdx - 1);
  const winEnd = Math.min(cues.length, startIdx + 24);
  for (let i = winStart; i < winEnd; i++) {
    const c = cues[i];
    const txt = c?.raw_text?.trim();
    if (txt && !subStudio.translateCache.has(txt) && !subStudio.inFlightTranslate.has(txt)) {
      cueSlice.push(c);
    }
  }
  if (!cueSlice.length) return;
  for (const c of cueSlice) subStudio.inFlightTranslate.add(c.raw_text.trim());

  // Uses Sentence-Stitched 0-token free NMT by default (or user's optional Gemini/DeepL key if configured in Settings)
  api.subsTranslateStitched(cueSlice, subStudio.currentTitle || null)
    .then(map => {
      if (map && typeof map === 'object') {
        for (const [src, tr] of Object.entries(map)) {
          if (tr) subStudio.translateCache.set(src, tr);
        }
        subStudio.lastRenderedKey = '';
        if (forceRender || subStudio.isPaused()) {
          renderSubtitleStageTick(subStudio.getCurrentTime(), subStudio.isPaused());
        }
      }
    })
    .catch(() => {})
    .finally(() => {
      for (const c of cueSlice) subStudio.inFlightTranslate.delete(c.raw_text.trim());
    });
}

function wrapClickableWords(rawText) {
  return rawText
    .split(/(\s+)/)
    .map(tok => {
      if (!tok.trim()) return tok;
      const clean = tok.replace(/[^a-zA-Z'-]/g, '');
      if (clean.length >= 2) {
        return `<span class="studio-word" data-word="${escHtml(clean)}" data-ctx="${escHtml(rawText)}">${escHtml(tok)}</span>`;
      }
      return escHtml(tok);
    })
    .join('');
}

async function openWordPopup(word, context) {
  const host = document.getElementById('view-player');
  if (!host) return;
  host.querySelector('.word-popup')?.remove();
  const pop = document.createElement('div');
  pop.className = 'word-popup';
  pop.innerHTML = `
    <div>
      <div style="font-size:15px;font-weight:800;color:#fff">${escHtml(word)}</div>
      <div style="font-size:13px;color:#fda4af" id="wp-tr">Çevriliyor...</div>
    </div>
    <button class="btn btn-primary btn-sm" id="wp-save">+ Deftere Kaydet</button>
    <button class="icon-btn" style="width:28px;height:28px" id="wp-close">✕</button>
  `;
  host.appendChild(pop);
  pop.querySelector('#wp-close').onclick = () => pop.remove();

  let translated = '';
  try {
    translated = await api.subsTranslate(word);
    pop.querySelector('#wp-tr').textContent = translated;
  } catch {
    pop.querySelector('#wp-tr').textContent = 'Çeviri alınamadı';
  }
  pop.querySelector('#wp-save').onclick = async () => {
    state.vocab.unshift({
      word,
      translation: translated || word,
      context: context.slice(0, 120),
      date: new Date().toISOString().slice(0, 10),
    });
    await saveJsonKey('cc_vocab', state.vocab);
    toast(`"${word}" kelime defterine kaydedildi!`);
    pop.remove();
  };
}

export function renderSubtitleStageTick(currentTime, paused) {
  const stage = document.getElementById('studio-sub-stage');
  if (!stage) return;

  const sizePct = Number(state.config.subSize || 100);
  const pxSize = Math.round(42 * (sizePct / 100));
  const posBottom = Number(state.config.subPos || 11);
  const subFont = state.config.subFont || 'jakarta';
  const subColor = state.config.subColor || '#ffffff';
  const subBgOpacity = Number.isFinite(Number(state.config.subBgOpacity)) ? Number(state.config.subBgOpacity) : 55;
  const fontMap = {
    jakarta: "'Plus Jakarta Sans', 'Segoe UI', system-ui, sans-serif",
    inter: "'Inter', 'Segoe UI', system-ui, sans-serif",
    serif: "Georgia, 'Times New Roman', serif",
    mono: "'JetBrains Mono', Consolas, monospace",
  };

  const keepReplayBoost = stage.classList.contains('replay-boost');
  stage.className = `studio-sub-stage preset-${state.config.subPreset || 'netflix'}${keepReplayBoost ? ' replay-boost' : ''}`;
  stage.style.bottom = `${posBottom}%`;
  stage.style.setProperty('--sub-font', fontMap[subFont] || fontMap.jakarta);
  stage.style.setProperty('--sub-color', subColor);
  stage.style.setProperty('--sub-bg-alpha', (subBgOpacity / 100).toFixed(2));

  // Exact linear transform: t_video = fpsScale * t_sub + offset  =>  t_sub = (t_video - offset) / fpsScale
  const subTime = (currentTime - subStudio.offset) / (subStudio.fpsScale || 1.0);
  const idx1 = findActiveCueIndex(subStudio.primaryCues, subTime);
  const c1 = idx1 >= 0 ? subStudio.primaryCues[idx1] : null;
  const c2 = subStudio.dualEnabled ? findActiveCue(subStudio.secondaryCues, subTime) : null;

  let c1Html = c1 ? c1.html : '';
  if (subStudio.liveTranslateActive && subStudio.primaryCues.length) {
    if (c1) {
      const cached = subStudio.translateCache.get(c1.raw_text);
      if (cached) {
        c1Html = escHtml(cached);
      }
      prefetchLookaheadTranslations(subStudio.primaryCues, idx1, true);
    } else {
      // Pre-translate upcoming cues even while between dialogue lines so zero English flashes!
      const nearIdx = findNearestCueIndex(subStudio.primaryCues, subTime);
      prefetchLookaheadTranslations(subStudio.primaryCues, nearIdx, false);
    }
  }

  const key = `${c1?.start ?? ''}|${c1Html}|${c2?.start ?? ''}|${paused ? 1 : 0}|${pxSize}|${state.config.subPreset}|${subFont}|${subColor}|${subBgOpacity}`;
  if (key === subStudio.lastRenderedKey) return;
  subStudio.lastRenderedKey = key;

  let html = '';
  if (c1) {
    const content = paused && !subStudio.dualEnabled && subStudio.activeEntry?.lang === 'en'
      ? wrapClickableWords(c1.raw_text)
      : c1Html;
    html += `<div class="studio-sub-line" style="font-size:${pxSize}px !important">${content}</div>`;
  }
  if (c2) {
    const content2 = paused ? wrapClickableWords(c2.raw_text) : c2.html;
    html += `<div class="studio-sub-line studio-sub-secondary" style="font-size:${Math.round(pxSize * 0.78)}px !important">${content2}</div>`;
  }
  stage.innerHTML = html;

  if (paused) {
    stage.querySelectorAll('.studio-word').forEach(span => {
      span.onclick = (e) => {
        e.stopPropagation();
        openWordPopup(span.dataset.word, span.dataset.ctx || '');
      };
    });
  }
}

export function renderSubStudioPanel() {
  const panel = document.getElementById('studio-panel');
  if (!panel) return;
  if (!subStudio.open) {
    panel.classList.add('hidden');
    return;
  }
  panel.classList.remove('hidden');

  const trCount = subStudio.entries.filter(e => e.lang === 'tr').length;
  const enCount = subStudio.entries.filter(e => e.lang === 'en').length;
  const embTracks = (subStudio.onTracksRequest() || []).filter(t => t.type === 'sub');
  const embTrTrack = embTracks.find(t => {
    const s = `${t.lang || ''} ${t.title || ''}`.toLowerCase();
    return s.includes('tur') || s === 'tr' || s.includes('türk') || s.includes('turkish');
  });

  const vFps = subStudio.getVideoFps();
  const vH = subStudio.getVideoHeight();
  const resTag = vH >= 2000 ? '4K UHD' : vH >= 1350 ? '2K QHD' : vH >= 1000 ? '1080p' : vH > 0 ? `${vH}p` : '';
  const fpsTag = vFps > 1 ? `${vFps.toFixed(3).replace(/0+$/, '').replace(/\.$/, '')} fps` : '';

  const q = subStudio.searchQuery.trim().toLowerCase();
  const visibleEntries = subStudio.entries.filter(e => {
    if (subStudio.filterLang === 'tr' && e.lang !== 'tr') return false;
    if (subStudio.filterLang === 'en' && e.lang !== 'en') return false;
    if (q && !(`${e.name} ${e.provider} ${(e.tags || []).join(' ')}`).toLowerCase().includes(q)) return false;
    return true;
  });

  panel.innerHTML = `
    <div class="studio-panel-head">
      <div style="min-width:0">
        <div style="display:flex;align-items:center;gap:6px">
          <span style="font-size:15px;font-weight:800">Altyazı Stüdyosu</span>
          <span class="sbadge q4k">v5 RUST</span>
        </div>
        <div style="font-size:11px;color:var(--text-muted);margin-top:2px">
          ${[resTag, fpsTag, subStudio.movieHash ? `Hash (${subStudio.movieHash.elapsed_ms}ms)` : null].filter(Boolean).join(' · ') || `${subStudio.entries.length} kaynak`}
        </div>
      </div>
      <div style="display:flex;gap:5px;align-items:center">
        <button class="icon-btn" style="width:28px;height:28px" id="st-refresh-sources" title="Altyazı Kaynaklarını Yenile">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>
        </button>
        ${subStudio.primaryCues.length ? `
          <button class="icon-btn" style="width:28px;height:28px" id="st-export-srt" title="Aktif Altyazıyı .srt Olarak Kaydet">
            <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>
          </button>
        ` : ''}
        <button class="icon-btn" style="width:30px;height:30px" id="st-close">✕</button>
      </div>
    </div>

    <div class="studio-panel-controls">
      ${embTrTrack ? `
        <button class="btn btn-sm" style="width:100%;background:rgba(16,185,129,0.16);border-color:rgba(16,185,129,0.45);color:#6ee7b7" id="st-use-emb-tr">
          MKV Gömülü Türkçe Altyazı — Kullan
        </button>
      ` : ''}

      <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px">
        <button class="btn btn-primary btn-sm" id="st-rust-autosync" ${subStudio.syncBusy ? 'disabled' : ''}>
          ${subStudio.syncBusy ? 'Hizalanıyor...' : 'Oto-Senkron'}
        </button>
        <button class="btn btn-soft btn-sm" id="st-audio-vad" ${subStudio.syncBusy ? 'disabled' : ''} title="4K ses dalgasındaki konuşmalara kilitle">
          Sesten Senkronla
        </button>
      </div>

      ${(() => {
        const firstVidStart = subStudio.primaryCues.length
          ? (subStudio.primaryCues[0].start * (subStudio.fpsScale || 1.0) + (subStudio.offset || 0))
          : 0;
        const curT = subStudio.getCurrentTime();
        const recapGap = subStudio.activeEntry?.lang === 'tr' && firstVidStart - curT > 20 && enCount > 0;
        return recapGap
          ? `<div style="font-size:11px;color:#fbbf24;background:rgba(245,158,11,0.12);border:1px solid rgba(245,158,11,0.34);border-radius:8px;padding:6px 8px;line-height:1.4;display:flex;flex-direction:column;gap:6px">
              <span>Bu TR dosyasının ilk repliği <b>${Math.floor(firstVidStart / 60)}:${String(Math.floor(firstVidStart % 60)).padStart(2, '0')}</b>'da başlıyor (özet sahnesi eksik olabilir).</span>
              <button type="button" class="btn btn-sm" style="height:24px;font-size:10.5px;border-color:rgba(245,158,11,0.45);color:#fde68a" id="st-patch-recap-btn">Eksik Özeti Otomatik Türkçe Yamala &amp; Hizala</button>
            </div>`
          : '';
      })()}

      ${subStudio.syncNote ? `<div style="font-size:11px;color:#34d399;background:rgba(16,185,129,0.1);border:1px solid rgba(16,185,129,0.3);border-radius:8px;padding:5px 8px">${escHtml(subStudio.syncNote)}</div>` : ''}

      <div style="display:grid;grid-template-columns:1fr 1fr 1fr;gap:5px">
        <button class="btn btn-sm" style="padding:0 6px;font-size:11.5px" id="st-next-try">↻ Sonraki</button>
        <button class="btn btn-sm ${subStudio.dualEnabled ? 'btn-soft' : ''}" style="padding:0 6px;font-size:11.5px" id="st-dual-btn">Çift Dil</button>
        <button class="btn btn-sm ${subStudio.liveTranslateActive ? 'btn-soft' : ''}" style="padding:0 6px;font-size:11.5px" id="st-live-tr-btn">EN → TR</button>
      </div>

      <div style="display:flex;gap:5px;align-items:center">
        <button class="bento-tab ${subStudio.filterLang === 'tr' ? 'active' : ''}" style="padding:4px 9px;font-size:11px" data-slang="tr">TR (${trCount})</button>
        <button class="bento-tab ${subStudio.filterLang === 'en' ? 'active' : ''}" style="padding:4px 9px;font-size:11px" data-slang="en">EN (${enCount})</button>
        <button class="bento-tab ${subStudio.filterLang === 'all' ? 'active' : ''}" style="padding:4px 9px;font-size:11px" data-slang="all">Tümü</button>
        <button class="bento-tab ${subStudio.filterLang === 'embedded' ? 'active' : ''}" style="padding:4px 9px;font-size:11px" data-slang="embedded">MKV (${embTracks.length})</button>
        <button class="icon-btn" style="width:26px;height:26px;margin-left:auto" id="st-local-file" title="Yerel .srt/.vtt Dosya Aç">
          <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
        </button>
      </div>
      <input class="text-input" style="height:31px;font-size:12px" id="st-search" value="${escHtml(subStudio.searchQuery)}" placeholder="Sürüm, grup ara (BluRay, Remux, AMZN, FLUX)..." />
    </div>

    <div class="studio-panel-list">
      ${subStudio.filterLang === 'embedded'
        ? (!embTracks.length
            ? `<div style="color:var(--text-muted);font-size:12px;padding:12px">Bu videoda gömülü altyazı yok.</div>`
            : embTracks.map((t, sIdx) => {
              const lbl = t.title || t.lang?.toUpperCase() || `Track #${t.id}`;
              const codecUp = (t.codec || '').toUpperCase();
              const isTextSub = !/(PGS|HDMV|VOBSUB|DVD_SUB)/i.test(codecUp);
              return `
              <div class="sub-item" data-emb-sid="${t.id}">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
                  <div style="min-width:0">
                    <div style="font-size:12.5px;font-weight:700">${escHtml(lbl)}</div>
                    <div style="font-size:11px;color:var(--text-muted)">Gömülü MKV · ${escHtml(codecUp)} ${t.lang ? `· ${escHtml(t.lang.toUpperCase())}` : ''}</div>
                  </div>
                </div>
                ${isTextSub ? `
                  <div style="display:flex;gap:5px;margin-top:7px">
                    <button type="button" class="btn btn-soft btn-sm" style="height:24px;padding:0 8px;font-size:10.5px;flex:1" data-mkv-tr="${sIdx}" data-mkv-lbl="${escHtml(lbl)}">MKV → Canlı TR</button>
                    ${subStudio.primaryCues.length ? `<button type="button" class="btn btn-sm" style="height:24px;padding:0 8px;font-size:10.5px" data-mkv-ref="${sIdx}" data-mkv-lbl="${escHtml(lbl)}" title="Mevcut Türkçe altyazıyı bu %100 kare-uyumlu MKV kanalına göre perde-perde hizala">Referans Senkron</button>` : ''}
                  </div>
                ` : ''}
              </div>
            `;
            }).join(''))
        : (!visibleEntries.length
            ? `<div style="color:var(--text-muted);font-size:12px;padding:12px">Bu dilde altyazı bulunamadı. "EN" sekmesinden ✨ EN→TR kullanabilirsin.</div>`
            : visibleEntries.slice(0, 40).map((e, idx) => `
              <div class="sub-item ${subStudio.activeEntry?.url === e.url ? 'active' : ''}" data-sub-idx="${idx}">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:5px;margin-bottom:4px">
                  <div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap">
                    <span class="sbadge meta">${escHtml(e.lang.toUpperCase())}</span>
                    <span class="sbadge ${e.hash_match ? 'q4k' : e.score >= 72 ? 'rd' : 'meta'}">${e.hash_match ? 'HASH %100' : `%${e.score} Uyum`}</span>
                  </div>
                  <span style="font-size:9.5px;font-weight:700;color:var(--text-muted)">${escHtml(e.provider)}</span>
                </div>
                <div style="font-size:11.8px;font-weight:600;line-height:1.35;word-break:break-word">${escHtml(e.name)}</div>
                ${e.tags?.length ? `<div style="font-size:10px;color:var(--text-muted);margin-top:3px">${escHtml(e.tags.join(' · '))}</div>` : ''}
                ${e.warning ? `<div style="font-size:10px;color:#fbbf24;margin-top:3px">${escHtml(e.warning)}</div>` : ''}
              </div>
            `).join(''))}
    </div>

    <div class="studio-panel-foot">
      <div style="display:flex;align-items:center;justify-content:space-between;font-size:10.5px;font-weight:700;color:var(--text-muted)">
        <span>SENKRON (G/H) · FPS: ${subStudio.fpsScale.toFixed(4)}×</span>
        <span style="color:#fff">${subStudio.offset >= 0 ? '+' : ''}${subStudio.offset.toFixed(2)}s</span>
      </div>
      <div class="sync-btn-row">
        ${[-2, -0.5, -0.1, 0, 0.1, 0.5, 2].map(v => `<button class="sync-chip" data-sync="${v}">${v === 0 ? '0s' : (v > 0 ? `+${v}` : v)}</button>`).join('')}
      </div>
      <div style="display:grid;grid-template-columns:repeat(5,1fr);gap:3px">
        ${FPS_PRESETS.map(p => {
          const isAct = Math.abs(subStudio.fpsScale - p.ratio) < 0.0005;
          return `<button class="sync-chip" style="font-size:9.5px;${isAct ? 'background:var(--crimson);border-color:var(--crimson);color:#fff' : ''}" data-fps-ratio="${p.ratio}" data-fps-lbl="${p.label}">${p.label}</button>`;
        }).join('')}
      </div>
      <div style="display:grid;grid-template-columns:1fr 1fr;gap:5px">
        <button class="btn btn-sm ${subStudio.twoTapStep ? 'btn-primary' : ''}" style="font-size:11px;padding:0 6px" id="st-twotap">
          ${subStudio.twoTapStep ? 'Replikte Bas' : '2-Dokunuş'}
        </button>
        <button class="btn btn-sm ${subStudio.driftCalibPoint1 ? 'btn-primary' : ''}" style="font-size:11px;padding:0 6px" id="st-drift2pt">
          ${subStudio.driftCalibPoint1 ? 'Nokta 2 İşaretle' : '2-Nokta FPS'}
        </button>
      </div>

      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px">
        ${[
          ['netflix', 'Netflix'],
          ['glass', 'Glass'],
          ['prime', 'Prime'],
          ['cinema', 'Sade'],
        ].map(([k, lbl]) => `
          <button class="sync-chip" style="${state.config.subPreset === k ? 'background:var(--crimson);border-color:var(--crimson);color:#fff' : ''}" data-preset="${k}">${lbl}</button>
        `).join('')}
      </div>

      <div style="display:grid;grid-template-columns:repeat(4,1fr);gap:4px">
        ${[
          ['jakarta', 'Jakarta'],
          ['inter', 'Inter'],
          ['serif', 'Serif'],
          ['mono', 'Mono'],
        ].map(([fk, flbl]) => `
          <button class="sync-chip" style="font-size:10px;${(state.config.subFont || 'jakarta') === fk ? 'background:rgba(255,255,255,0.16);border-color:rgba(255,255,255,0.35);color:#fff' : ''}" data-sub-font="${fk}">${flbl}</button>
        `).join('')}
      </div>

      <div style="display:flex;align-items:center;gap:6px;font-size:11px">
        <span style="width:42px;color:var(--text-muted)">Renk</span>
        ${[
          ['#ffffff', 'Beyaz'],
          ['#fde047', 'Sarı'],
          ['#e0f2fe', 'Buz'],
        ].map(([hex, lbl]) => `
          <button class="sync-chip" style="flex:1;display:inline-flex;align-items:center;justify-content:center;gap:4px;${(state.config.subColor || '#ffffff') === hex ? 'border-color:var(--crimson);color:#fff' : ''}" data-sub-color="${hex}">
            <span style="width:8px;height:8px;border-radius:50%;background:${hex};border:1px solid rgba(255,255,255,0.3)"></span>${lbl}
          </button>
        `).join('')}
      </div>

      <div style="display:flex;align-items:center;gap:8px;font-size:11px">
        <span style="width:42px;color:var(--text-muted)">Kutu</span>
        <input type="range" id="st-bg-op" min="0" max="85" step="5" value="${Number.isFinite(Number(state.config.subBgOpacity)) ? state.config.subBgOpacity : 55}" style="flex:1;accent-color:var(--crimson)" />
        <span style="width:38px;text-align:right;font-weight:700">${Number.isFinite(Number(state.config.subBgOpacity)) ? state.config.subBgOpacity : 55}%</span>
      </div>
      <div style="display:flex;align-items:center;gap:8px;font-size:11px">
        <span style="width:42px;color:var(--text-muted)">Boyut</span>
        <input type="range" id="st-size" min="60" max="250" step="5" value="${state.config.subSize || 100}" style="flex:1;accent-color:var(--crimson)" />
        <span style="width:38px;text-align:right;font-weight:700">${state.config.subSize || 100}%</span>
      </div>
      <div style="display:flex;align-items:center;gap:8px;font-size:11px">
        <span style="width:42px;color:var(--text-muted)">Konum</span>
        <input type="range" id="st-pos" min="4" max="32" step="1" value="${state.config.subPos || 11}" style="flex:1;accent-color:var(--crimson)" />
        <span style="width:38px;text-align:right;font-weight:700">${state.config.subPos || 11}%</span>
      </div>
    </div>
  `;

  panel.querySelector('#st-close').onclick = () => { subStudio.open = false; panel.classList.add('hidden'); };
  panel.querySelector('#st-refresh-sources')?.addEventListener('click', refreshSubStudioSources);
  panel.querySelector('#st-patch-recap-btn')?.addEventListener('click', runSmartAutoSync);
  panel.querySelector('#st-export-srt')?.addEventListener('click', exportActiveSubAsSrt);
  panel.querySelectorAll('[data-mkv-tr]').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      extractMkvTrackForStudio(Number(btn.dataset.mkvTr), btn.dataset.mkvLbl || 'MKV', true);
    };
  });
  panel.querySelectorAll('[data-mkv-ref]').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      extractMkvTrackForStudio(Number(btn.dataset.mkvRef), btn.dataset.mkvLbl || 'MKV', false);
    };
  });
  panel.querySelector('#st-use-emb-tr')?.addEventListener('click', () => {
    subStudio.primaryCues = [];
    subStudio.activeEntry = null;
    subStudio.lastRenderedKey = '';
    subStudio.onEmbeddedSelect(String(embTrTrack.id));
    subStudio.syncNote = '📦 4K MKV Gömülü Türkçe aktif (%100 Kare-Uyumlu)';
    toast('📦 Gömülü MKV Türkçe altyazı aktif edildi!');
    renderSubStudioPanel();
  });
  panel.querySelector('#st-rust-autosync').onclick = runSmartAutoSync;
  panel.querySelector('#st-audio-vad').onclick = runAudioVadAutoSync;
  panel.querySelector('#st-next-try').onclick = tryNextSubtitle;
  panel.querySelector('#st-local-file').onclick = () => document.getElementById('local-sub-input')?.click();
  panel.querySelector('#st-dual-btn').onclick = () => {
    if (subStudio.dualEnabled) {
      subStudio.dualEnabled = false;
      subStudio.lastRenderedKey = '';
      renderSubStudioPanel();
    } else {
      loadSecondaryEnglish();
    }
  };
  panel.querySelector('#st-live-tr-btn').onclick = async () => {
    if (subStudio.liveTranslateActive) {
      subStudio.liveTranslateActive = false;
      subStudio.syncNote = '';
      subStudio.lastRenderedKey = '';
      toast('Canlı EN → TR Çeviri Kapatıldı');
      renderSubStudioPanel();
    } else {
      await activateLiveEnToTr(null, true);
    }
  };
  panel.querySelectorAll('[data-slang]').forEach(b => {
    b.onclick = () => { subStudio.filterLang = b.dataset.slang; renderSubStudioPanel(); };
  });
  panel.querySelector('#st-search').oninput = (e) => { subStudio.searchQuery = e.target.value; renderSubStudioPanel(); };
  panel.querySelectorAll('[data-sub-idx]').forEach(row => {
    row.onclick = () => {
      const entry = visibleEntries[Number(row.dataset.subIdx)];
      if (entry) loadSubtitleEntry(entry, true);
    };
  });
  panel.querySelectorAll('[data-emb-sid]').forEach(row => {
    row.onclick = () => {
      subStudio.primaryCues = [];
      subStudio.activeEntry = null;
      subStudio.lastRenderedKey = '';
      subStudio.onEmbeddedSelect(row.dataset.embSid);
      toast('Gömülü MKV altyazı seçildi');
    };
  });
  panel.querySelectorAll('[data-sync]').forEach(btn => {
    btn.onclick = () => {
      const v = Number(btn.dataset.sync);
      adjustSubOffset(v, v === 0);
    };
  });
  panel.querySelectorAll('[data-fps-ratio]').forEach(btn => {
    btn.onclick = () => setFpsScale(Number(btn.dataset.fpsRatio), btn.dataset.fpsLbl);
  });
  panel.querySelector('#st-twotap').onclick = handleTwoTapSync;
  panel.querySelector('#st-drift2pt').onclick = handleTwoPointDriftCalib;
  panel.querySelectorAll('[data-preset]').forEach(btn => {
    btn.onclick = async () => {
      state.config.subPreset = btn.dataset.preset;
      if (btn.dataset.preset === 'prime') state.config.subColor = '#fde047';
      else if (btn.dataset.preset === 'netflix') state.config.subColor = '#ffffff';
      subStudio.lastRenderedKey = '';
      await persistConfig();
      renderSubStudioPanel();
    };
  });
  panel.querySelectorAll('[data-sub-font]').forEach(btn => {
    btn.onclick = async () => {
      state.config.subFont = btn.dataset.subFont;
      subStudio.lastRenderedKey = '';
      await persistConfig();
      renderSubStudioPanel();
    };
  });
  panel.querySelectorAll('[data-sub-color]').forEach(btn => {
    btn.onclick = async () => {
      state.config.subColor = btn.dataset.subColor;
      subStudio.lastRenderedKey = '';
      await persistConfig();
      renderSubStudioPanel();
    };
  });
  panel.querySelector('#st-bg-op').oninput = async (e) => {
    state.config.subBgOpacity = Number(e.target.value);
    subStudio.lastRenderedKey = '';
    await persistConfig();
    renderSubStudioPanel();
  };
  panel.querySelector('#st-size').oninput = async (e) => {
    state.config.subSize = Number(e.target.value);
    subStudio.lastRenderedKey = '';
    await persistConfig();
    renderSubStudioPanel();
  };
  panel.querySelector('#st-pos').oninput = async (e) => {
    state.config.subPos = Number(e.target.value);
    subStudio.lastRenderedKey = '';
    await persistConfig();
    renderSubStudioPanel();
  };
}
