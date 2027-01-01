import { api } from './api.js';
import {
  state, escHtml, toast, persistConfig, saveJsonKey, renderTopbarAvatar,
  playUiSound, trGenre, parseRuntimeMinutes, sortLiveChannels, toggleLiveTvFav, moveLiveTvChannel,
  scheduleAutoVaultSync, loadPersistentState,
} from './store.js';
import { posterCardHtml, attachPosterCardEvents, enrichItemsBatch, removeFromLibraryAndHistory } from './home.js';
import { closeModal } from './modals.js';

const GENRES = [
  '', 'Action', 'Adventure', 'Animation', 'Comedy', 'Crime', 'Documentary',
  'Drama', 'Family', 'Fantasy', 'History', 'Horror', 'Mystery', 'Romance',
  'Sci-Fi', 'Thriller', 'War', 'Western',
];

const MOOD_PRESETS = [
  { id: '', label: 'Tümü' },
  { id: 'mind', label: 'Bilim Kurgu 7.4+', type: 'movie', genre: 'Sci-Fi', minImdb: 7.4, minYear: 2000, maxMin: 0 },
  { id: 'quick90', label: '90–100 Dk Çerezlik', type: 'movie', genre: '', minImdb: 6.8, minYear: 2010, maxMin: 100 },
  { id: 'dark', label: 'Karanlık Gerilim', type: 'movie', genre: 'Thriller', minImdb: 7.2, minYear: 2012, maxMin: 0 },
  { id: 'mini', label: 'Suç & Maraton Dizisi', type: 'series', genre: 'Crime', minImdb: 7.8, minYear: 2015, maxMin: 0 },
  { id: 'action', label: 'Aksiyon 7.0+', type: 'movie', genre: 'Action', minImdb: 7.0, minYear: 2015, maxMin: 0 },
];

const DEFAULT_PLATFORM_CATALOG_BASE = 'https://7a82163c306e-stremio-netflix-catalog-addon.baby-beamup.club';
let calendarTab = 'all'; // all | released | upcoming | announced
let liveTvCategory = 'all'; // all | fav | ulusal | cocuk | spor | haber | belgesel | custom
let liveTvSearch = '';
let liveTvM3uOpen = false;
let liveTvCachedChannels = [];
let liveTvLoadedOnce = false;
let liveTvClearArmed = false;
let liveTvEpgFetchedAt = 0;
let liveTvEpgLoading = false;

let discoverState = {
  type: 'movie', catalog: 'top', genre: '', platform: '', mood: '',
  minImdb: 0, minYear: 0, maxMin: 0, hideWatched: false, items: [],
};
let libraryTab = 'all';
let librarySelectMode = false;
let librarySelectedIds = new Set();
let addonsTab = 'installed'; // installed | store
let storeCategory = 'all';   // all | stream | subtitles | catalog | anime | community
let storeSearch = '';
let benchmarkRunning = false;

function findPlatformCatalogAddon() {
  return (state.addons || []).find(a => {
    const u = String(a.transportUrl || '').toLowerCase();
    const n = String(a.manifest?.name || '').toLowerCase();
    return u.includes('netflix-catalog') || n.includes('streaming catalog') || n.includes('cyberflix');
  });
}

/* ---------------- DISCOVER VIEW ---------------- */
export async function renderDiscover(callbacks, refetch = true) {
  const el = document.getElementById('view-discover');
  if (!el) return;

  const platAddon = findPlatformCatalogAddon();
  const platforms = [
    { id: '', label: 'Tümü' },
    { id: 'nfx', label: 'Netflix' },
    { id: 'dnp', label: 'Disney+' },
    { id: 'atp', label: 'Apple TV+' },
    { id: 'amp', label: 'Prime Video' },
    { id: 'hbm', label: 'HBO Max' },
  ];

  el.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px">
      <h1 style="font-size:24px;font-weight:800">Keşfet</h1>
      <span style="font-size:12.5px;color:var(--text-muted)">Ruh Hali · IMDb · Yıl · Süre & Platform Katalogları</span>
    </div>

    <!-- Update F: Smart Mood Chips -->
    <div class="mood-bar">
      ${MOOD_PRESETS.map(m => `
        <button class="mood-chip ${discoverState.mood === m.id ? 'active' : ''}" data-disc-mood="${m.id}">${m.label}</button>
      `).join('')}
    </div>

    <div class="bento-tabs" style="margin-bottom:14px;flex-wrap:wrap">
      ${platforms.map(p => `
        <button class="bento-tab ${discoverState.platform === p.id ? 'active' : ''}" data-disc-plat="${p.id}">${p.label}</button>
      `).join('')}
    </div>

    <div class="filter-bar">
      <select class="select-input" id="disc-type">
        <option value="movie" ${discoverState.type === 'movie' ? 'selected' : ''}>Filmler</option>
        <option value="series" ${discoverState.type === 'series' ? 'selected' : ''}>Diziler</option>
      </select>
      ${!discoverState.platform ? `
        <select class="select-input" id="disc-catalog">
          <option value="top" ${discoverState.catalog === 'top' ? 'selected' : ''}>Popüler</option>
          <option value="imdbRating" ${discoverState.catalog === 'imdbRating' ? 'selected' : ''}>En Yüksek IMDb</option>
          <option value="year" ${discoverState.catalog === 'year' ? 'selected' : ''}>Yeni Çıkanlar</option>
        </select>
        <select class="select-input" id="disc-genre">
          ${GENRES.map(g => `<option value="${g}" ${discoverState.genre === g ? 'selected' : ''}>${g ? trGenre(g) : 'Tüm Türler'}</option>`).join('')}
        </select>
      ` : ''}
      <select class="select-input" id="disc-min-imdb">
        <option value="0" ${discoverState.minImdb === 0 ? 'selected' : ''}>IMDb: Tümü</option>
        <option value="6.5" ${discoverState.minImdb === 6.5 ? 'selected' : ''}>IMDb 6.5+</option>
        <option value="7.0" ${discoverState.minImdb === 7.0 ? 'selected' : ''}>IMDb 7.0+</option>
        <option value="7.5" ${discoverState.minImdb === 7.5 ? 'selected' : ''}>IMDb 7.5+</option>
        <option value="8.0" ${discoverState.minImdb === 8.0 ? 'selected' : ''}>IMDb 8.0+</option>
      </select>
      <select class="select-input" id="disc-min-year">
        <option value="0" ${discoverState.minYear === 0 ? 'selected' : ''}>Yıl: Tümü</option>
        <option value="2024" ${discoverState.minYear === 2024 ? 'selected' : ''}>2024+</option>
        <option value="2020" ${discoverState.minYear === 2020 ? 'selected' : ''}>2020+</option>
        <option value="2015" ${discoverState.minYear === 2015 ? 'selected' : ''}>2015+</option>
        <option value="2010" ${discoverState.minYear === 2010 ? 'selected' : ''}>2010+</option>
        <option value="-2005" ${discoverState.minYear === -2005 ? 'selected' : ''}>Klasikler (&lt;2005)</option>
      </select>
      <select class="select-input" id="disc-max-min">
        <option value="0" ${discoverState.maxMin === 0 ? 'selected' : ''}>Süre: Tümü</option>
        <option value="100" ${discoverState.maxMin === 100 ? 'selected' : ''}>≤ 100 dk</option>
        <option value="120" ${discoverState.maxMin === 120 ? 'selected' : ''}>≤ 120 dk</option>
      </select>
      <label class="pill-btn" style="cursor:pointer">
        <input type="checkbox" id="disc-hide-watched" ${discoverState.hideWatched ? 'checked' : ''} style="accent-color:var(--crimson)" />
        <span>İzlenenleri Gizle</span>
      </label>
    </div>
    <div id="disc-grid" class="poster-grid">
      ${Array.from({ length: 12 }).map(() => `<div class="skeleton" style="aspect-ratio:2/3"></div>`).join('')}
    </div>
  `;

  el.querySelectorAll('[data-disc-mood]').forEach(btn => {
    btn.onclick = () => {
      playUiSound('click');
      const m = MOOD_PRESETS.find(x => x.id === btn.dataset.discMood);
      if (!m || !m.id) {
        discoverState.mood = '';
        discoverState.minImdb = 0;
        discoverState.minYear = 0;
        discoverState.maxMin = 0;
        discoverState.genre = '';
      } else {
        discoverState.mood = m.id;
        discoverState.platform = '';
        discoverState.type = m.type;
        discoverState.genre = m.genre;
        discoverState.catalog = 'imdbRating';
        discoverState.minImdb = m.minImdb;
        discoverState.minYear = m.minYear;
        discoverState.maxMin = m.maxMin;
      }
      renderDiscover(callbacks, true);
    };
  });
  el.querySelectorAll('[data-disc-plat]').forEach(btn => {
    btn.onclick = () => {
      playUiSound('click');
      discoverState.mood = '';
      discoverState.platform = btn.dataset.discPlat;
      renderDiscover(callbacks, true);
    };
  });
  el.querySelector('#disc-type').onchange = (e) => { discoverState.mood = ''; discoverState.type = e.target.value; renderDiscover(callbacks, true); };
  el.querySelector('#disc-catalog')?.addEventListener('change', (e) => { discoverState.mood = ''; discoverState.catalog = e.target.value; renderDiscover(callbacks, true); });
  el.querySelector('#disc-genre')?.addEventListener('change', (e) => { discoverState.mood = ''; discoverState.genre = e.target.value; renderDiscover(callbacks, true); });
  el.querySelector('#disc-min-imdb').onchange = (e) => { discoverState.minImdb = Number(e.target.value); drawDiscoverGrid(callbacks); };
  el.querySelector('#disc-min-year').onchange = (e) => { discoverState.minYear = Number(e.target.value); drawDiscoverGrid(callbacks); };
  el.querySelector('#disc-max-min').onchange = (e) => { discoverState.maxMin = Number(e.target.value); drawDiscoverGrid(callbacks); };
  el.querySelector('#disc-hide-watched').onchange = (e) => { discoverState.hideWatched = e.target.checked; drawDiscoverGrid(callbacks); };

  if (refetch) {
    try {
      let res;
      if (discoverState.platform) {
        const platBase = platAddon?.transportUrl || DEFAULT_PLATFORM_CATALOG_BASE;
        res = await api.fetchCatalog(discoverState.type, discoverState.platform, null, platBase);
      } else {
        const extra = discoverState.genre ? `genre=${encodeURIComponent(discoverState.genre)}` : null;
        res = await api.fetchCatalog(discoverState.type, discoverState.catalog, extra);
      }
      discoverState.items = res?.metas || [];
    } catch (e) {
      discoverState.items = [];
      toast('Katalog yüklenemedi: ' + e);
    }
  }
  drawDiscoverGrid(callbacks);
}

function drawDiscoverGrid(callbacks) {
  const grid = document.getElementById('disc-grid');
  if (!grid) return;
  const watchedSet = new Set(state.watchStats.watchedIds || []);
  for (const it of (state.library || [])) {
    if (it.state?.flaggedWatched === 1 || (it.state?.timesWatched || 0) > 0) {
      watchedSet.add(it._id);
    }
  }
  for (const [mid, rec] of Object.entries(state.watchedLocal || {})) {
    if ((rec?.watched || []).includes('__MOVIE__')) watchedSet.add(mid);
  }
  let list = discoverState.items || [];
  if (discoverState.hideWatched) {
    list = list.filter(it => !watchedSet.has(it.id));
  }
  if (discoverState.minImdb > 0) {
    list = list.filter(it => (parseFloat(it.imdbRating) || 0) >= discoverState.minImdb);
  }
  if (discoverState.minYear > 0) {
    list = list.filter(it => (parseInt(String(it.releaseInfo || '').slice(0, 4), 10) || 0) >= discoverState.minYear);
  } else if (discoverState.minYear === -2005) {
    list = list.filter(it => {
      const y = parseInt(String(it.releaseInfo || '').slice(0, 4), 10) || 9999;
      return y < 2005;
    });
  }
  if (discoverState.maxMin > 0) {
    list = list.filter(it => {
      const mins = parseRuntimeMinutes(it.runtime);
      return !mins || mins <= discoverState.maxMin;
    });
  }
  if (!list.length) {
    grid.innerHTML = `<div style="color:var(--text-muted);padding:30px 0">Bu filtre kombinasyonunda içerik bulunamadı — IMDb veya Yıl filtresini esnetebilirsin.</div>`;
    return;
  }
  grid.innerHTML = list.map(it => posterCardHtml(it)).join('');
  attachPosterCardEvents(grid, callbacks);
}

/* ---------------- LIBRARY & COLLECTIONS VIEW ---------------- */
function getRecentlyWatchedList() {
  const hidden = new Set(state.hiddenLibIds || []);
  const byId = new Map();
  for (const it of state.library || []) {
    if (hidden.has(it._id)) continue;
    const st = it.state || {};
    const hasWatchActivity = (st.timeOffset > 0) || (st.timeWatched > 0) || (st.flaggedWatched > 0) || Boolean(st.video_id) || Boolean(st.lastWatched);
    if (!hasWatchActivity) continue;
    const ts = new Date(st.lastWatched || it._mtime || 0).getTime() || 0;
    const pct = st.flaggedWatched
      ? 100
      : (st.duration > 0 ? Math.min(99, Math.round((st.timeOffset / st.duration) * 100)) : (st.timeOffset > 0 ? 15 : 0));
    let epTag = '';
    if (st.video_id && String(st.video_id).includes(':')) {
      const p = String(st.video_id).split(':');
      if (p.length >= 3) epTag = `S${p[1]} E${p[2]}`;
    } else if (st.flaggedWatched) {
      epTag = '✓ İzlendi';
    }
    byId.set(it._id, {
      ...it,
      _sortTs: ts,
      _progress: pct,
      _epTag: epTag,
    });
  }
  if (state.lastPlayed?.id && !byId.has(state.lastPlayed.id) && !hidden.has(state.lastPlayed.id)) {
    const lp = state.lastPlayed;
    byId.set(lp.id, {
      _id: lp.id,
      type: lp.type,
      name: lp.name,
      poster: lp.poster,
      _sortTs: Date.now(),
      _progress: lp.duration > 0 ? Math.round((lp.time / lp.duration) * 100) : 15,
      _epTag: lp.season && lp.episode ? `S${lp.season} E${lp.episode}` : '',
    });
  }
  return [...byId.values()].sort((a, b) => (b._sortTs || 0) - (a._sortTs || 0));
}

export function renderLibrary(callbacks) {
  const el = document.getElementById('view-library');
  if (!el) return;

  const hidden = new Set(state.hiddenLibIds || []);
  const recentList = getRecentlyWatchedList();
  // "Tümü" includes pinned library items + Stremio watched history (excluding hidden/removed!)
  const allMergedMap = new Map();
  for (const it of state.library || []) {
    if (!it.removed && !hidden.has(it._id)) {
      const ts = new Date(it.state?.lastWatched || it._mtime || it._ctime || 0).getTime() || 0;
      allMergedMap.set(it._id, { ...it, _sortTs: ts });
    }
  }
  for (const r of recentList) {
    if (!allMergedMap.has(r._id)) {
      allMergedMap.set(r._id, r);
    } else {
      const cur = allMergedMap.get(r._id);
      cur._progress = r._progress;
      cur._epTag = r._epTag;
      cur._sortTs = Math.max(cur._sortTs || 0, r._sortTs || 0);
    }
  }
  const activeLib = [...allMergedMap.values()].sort((a, b) => (b._sortTs || 0) - (a._sortTs || 0));

  const filtered = libraryTab === 'recent'
    ? recentList
    : activeLib.filter(x => {
        if (libraryTab === 'movie') return x.type === 'movie';
        if (libraryTab === 'series') return x.type === 'series';
        return true;
      });

  el.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;flex-wrap:wrap;gap:12px">
      <h1 style="font-size:24px;font-weight:800">Kitaplık</h1>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        ${librarySelectMode ? `
          <button class="btn btn-primary btn-sm" id="lib-bulk-del" ${librarySelectedIds.size ? '' : 'disabled'}>Seçilenleri Kaldır (${librarySelectedIds.size})</button>
          <button class="btn btn-sm" id="lib-select-cancel">Vazgeç</button>
        ` : `
          <button class="btn btn-soft btn-sm" id="lib-select-toggle">Çoklu Seç</button>
          ${state.session ? `<button class="btn btn-sm" id="lib-sync-btn">Köprü Eşitle</button>` : ''}
          <button class="btn btn-primary btn-sm" id="lib-new-col">+ Koleksiyon</button>
        `}
      </div>
    </div>

    <div class="bento-tabs" style="margin-bottom:20px;flex-wrap:wrap">
      <button class="bento-tab ${libraryTab === 'all' ? 'active' : ''}" data-ltab="all">Tümü (${activeLib.length})</button>
      <button class="bento-tab ${libraryTab === 'recent' ? 'active' : ''}" data-ltab="recent">Son İzlenenler (${recentList.length})</button>
      <button class="bento-tab ${libraryTab === 'movie' ? 'active' : ''}" data-ltab="movie">Filmler</button>
      <button class="bento-tab ${libraryTab === 'series' ? 'active' : ''}" data-ltab="series">Diziler</button>
      <button class="bento-tab ${libraryTab === 'collections' ? 'active' : ''}" data-ltab="collections">Koleksiyonlar (${state.collections.length})</button>
      <button class="bento-tab ${libraryTab === 'local' ? 'active' : ''}" data-ltab="local">Yerel Disk (${(state.localItems || []).length})</button>
      <button class="bento-tab ${libraryTab === 'alerts' ? 'active' : ''}" data-ltab="alerts">4K Takip (${(state.watchAlerts || []).length})</button>
      <button class="bento-tab ${libraryTab === 'rd' ? 'active' : ''}" data-ltab="rd">Real-Debrid</button>
      <button class="bento-tab ${libraryTab === 'downloads' ? 'active' : ''}" data-ltab="downloads">İndirilenler (${(state.offlineDownloads || []).length})</button>
    </div>

    <div id="lib-body"></div>
  `;

  el.querySelectorAll('[data-ltab]').forEach(btn => {
    btn.onclick = () => {
      libraryTab = btn.dataset.ltab;
      librarySelectMode = false;
      librarySelectedIds.clear();
      renderLibrary(callbacks);
    };
  });

  el.querySelector('#lib-select-toggle')?.addEventListener('click', () => {
    librarySelectMode = true;
    librarySelectedIds.clear();
    renderLibrary(callbacks);
    toast('Kaldırmak istediğin kartlara tıklayıp "Seçilenleri Kaldır" butonuna bas');
  });
  el.querySelector('#lib-select-cancel')?.addEventListener('click', () => {
    librarySelectMode = false;
    librarySelectedIds.clear();
    renderLibrary(callbacks);
  });
  el.querySelector('#lib-bulk-del')?.addEventListener('click', async () => {
    const ids = [...librarySelectedIds];
    librarySelectMode = false;
    librarySelectedIds.clear();
    await removeFromLibraryAndHistory(ids, callbacks);
  });

  el.querySelector('#lib-sync-btn')?.addEventListener('click', async () => {
    if (!state.session) return callbacks.openLogin();
    toast('Stremio kitaplığı eşitleniyor...');
    try {
      const lib = await api.getLibrary();
      state.library = Array.isArray(lib) ? lib : [];
      renderLibrary(callbacks);
      toast(`Kitaplık güncellendi (${state.library.filter(x => !x.removed).length} içerik)`);
    } catch (e) {
      toast('Eşitleme hatası: ' + e);
    }
  });

  el.querySelector('#lib-new-col')?.addEventListener('click', () => {
    const btn = el.querySelector('#lib-new-col');
    if (!btn || el.querySelector('#lib-inline-col-wrap')) return;
    const wrap = document.createElement('div');
    wrap.id = 'lib-inline-col-wrap';
    wrap.style.cssText = 'display:inline-flex;align-items:center;gap:6px';
    wrap.innerHTML = `
      <input class="text-input" id="lib-inline-col-inp" style="height:34px;width:210px;font-size:12.5px" placeholder="Koleksiyon adı..." />
      <button class="btn btn-primary btn-sm" id="lib-inline-col-ok">Ekle</button>
      <button class="icon-btn" style="width:30px;height:30px" id="lib-inline-col-x">✕</button>
    `;
    btn.replaceWith(wrap);
    const inp = wrap.querySelector('#lib-inline-col-inp');
    const commit = async () => {
      const name = inp.value.trim();
      if (!name) { renderLibrary(callbacks); return; }
      state.collections.push({ id: String(Date.now()), name, items: [] });
      await saveJsonKey('cc_collections', state.collections);
      libraryTab = 'collections';
      renderLibrary(callbacks);
      toast(`"${name}" koleksiyonu oluşturuldu`);
    };
    wrap.querySelector('#lib-inline-col-ok').onclick = commit;
    wrap.querySelector('#lib-inline-col-x').onclick = () => renderLibrary(callbacks);
    inp.onkeydown = (ev) => {
      if (ev.key === 'Enter') commit();
      else if (ev.key === 'Escape') renderLibrary(callbacks);
    };
    inp.focus();
  });

  const body = el.querySelector('#lib-body');

  // Local Disk & External Drive Library Tab
  if (libraryTab === 'local') {
    const folders = state.localFolders || [];
    const items = state.localItems || [];
    body.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;flex-wrap:wrap;gap:10px">
        <div style="font-size:13px;color:var(--text-muted)">
          ${folders.length
            ? `${folders.length} klasör taranıyor · ${items.length} yerel video hazır (0 ms çevrimdışı 4K HDR oynatma)`
            : 'Bilgisayarındaki veya harici diskindeki film/dizi klasörlerini ekle; Rust otomatik poster ve bilgi eşleştirsin.'}
        </div>
        <div style="display:flex;gap:8px">
          <button class="btn btn-soft btn-sm" id="lib-local-pick">+ Klasör Seç</button>
          <button class="btn btn-primary btn-sm" id="lib-local-scan" ${folders.length ? '' : 'disabled'}>Klasörleri Tara</button>
        </div>
      </div>
      ${folders.length ? `
        <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:16px">
          ${folders.map(f => `
            <span class="meta-chip" style="display:inline-flex;align-items:center;gap:6px;padding:4px 10px">
              <span>${escHtml(f)}</span>
              <button type="button" data-rm-folder="${escHtml(f)}" style="border:none;background:transparent;color:#fda4af;cursor:pointer;font-weight:800;padding:0">✕</button>
            </span>
          `).join('')}
        </div>
      ` : ''}
      ${!items.length ? `
        <div class="cc-row"><div class="cc-row-info"><div class="cc-row-title">Henüz taranmış yerel medya yok</div><div class="cc-row-desc">"+ Klasör Seç" ile film/dizi arşiv klasörünü seçip "Klasörleri Tara"ya basabilirsin.</div></div></div>
      ` : `
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(320px,1fr));gap:10px">
          ${items.map((it, idx) => `
            <div class="cc-row" style="cursor:pointer;padding:10px 12px" data-local-play="${idx}">
              ${it.poster
                ? `<img src="${escHtml(it.poster)}" style="width:46px;height:68px;border-radius:8px;object-fit:cover;flex-shrink:0" onerror="this.style.display='none'" />`
                : `<div style="width:46px;height:68px;border-radius:8px;background:#191923;display:grid;place-items:center;font-weight:800;font-size:11px;color:var(--text-muted);flex-shrink:0">${escHtml(it.quality)}</div>`}
              <div class="cc-row-info" style="min-width:0">
                <div class="cc-row-title" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(it.title)}</div>
                <div style="display:flex;gap:5px;flex-wrap:wrap;margin-top:4px">
                  ${it.season && it.episode ? `<span class="sbadge q4k">S${it.season} E${it.episode}</span>` : ''}
                  <span class="sbadge ${it.quality === '4K' ? 'q4k' : 'q1080'}">${escHtml(it.quality)}</span>
                  ${it.is_hdr ? `<span class="sbadge hdr">HDR</span>` : ''}
                  <span class="sbadge meta">${it.size_gb.toFixed(1)} GB</span>
                  ${it.year ? `<span class="sbadge meta">${escHtml(it.year)}</span>` : ''}
                </div>
                <div class="cc-row-desc" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:4px">${escHtml(it.filename)}</div>
              </div>
            </div>
          `).join('')}
        </div>
      `}
    `;
    body.querySelector('#lib-local-pick')?.addEventListener('click', async () => {
      const picked = await api.localPickFolder().catch(() => null);
      if (!picked) return;
      try {
        state.localFolders = await api.localFoldersAdd(picked);
        toast('Klasör eklendi, taranıyor...');
        state.localItems = await api.localLibScan();
        toast(`${state.localItems.length} yerel video bulundu`);
        renderLibrary(callbacks);
      } catch (e) { toast(String(e)); }
    });
    body.querySelector('#lib-local-scan')?.addEventListener('click', async () => {
      toast('Yerel klasörler taranıyor...');
      state.localItems = await api.localLibScan().catch(() => []);
      toast(`${state.localItems.length} yerel video güncellendi`);
      renderLibrary(callbacks);
    });
    body.querySelectorAll('[data-rm-folder]').forEach(btn => {
      btn.onclick = async () => {
        state.localFolders = await api.localFoldersRemove(btn.dataset.rmFolder).catch(() => state.localFolders);
        state.localItems = await api.localLibScan().catch(() => []);
        renderLibrary(callbacks);
      };
    });
    body.querySelectorAll('[data-local-play]').forEach(card => {
      card.onclick = () => {
        const it = items[Number(card.dataset.localPlay)];
        if (!it) return;
        const epObj = (it.season && it.episode) ? { season: it.season, episode: it.episode, name: it.filename } : null;
        callbacks.startPlayback({
          meta: {
            id: it.imdb_id || `local:${it.filename}`,
            type: it.media_type || 'movie',
            name: it.title,
            poster: it.poster || '',
          },
          episode: epObj,
          stream: { url: it.path, filename: it.filename, quality: it.quality, is_hdr: it.is_hdr, is_rd_cached: true },
          streamId: it.imdb_id ? (epObj ? `${it.imdb_id}:${epObj.season}:${epObj.episode}` : it.imdb_id) : `local:${it.filename}`,
        });
      };
    });
    return;
  }

  // UPDATE B: 4K Quality Drop Tracker Tab
  if (libraryTab === 'alerts') {
    const alerts = state.watchAlerts || [];
    body.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;flex-wrap:wrap;gap:10px">
        <div style="font-size:13px;color:var(--text-muted)">Sinemada yeni çıkmış filmleri detay ekranından <b>🔔 4K Takip</b>'e ekle; gerçek 4K HDR / RD+ düştüğünde anında haber verelim.</div>
        ${alerts.length ? `<button class="btn btn-primary btn-sm" id="btn-scan-4k-now">🔍 Şimdi 4K Kaynakları Tara</button>` : ''}
      </div>
      ${!alerts.length ? `
        <div class="cc-row"><div class="cc-row-info"><div class="cc-row-title">Henüz 4K takibinde yapım yok</div><div class="cc-row-desc">Beklediğin bir filmin detay sayfasındaki <b>🔔 4K Takip</b> butonuna basarak buraya ekleyebilirsin.</div></div></div>
      ` : `<div style="display:flex;flex-direction:column;gap:10px">
        ${alerts.map((a, idx) => `
          <div class="cc-row" style="${a.has4k ? 'border-color:rgba(16,185,129,0.5);background:rgba(16,185,129,0.08)' : ''}">
            <img src="${escHtml(a.poster || '')}" style="width:44px;height:64px;border-radius:8px;object-fit:cover;background:#1a1a24" onerror="this.style.display='none'" />
            <div class="cc-row-info">
              <div class="cc-row-title">
                <span>${escHtml(a.name)}</span>
                <span class="sbadge ${a.has4k ? 'rd' : 'meta'}">${a.has4k ? '✓ 4K DÜŞTÜ · ' + escHtml(a.bestLabel || '4K') : escHtml(a.bestLabel || 'Bekleniyor')}</span>
              </div>
              <div class="cc-row-desc">${a.type === 'series' ? 'Dizi' : 'Film'} ${a.checkedAt ? '· Son kontrol: ' + new Date(a.checkedAt).toLocaleTimeString('tr-TR') : ''}</div>
            </div>
            <div style="display:flex;gap:8px">
              <button class="btn btn-primary btn-sm" data-al-open="${idx}">▶ Kaynaklar</button>
              <button class="icon-btn" style="width:32px;height:32px;color:#fda4af" data-al-del="${idx}" title="Takipten Çıkar">✕</button>
            </div>
          </div>
        `).join('')}
      </div>`}
    `;
    body.querySelector('#btn-scan-4k-now')?.addEventListener('click', async () => {
      toast('🔍 Takipteki yapımlar için 4K HDR / RD+ kaynaklar taranıyor...');
      try {
        const res = await api.alertsCheck4k(alerts.map(a => [a.id, a.type || 'movie']));
        let hits = 0;
        for (const r of (res || [])) {
          const item = state.watchAlerts.find(x => x.id === r.id);
          if (item) {
            item.has4k = !!r.has_4k;
            item.bestLabel = r.best_label || '';
            item.checkedAt = Date.now();
            if (r.has_4k) hits++;
          }
        }
        await saveJsonKey('cc_watch_alerts', state.watchAlerts);
        toast(hits > 0 ? `🎉 ${hits} yapımda gerçek 4K kaynak bulundu!` : 'Tarama bitti — henüz yeni 4K düşmedi');
        renderLibrary(callbacks);
      } catch (e) { toast('Tarama hatası: ' + e); }
    });
    body.querySelectorAll('[data-al-open]').forEach(btn => {
      btn.onclick = () => {
        const a = alerts[Number(btn.dataset.alOpen)];
        if (a) callbacks.openDetail(a.type || 'movie', a.id, { openWatch: true });
      };
    });
    body.querySelectorAll('[data-al-del]').forEach(btn => {
      btn.onclick = async () => {
        state.watchAlerts.splice(Number(btn.dataset.alDel), 1);
        await saveJsonKey('cc_watch_alerts', state.watchAlerts);
        renderLibrary(callbacks);
      };
    });
    return;
  }

  // UPDATE G: In-App Real-Debrid Cloud Manager Tab
  if (libraryTab === 'rd') {
    body.innerHTML = `<div class="skeleton" style="height:82px;margin-bottom:12px"></div><div class="skeleton" style="height:68px"></div>`;
    const loadRd = async () => {
      try {
        const rd = await api.rdDashboard();
        if (!rd?.configured) {
          body.innerHTML = `
            <div class="cc-row" style="flex-direction:column;align-items:stretch;gap:12px">
              <div class="cc-row-info">
                <div class="cc-row-title">☁ Real-Debrid Bulut Yöneticisi</div>
                <div class="cc-row-desc">Real-Debrid API anahtarını aşağıya yapıştırarak bulutundaki 4K dosyaları ve indirmelerini doğrudan uygulama içinden tek tıkla oynatabilirsin.</div>
              </div>
              <div style="display:flex;gap:8px">
                <input class="text-input" id="rd-key-inp" style="flex:1" placeholder="Real-Debrid API Token (real-debrid.com/apitoken)..." />
                <button class="btn btn-primary btn-sm" id="rd-key-save">Bağlan</button>
              </div>
            </div>
          `;
          body.querySelector('#rd-key-save').onclick = async () => {
            const k = body.querySelector('#rd-key-inp').value.trim();
            if (!k) return;
            await api.rdSaveKey(k);
            toast('✓ Real-Debrid anahtarı kaydedildi!');
            loadRd();
          };
          return;
        }
        const user = rd.user || {};
        const daysLeft = Math.max(0, Math.floor((user.premium || 0) / 86400));
        const dls = Array.isArray(rd.downloads) ? rd.downloads : [];
        const tors = Array.isArray(rd.torrents) ? rd.torrents : [];
        body.innerHTML = `
          <div class="cc-row" style="margin-bottom:16px;border-color:rgba(16,185,129,0.4);background:rgba(16,185,129,0.07)">
            <div class="cc-row-info">
              <div class="cc-row-title">☁ Real-Debrid Bağlı · ${escHtml(user.username || 'Premium')} <span class="sbadge rd">${daysLeft} Gün Premium</span></div>
              <div class="cc-row-desc">${escHtml(user.email || '')} · ${dls.length} Bulut İndirmesi · ${tors.length} Bulut Torrent</div>
            </div>
            <button class="btn btn-sm" id="rd-refresh-btn">🔄 Yenile</button>
          </div>
          <h3 class="row-title" style="font-size:15px;margin-bottom:10px"><span class="row-title-accent"></span>Doğrudan Oynatılabilir Bulut Dosyaları (${dls.length})</h3>
          <div style="display:flex;flex-direction:column;gap:8px;margin-bottom:20px">
            ${!dls.length ? `<div style="color:var(--text-muted);font-size:12.5px">Bulut indirme geçmişin boş.</div>` : dls.slice(0, 20).map((d, i) => `
              <div class="cc-row">
                <div class="cc-row-info">
                  <div class="cc-row-title" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(d.filename || 'Dosya')}</div>
                  <div class="cc-row-desc">${((d.filesize || 0) / (1024 * 1024 * 1024)).toFixed(2)} GB · ${escHtml(d.host || 'Real-Debrid')}</div>
                </div>
                <div style="display:flex;gap:6px;flex-shrink:0">
                  <button class="btn btn-primary btn-sm" data-rd-play-dl="${i}">▶ İzle</button>
                  <button class="icon-btn" style="width:32px;height:32px;color:#fda4af" data-rd-del-dl="${escHtml(d.id)}" title="Buluttan Sil">✕</button>
                </div>
              </div>
            `).join('')}
          </div>
          <h3 class="row-title" style="font-size:15px;margin-bottom:10px"><span class="row-title-accent"></span>Bulut Torrentleri (${tors.length})</h3>
          <div style="display:flex;flex-direction:column;gap:8px">
            ${!tors.length ? `<div style="color:var(--text-muted);font-size:12.5px">Bulut torrenti yok.</div>` : tors.slice(0, 20).map((t, i) => `
              <div class="cc-row">
                <div class="cc-row-info">
                  <div class="cc-row-title" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(t.filename || 'Torrent')}</div>
                  <div class="cc-row-desc">${((t.bytes || 0) / (1024 * 1024 * 1024)).toFixed(2)} GB · %${t.progress || 0} · ${escHtml(t.status || '')}</div>
                </div>
                <div style="display:flex;gap:6px;flex-shrink:0">
                  ${(t.links || []).length ? `<button class="btn btn-soft btn-sm" data-rd-play-tor="${i}">▶ İzle</button>` : ''}
                  <button class="icon-btn" style="width:32px;height:32px;color:#fda4af" data-rd-del-tor="${escHtml(t.id)}" title="Torrenti Sil">✕</button>
                </div>
              </div>
            `).join('')}
          </div>
        `;
        body.querySelector('#rd-refresh-btn').onclick = loadRd;
        body.querySelectorAll('[data-rd-play-dl]').forEach(btn => {
          btn.onclick = () => {
            const d = dls[Number(btn.dataset.rdPlayDl)];
            if (!d?.download) return;
            callbacks.startPlayback({
              meta: { id: `rd:${d.id}`, type: 'movie', name: d.filename || 'Real-Debrid', poster: '' },
              episode: null,
              stream: { url: d.download, filename: d.filename, quality: 'RD+ Bulut', is_rd_cached: true },
              streamId: `rd:${d.id}`,
            });
          };
        });
        body.querySelectorAll('[data-rd-play-tor]').forEach(btn => {
          btn.onclick = async () => {
            const t = tors[Number(btn.dataset.rdPlayTor)];
            const link = t?.links?.[0];
            if (!link) return;
            toast('⚡ Real-Debrid akış linki çözülüyor...');
            try {
              const u = await api.rdUnrestrict(link);
              if (u?.download) {
                callbacks.startPlayback({
                  meta: { id: `rd:${t.id}`, type: 'movie', name: u.filename || t.filename, poster: '' },
                  episode: null,
                  stream: { url: u.download, filename: u.filename || t.filename, quality: 'RD+ Bulut', is_rd_cached: true },
                  streamId: `rd:${t.id}`,
                });
              }
            } catch (e) { toast('Çözülemedi: ' + e); }
          };
        });
        body.querySelectorAll('[data-rd-del-dl]').forEach(btn => {
          btn.onclick = async () => {
            await api.rdDelete('download', btn.dataset.rdDelDl).catch(() => {});
            toast('Bulut dosyasından silindi');
            loadRd();
          };
        });
        body.querySelectorAll('[data-rd-del-tor]').forEach(btn => {
          btn.onclick = async () => {
            await api.rdDelete('torrent', btn.dataset.rdDelTor).catch(() => {});
            toast('Bulut torrenti silindi');
            loadRd();
          };
        });
      } catch (e) {
        body.innerHTML = `<div class="cc-row"><div class="cc-row-info"><div class="cc-row-title" style="color:#fda4af">Real-Debrid hatası</div><div class="cc-row-desc">${escHtml(e)}</div></div></div>`;
      }
    };
    loadRd();
    return;
  }

  if (libraryTab === 'downloads') {
    const dls = state.offlineDownloads || [];
    if (!dls.length) {
      body.innerHTML = `
        <div class="cc-row">
          <div class="cc-row-info">
            <div class="cc-row-title">Henüz çevrimdışı indirilmiş yapım yok</div>
            <div class="cc-row-desc">Herhangi bir filmin/dizinin ▶ Watch kaynak listesindeki <b>⬇</b> butonuna tıklayarak Rust 4-parça hızıyla bilgisayarına indirebilir ve internetsiz izleyebilirsin.</div>
          </div>
        </div>
      `;
      return;
    }
    body.innerHTML = `<div style="display:flex;flex-direction:column;gap:10px">
      ${dls.map(d => {
        const mbDone = ((d.downloaded_bytes || 0) / (1024 * 1024)).toFixed(0);
        const mbTot = d.total_bytes ? ((d.total_bytes) / (1024 * 1024)).toFixed(0) : '?';
        const isDone = d.status === 'completed';
        const isBusy = d.status === 'downloading';
        return `
          <div class="cc-row">
            ${d.poster ? `<img src="${escHtml(d.poster)}" style="width:44px;height:64px;border-radius:8px;object-fit:cover" />` : ''}
            <div class="cc-row-info">
              <div class="cc-row-title">
                <span>${escHtml(d.title)}</span>
                <span class="sbadge ${isDone ? 'rd' : isBusy ? 'q4k' : 'meta'}">${isDone ? '✓ Hazır (Çevrimdışı)' : isBusy ? `%${d.percent} · ${d.speed_mbps} MB/s` : escHtml(d.status)}</span>
                <span class="sbadge meta">${escHtml(d.quality || '')}</span>
              </div>
              <div class="cc-row-desc">${mbDone} MB / ${mbTot} MB · ${escHtml(d.file_path)}</div>
              ${isBusy ? `<div style="height:5px;border-radius:99px;background:rgba(255,255,255,0.1);margin-top:6px;overflow:hidden"><div style="height:100%;width:${d.percent}%;background:var(--crimson)"></div></div>` : ''}
            </div>
            <div style="display:flex;gap:8px;flex-shrink:0">
              ${isDone ? `<button class="btn btn-primary btn-sm" data-play-offline="${escHtml(d.id)}">▶ Çevrimdışı İzle</button>` : ''}
              ${isBusy ? `<button class="btn btn-sm" data-cancel-dl="${escHtml(d.id)}">Durdur</button>` : ''}
              <button class="icon-btn" style="width:32px;height:32px;color:#fda4af" data-del-dl="${escHtml(d.id)}" title="Dosyayı Sil">✕</button>
            </div>
          </div>
        `;
      }).join('')}
    </div>`;
    body.querySelectorAll('[data-play-offline]').forEach(btn => {
      btn.onclick = () => {
        const d = dls.find(x => x.id === btn.dataset.playOffline);
        if (!d) return;
        callbacks.startPlayback({
          meta: { id: d.media_id, type: d.media_type, name: d.title, poster: d.poster },
          episode: null,
          stream: { url: d.file_path, filename: d.title, quality: d.quality || 'Offline', is_rd_cached: true },
          streamId: d.media_id,
        });
      };
    });
    body.querySelectorAll('[data-cancel-dl]').forEach(btn => {
      btn.onclick = async () => {
        await api.downloadCancel(btn.dataset.cancelDl);
        state.offlineDownloads = await api.downloadList().catch(() => state.offlineDownloads);
        renderLibrary(callbacks);
      };
    });
    body.querySelectorAll('[data-del-dl]').forEach(btn => {
      btn.onclick = async () => {
        await api.downloadDelete(btn.dataset.delDl);
        state.offlineDownloads = await api.downloadList().catch(() => []);
        renderLibrary(callbacks);
        toast('Çevrimdışı dosya silindi');
      };
    });
    return;
  }

  if (libraryTab === 'collections') {
    if (!state.collections.length) {
      body.innerHTML = `<div class="cc-row"><div class="cc-row-info"><div class="cc-row-title">Henüz özel koleksiyonun yok</div><div class="cc-row-desc">Kendi tematik listelerini oluştur, Ana Sayfa'da otomatik satır olarak görünsün.</div></div></div>`;
      return;
    }
    body.innerHTML = state.collections.map(col => `
      <div class="row-section">
        <div class="row-head">
          <h2 class="row-title"><span class="row-title-accent"></span>📁 ${escHtml(col.name)} (${col.items?.length || 0})</h2>
          <button class="btn btn-sm" data-del-col="${escHtml(col.id)}">🗑 Sil</button>
        </div>
        ${col.items?.length
          ? `<div class="poster-grid">${col.items.map(it => posterCardHtml(it, { colId: col.id })).join('')}</div>`
          : `<div style="color:var(--text-muted);font-size:13px">Bu koleksiyon boş. Herhangi bir film/dizi detayından "+ Koleksiyon" ile ekle.</div>`}
      </div>
    `).join('');
    body.querySelectorAll('[data-del-col]').forEach(btn => {
      btn.onclick = async () => {
        state.collections = state.collections.filter(c => c.id !== btn.dataset.delCol);
        await saveJsonKey('cc_collections', state.collections);
        renderLibrary(callbacks);
      };
    });
    attachPosterCardEvents(body, callbacks);
    return;
  }

  if (!filtered.length) {
    body.innerHTML = `<div class="cc-row"><div class="cc-row-info"><div class="cc-row-title">Kitaplığın henüz boş</div><div class="cc-row-desc">Beğendiğin film ve dizileri hesap açmadan doğrudan yerel kitaplığına ekleyebilir, yerel 4K MKV klasörlerini tarayabilir veya istersen Stremio köprüsüyle tek seferde içe aktarabilirsin.</div></div><div style="display:flex;gap:8px;flex-shrink:0">${!state.session ? '<button class="btn btn-soft btn-sm" id="lib-login">Stremio\'dan İçe Aktar</button>' : ''}</div></div>`;
    body.querySelector('#lib-login')?.addEventListener('click', () => callbacks.openLogin());
    return;
  }

  // Enrich library items with IMDb ratings, years & trailers via Rust parallel cache!
  enrichItemsBatch(filtered, () => {
    if (state.route === 'library') renderLibrary(callbacks);
  });

  body.innerHTML = `<div class="poster-grid">${filtered.map(it => posterCardHtml({
    id: it._id,
    type: it.type,
    name: it.name || it._id,
    poster: it.poster || `https://images.metahub.space/poster/medium/${it._id}/img`,
    year: it.year,
  }, {
    progress: it._progress || 0,
    epTag: it._epTag || '',
    isLib: true,
    selectMode: librarySelectMode,
    selected: librarySelectedIds.has(it._id),
  })).join('')}</div>`;

  if (librarySelectMode) {
    body.querySelectorAll('.poster-card').forEach(card => {
      card.onclick = (e) => {
        e.stopPropagation();
        const id = card.dataset.id;
        if (librarySelectedIds.has(id)) librarySelectedIds.delete(id);
        else librarySelectedIds.add(id);
        renderLibrary(callbacks);
      };
    });
  } else {
    attachPosterCardEvents(body, callbacks);
  }
}

/* ---------------- B4: YAYIN TAKVİMİ & DUYURULAN SEZONLAR RADARI (CALENDAR VIEW) ---------------- */
export async function renderCalendar(callbacks) {
  const el = document.getElementById('view-calendar');
  if (!el) return;

  el.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;flex-wrap:wrap;gap:12px">
      <div>
        <h1 style="font-size:24px;font-weight:800">Yayın Takvimi &amp; Sezon Radarı</h1>
        <div style="font-size:12.5px;color:var(--text-muted);margin-top:3px">Kitaplığındaki dizilerin yeni çıkan bölümleri, yaklaşan tarihleri ve duyurulan gelecek sezonları.</div>
      </div>
      <button class="btn btn-soft btn-sm" id="cal-refresh">Takvimi Yenile</button>
    </div>
    <div id="cal-tabs" class="bento-tabs" style="margin-bottom:18px;flex-wrap:wrap"></div>
    <div id="cal-body"><div style="color:var(--text-muted)">TVMaze takvimi ve duyurulan sezonlar kontrol ediliyor...</div></div>
  `;

  el.querySelector('#cal-refresh').onclick = () => {
    state.catalogCache.airing = [];
    renderCalendar(callbacks);
  };

  let items = state.catalogCache.airing || [];
  if (!items.length) {
    const seriesIds = (state.library || [])
      .filter(x => !x.removed && x.type === 'series' && String(x._id || '').startsWith('tt'))
      .slice(0, 20)
      .map(x => x._id);
    if (seriesIds.length) {
      try {
        const arr = await api.airingFetch(seriesIds);
        items = Array.isArray(arr) ? arr : [];
        state.catalogCache.airing = items;
      } catch {}
    }
  }

  const released = items.filter(x => x.kind === 'released');
  const upcoming = items.filter(x => x.kind === 'upcoming');
  const announced = items.filter(x => x.kind === 'announced_season');

  const tabsEl = el.querySelector('#cal-tabs');
  tabsEl.innerHTML = [
    ['all', `Tümü (${items.length})`],
    ['released', `Yeni Düştü (${released.length})`],
    ['upcoming', `Yaklaşan Bölümler (${upcoming.length})`],
    ['announced', `Duyurulan Sezonlar (${announced.length})`],
  ].map(([k, lbl]) => `<button class="bento-tab ${calendarTab === k ? 'active' : ''}" data-cal-tab="${k}">${lbl}</button>`).join('');
  tabsEl.querySelectorAll('[data-cal-tab]').forEach(btn => {
    btn.onclick = () => { calendarTab = btn.dataset.calTab; renderCalendar(callbacks); };
  });

  const body = el.querySelector('#cal-body');
  if (!items.length) {
    body.innerHTML = `<div class="cc-row"><div class="cc-row-info"><div class="cc-row-title">Takvimde yaklaşan bölüm veya duyuru bulunamadı</div><div class="cc-row-desc">Takip ettiğin dizileri kitaplığına ekleyerek yeni bölüm tarihlerini ve duyurulan sezonları buradan canlı izleyebilirsin.</div></div></div>`;
    return;
  }

  const renderSection = (title, arr, mode) => {
    if (!arr.length) return '';
    return `
      <div class="row-section">
        <h2 class="row-title" style="margin-bottom:12px"><span class="row-title-accent"></span>${escHtml(title)} (${arr.length})</h2>
        <div class="store-grid">
          ${arr.map(a => {
            if (mode === 'announced') {
              const dt = a.premiereDate ? new Date(a.premiereDate) : null;
              const dateStr = dt && !isNaN(dt)
                ? `Başlangıç: ${dt.toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' })}`
                : 'Yayın Tarihi Bekleniyor';
              const ord = a.episodeOrder ? ` · ${a.episodeOrder} Bölüm` : '';
              return `
                <div class="store-card" style="cursor:pointer;flex-direction:row;align-items:center;border-style:dashed;border-color:rgba(244,63,94,0.34)" data-cal-id="${escHtml(a.id)}">
                  <img src="${escHtml(a.poster)}" style="width:54px;height:80px;border-radius:10px;object-fit:cover;flex-shrink:0" />
                  <div style="min-width:0;flex:1">
                    <div style="display:flex;align-items:center;gap:6px">
                      <span style="font-size:15px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(a.showName)}</span>
                      <span class="sbadge tr">Sezon ${a.season}</span>
                    </div>
                    <div style="font-size:12px;color:#d1d5db;margin-top:3px">Yeni Sezon Duyuruldu${escHtml(ord)}</div>
                    <div style="font-size:11.5px;color:#fda4af;margin-top:6px;font-weight:600">${escHtml(dateStr)}</div>
                  </div>
                </div>
              `;
            }
            const dt = a.airstamp ? new Date(a.airstamp) : null;
            const dateStr = dt && !isNaN(dt)
              ? dt.toLocaleDateString('tr-TR', { weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' })
              : '';
            const relTag = mode === 'released'
              ? (a.daysAgo === 0 ? 'Bugün Düştü' : a.daysAgo === 1 ? 'Dün Düştü' : `${a.daysAgo} gün önce düştü`)
              : dateStr;
            return `
              <div class="store-card" style="cursor:pointer;flex-direction:row;align-items:center;${mode === 'released' ? 'border-color:rgba(52,211,153,0.36)' : ''}" data-cal-id="${escHtml(a.id)}">
                <img src="${escHtml(a.poster)}" style="width:54px;height:80px;border-radius:10px;object-fit:cover;flex-shrink:0" />
                <div style="min-width:0;flex:1">
                  <div style="font-size:15px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(a.showName)}</div>
                  <div style="font-size:12.5px;color:#d1d5db;margin-top:3px">S${a.season} E${a.episode} · ${escHtml(a.epName || 'Yeni Bölüm')}</div>
                  <div style="font-size:11.5px;color:${mode === 'released' ? '#6ee7b7' : '#fda4af'};margin-top:6px;font-weight:600">${escHtml(relTag)}</div>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>
    `;
  };

  let html = '';
  if (calendarTab === 'all' || calendarTab === 'released') html += renderSection('Yeni Yayınlanan Bölümler (Son 14 Gün)', released, 'released');
  if (calendarTab === 'all' || calendarTab === 'upcoming') html += renderSection('Yaklaşan Bölümler', upcoming, 'upcoming');
  if (calendarTab === 'all' || calendarTab === 'announced') html += renderSection('Duyurulan Yeni Sezonlar', announced, 'announced');

  body.innerHTML = html || `<div class="cc-row"><div class="cc-row-info"><div class="cc-row-title">Bu sekmede kayıt yok</div></div></div>`;
  body.querySelectorAll('[data-cal-id]').forEach(card => {
    card.onclick = () => callbacks.openDetail('series', card.dataset.calId);
  });
}

/* ---------------- CANLI TV / M3U OYNATICI (OPTIONAL MODULE) ---------------- */
export async function renderLiveTv(callbacks) {
  const el = document.getElementById('view-livetv');
  if (!el) return;

  if (!liveTvLoadedOnce) {
    liveTvLoadedOnce = true;
    try {
      liveTvCachedChannels = await api.livetvListChannels();
    } catch {
      liveTvCachedChannels = [];
    }
  }

  const rawAll = Array.isArray(liveTvCachedChannels) ? liveTvCachedChannels : [];
  const all = sortLiveChannels(rawAll);
  const favSet = new Set(state.liveTvFavs || []);
  const customCount = all.length;
  const q = liveTvSearch.trim().toLowerCase();
  const nowSec = Math.floor(Date.now() / 1000);

  // Trigger non-blocking background EPG refresh so channel cards show live currently airing programs!
  if (all.length && !liveTvEpgLoading && Date.now() - liveTvEpgFetchedAt > 90_000) {
    liveTvEpgLoading = true;
    const pairs = all.slice(0, 50).map(c => [c.id, c.name]);
    api.livetvFetchEpgBatch(pairs).then(map => {
      liveTvEpgLoading = false;
      liveTvEpgFetchedAt = Date.now();
      if (map && typeof map === 'object' && Object.keys(map).length) {
        if (!state.liveTvEpg) state.liveTvEpg = {};
        Object.assign(state.liveTvEpg, map);
        if (state.route === 'livetv') renderLiveTv(callbacks);
      }
    }).catch(() => { liveTvEpgLoading = false; });
  }

  const catCounts = {
    fav: all.filter(c => favSet.has(c.id)).length,
    ulusal: all.filter(c => c.category === 'ulusal').length,
    cocuk: all.filter(c => c.category === 'cocuk').length,
    spor: all.filter(c => c.category === 'spor').length,
    haber: all.filter(c => c.category === 'haber').length,
    belgesel: all.filter(c => c.category === 'belgesel').length,
    custom: all.filter(c => c.category === 'custom').length,
  };

  if (liveTvCategory !== 'all' && !(catCounts[liveTvCategory] > 0)) {
    liveTvCategory = 'all';
  }

  const filtered = all.filter(ch => {
    if (liveTvCategory === 'fav' && !favSet.has(ch.id)) return false;
    else if (!['all', 'fav'].includes(liveTvCategory) && ch.category !== liveTvCategory) return false;
    const epgTitle = state.liveTvEpg?.[ch.id]?.current?.title || '';
    if (q && !(`${ch.name} ${ch.short_code} ${ch.category} ${epgTitle}`).toLowerCase().includes(q)) return false;
    return true;
  });

  const catLabels = {
    ulusal: 'Ulusal',
    cocuk: 'Çocuk',
    spor: 'Spor',
    haber: 'Haber',
    belgesel: 'Belgesel & Müzik',
    custom: 'Özel M3U',
  };

  const tabItems = [
    ['all', `Tümü (${all.length})`],
    ...(catCounts.fav > 0 ? [['fav', `Favoriler (${catCounts.fav})`]] : []),
    ...(catCounts.ulusal > 0 ? [['ulusal', `Ulusal (${catCounts.ulusal})`]] : []),
    ...(catCounts.cocuk > 0 ? [['cocuk', `Çocuk & Çizgi Film (${catCounts.cocuk})`]] : []),
    ...(catCounts.spor > 0 ? [['spor', `Spor (${catCounts.spor})`]] : []),
    ...(catCounts.haber > 0 ? [['haber', `Haber (${catCounts.haber})`]] : []),
    ...(catCounts.belgesel > 0 ? [['belgesel', `Belgesel & Müzik (${catCounts.belgesel})`]] : []),
    ...(catCounts.custom > 0 ? [['custom', `Özel M3U (${catCounts.custom})`]] : []),
  ];

  el.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;flex-wrap:wrap;gap:12px">
      <div>
        <h1 style="font-size:24px;font-weight:800;display:flex;align-items:center;gap:10px">
          <span>Canlı TV · M3U Oynatıcı</span>
          <span class="livetv-live-pill"><span class="livetv-live-dot"></span>CANLI</span>
        </h1>
        <div style="font-size:12.5px;color:var(--text-muted);margin-top:3px">Kendi yasal .m3u / .m3u8 yayın listelerini içe aktar · Favoriler, EPG, Mini PiP (Alt+P) ve gerçek zamanlı GPU Upscaling destekli.</div>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        <input type="file" id="ltv-m3u-file" accept=".m3u,.m3u8,.txt" style="display:none" />
        ${all.length > 0 ? `<input class="text-input" id="ltv-search" style="width:235px;height:34px;font-size:12.5px" value="${escHtml(liveTvSearch)}" placeholder="Kanal veya program ara..." />` : ''}
        <button class="btn btn-soft btn-sm" id="ltv-m3u-file-btn">Dosyadan .m3u Seç</button>
        <button class="btn btn-soft btn-sm" id="ltv-m3u-toggle">+ M3U URL / Metin</button>
        ${customCount > 0 ? `<button class="btn btn-sm" id="ltv-m3u-clear" title="İçe aktarılan M3U listesini temizle">${liveTvClearArmed ? 'Onayla: Listeyi Sil' : `Listeyi Temizle (${customCount})`}</button>` : ''}
      </div>
    </div>

    ${liveTvM3uOpen ? `
      <div class="cc-row" style="margin-bottom:16px;flex-direction:column;align-items:stretch;gap:10px;border-color:var(--crimson-border)">
        <div class="cc-row-info">
          <div class="cc-row-title">Kendi M3U / M3U8 Listeni İçe Aktar</div>
          <div class="cc-row-desc">Yasal bir <b>.m3u / .m3u8</b> bağlantısını ya da ham <code>#EXTM3U</code> içeriğini yapıştır; Rust tüm kanalları ve <code>group-title</code> kategorilerini anında ayrıştırsın.</div>
        </div>
        <div style="display:flex;gap:8px">
          <input class="text-input" id="ltv-m3u-url" style="flex:1;height:36px;font-size:12.5px" placeholder="https://.../playlist.m3u veya ham #EXTM3U içeriği..." />
          <button class="btn btn-primary btn-sm" id="ltv-m3u-import">Listeyi Yükle</button>
          <button class="btn btn-sm" id="ltv-m3u-cancel">Vazgeç</button>
        </div>
      </div>
    ` : ''}

    ${all.length > 0 ? `
      <div class="bento-tabs" style="margin-bottom:18px;flex-wrap:wrap">
        ${tabItems.map(([k, lbl]) => `
          <button class="bento-tab ${liveTvCategory === k ? 'active' : ''}" data-ltv-cat="${k}">${lbl}</button>
        `).join('')}
      </div>
    ` : ''}

    ${!all.length ? `
      <div class="cc-row" style="padding:26px 22px;flex-direction:column;align-items:flex-start;gap:14px;border-color:var(--border)">
        <div class="cc-row-info">
          <div class="cc-row-title" style="font-size:16px">Henüz Canlı TV Listesi Eklenmedi</div>
          <div class="cc-row-desc" style="margin-top:4px;line-height:1.55">
            ZapCine dahili yayıncı akışı barındırmaz; kendi yasal <b>.m3u / .m3u8</b> yayın listeni URL veya bilgisayarındaki bir dosyadan ekleyerek favoriler, Mini PiP ve GPU GLSL Upscaling özellikleriyle izleyebilirsin.
          </div>
        </div>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          <button class="btn btn-primary btn-sm" id="ltv-empty-file-btn">Bilgisayardan .m3u Seç</button>
          <button class="btn btn-soft btn-sm" id="ltv-empty-url-btn">+ M3U URL / Metin Yapıştır</button>
        </div>
      </div>
    ` : !filtered.length ? `
      <div class="cc-row"><div class="cc-row-info"><div class="cc-row-title">Bu kategoride kanal bulunamadı</div><div class="cc-row-desc">Aramayı temizleyebilir veya favori kanallarına yıldız ekleyebilirsin.</div></div></div>
    ` : `
      <div class="livetv-grid">
        ${filtered.map(ch => {
          const isFav = favSet.has(ch.id);
          const epgObj = state.liveTvEpg?.[ch.id];
          const curEpg = epgObj?.current;
          const nextEpg = epgObj?.next;
          const progImg = epgObj?.program_image || null;
          const pct = curEpg && curEpg.end_unix > curEpg.start_unix
            ? Math.max(2, Math.min(100, Math.round(((nowSec - curEpg.start_unix) / (curEpg.end_unix - curEpg.start_unix)) * 100)))
            : 0;
          const qCls = ch.quality === '4K' ? 'q4k' : ch.quality === '2K' ? 'q2k' : 'meta';
          const nextHint = nextEpg?.title && nextEpg.title !== curEpg?.title ? `Sonraki: ${nextEpg.title}` : '';
          return `
            <div class="livetv-card ${isFav ? 'is-fav' : ''}" data-ltv-play="${escHtml(ch.id)}" style="--ltv-accent:${escHtml(ch.accent)}">
              ${progImg ? `<div class="livetv-card-bg" style="background-image:url('${escHtml(progImg)}')"></div>` : ''}
              <div class="livetv-card-head">
                <div class="livetv-emblem" style="background:linear-gradient(135deg, ${escHtml(ch.accent)}, rgba(14,14,22,0.92))">
                  ${ch.logo
                    ? `<img src="${escHtml(ch.logo)}" alt="${escHtml(ch.name)}" onerror="this.style.display='none'" />`
                    : `<span>${escHtml(ch.short_code)}</span>`}
                </div>
                <div class="livetv-meta">
                  <div class="livetv-name">${escHtml(ch.name)}</div>
                  <div class="livetv-sub">
                    <span class="livetv-live-dot"></span>
                    <span>${escHtml(catLabels[ch.category] || 'Canlı')}</span>
                    <span class="sbadge ${qCls}" style="font-size:10px;padding:1px 6px">${escHtml(ch.quality)}</span>
                  </div>
                </div>
                <div class="livetv-card-actions">
                  ${!q ? `
                    <div class="livetv-reorder-pill">
                      <button type="button" class="zap-act-btn" data-ltv-move="-1" data-ltv-cid="${escHtml(ch.id)}" title="Öne Taşı">↑</button>
                      <button type="button" class="zap-act-btn" data-ltv-move="1" data-ltv-cid="${escHtml(ch.id)}" title="Arkaya Taşı">↓</button>
                    </div>
                  ` : ''}
                  <button type="button" class="livetv-fav-btn ${isFav ? 'on' : ''}" data-ltv-fav="${escHtml(ch.id)}" title="${isFav ? 'Favorilerden Çıkar' : 'Favorilere Ekle (Üste Sabitle)'}">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="${isFav ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="2"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"/></svg>
                  </button>
                </div>
              </div>
              <div class="livetv-card-epg">
                ${progImg ? `<img class="livetv-prog-thumb" src="${escHtml(progImg)}" alt="" loading="lazy" onerror="this.style.display='none'" />` : ''}
                <div class="livetv-epg-stack">
                  <div class="livetv-epg-title" title="${escHtml(curEpg?.title || 'Canlı Yayın')}">${escHtml(curEpg?.title || 'Canlı Yayın')}</div>
                  <div class="livetv-epg-meta">
                    ${curEpg ? `<span class="livetv-epg-time">${escHtml(curEpg.start_hm)}–${escHtml(curEpg.end_hm)}</span>` : `<span class="livetv-epg-time">Şimdi Yayında</span>`}
                    ${nextHint ? `<span class="livetv-epg-next">· ${escHtml(nextHint)}</span>` : ''}
                  </div>
                </div>
              </div>
              ${pct > 0 ? `<div class="livetv-epg-bar"><div class="livetv-epg-fill" style="width:${pct}%"></div></div>` : ''}
            </div>
          `;
        }).join('')}
      </div>
    `}
  `;

  const fileInput = el.querySelector('#ltv-m3u-file');
  const openFilePicker = () => fileInput?.click();
  el.querySelector('#ltv-m3u-file-btn')?.addEventListener('click', openFilePicker);
  el.querySelector('#ltv-empty-file-btn')?.addEventListener('click', openFilePicker);
  el.querySelector('#ltv-empty-url-btn')?.addEventListener('click', () => {
    liveTvM3uOpen = true;
    renderLiveTv(callbacks);
    el.querySelector('#ltv-m3u-url')?.focus();
  });
  fileInput?.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    toast(`"${file.name}" içe aktarılıyor...`);
    try {
      const text = await file.text();
      liveTvCachedChannels = await api.livetvImportM3u(text);
      liveTvLoadedOnce = true;
      liveTvM3uOpen = false;
      liveTvClearArmed = false;
      liveTvCategory = 'all';
      liveTvEpgFetchedAt = 0;
      toast(`${liveTvCachedChannels.length} kanal M3U dosyasından yüklendi!`);
      renderLiveTv(callbacks);
    } catch (err) {
      toast(String(err), 4200);
    }
  });

  el.querySelector('#ltv-search')?.addEventListener('input', (e) => {
    liveTvSearch = e.target.value;
    renderLiveTv(callbacks);
    const inp = el.querySelector('#ltv-search');
    if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
  });
  el.querySelectorAll('[data-ltv-cat]').forEach(btn => {
    btn.onclick = () => {
      playUiSound('click');
      liveTvCategory = btn.dataset.ltvCat;
      liveTvClearArmed = false;
      renderLiveTv(callbacks);
    };
  });
  el.querySelector('#ltv-m3u-toggle')?.addEventListener('click', () => {
    liveTvM3uOpen = !liveTvM3uOpen;
    liveTvClearArmed = false;
    renderLiveTv(callbacks);
  });
  el.querySelector('#ltv-m3u-cancel')?.addEventListener('click', () => {
    liveTvM3uOpen = false;
    renderLiveTv(callbacks);
  });
  el.querySelector('#ltv-m3u-import')?.addEventListener('click', async () => {
    const val = el.querySelector('#ltv-m3u-url')?.value.trim();
    if (!val) return toast('Lütfen bir M3U linki veya içeriği yapıştır');
    toast('M3U yayın listesi yükleniyor...');
    try {
      liveTvCachedChannels = await api.livetvImportM3u(val);
      liveTvLoadedOnce = true;
      liveTvM3uOpen = false;
      liveTvClearArmed = false;
      liveTvCategory = 'all';
      liveTvEpgFetchedAt = 0;
      toast(`${liveTvCachedChannels.length} kanal M3U listesinden yüklendi!`);
      renderLiveTv(callbacks);
    } catch (e) {
      toast(String(e), 4200);
    }
  });
  el.querySelector('#ltv-m3u-clear')?.addEventListener('click', async () => {
    if (!liveTvClearArmed) {
      liveTvClearArmed = true;
      renderLiveTv(callbacks);
      toast('Silmek için "Onayla: Listeyi Sil" butonuna tekrar tıkla');
      return;
    }
    liveTvClearArmed = false;
    liveTvCachedChannels = await api.livetvClearCustom().catch(() => []);
    liveTvLoadedOnce = true;
    liveTvCategory = 'all';
    toast('M3U kanal listesi temizlendi');
    renderLiveTv(callbacks);
  });
  el.querySelectorAll('[data-ltv-fav]').forEach(btn => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      playUiSound('click');
      await toggleLiveTvFav(btn.dataset.ltvFav);
      renderLiveTv(callbacks);
    };
  });
  el.querySelectorAll('[data-ltv-move]').forEach(btn => {
    btn.onclick = async (e) => {
      e.stopPropagation();
      playUiSound('click');
      await moveLiveTvChannel(rawAll, btn.dataset.ltvCid, Number(btn.dataset.ltvMove));
      renderLiveTv(callbacks);
    };
  });
  el.querySelectorAll('[data-ltv-play]').forEach(card => {
    card.onclick = () => {
      const ch = all.find(x => x.id === card.dataset.ltvPlay);
      if (!ch) return;
      playUiSound('open');
      callbacks.startLivePlayback({ channel: ch, allChannels: all });
    };
  });
}

/* ---------------- OPEN MEDIA ADDONS MANAGER & DIRECTORY VIEW ---------------- */
export async function renderAddons(callbacks) {
  const el = document.getElementById('view-addons');
  if (!el) return;

  const disabledSet = new Set(state.disabledAddons || []);
  const failedBenchmarks = Object.values(state.addonBenchmarks || {}).filter(b => !b.ok);

  el.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:16px;flex-wrap:wrap;gap:12px">
      <div>
        <h1 style="font-size:24px;font-weight:800">Eklentiler & Açık Eklenti Dizini</h1>
        <div style="font-size:12.5px;color:var(--text-muted);margin-top:3px">
          Herhangi bir açık medya eklentisini manifest.json bağlantısıyla yerel olarak kur, hız testi yap veya sırasını düzenle.
        </div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap">
        <button class="btn btn-sm" id="addons-bench-btn" ${benchmarkRunning ? 'disabled' : ''}>
          ${benchmarkRunning ? 'Ölçülüyor...' : 'Hız Testi (Rust)'}
        </button>
        ${failedBenchmarks.length ? `<button class="btn btn-soft btn-sm" id="addons-disable-dead">${failedBenchmarks.length} Yanıtsızı Kapat</button>` : ''}
        <button class="btn btn-soft btn-sm" id="addons-sync-btn">${state.session ? 'Köprüden Yenile' : 'Stremio\'dan İçe Aktar'}</button>
      </div>
    </div>

    <!-- Always-Accessible Open Media Addon URL Installer -->
    <div class="cc-row" style="margin-bottom:18px">
      <input class="text-input" id="addon-url-input" style="flex:1" placeholder="Uyumlu manifest.json bağlantısını yapıştırıp yerel olarak kur (https://.../manifest.json)..." />
      <button class="btn btn-primary btn-sm" id="addon-install-btn">+ URL'den Kur</button>
    </div>

    <!-- Tabs: Kurulu vs Açık Dizin -->
    <div class="bento-tabs" style="margin-bottom:18px">
      <button class="bento-tab ${addonsTab === 'installed' ? 'active' : ''}" data-atab="installed">Kurulu Eklentiler (${state.addons.length})</button>
      <button class="bento-tab ${addonsTab === 'store' ? 'active' : ''}" data-atab="store">Açık Eklenti Dizini</button>
    </div>

    <div id="addons-content"></div>
  `;

  el.querySelectorAll('[data-atab]').forEach(btn => {
    btn.onclick = () => {
      playUiSound('click');
      addonsTab = btn.dataset.atab;
      renderAddons(callbacks);
    };
  });

  el.querySelector('#addons-bench-btn').onclick = async () => {
    if (!state.addons.length) return toast('Önce bir eklenti kurmalısın');
    benchmarkRunning = true;
    renderAddons(callbacks);
    toast('Rust motoru tüm eklentilerin ping hızını paralel ölçüyor...');
    try {
      const results = await api.benchmarkAddons();
      const map = {};
      for (const r of results || []) map[r.transport_url] = r;
      state.addonBenchmarks = map;
      const deadCount = (results || []).filter(r => !r.ok).length;
      toast(deadCount
        ? `Hız testi bitti: ${deadCount} yanıt vermeyen eklenti tespit edildi`
        : 'Tüm eklentilerin sağlıklı ve hızlı!');
    } catch (e) {
      toast('Hız testi hatası: ' + e);
    } finally {
      benchmarkRunning = false;
      renderAddons(callbacks);
    }
  };

  el.querySelector('#addons-disable-dead')?.addEventListener('click', async () => {
    const deadUrls = Object.values(state.addonBenchmarks || {})
      .filter(b => !b.ok)
      .map(b => b.transport_url);
    const merged = [...new Set([...(state.disabledAddons || []), ...deadUrls])];
    state.disabledAddons = merged;
    await saveJsonKey('cc_disabled_addons', merged);
    await api.resetAddonHealth();
    renderAddons(callbacks);
    toast(`${deadUrls.length} yanıt vermeyen eklenti devre dışı bırakıldı`);
  });

  el.querySelector('#addons-sync-btn').onclick = async () => {
    if (!state.session) return callbacks.openLogin();
    toast('Opsiyonel köprüden eklentiler içe aktarılıyor...');
    try {
      const addons = await api.syncAddons();
      state.addons = Array.isArray(addons) ? addons : [];
      renderAddons(callbacks);
      toast(`${state.addons.length} eklenti yerel listeye aktarıldı`);
    } catch (e) {
      toast('İçe aktarma hatası: ' + e);
    }
  };

  el.querySelector('#addon-install-btn').onclick = async () => {
    const inp = el.querySelector('#addon-url-input');
    const url = inp.value.trim();
    if (!url) return;
    toast('Eklenti manifesti doğrulanıyor...');
    try {
      const updated = await api.installAddon(url);
      state.addons = Array.isArray(updated) ? updated : [];
      inp.value = '';
      scheduleAutoVaultSync();
      renderAddons(callbacks);
      toast('Eklenti yerel veritabanına kuruldu');
    } catch (e) {
      toast('Kurulum hatası: ' + e);
    }
  };

  const content = el.querySelector('#addons-content');

  if (addonsTab === 'store') {
    if (!state.addonStoreCache) {
      content.innerHTML = `<div class="store-grid">${Array.from({ length: 6 }).map(() => `<div class="skeleton" style="height:140px"></div>`).join('')}</div>`;
      try {
        state.addonStoreCache = await api.addonStore();
      } catch {
        state.addonStoreCache = { curated: [], community: [] };
      }
    }
    const curated = state.addonStoreCache?.curated || [];
    const pool = [...curated];
    const installedUrls = new Set((state.addons || []).map(a => String(a.transportUrl || '').toLowerCase()));
    const q = storeSearch.trim().toLowerCase();

    const filtered = pool.filter(it => {
      if (storeCategory !== 'all' && it.category !== storeCategory) return false;
      if (q && !(`${it.name} ${it.description} ${it.badge || ''}`).toLowerCase().includes(q)) return false;
      return true;
    });

    content.innerHTML = `
      <div class="filter-bar" style="margin-bottom:16px">
        <input class="text-input" id="store-search" style="flex:1;min-width:220px" value="${escHtml(storeSearch)}" placeholder="Açık eklenti dizininde ara (Altyazı, Katalog, TMDB, Anime, Kamu Malı)..." />
        <div class="bento-tabs" style="flex-wrap:wrap">
          ${[
            ['all', 'Tümü'],
            ['subtitles', 'Altyazı'],
            ['catalog', 'Katalog & Metadata'],
            ['anime', 'Anime'],
            ['stream', 'Kamu Malı'],
          ].map(([k, lbl]) => `
            <button class="bento-tab ${storeCategory === k ? 'active' : ''}" style="padding:6px 12px;font-size:12px" data-scat="${k}">${lbl}</button>
          `).join('')}
        </div>
      </div>

      <div class="store-grid">
        ${filtered.slice(0, 48).map((item, idx) => {
          const isInstalled = installedUrls.has(String(item.manifestUrl || '').toLowerCase());
          return `
            <div class="store-card">
              <div>
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:8px">
                  <div style="display:flex;align-items:center;gap:10px;min-width:0">
                    ${item.logo
                      ? `<img src="${escHtml(item.logo)}" style="width:34px;height:34px;border-radius:9px;object-fit:contain;background:#0d0d13;padding:3px" onerror="this.style.display='none'" />`
                      : `<div style="width:34px;height:34px;border-radius:9px;background:var(--crimson-soft);border:1px solid var(--crimson-border);display:grid;place-items:center;font-weight:800;color:var(--crimson)">${escHtml((item.name || 'A')[0])}</div>`}
                    <div style="font-size:14px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(item.name)}</div>
                  </div>
                  <span class="sbadge ${item.badge === 'Önerilen' || item.badge === 'Türkçe' ? 'q4k' : 'meta'}">${escHtml(item.badge || 'Eklenti')}</span>
                </div>
                <div style="font-size:12px;color:var(--text-muted);line-height:1.48;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">
                  ${escHtml(item.description || '')}
                </div>
              </div>
              <div style="display:flex;gap:8px;justify-content:flex-end">
                ${item.configureUrl
                  ? `<button class="btn btn-soft btn-sm" data-store-conf="${escHtml(item.configureUrl)}">Yapılandır</button>`
                  : ''}
                <button class="btn ${isInstalled ? '' : 'btn-primary'} btn-sm" data-store-install="${idx}">
                  ${isInstalled ? '✓ Kurulu (Yenile)' : '+ Kur'}
                </button>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    `;

    content.querySelector('#store-search').oninput = (e) => {
      storeSearch = e.target.value;
      renderAddons(callbacks);
    };
    content.querySelectorAll('[data-scat]').forEach(b => {
      b.onclick = () => { storeCategory = b.dataset.scat; renderAddons(callbacks); };
    });
    content.querySelectorAll('[data-store-conf]').forEach(b => {
      b.onclick = () => {
        api.openExternalUrl(b.dataset.storeConf).catch(() => {});
        toast('Yapılandırma sayfası açıldı — oluşan manifest.json linkini yukarıya yapıştırıp kurabilirsin');
      };
    });
    content.querySelectorAll('[data-store-install]').forEach(b => {
      b.onclick = async () => {
        const item = filtered[Number(b.dataset.storeInstall)];
        if (!item?.manifestUrl) return;
        b.disabled = true;
        b.textContent = 'Kuruluyor...';
        try {
          const updated = await api.installAddon(item.manifestUrl);
          state.addons = Array.isArray(updated) ? updated : [];
          scheduleAutoVaultSync();
          toast(`"${item.name}" yerel eklentilerine eklendi`);
          renderAddons(callbacks);
        } catch (err) {
          toast('Kurulum hatası: ' + err);
          b.disabled = false;
          b.textContent = '+ Kur';
        }
      };
    });
    return;
  }

  // INSTALLED TAB
  if (!state.addons.length) {
    content.innerHTML = `
      <div class="cc-row">
        <div class="cc-row-info">
          <div class="cc-row-title">Henüz kurulu eklenti yok</div>
          <div class="cc-row-desc">"Açık Eklenti Dizini" sekmesinden altyazı ve katalog eklentileri kurabilir, yukarıya kendi manifest.json bağlantını yapıştırabilir veya istersen opsiyonel Stremio köprüsüyle mevcut eklentilerini içe aktarabilirsin.</div>
        </div>
        <button class="btn btn-primary btn-sm" id="addons-go-store">Dizini Aç</button>
      </div>
    `;
    content.querySelector('#addons-go-store').onclick = () => { addonsTab = 'store'; renderAddons(callbacks); };
    return;
  }

  content.innerHTML = `<div style="display:flex;flex-direction:column;gap:10px">
    ${state.addons.map((a, idx) => {
      const m = a.manifest || {};
      const url = a.transportUrl || '';
      const isDisabled = disabledSet.has(url);
      const bench = state.addonBenchmarks?.[url];
      const resNames = (m.resources || []).map(r => (typeof r === 'string' ? r : r?.name)).filter(Boolean);
      const configurable = Boolean(m.behaviorHints?.configurable);
      const confUrl = configurable ? url.replace(/\/manifest\.json$/, '/configure') : null;

      return `
        <div class="cc-row" style="${isDisabled ? 'opacity:0.52' : ''}">
          <div style="display:flex;align-items:center;gap:14px;min-width:0;flex:1">
            ${m.logo
              ? `<img src="${escHtml(m.logo)}" style="width:40px;height:40px;border-radius:11px;object-fit:contain;background:#0d0d13;padding:4px" onerror="this.style.display='none'" />`
              : `<div style="width:40px;height:40px;border-radius:11px;background:var(--crimson-soft);border:1px solid var(--crimson-border);display:grid;place-items:center;font-weight:800;color:var(--crimson)">${escHtml((m.name || 'A')[0])}</div>`}
            <div class="cc-row-info">
              <div class="cc-row-title" style="flex-wrap:wrap">
                <span>${escHtml(m.name || 'İsimsiz Eklenti')}</span>
                <span class="sbadge meta">v${escHtml(m.version || '1.0')}</span>
                ${resNames.map(r => `<span class="sbadge ${r === 'stream' ? 'rd' : 'meta'}">${escHtml(r)}</span>`).join('')}
                ${bench ? `<span class="sbadge ${bench.ok ? 'rd' : 'tr'}">${bench.ok ? `⚡ ${bench.status}` : `✕ ${bench.status}`}</span>` : ''}
              </div>
              <div class="cc-row-desc" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(m.description || url)}</div>
            </div>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-shrink:0">
            <label class="toggle-switch" title="${isDisabled ? 'Etkinleştir' : 'Geçici Devre Dışı Bırak'}">
              <input type="checkbox" data-addon-toggle="${escHtml(url)}" ${!isDisabled ? 'checked' : ''} />
              <span class="toggle-slider"></span>
            </label>
            ${confUrl ? `<button class="icon-btn" style="width:32px;height:32px" data-addon-conf="${escHtml(confUrl)}" title="Yapılandır">⚙</button>` : ''}
            <button class="icon-btn" style="width:32px;height:32px" data-addon-up="${idx}" title="Yukarı Taşı">↑</button>
            <button class="icon-btn" style="width:32px;height:32px" data-addon-down="${idx}" title="Aşağı Taşı">↓</button>
            <button class="icon-btn" style="width:32px;height:32px;color:#fda4af" data-addon-del="${idx}" title="Kaldır">✕</button>
          </div>
        </div>
      `;
    }).join('')}
  </div>`;

  const persistAddons = async () => {
    await api.saveAddons(state.addons);
    scheduleAutoVaultSync();
    renderAddons(callbacks);
  };
  content.querySelectorAll('[data-addon-toggle]').forEach(inp => {
    inp.onchange = async () => {
      const u = inp.dataset.addonToggle;
      if (inp.checked) state.disabledAddons = (state.disabledAddons || []).filter(x => x !== u);
      else state.disabledAddons = [...new Set([...(state.disabledAddons || []), u])];
      await saveJsonKey('cc_disabled_addons', state.disabledAddons);
      await api.resetAddonHealth();
      renderAddons(callbacks);
      toast(inp.checked ? 'Eklenti etkinleştirildi' : 'Eklenti devre dışı bırakıldı (sorgularda atlanacak)');
    };
  });
  content.querySelectorAll('[data-addon-conf]').forEach(b => {
    b.onclick = () => api.openExternalUrl(b.dataset.addonConf).catch(() => {});
  });
  content.querySelectorAll('[data-addon-up]').forEach(b => {
    b.onclick = () => {
      const i = Number(b.dataset.addonUp);
      if (i > 0) { [state.addons[i - 1], state.addons[i]] = [state.addons[i], state.addons[i - 1]]; persistAddons(); }
    };
  });
  content.querySelectorAll('[data-addon-down]').forEach(b => {
    b.onclick = () => {
      const i = Number(b.dataset.addonDown);
      if (i < state.addons.length - 1) { [state.addons[i + 1], state.addons[i]] = [state.addons[i], state.addons[i + 1]]; persistAddons(); }
    };
  });
  content.querySelectorAll('[data-addon-del]').forEach(b => {
    b.onclick = () => {
      const i = Number(b.dataset.addonDel);
      const removed = state.addons.splice(i, 1);
      persistAddons();
      toast(`"${removed[0]?.manifest?.name || 'Eklenti'}" kaldırıldı`);
    };
  });
}

/* ---------------- SEARCH VIEW ---------------- */
export async function renderSearch(query, callbacks) {
  const el = document.getElementById('view-search');
  if (!el) return;
  el.innerHTML = `<h1 style="font-size:22px;font-weight:800;margin-bottom:18px">"${escHtml(query)}" için aranıyor...</h1><div class="poster-grid">${Array.from({ length: 8 }).map(() => `<div class="skeleton" style="aspect-ratio:2/3"></div>`).join('')}</div>`;
  try {
    const res = await api.searchAll(query);
    const movies = res?.movies || [];
    const series = res?.series || [];
    let html = `<h1 style="font-size:22px;font-weight:800;margin-bottom:20px">"${escHtml(query)}" sonuçları</h1>`;
    if (movies.length) {
      html += `<h2 class="row-title" style="margin-bottom:12px"><span class="row-title-accent"></span>Filmler (${movies.length})</h2><div class="poster-grid" style="margin-bottom:28px">${movies.slice(0, 24).map(m => posterCardHtml(m)).join('')}</div>`;
    }
    if (series.length) {
      html += `<h2 class="row-title" style="margin-bottom:12px"><span class="row-title-accent"></span>Diziler (${series.length})</h2><div class="poster-grid">${series.slice(0, 24).map(s => posterCardHtml(s)).join('')}</div>`;
    }
    if (!movies.length && !series.length) {
      html += `<div style="color:var(--text-muted)">Sonuç bulunamadı.</div>`;
    }
    el.innerHTML = html;
    attachPosterCardEvents(el, callbacks);
  } catch (e) {
    el.innerHTML = `<div style="color:#fda4af">Arama hatası: ${escHtml(e)}</div>`;
  }
}

/* ---------------- SETTINGS & GLSL SHADERS VIEW ---------------- */
export async function renderSettings(callbacks) {
  const el = document.getElementById('view-settings');
  if (!el) return;

  el.innerHTML = `<div style="max-width:980px"><h1 style="font-size:24px;font-weight:800;margin-bottom:18px">Ayarlar & Görüntü Motoru</h1><div class="skeleton" style="height:82px;margin-bottom:12px"></div><div class="skeleton" style="height:82px;margin-bottom:12px"></div></div>`;

  const [shaders, health, monitors, crimsonAcc] = await Promise.all([
    api.shadersList().catch(() => []),
    api.systemHealth().catch(() => ({})),
    api.monitorsList().catch(() => []),
    api.accountStatus().catch(() => ({ signed_in: false })),
  ]);
  state.crimsonAccount = crimsonAcc || { signed_in: false };
  const activeShader = state.config.activeShader || health?.activeShader || 'off';

  const grouped = {};
  for (const sh of (Array.isArray(shaders) ? shaders : [])) {
    (grouped[sh.category] ||= []).push(sh);
  }

  el.innerHTML = `
    <div style="max-width:980px">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;margin-bottom:18px;flex-wrap:wrap">
        <h1 style="font-size:24px;font-weight:800">Ayarlar & Görüntü Motoru</h1>
        <button class="btn btn-soft btn-sm" id="set-open-cc">🎛 Tüm Modüller & Tema (Kontrol Merkezi)</button>
      </div>

      <!-- Crimson Account & Zero-Knowledge E2EE Cloud Vault Card -->
      <div class="cc-row" style="margin-bottom:14px;flex-wrap:wrap;gap:14px;border-color:${state.crimsonAccount?.signed_in ? 'rgba(16,185,129,0.42)' : 'var(--crimson-border)'};background:${state.crimsonAccount?.signed_in ? 'rgba(16,185,129,0.06)' : 'linear-gradient(90deg, rgba(220,26,40,0.08), rgba(17,17,24,0.92))'}">
        <div class="cc-row-info" style="min-width:260px">
          <div class="cc-row-title" style="gap:8px;flex-wrap:wrap">
            <span>ZapCine Hesabı &amp; Uçtan Uca Şifreli Bulut Kasa</span>
            <span class="sbadge ${state.crimsonAccount?.signed_in ? 'rd' : 'meta'}">${state.crimsonAccount?.signed_in ? `@${escHtml(state.crimsonAccount.username)} · Sürüm #${state.crimsonAccount.rev || 1}` : 'Argon2id + AES-256-GCM'}</span>
          </div>
          <div class="cc-row-desc">
            ${state.crimsonAccount?.signed_in
              ? `Eklentilerin, ayarların, kitaplığın ve Canlı TV favorilerin Windows DPAPI + AES-256-GCM ile uçtan uca şifrelenip senkronize ediliyor (${state.crimsonAccount.mode === 'github_gist' ? 'GitHub Özel Kasa' : state.crimsonAccount.mode === 'server' ? 'Zero-Knowledge Sunucu' : 'Yerel Kasa'}).`
              : 'Eklentilerinin, ayarlarının ve kitaplığının kaybolmaması için kendi uçtan uca şifreli ZapCine Hesabını oluştur. Zero-Knowledge mimari: parolan cihazından çıkmaz, telifli medya barındırılmaz.'}
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          ${state.crimsonAccount?.signed_in ? `<button class="btn btn-soft btn-sm" id="set-crimson-sync">Şimdi Eşitle</button>` : ''}
          <button class="btn btn-primary btn-sm" id="set-crimson-account">${state.crimsonAccount?.signed_in ? 'Hesap & Kasa Yönetimi' : 'Hesap Aç / Giriş Yap'}</button>
        </div>
      </div>

      <!-- Local Profile, Avatar & Optional One-Time Stremio Import Bridge Card -->
      <div class="cc-row" style="margin-bottom:14px;flex-wrap:wrap;gap:14px">
        <div style="display:flex;align-items:center;gap:14px;flex:1;min-width:260px">
          <div class="avatar-btn" style="width:54px;height:54px;font-size:20px;cursor:default;background:${escHtml(((state.profiles || []).find(p => p.id === state.activeProfileId)?.color) || 'var(--crimson)')}">
            ${state.avatar || (state.activeProfileId === 'default' && state.session?.avatar) ? `<img src="${escHtml(state.avatar || state.session?.avatar)}" />` : escHtml((((state.profiles || []).find(p => p.id === state.activeProfileId)?.name?.[0]) || state.session?.email?.[0] || 'C').toUpperCase())}
          </div>
          <div class="cc-row-info">
            <div class="cc-row-title" style="gap:8px;flex-wrap:wrap">
              <span>${escHtml(((state.profiles || []).find(p => p.id === state.activeProfileId)?.name) || 'Ana Profil')}</span>
              <span class="sbadge ${state.session ? 'rd' : 'meta'}">${state.session ? `Köprü: ${escHtml(state.session.email)}` : 'Bağımsız Yerel Mod'}</span>
            </div>
            <div class="cc-row-desc">${state.addons.length} yerel eklenti · Yerel SQLite (${health.dbKb || '0'} KB) · ${state.session ? 'Stremio içe aktarma köprüsü bağlı (bağlantıyı kessen bile yerel verilerin korunur).' : 'Hesap gerekmez. İstersen tek seferlik Stremio köprüsüyle eski eklenti ve geçmişini aktarabilirsin.'}</div>
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
          <input class="text-input" id="set-profile-name" style="width:165px;height:34px;font-size:12.5px" value="${escHtml(((state.profiles || []).find(p => p.id === state.activeProfileId)?.name) || 'Ana Profil')}" placeholder="Profil adı..." />
          <button class="btn btn-sm" id="set-save-profile-name">✓ Adı Kaydet</button>
          <button class="btn btn-soft btn-sm" id="set-upload-avatar">Fotoğraf</button>
          ${state.avatar ? `<button class="btn btn-sm" id="set-clear-avatar">Sıfırla</button>` : ''}
          ${state.session
            ? `<button class="btn btn-sm" id="set-logout" title="Bağlantıyı keser; yerel eklentilerin ve kitaplığın silinmez">Köprüyü Kes</button>`
            : `<button class="btn btn-soft btn-sm" id="set-login">Stremio'dan İçe Aktar</button>`}
        </div>
      </div>

      <!-- Player Engine Mode -->
      <div class="cc-row" style="margin-bottom:14px">
        <div class="cc-row-info">
          <div class="cc-row-title">Oynatıcı Modu — Ayrı MPV Penceresi <span class="sbadge meta">${health.libmpvReady ? 'libmpv Hazır' : 'DLL Eksik'}</span></div>
          <div class="cc-row-desc">Kapalıyken 4K HDR video doğrudan ZapCine penceresinin içine gömülü oynar. Açıkken bağımsız yerel MPV penceresi kullanır.</div>
        </div>
        <label class="toggle-switch">
          <input type="checkbox" id="set-external-mpv" ${state.config.externalMpv ? 'checked' : ''} />
          <span class="toggle-slider"></span>
        </label>
      </div>

      <!-- Pure-Rust P2P Engine (librqbit — Zero Node.js!) -->
      <div class="cc-row" style="margin-bottom:14px">
        <div class="cc-row-info">
          <div class="cc-row-title">Dahili Saf-Rust P2P Motoru (librqbit · 127.0.0.1:11470) <span class="sbadge ${health.localServerOnline ? 'rd' : 'meta'}">${health.localServerOnline ? 'Çevrimiçi' : 'Hazır (İsteğe Bağlı)'}</span></div>
          <div class="cc-row-desc">%100 saf Rust BitTorrent-to-HTTP Range akış motoru (Node.js gerektirmez). Doğrudan HTTP/Debrid kaynaklar anında oynar; P2P torrent (infoHash) açıldığında otomatik devreye girer.</div>
        </div>
        <button class="btn btn-sm" id="set-start-p2p">${health.localServerOnline ? '✓ Aktif' : '▶ P2P Motorunu Başlat'}</button>
      </div>

      <!-- Optional Live TV / M3U Player Module Toggle -->
      <div class="cc-row" style="margin-bottom:14px">
        <div class="cc-row-info">
          <div class="cc-row-title">Canlı TV / M3U Oynatıcı Modülü (Opsiyonel)</div>
          <div class="cc-row-desc">Sol menüde kendi yasal .m3u / .m3u8 yayın listelerini oynatabileceğin opsiyonel Canlı TV sekmesini açar (varsayılan kapalı, dahili kanal içermez).</div>
        </div>
        <label class="toggle-switch">
          <input type="checkbox" id="set-livetv-toggle" ${state.config.liveTv ? 'checked' : ''} />
          <span class="toggle-slider"></span>
        </label>
      </div>

      <!-- C4: System, Tray, Discord, TMDB TR & Cache -->
      <div class="cc-row" style="margin-bottom:14px">
        <div class="cc-row-info">
          <div class="cc-row-title">Kapatınca Sistem Tepsisine Küçült & Pencere Hafızası</div>
          <div class="cc-row-desc">× butonuna bastığında uygulamayı kapatmak yerine tek ZapCine tepsi simgesine küçültür. Pencere boyutu/konumu her zaman otomatik hatırlanır.</div>
        </div>
        <label class="toggle-switch">
          <input type="checkbox" id="set-close-tray" ${state.config.closeToTray ? 'checked' : ''} />
          <span class="toggle-slider"></span>
        </label>
      </div>

      <div class="cc-row" style="margin-bottom:14px;flex-wrap:wrap;gap:12px">
        <div class="cc-row-info" style="min-width:240px">
          <div class="cc-row-title">
            Discord Rich Presence (Canlı Durum)
            <span class="sbadge ${health.discordConnected ? 'rd' : 'meta'}">${health.discordConnected ? `✓ Bağlı${health.discordUsername ? ' · ' + escHtml(health.discordUsername) : ''}` : (state.config.discordRpc !== false ? 'Discord Bekleniyor' : 'Kapalı')}</span>
          </div>
          <div class="cc-row-desc">İzlediğin film/diziyi kapak görseliyle ve kalan süre çubuğuyla canlı gösterir. İstersen kendi Discord Application ID'ni de girebilirsin.</div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <input class="text-input" id="set-discord-cid" style="width:178px;height:34px;font-size:12px" placeholder="Opsiyonel Discord App ID..." />
          <button class="btn btn-sm" id="set-save-discord-cid">Kaydet</button>
          <label class="toggle-switch">
            <input type="checkbox" id="set-discord-rpc" ${state.config.discordRpc !== false ? 'checked' : ''} />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>

      <div class="cc-row" style="margin-bottom:14px">
        <div class="cc-row-info">
          <div class="cc-row-title">Türkçe Özetler & TMDB API Anahtarı</div>
          <div class="cc-row-desc">İstersen TMDB API anahtarını girerek resmi Türkçe özetleri kullanabilirsin (boşsa dahili otomatik Türkçe çeviri çalışır).</div>
        </div>
        <div style="display:flex;gap:8px;align-items:center">
          <input class="text-input" id="set-tmdb-key" style="width:190px;height:34px;font-size:12px" placeholder="Opsiyonel TMDB API Key..." />
          <button class="btn btn-sm" id="set-save-tmdb">Kaydet</button>
        </div>
      </div>

      <!-- Stream Quality, Real-Debrid+ & Language Filtering Preferences -->
      <div class="cc-row" style="margin-bottom:14px;flex-direction:column;align-items:stretch;gap:14px">
        <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:10px">
          <div class="cc-row-info">
            <div class="cc-row-title">Kaynak, 4K &amp; Dil Filtreleme Tercihleri</div>
            <div class="cc-row-desc">İspanyolca, Rusça veya sahte 4K kaynakları otomatik dışlar; Kaynak Çekmecesi, Hızlı İzle ve Sonraki Bölüm hep bu kurallara uyar.</div>
          </div>
          <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
            <select class="select-input" id="set-audio-lang" style="height:34px;font-size:12px" title="Tercih Edilen Ses Kanalı">
              <option value="eng" ${(state.config.preferredAudioLang || 'eng') === 'eng' ? 'selected' : ''}>Ses: İngilizce (ENG)</option>
              <option value="tur" ${state.config.preferredAudioLang === 'tur' ? 'selected' : ''}>Ses: Türkçe (TR)</option>
              <option value="jpn" ${state.config.preferredAudioLang === 'jpn' ? 'selected' : ''}>Ses: Japonca (JPN)</option>
              <option value="orig" ${state.config.preferredAudioLang === 'orig' ? 'selected' : ''}>Ses: Dosya Varsayılanı</option>
            </select>
            <select class="select-input" id="set-stream-quality" style="height:34px;font-size:12px" title="Varsayılan Kalite">
              <option value="all" ${(state.config.streamDefaultQuality || 'all') === 'all' ? 'selected' : ''}>Kalite: Tümü (4K Öncelikli)</option>
              <option value="4K" ${state.config.streamDefaultQuality === '4K' ? 'selected' : ''}>Varsayılan: Sadece 4K UHD</option>
              <option value="2K" ${state.config.streamDefaultQuality === '2K' ? 'selected' : ''}>Varsayılan: Sadece 2K QHD</option>
              <option value="1080p" ${state.config.streamDefaultQuality === '1080p' ? 'selected' : ''}>Varsayılan: 1080p Full HD</option>
            </select>
            <select class="select-input" id="set-stream-maxgb" style="height:34px;font-size:12px" title="Maksimum Dosya Boyutu">
              <option value="0" ${Number(state.config.streamMaxSizeGb || 0) === 0 ? 'selected' : ''}>Boyut: Limitsiz</option>
              <option value="15" ${Number(state.config.streamMaxSizeGb) === 15 ? 'selected' : ''}>Maks: 15 GB</option>
              <option value="30" ${Number(state.config.streamMaxSizeGb) === 30 ? 'selected' : ''}>Maks: 30 GB</option>
              <option value="50" ${Number(state.config.streamMaxSizeGb) === 50 ? 'selected' : ''}>Maks: 50 GB</option>
            </select>
          </div>
        </div>

        <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;padding-top:4px;border-top:1px solid rgba(255,255,255,0.06)">
          <label class="pill-btn" style="cursor:pointer;height:32px;font-size:12px">
            <input type="checkbox" id="set-stream-rd-only" ${state.config.streamOnlyRdCached ? 'checked' : ''} style="accent-color:var(--crimson)" />
            <span>Sadece Real-Debrid+ (RD+)</span>
          </label>
          <label class="pill-btn" style="cursor:pointer;height:32px;font-size:12px">
            <input type="checkbox" id="set-stream-hide-broken" ${state.config.streamHideBroken !== false ? 'checked' : ''} style="accent-color:var(--crimson)" />
            <span>Çalışmayan Kaynakları Gizle</span>
          </label>
          <label class="pill-btn" style="cursor:pointer;height:32px;font-size:12px">
            <input type="checkbox" id="set-stream-auto-probe" ${state.config.streamAutoProbe !== false ? 'checked' : ''} style="accent-color:var(--crimson)" />
            <span>Canlı Sağlık Testi (Rust)</span>
          </label>
          <label class="pill-btn" style="cursor:pointer;height:32px;font-size:12px">
            <input type="checkbox" id="set-stream-hide-cam" ${state.config.streamHideCam !== false ? 'checked' : ''} style="accent-color:var(--crimson)" />
            <span>CAM / Sinema Çekimlerini Gizle</span>
          </label>
          <label class="pill-btn" style="cursor:pointer;height:32px;font-size:12px">
            <input type="checkbox" id="set-stream-dedupe" ${state.config.streamDedupe !== false ? 'checked' : ''} style="accent-color:var(--crimson)" />
            <span>Aynı Dosyaları Tekilleştir</span>
          </label>
        </div>

        <div>
          <div style="font-size:11px;font-weight:700;letter-spacing:0.6px;color:var(--text-muted);margin-bottom:8px">İZİN VERİLEN KAYNAK DİLLERİ (SEÇİLİ OLMAYAN DUBLAJLAR GİZLENİR)</div>
          <div style="display:flex;gap:7px;flex-wrap:wrap">
            ${[
              ['EN', 'İngilizce / Orijinal'],
              ['TR', 'Türkçe'],
              ['MULTI', 'Multi / Dual'],
              ['ES', 'İspanyolca'],
              ['RU', 'Rusça'],
              ['FR', 'Fransızca'],
              ['DE', 'Almanca'],
              ['IT', 'İtalyanca'],
              ['PT', 'Portekizce'],
              ['PL', 'Lehçe'],
              ['IN', 'Hintçe'],
            ].map(([code, lbl]) => {
              const allowed = Array.isArray(state.config.streamAllowedLangs) ? state.config.streamAllowedLangs : ['EN', 'TR', 'MULTI'];
              const on = allowed.includes(code);
              return `<button type="button" class="lang-pref-chip ${on ? 'active' : ''}" data-lang-toggle="${code}">${escHtml(lbl)} <span>${code}</span></button>`;
            }).join('')}
          </div>
        </div>
      </div>

      <!-- Modular Subtitle Provider Plugins (Opt-In Built-Ins + Open HTTP+JSON Subtitle Addons) -->
      ${(() => {
        const subAddons = (state.addons || []).filter(a => {
          const res = a?.manifest?.resources || [];
          return Array.isArray(res) && res.some(r => r === 'subtitles' || r?.name === 'subtitles');
        });
        const hasSubSense = subAddons.some(a => String(a?.transportUrl || '').includes('subsense.nepiraw.com'));
        return `
          <div class="cc-row" style="margin-bottom:14px;flex-direction:column;align-items:stretch;gap:12px">
            <div class="cc-row-info">
              <div class="cc-row-title">Altyazı Sağlayıcı Eklentileri (Modüler) <span class="sbadge meta">${subAddons.length} Eklenti</span></div>
              <div class="cc-row-desc">Hangi altyazı kaynaklarının taranacağını eklenti mantığıyla tek tıkla açıp kapatabilir, topluluk <code>manifest.json</code> altyazı eklentilerini veya yerel altyazı köprülerini (<code>127.0.0.1</code>) ekleyebilirsin.</div>
            </div>

            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:8px">
              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,0.03);border:1px solid var(--border)">
                <div style="min-width:0">
                  <div style="font-size:12.5px;font-weight:700">OpenSubtitles v3 + Hash</div>
                  <div style="font-size:11px;color:var(--text-muted)">Çekirdek · 64-bit dosya eşleştirme</div>
                </div>
                <label class="toggle-switch">
                  <input type="checkbox" id="set-subprov-os" ${state.config.subProvOpensubtitles !== false ? 'checked' : ''} />
                  <span class="toggle-slider"></span>
                </label>
              </div>

              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,0.03);border:1px solid var(--border)">
                <div style="min-width:0">
                  <div style="font-size:12.5px;font-weight:700">SubtitleDB</div>
                  <div style="font-size:11px;color:var(--text-muted)">Çekirdek · Açık altyazı indeksi</div>
                </div>
                <label class="toggle-switch">
                  <input type="checkbox" id="set-subprov-sdb" ${state.config.subProvSubtitledb !== false ? 'checked' : ''} />
                  <span class="toggle-slider"></span>
                </label>
              </div>

              <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,0.03);border:1px solid var(--border)">
                <div style="min-width:0">
                  <div style="font-size:12.5px;font-weight:700">Gestdown / Addic7ed API</div>
                  <div style="font-size:11px;color:var(--text-muted)">Opsiyonel · Dizi sürüm eşleşmeli JSON</div>
                </div>
                <label class="toggle-switch">
                  <input type="checkbox" id="set-subprov-gd" ${state.config.subProvGestdown ? 'checked' : ''} />
                  <span class="toggle-slider"></span>
                </label>
              </div>
            </div>

            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <button class="btn btn-sm ${hasSubSense ? '' : 'btn-primary'}" id="set-subsense-toggle">
                ${hasSubSense ? '✓ SubSense Kurulu (Kaldır)' : '+ SubSense Çoklu Havuz Kur (TR + EN)'}
              </button>
              <button class="btn btn-soft btn-sm" id="set-sub-clean-dead">Ölü Altyazı Eklentilerini Tara &amp; Temizle</button>
            </div>

            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <input class="text-input" id="set-sub-addon-url" style="flex:1;min-width:220px;height:34px;font-size:12px" placeholder="Özel altyazı manifest.json URL'si (https://... veya http://127.0.0.1:.../manifest.json)..." />
              <button class="btn btn-sm" id="set-sub-addon-install">+ Eklenti Ekle</button>
            </div>

            ${subAddons.length ? `
              <div style="display:flex;flex-wrap:wrap;gap:6px">
                ${subAddons.map(a => {
                  const u = String(a.transportUrl || '');
                  const nm = a?.manifest?.name || 'Altyazı Eklentisi';
                  const isLocal = u.startsWith('http://127.0.0.1') || u.startsWith('http://localhost');
                  const bench = state.addonBenchmarks?.[u];
                  const bad = bench && !bench.ok;
                  return `
                    <div style="display:inline-flex;align-items:center;gap:6px;padding:4px 9px;border-radius:999px;font-size:11.5px;background:${bad ? 'rgba(220,38,38,0.14)' : isLocal ? 'rgba(16,185,129,0.14)' : 'rgba(255,255,255,0.06)'};border:1px solid ${bad ? 'rgba(220,38,38,0.45)' : isLocal ? 'rgba(16,185,129,0.38)' : 'var(--border)'}">
                      <span style="font-weight:600">${escHtml(nm)}</span>
                      ${isLocal ? `<span style="font-size:10px;color:#6ee7b7">YEREL</span>` : ''}
                      ${bad ? `<span style="font-size:10px;color:#fca5a5">ÖLÜ</span>` : ''}
                      <button type="button" data-sub-addon-rm="${escHtml(u)}" style="background:none;border:none;color:var(--text-muted);cursor:pointer;font-size:12px;padding:0 2px" title="Altyazı Eklentisini Kaldır">✕</button>
                    </div>
                  `;
                }).join('')}
              </div>
            ` : ''}
          </div>
        `;
      })()}

      <!-- Optional Subtitle Translation (Gemini/DeepL) & Extra Subtitle Providers (SubDL/OpenSubtitles.com) -->
      <div class="cc-row" style="margin-bottom:14px;flex-direction:column;align-items:stretch;gap:12px">
        <div class="cc-row-info">
          <div class="cc-row-title">Altyazı Çeviri &amp; Ek Altyazı Sağlayıcı Anahtarları <span class="sbadge rd">Varsayılan: %100 Ücretsiz · 0 Token</span></div>
          <div class="cc-row-desc">Varsayılan EN → TR çevirisi cümle birleştirmeli ücretsiz Google NMT kullanır ve sıfır token yakar. İstersen daha doğal sinema çevirisi için kendi Gemini/DeepL anahtarını veya ek Türkçe altyazı arşivi için ücretsiz SubDL / OpenSubtitles.com anahtarını aşağıdan ekleyebilirsin.</div>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(210px,1fr));gap:8px">
          <input class="text-input" id="set-gemini-key" type="password" style="height:34px;font-size:12px" placeholder="Opsiyonel Gemini API Key..." />
          <input class="text-input" id="set-deepl-key" type="password" style="height:34px;font-size:12px" placeholder="Opsiyonel DeepL API Key..." />
          <input class="text-input" id="set-subdl-key" type="password" style="height:34px;font-size:12px" placeholder="Opsiyonel SubDL API Key..." />
          <input class="text-input" id="set-oscom-key" type="password" style="height:34px;font-size:12px" placeholder="Opsiyonel OpenSubtitles.com Key..." />
        </div>
        <div style="display:flex;justify-content:flex-end">
          <button class="btn btn-sm" id="set-save-sub-keys">Anahtarları Kaydet</button>
        </div>
      </div>

      <!-- Trakt.tv Two-Way Automatic Scrobble & History Sync -->
      <div class="cc-row" style="margin-bottom:14px;flex-wrap:wrap;gap:12px">
        <div class="cc-row-info" style="min-width:240px">
          <div class="cc-row-title">
            Trakt.tv İki Yönlü Scrobble &amp; Geçmiş
            <span class="sbadge ${state.traktStatus?.connected ? 'rd' : 'meta'}">${state.traktStatus?.connected ? `Bağlı · ${escHtml(state.traktStatus.username)}` : 'Bağlı Değil'}</span>
          </div>
          <div class="cc-row-desc" id="set-trakt-desc">İzlediğin her bölüm ve film otomatik Trakt.tv profiline işlenir; mevcut Trakt geçmişini tek tıkla ZapCine'e çekebilirsin.</div>
        </div>
        ${state.traktStatus?.connected ? `
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn btn-primary btn-sm" id="set-trakt-pull">İzlenenleri Çek</button>
            <button class="btn btn-sm" id="set-trakt-logout">Bağlantıyı Kes</button>
          </div>
        ` : `
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
            <input class="text-input" id="set-trakt-cid" style="width:140px;height:34px;font-size:12px" placeholder="Trakt Client ID" value="${escHtml(state.traktStatus?.client_id || '')}" />
            <input class="text-input" id="set-trakt-csec" type="password" style="width:140px;height:34px;font-size:12px" placeholder="Client Secret" />
            <button class="btn btn-primary btn-sm" id="set-trakt-connect">Cihaz Kodu Al</button>
          </div>
        `}
      </div>

      <!-- Local Library & External Drive Scanner -->
      <div class="cc-row" style="margin-bottom:14px;flex-wrap:wrap;gap:12px">
        <div class="cc-row-info" style="min-width:240px">
          <div class="cc-row-title">
            Yerel Kütüphane &amp; Harici Disk Klasörleri
            <span class="sbadge meta">${(state.localFolders || []).length} klasör · ${(state.localItems || []).length} video</span>
          </div>
          <div class="cc-row-desc">Bilgisayarındaki veya harici diskindeki klasörleri ekle; Rust dosya adlarını otomatik tanıyıp Kitaplık → Yerel Disk sekmesinde çevrimdışı sunar.</div>
        </div>
        <div style="display:flex;gap:8px">
          <button class="btn btn-soft btn-sm" id="set-local-pick">+ Klasör Seç</button>
          <button class="btn btn-sm" id="set-local-scan" ${(state.localFolders || []).length ? '' : 'disabled'}>Şimdi Tara</button>
        </div>
      </div>

      <!-- Update D: Dual Monitor Target & Couch TV Mode -->
      <div class="cc-row" style="margin-bottom:14px;flex-wrap:wrap;gap:12px">
        <div class="cc-row-info" style="min-width:240px">
          <div class="cc-row-title">Çift Monitör Sinema Hedefi &amp; Koltuk TV Modu</div>
          <div class="cc-row-desc">Oynatıcıyı her zaman istediğin monitörde tam ekran başlat veya büyük afişli Koltuk TV görünümüne geç.</div>
        </div>
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
          <select class="select-input" id="set-target-monitor" style="height:34px;font-size:12px">
            <option value="-1" ${Number(state.config.targetMonitor ?? -1) === -1 ? 'selected' : ''}>Aktif Monitör (Otomatik)</option>
            ${(monitors || []).map(m => `<option value="${m.index}" ${Number(state.config.targetMonitor) === m.index ? 'selected' : ''}>${escHtml(m.label)}</option>`).join('')}
          </select>
          <label class="pill-btn" style="cursor:pointer;height:34px">
            <input type="checkbox" id="set-tv-mode" ${state.config.tvMode ? 'checked' : ''} style="accent-color:var(--crimson)" />
            <span>TV Modu</span>
          </label>
        </div>
      </div>

      <!-- Update 4: Optional Auto Next-Episode Pre-Downloader (DEFAULT OFF!) -->
      <div class="cc-row" style="margin-bottom:14px">
        <div class="cc-row-info">
          <div class="cc-row-title">Sonraki Bölümü Arka Planda Hazırla <span class="sbadge meta">Opsiyonel</span></div>
          <div class="cc-row-desc">Varsayılan olarak kapalıdır. Açarsan dizide %25'i geçtiğinde sonraki bölümü arka planda indirip 0 sn yüklemeyle açar.</div>
        </div>
        <label class="toggle-switch">
          <input type="checkbox" id="set-auto-preload" ${state.config.autoPreloadNext ? 'checked' : ''} />
          <span class="toggle-slider"></span>
        </label>
      </div>

      <!-- ZapCine Version & In-App GitHub Releases Update Checker -->
      <div class="cc-row" style="margin-bottom:14px;flex-wrap:wrap;gap:12px">
        <div class="cc-row-info" style="min-width:240px">
          <div class="cc-row-title">
            ZapCine Sürüm &amp; Güncelleme Denetleyicisi
            <span class="sbadge ${state.updateInfo?.update_available ? 'q4k' : 'rd'}" id="set-upd-badge">
              ${state.updateInfo?.update_available ? `Yeni: v${escHtml(state.updateInfo.latest_version)}` : `v${escHtml(state.updateInfo?.current_version || '4.0.1')} · Güncel`}
            </span>
          </div>
          <div class="cc-row-desc" id="set-upd-desc">
            ${state.updateInfo?.update_available
              ? `ZapCine v${escHtml(state.updateInfo.latest_version)} yayınlandı! Tek tıkla güncel Windows kurulumunu indirebilirsin.`
              : 'GitHub Releases (Zaptomark/zapcine) üzerinden yeni sürümleri tek tıkla denetle.'}
          </div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          ${state.updateInfo?.update_available
            ? `<button class="btn btn-primary btn-sm" id="set-dl-update">⬇ v${escHtml(state.updateInfo.latest_version)} İndir</button>`
            : ''}
          <button class="btn btn-soft btn-sm" id="set-check-update">Güncelleme Kontrol Et</button>
        </div>
      </div>

      <!-- Update 7: Network/Debrid Ping & Component Updater -->
      <div class="cc-row" style="margin-bottom:14px;flex-wrap:wrap;gap:12px">
        <div class="cc-row-info" style="min-width:240px">
          <div class="cc-row-title">Ağ, Katalog Motoru &amp; Bileşen Güncelleyici</div>
          <div class="cc-row-desc" id="set-comp-status">Anlık Katalog Motoru (IMDb/TVMaze) ve Real-Debrid pingini ölç, libmpv sürümünü denetle ve eksik GLSL shader paketlerini tek tıkla indir.</div>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn btn-soft btn-sm" id="set-probe-net">Ağ &amp; Sürüm Kontrol</button>
          <button class="btn btn-sm" id="set-dl-all-shaders">Shaderları Güncelle</button>
        </div>
      </div>

      <div class="cc-row" style="margin-bottom:24px">
        <div class="cc-row-info">
          <div class="cc-row-title">Yerel SQLite Önbellek &amp; Profiller</div>
          <div class="cc-row-desc">SQLite veritabanı: <b>${health.dbKb || '0'} KB</b> · Yerel <b>.mkv / .mp4</b> dosyalarını doğrudan pencereye sürükleyip 4K HDR oynatabilirsin.</div>
        </div>
        <div style="display:flex;gap:8px">
          <button class="btn btn-soft btn-sm" id="set-open-profiles">Profiller</button>
          <button class="btn btn-sm" id="set-clear-cache">Önbelleği Temizle</button>
        </div>
      </div>

      <!-- Upscaling & GLSL Shaders -->
      <div style="margin-bottom:14px">
        <h2 class="row-title" style="margin-bottom:6px"><span class="row-title-accent"></span>Upscaling & GLSL Shaders (libmpv)</h2>
        <div style="font-size:12.5px;color:var(--text-muted);margin-bottom:14px">
          İzlerken <b>I</b> tuşuyla Stats for Nerds açıp aktif shader'ı görebilir, <b>Ctrl+Shift+U</b> ile anlık geçiş yapabilirsin.
        </div>
        ${Object.entries(grouped).map(([cat, items]) => `
          <div style="font-size:11px;font-weight:800;letter-spacing:1px;color:var(--text-muted);margin:14px 0 8px">${escHtml(cat)}</div>
          <div class="shader-grid">
            ${items.map(sh => `
              <div class="shader-card ${activeShader === sh.id ? 'active' : ''}" data-shader-id="${escHtml(sh.id)}">
                <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:5px">
                  <div style="font-size:13.5px;font-weight:700">${escHtml(sh.name)}</div>
                  <span class="sbadge ${activeShader === sh.id ? 'q4k' : sh.ready ? 'rd' : 'meta'}">
                    ${activeShader === sh.id ? 'Aktif' : sh.ready ? 'Hazır' : 'İndir'}
                  </span>
                </div>
                <div style="font-size:12px;color:var(--text-muted);line-height:1.45">${escHtml(sh.description)}</div>
              </div>
            `).join('')}
          </div>
        `).join('')}
      </div>

      <!-- Shortcuts -->
      <div class="cc-row" style="margin-top:24px">
        <div class="cc-row-info">
          <div class="cc-row-title">Kısayollar</div>
          <div class="cc-row-desc">
            <b>Ctrl+K</b> Komut Paleti · <b>Alt+C</b> Kontrol Merkezi · <b>Alt+S</b> Altyazı Stüdyosu v4 · <b>G / H</b> Senkron ·
            <b>X (basılı tut)</b> 2x Hız · <b>Shift+Z</b> Sinema Zoom · <b>Shift+G</b> Gece/Diyalog+ · <b>Shift+B</b> An Kaydet · <b>F12</b> 4K Ekran Görüntüsü · <b>Alt+P</b> Mini PiP · <b>I</b> Stats · <b>Ctrl+Shift+U</b> Shaders
          </div>
        </div>
      </div>
    </div>
  `;

  el.querySelector('#set-open-cc')?.addEventListener('click', () => callbacks.openControlCenter?.('modules'));
  el.querySelector('#set-crimson-account')?.addEventListener('click', () => callbacks.openAccount?.());
  el.querySelector('#set-crimson-sync')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Eşitleniyor...';
    try {
      const res = await api.accountSync('auto');
      state.crimsonAccount = await api.accountStatus().catch(() => state.crimsonAccount);
      if (res.action === 'pulled') {
        await loadPersistentState();
        const lib = await api.getLibrary().catch(() => []);
        if (Array.isArray(lib)) state.library = lib;
      }
      toast(res.message || 'Şifreli kasa eşitlendi');
      renderSettings(callbacks);
    } catch (err) {
      toast('Eşitleme hatası: ' + err);
      btn.disabled = false;
      btn.textContent = 'Şimdi Eşitle';
    }
  });
  const saveProfName = async () => {
    const inp = el.querySelector('#set-profile-name');
    const nm = inp?.value.trim();
    if (!nm) return toast('Profil adı boş olamaz');
    const cur = (state.profiles || []).find(p => p.id === state.activeProfileId) || state.profiles?.[0];
    if (cur) {
      cur.name = nm;
      await saveJsonKey('cc_profiles', state.profiles);
      renderTopbarAvatar();
      toast(`✓ Profil adı kaydedildi: ${nm}`);
      renderSettings(callbacks);
    }
  };
  el.querySelector('#set-save-profile-name')?.addEventListener('click', saveProfName);
  el.querySelector('#set-profile-name')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveProfName(); });
  el.querySelector('#set-upload-avatar').onclick = () => document.getElementById('avatar-file-input')?.click();
  el.querySelector('#set-clear-avatar')?.addEventListener('click', async () => {
    state.avatar = null;
    const key = state.activeProfileId && state.activeProfileId !== 'default' ? `p:${state.activeProfileId}:cc_avatar` : 'cc_avatar';
    await api.dbDelete(key);
    renderTopbarAvatar();
    renderSettings(callbacks);
    toast('Profil fotoğrafı sıfırlandı');
  });
  el.querySelector('#set-login')?.addEventListener('click', () => callbacks.openLogin());
  el.querySelector('#set-logout')?.addEventListener('click', async () => {
    await api.logout();
    state.session = null;
    renderTopbarAvatar();
    renderSettings(callbacks);
    toast('Stremio köprü bağlantısı kesildi — yerel eklentilerin ve kitaplığın korundu');
  });
  el.querySelector('#set-external-mpv').onchange = async (e) => {
    state.config.externalMpv = e.target.checked;
    await persistConfig();
    toast(state.config.externalMpv ? 'Bağımsız MPV penceresi seçildi' : 'Gömülü ZapCine oynatıcısı seçildi');
  };
  el.querySelector('#set-livetv-toggle')?.addEventListener('change', async (e) => {
    state.config.liveTv = e.target.checked;
    await persistConfig();
    toast(state.config.liveTv ? 'Canlı TV sekmesi sol menüde açıldı' : 'Canlı TV sekmesi gizlendi');
  });
  el.querySelector('#set-close-tray').onchange = async (e) => {
    state.config.closeToTray = e.target.checked;
    await persistConfig();
    toast(state.config.closeToTray ? 'Pencere kapatılınca sistem tepsisine küçülecek' : 'Pencere normal kapanacak');
  };
  el.querySelector('#set-discord-rpc').onchange = async (e) => {
    state.config.discordRpc = e.target.checked;
    await persistConfig();
    api.discordSetEnabled(state.config.discordRpc);
    if (state.config.discordRpc) {
      api.discordSetBrowsing('ZapCine', 'Katalogda geziniyor');
    }
    toast(state.config.discordRpc ? 'Discord Rich Presence açıldı' : 'Discord Rich Presence kapatıldı');
    setTimeout(() => { if (state.route === 'settings') renderSettings(callbacks); }, 700);
  };
  api.dbGet('cc_discord_client_id').then(cid => {
    const inp = el.querySelector('#set-discord-cid');
    if (inp && cid) inp.value = cid;
  }).catch(() => {});
  el.querySelector('#set-save-discord-cid')?.addEventListener('click', async () => {
    const cid = el.querySelector('#set-discord-cid')?.value.trim() || '';
    try {
      await api.discordSetClientId(cid);
      if (state.config.discordRpc !== false) {
        api.discordSetBrowsing('ZapCine', 'Katalogda geziniyor');
      }
      toast(cid ? '✓ Özel Discord App ID uygulandı!' : 'Varsayılan Discord RPC kimliğine dönüldü');
      setTimeout(() => { if (state.route === 'settings') renderSettings(callbacks); }, 800);
    } catch (e) {
      toast('Discord ID hatası: ' + e);
    }
  });
  api.dbGet('cc_tmdb_key').then(k => {
    const inp = el.querySelector('#set-tmdb-key');
    if (inp && k) inp.value = k;
  }).catch(() => {});
  el.querySelector('#set-save-tmdb').onclick = async () => {
    const k = el.querySelector('#set-tmdb-key').value.trim();
    await api.dbSet('cc_tmdb_key', k);
    toast(k ? '✓ TMDB API anahtarı kaydedildi!' : 'TMDB anahtarı temizlendi (otomatik Türkçe çeviri aktif)');
  };
  el.querySelector('#set-target-monitor')?.addEventListener('change', async (e) => {
    state.config.targetMonitor = Number(e.target.value);
    await persistConfig();
    toast(state.config.targetMonitor >= 0 ? `📺 Oynatıcı ${state.config.targetMonitor + 1}. monitörde tam ekran açılacak` : 'Aktif monitör seçildi');
  });
  el.querySelector('#set-tv-mode')?.addEventListener('change', async (e) => {
    state.config.tvMode = e.target.checked;
    await persistConfig();
    toast(state.config.tvMode ? '📺 Koltuk / TV Modu Açıldı' : 'Masaüstü Moduna Dönüldü');
  });
  el.querySelector('#set-auto-preload')?.addEventListener('change', async (e) => {
    state.config.autoPreloadNext = e.target.checked;
    await persistConfig();
    toast(state.config.autoPreloadNext ? '⚡ Sonraki bölüm ön-indirici açıldı' : 'Sonraki bölüm ön-indirici kapatıldı');
  });
  el.querySelector('#set-audio-lang')?.addEventListener('change', async (e) => {
    state.config.preferredAudioLang = e.target.value;
    await persistConfig();
    toast(`Tercih edilen ses kanalı: ${e.target.options[e.target.selectedIndex].text}`);
  });
  el.querySelector('#set-stream-quality')?.addEventListener('change', async (e) => {
    state.config.streamDefaultQuality = e.target.value;
    await persistConfig();
    toast(`Varsayılan kalite: ${e.target.options[e.target.selectedIndex].text}`);
  });
  el.querySelector('#set-stream-maxgb')?.addEventListener('change', async (e) => {
    state.config.streamMaxSizeGb = Number(e.target.value);
    await persistConfig();
    toast(state.config.streamMaxSizeGb ? `Maksimum kaynak boyutu: ${state.config.streamMaxSizeGb} GB` : 'Boyut sınırı kaldırıldı');
  });
  el.querySelector('#set-stream-rd-only')?.addEventListener('change', async (e) => {
    state.config.streamOnlyRdCached = e.target.checked;
    await persistConfig();
    toast(e.target.checked ? 'Sadece anlık Real-Debrid+ kaynakları gösterilecek' : 'Tüm kaynak türleri gösterilecek');
  });
  el.querySelector('#set-stream-hide-broken')?.addEventListener('change', async (e) => {
    state.config.streamHideBroken = e.target.checked;
    await persistConfig();
    toast(e.target.checked ? 'Çalışmayan / önbelleksiz / 404 kaynaklar otomatik gizlenecek' : 'Bozuk kaynaklar etiketli şekilde gösterilecek');
  });
  el.querySelector('#set-stream-auto-probe')?.addEventListener('change', async (e) => {
    state.config.streamAutoProbe = e.target.checked;
    await persistConfig();
    toast(e.target.checked ? 'Kaynaklar açılırken canlı Rust HTTP sağlık testi yapılacak' : 'Canlı test yalnızca manuel butona basıldığında çalışacak');
  });
  el.querySelector('#set-stream-hide-cam')?.addEventListener('change', async (e) => {
    state.config.streamHideCam = e.target.checked;
    await persistConfig();
  });
  el.querySelector('#set-stream-dedupe')?.addEventListener('change', async (e) => {
    state.config.streamDedupe = e.target.checked;
    await persistConfig();
  });
  el.querySelectorAll('[data-lang-toggle]').forEach(btn => {
    btn.onclick = async () => {
      const code = btn.dataset.langToggle;
      const cur = new Set(Array.isArray(state.config.streamAllowedLangs) ? state.config.streamAllowedLangs : ['EN', 'TR', 'MULTI']);
      if (cur.has(code)) {
        if (cur.size === 1) { toast('En az bir dil seçili kalmalıdır'); return; }
        cur.delete(code);
      } else {
        cur.add(code);
      }
      state.config.streamAllowedLangs = [...cur];
      await persistConfig();
      renderSettings(callbacks);
    };
  });

  // Modular Subtitle Provider Toggles & Open Subtitle Addon Controls
  el.querySelector('#set-subprov-os')?.addEventListener('change', async (e) => {
    state.config.subProvOpensubtitles = e.target.checked;
    await persistConfig();
    await api.subsClearCache().catch(() => {});
    toast(e.target.checked ? 'OpenSubtitles v3 + Hash açıldı' : 'OpenSubtitles v3 kapatıldı');
  });
  el.querySelector('#set-subprov-sdb')?.addEventListener('change', async (e) => {
    state.config.subProvSubtitledb = e.target.checked;
    await persistConfig();
    await api.subsClearCache().catch(() => {});
    toast(e.target.checked ? 'SubtitleDB açıldı' : 'SubtitleDB kapatıldı');
  });
  el.querySelector('#set-subprov-gd')?.addEventListener('change', async (e) => {
    state.config.subProvGestdown = e.target.checked;
    await persistConfig();
    await api.subsClearCache().catch(() => {});
    toast(e.target.checked ? 'Gestdown / Addic7ed dizi eklentisi açıldı' : 'Gestdown kapatıldı');
  });
  el.querySelector('#set-subsense-toggle')?.addEventListener('click', async () => {
    const existing = (state.addons || []).find(a => String(a?.transportUrl || '').includes('subsense.nepiraw.com'));
    if (existing) {
      state.addons = state.addons.filter(a => a.transportUrl !== existing.transportUrl);
      await api.saveAddons(state.addons).catch(() => {});
      toast('SubSense altyazı eklentisi kaldırıldı');
      renderSettings(callbacks);
      return;
    }
    const uid = Math.random().toString(36).slice(2, 10);
    const url = `https://subsense.nepiraw.com/${uid}-%7B%22languages%22%3A%5B%22tr%22%2C%22en%22%5D%7D/manifest.json`;
    toast('SubSense çoklu altyazı havuzu kuruluyor...');
    try {
      state.addons = await api.installAddon(url);
      toast('SubSense (TR + EN) kuruldu!');
      renderSettings(callbacks);
    } catch (err) {
      toast('SubSense kurulamadı: ' + err, 4000);
    }
  });
  el.querySelector('#set-sub-addon-install')?.addEventListener('click', async () => {
    const url = el.querySelector('#set-sub-addon-url')?.value.trim();
    if (!url) return toast('Geçerli bir manifest.json adresi gir');
    toast('Altyazı eklentisi kuruluyor...');
    try {
      state.addons = await api.installAddon(url);
      toast('Altyazı eklentisi eklendi!');
      renderSettings(callbacks);
    } catch (err) {
      toast('Eklenti kurulamadı: ' + err, 4200);
    }
  });
  el.querySelectorAll('[data-sub-addon-rm]').forEach(btn => {
    btn.onclick = async () => {
      const target = btn.dataset.subAddonRm;
      state.addons = (state.addons || []).filter(a => a.transportUrl !== target);
      await api.saveAddons(state.addons).catch(() => {});
      toast('Altyazı eklentisi kaldırıldı');
      renderSettings(callbacks);
    };
  });
  el.querySelector('#set-sub-clean-dead')?.addEventListener('click', async () => {
    toast('Altyazı eklentilerinin sağlığı ölçülüyor...');
    try {
      const results = await api.benchmarkAddons();
      const map = {};
      for (const r of results || []) map[r.transport_url] = r;
      state.addonBenchmarks = map;
      const deadSubUrls = new Set(
        (state.addons || [])
          .filter(a => {
            const res = a?.manifest?.resources || [];
            const isSub = Array.isArray(res) && res.some(r => r === 'subtitles' || r?.name === 'subtitles');
            const isCore = String(a.transportUrl || '').includes('opensubtitles-v3.strem.io');
            const b = map[a.transportUrl];
            return isSub && !isCore && b && !b.ok;
          })
          .map(a => a.transportUrl)
      );
      if (!deadSubUrls.size) {
        toast('Tüm altyazı eklentilerin sağlıklı!');
      } else {
        state.addons = (state.addons || []).filter(a => !deadSubUrls.has(a.transportUrl));
        await api.saveAddons(state.addons).catch(() => {});
        toast(`${deadSubUrls.size} ölü altyazı eklentisi temizlendi!`);
      }
      renderSettings(callbacks);
    } catch (err) {
      toast('Sağlık testi başarısız: ' + err);
    }
  });

  Promise.all([
    api.dbGet('cc_gemini_key').catch(() => ''),
    api.dbGet('cc_deepl_key').catch(() => ''),
    api.dbGet('cc_subdl_key').catch(() => ''),
    api.dbGet('cc_oscom_key').catch(() => ''),
  ]).then(([gk, dk, sk, ok]) => {
    const gEl = el.querySelector('#set-gemini-key'); if (gEl && gk) gEl.value = gk;
    const dEl = el.querySelector('#set-deepl-key'); if (dEl && dk) dEl.value = dk;
    const sEl = el.querySelector('#set-subdl-key'); if (sEl && sk) sEl.value = sk;
    const oEl = el.querySelector('#set-oscom-key'); if (oEl && ok) oEl.value = ok;
  });
  el.querySelector('#set-save-sub-keys')?.addEventListener('click', async () => {
    const pairs = [
      ['cc_gemini_key', el.querySelector('#set-gemini-key')?.value.trim() || ''],
      ['cc_deepl_key', el.querySelector('#set-deepl-key')?.value.trim() || ''],
      ['cc_subdl_key', el.querySelector('#set-subdl-key')?.value.trim() || ''],
      ['cc_oscom_key', el.querySelector('#set-oscom-key')?.value.trim() || ''],
    ];
    for (const [k, v] of pairs) {
      if (v) await api.dbSet(k, v);
      else await api.dbDelete(k).catch(() => {});
    }
    toast('Altyazı çeviri ve sağlayıcı anahtarları güncellendi');
  });

  el.querySelector('#set-trakt-connect')?.addEventListener('click', async () => {
    const cid = el.querySelector('#set-trakt-cid')?.value.trim() || '';
    const csec = el.querySelector('#set-trakt-csec')?.value.trim() || '';
    const desc = el.querySelector('#set-trakt-desc');
    try {
      const code = await api.traktDeviceCode(cid, csec);
      if (desc) {
        desc.innerHTML = `<b>${escHtml(code.verification_url)}</b> adresini açıp şu kodu gir: <b style="color:#fda4af;font-size:14px;letter-spacing:1.5px">${escHtml(code.user_code)}</b> (onay bekleniyor...)`;
      }
      api.openExternalUrl(code.verification_url).catch(() => {});
      let attempts = 0;
      const poll = setInterval(async () => {
        attempts++;
        if (attempts > 40) { clearInterval(poll); return; }
        try {
          const r = await api.traktPollToken();
          if (r?.status === 'authorized') {
            clearInterval(poll);
            state.traktStatus = await api.traktStatus();
            toast(`Trakt bağlandı: ${state.traktStatus.username}`);
            renderSettings(callbacks);
          } else if (r?.status === 'expired') {
            clearInterval(poll);
          }
        } catch { clearInterval(poll); }
      }, Math.max(4000, (code.interval || 5) * 1000));
    } catch (e) {
      toast(String(e));
    }
  });
  el.querySelector('#set-trakt-pull')?.addEventListener('click', async () => {
    toast('Trakt izleme geçmişi çekiliyor...');
    try {
      const data = await api.traktPullWatched();
      if (!state.watchedLocal) state.watchedLocal = {};
      for (const mId of (data.movies || [])) {
        const prev = state.watchedLocal[mId] || { watched: [], unwatched: [], progress: {} };
        const w = new Set(prev.watched || []);
        w.add('__MOVIE__');
        state.watchedLocal[mId] = { ...prev, watched: [...w], updatedAt: Date.now() };
      }
      for (const [sId, s, ep] of (data.series_episodes || [])) {
        const prev = state.watchedLocal[sId] || { watched: [], unwatched: [], progress: {} };
        const w = new Set(prev.watched || []);
        w.add(`${sId}:${s}:${ep}`);
        state.watchedLocal[sId] = { ...prev, watched: [...w], updatedAt: Date.now() };
      }
      await saveJsonKey('cc_watched_local', state.watchedLocal);
      toast(`Trakt eşitlendi: ${(data.movies || []).length} film, ${(data.series_episodes || []).length} bölüm`);
    } catch (e) {
      toast('Trakt hatası: ' + e);
    }
  });
  el.querySelector('#set-trakt-logout')?.addEventListener('click', async () => {
    await api.traktDisconnect().catch(() => {});
    state.traktStatus = { connected: false, username: '', client_id: '' };
    toast('Trakt bağlantısı kesildi');
    renderSettings(callbacks);
  });
  el.querySelector('#set-local-pick')?.addEventListener('click', async () => {
    const picked = await api.localPickFolder().catch(() => null);
    if (!picked) return;
    try {
      state.localFolders = await api.localFoldersAdd(picked);
      toast('Klasör eklendi, taranıyor...');
      state.localItems = await api.localLibScan();
      toast(`${state.localItems.length} yerel video bulundu`);
      renderSettings(callbacks);
    } catch (e) { toast(String(e)); }
  });
  el.querySelector('#set-local-scan')?.addEventListener('click', async () => {
    toast('Yerel klasörler taranıyor...');
    state.localItems = await api.localLibScan().catch(() => []);
    toast(`${state.localItems.length} yerel video güncellendi`);
    renderSettings(callbacks);
  });
  el.querySelector('#set-dl-update')?.addEventListener('click', () => {
    const targetUrl = state.updateInfo?.setup_download_url || state.updateInfo?.release_url || 'https://github.com/Zaptomark/zapcine/releases/latest';
    api.openExternalUrl(targetUrl).catch(() => {});
    toast('Güncel ZapCine kurulumu tarayıcıda indirilmeye başlandı');
  });
  el.querySelector('#set-check-update')?.addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    btn.textContent = 'Kontrol ediliyor...';
    try {
      const info = await api.checkUpdate();
      state.updateInfo = info;
      if (info?.update_available) {
        toast(`Yeni sürüm bulundu: ZapCine v${info.latest_version}!`);
      } else {
        toast(`ZapCine v${info?.current_version || '4.0.1'} en güncel sürümde!`);
      }
      renderSettings(callbacks);
    } catch (err) {
      toast('Sürüm kontrol hatası: ' + err);
      btn.disabled = false;
      btn.textContent = 'Güncelleme Kontrol Et';
    }
  });
  el.querySelector('#set-probe-net')?.addEventListener('click', async () => {
    const outEl = el.querySelector('#set-comp-status');
    if (outEl) outEl.textContent = 'Katalog Motoru (IMDb/TVMaze), Real-Debrid ve libmpv sürümleri ölçülüyor...';
    const r = await api.componentsProbe().catch(() => null);
    if (outEl && r) {
      const catOk = r.catalogOk ?? r.cinemetaOk;
      const catMs = r.catalogMs ?? r.cinemetaMs;
      outEl.innerHTML = `Katalog Motoru: <b style="color:${catOk ? '#34d399' : '#fda4af'}">${catOk ? catMs + ' ms' : 'Hata'}</b> · Real-Debrid: <b style="color:${r.rdOk ? '#34d399' : '#fda4af'}">${r.rdOk ? r.rdMs + ' ms' : 'Hata'}</b> · FFmpeg Kare Önizleme: <b>${r.ffmpegFound ? 'Hazır ✓' : 'Yok'}</b>${r.latestMpvRelease ? ` · Güncel libmpv: <b>${escHtml(r.latestMpvRelease)}</b>` : ''}`;
    }
  });
  el.querySelector('#set-dl-all-shaders')?.addEventListener('click', async () => {
    toast('⬇ Eksik GLSL Upscaling shader paketleri indiriliyor...');
    const n = await api.shadersDownloadAll().catch(() => 0);
    toast(n > 0 ? `✓ ${n} GLSL shader paketi güncellendi!` : '✓ Tüm GLSL shader paketleri zaten güncel!');
    renderSettings(callbacks);
  });
  el.querySelector('#set-open-profiles').onclick = () => callbacks.openProfiles?.();
  el.querySelector('#set-clear-cache').onclick = async () => {
    const n = await api.cacheClear().catch(() => 0);
    state.metaEnrich = {};
    toast(`🧹 Önbellek temizlendi (${n} kayıt silindi)`);
    renderSettings(callbacks);
  };
  el.querySelector('#set-start-p2p').onclick = async () => {
    toast('Yerel P2P streaming sunucusu başlatılıyor...');
    try {
      await api.serverEnsureRunning();
      toast('Yerel P2P sunucusu aktif (127.0.0.1:11470)');
      renderSettings(callbacks);
    } catch (e) {
      toast(String(e));
    }
  };
  el.querySelectorAll('[data-shader-id]').forEach(card => {
    card.onclick = async () => {
      playUiSound('click');
      const id = card.dataset.shaderId;
      toast('Shader uygulanıyor...');
      try {
        await api.shadersApply(id);
        state.config.activeShader = id;
        await persistConfig();
        toast(`GLSL Shader aktif: ${id}`);
        renderSettings(callbacks);
      } catch (e) {
        toast('Shader hatası: ' + e);
      }
    };
  });
}
