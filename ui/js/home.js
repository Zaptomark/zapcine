import { api } from './api.js';
import {
  state, escHtml, toast, playUiSound, setAmbilightForGenres, saveJsonKey,
  trGenre, toggleWatchQueue, requestTurkishTranslations, enhanceHorizontalTrack,
} from './store.js';
import { mountNativeTrailer } from './trailer.js';

const posterResolvePending = new Set();

function paintPosterFallback(imgEl) {
  const wrap = imgEl?.parentElement;
  if (!wrap || wrap.querySelector('.poster-fallback')) return;
  const card = wrap.closest('.poster-card');
  const title = card?.dataset.name || imgEl.alt || 'İsimsiz';
  const year = card?.dataset.year || '';
  const typeLbl = card?.dataset.type === 'series' ? 'Dizi' : 'Film';
  imgEl.style.display = 'none';
  const fb = document.createElement('div');
  fb.className = 'poster-fallback';
  fb.innerHTML = `
    <div class="poster-fallback-icon">🎬</div>
    <div>
      <div class="poster-fallback-title">${escHtml(title)}</div>
      <div class="poster-fallback-meta">${escHtml([year, typeLbl].filter(Boolean).join(' · '))}</div>
    </div>
  `;
  wrap.appendChild(fb);
}

// 3-Tier Global Poster Recovery: Metahub -> IMDb GraphQL / TVMaze (SQLite cached) -> Crimson Designer Fallback!
window.__ccPosterError = function (imgEl) {
  if (!imgEl) return;
  const stage = Number(imgEl.dataset.fbStage || '0');
  const id = imgEl.dataset.imdbId || imgEl.closest('.poster-card')?.dataset.id || '';

  if (stage === 0 && id && state.resolvedPosters[id]) {
    imgEl.dataset.fbStage = '2';
    if (state.resolvedPosters[id] === '__NONE__') {
      paintPosterFallback(imgEl);
    } else {
      imgEl.src = state.resolvedPosters[id];
    }
    return;
  }

  if (stage === 0 && id.startsWith('tt') && imgEl.src.includes('metahub.space/poster/medium/')) {
    imgEl.dataset.fbStage = '1';
    imgEl.src = `https://images.metahub.space/poster/small/${id}/img`;
    return;
  }

  if (stage <= 1 && id.startsWith('tt')) {
    imgEl.dataset.fbStage = '2';
    // Immediately show stylish fallback while Rust resolves IMDb GraphQL/TVMaze in ~200ms
    paintPosterFallback(imgEl);
    if (!posterResolvePending.has(id)) {
      posterResolvePending.add(id);
      api.resolvePoster(id).then((url) => {
        posterResolvePending.delete(id);
        state.resolvedPosters[id] = url || '__NONE__';
        if (url) {
          document.querySelectorAll(`img[data-imdb-id="${CSS.escape(id)}"]`).forEach(el => {
            if (el.style.display === 'none' || el.dataset.fbStage === '2') {
              el.dataset.fbStage = '3';
              el.style.display = 'block';
              el.src = url;
              el.parentElement?.querySelector('.poster-fallback')?.remove();
            }
          });
        }
      }).catch(() => {
        posterResolvePending.delete(id);
        state.resolvedPosters[id] = '__NONE__';
      });
    }
    return;
  }

  paintPosterFallback(imgEl);
};

const HERO_VOL_OFF = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`;
const HERO_VOL_ON = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;

let bentoTab = 'featured'; // featured | movies | series
let bentoIndex = 0;
let bentoTrailerMuted = true;
let bentoTrailerTimer = null;
let bentoTrailerCtrl = null;
let hoverOpenTimer = null;
let hoverCloseTimer = null;
let hoverTrailerCtrl = null;
let hoverMuted = true;
let activeCwMenu = null;
let enrichInFlight = false;

export function getHeroItems() {
  const movies = state.catalogCache.popularMovies || [];
  const series = state.catalogCache.popularSeries || [];
  if (bentoTab === 'movies') return movies.slice(0, 12);
  if (bentoTab === 'series') return series.slice(0, 12);
  const out = [];
  for (let i = 0; i < 6; i++) {
    if (movies[i]) out.push(movies[i]);
    if (series[i]) out.push(series[i]);
  }
  return out;
}

export function posterCardHtml(item, opts = {}) {
  const id = item.id || item._id || '';
  const type = item.type || 'movie';
  const enr = state.metaEnrich?.[id] || {};
  const name = item.name || 'İsimsiz';
  const cachedResolved = state.resolvedPosters?.[id];
  const rawPoster = item.poster || (cachedResolved && cachedResolved !== '__NONE__' ? cachedResolved : null);
  const poster = rawPoster || (id.startsWith('tt') ? `https://images.metahub.space/poster/medium/${id}/img` : '');
  const rating = item.imdbRating || enr.imdbRating || '';
  const rawYear = item.releaseInfo || item.year || enr.releaseInfo || '';
  const year = String(rawYear).slice(0, 4);
  const desc = item.description || enr.description || '';
  const genres = (item.genres || enr.genres || []).slice(0, 3).map(g => trGenre(g)).join(' · ');
  const runtime = item.runtime || enr.runtime || '';
  const rank = opts.rank || null;
  const progress = opts.progress || 0;
  const epTag = opts.epTag || '';
  const isCw = Boolean(opts.isCw);
  const isLib = Boolean(opts.isLib);
  const colId = opts.colId || '';
  const selectMode = Boolean(opts.selectMode);
  const selected = Boolean(opts.selected);
  const showMenu = !selectMode && (isCw || isLib || Boolean(colId));
  const definitelyNoPoster = cachedResolved === '__NONE__' || !poster;

  return `
    <div class="poster-card ${selected ? 'lib-selected' : ''}" data-id="${escHtml(id)}" data-type="${escHtml(type)}"
         data-name="${escHtml(name)}" data-poster="${escHtml(poster)}"
         data-rating="${escHtml(rating)}" data-year="${escHtml(year)}"
         data-runtime="${escHtml(runtime)}" data-genres="${escHtml(genres)}"
         data-desc="${escHtml(desc)}" data-cw="${isCw ? '1' : '0'}"
         data-lib="${isLib ? '1' : '0'}" data-col-id="${escHtml(colId)}">
      <div class="poster-img-wrap">
        ${definitelyNoPoster ? `
          <div class="poster-fallback">
            <div class="poster-fallback-icon">🎬</div>
            <div>
              <div class="poster-fallback-title">${escHtml(name)}</div>
              <div class="poster-fallback-meta">${escHtml([year, type === 'series' ? 'Dizi' : 'Film'].filter(Boolean).join(' · '))}</div>
            </div>
          </div>
        ` : `
          <img src="${escHtml(poster)}" data-imdb-id="${escHtml(id)}" alt="${escHtml(name)}" loading="lazy"
               onerror="window.__ccPosterError && window.__ccPosterError(this)" />
        `}
        ${selectMode ? `<div class="lib-select-check">${selected ? '✓' : ''}</div>` : ''}
        ${showMenu ? `
          <button class="cw-menu-btn" data-cw-menu="${escHtml(id)}" data-cw-type="${escHtml(type)}"
                  data-cw-name="${escHtml(name)}" data-cw-mode="${colId ? 'col' : isLib ? 'lib' : 'cw'}"
                  data-cw-col="${escHtml(colId)}" title="Seçenekler">
            <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><line x1="4" y1="7" x2="20" y2="7"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="17" x2="20" y2="17"/></svg>
          </button>
        ` : ''}
        ${rank ? `<div class="card-top10-badge">TOP ${rank}</div>` : ''}
        ${rating ? `<div class="card-imdb-badge">★ ${escHtml(rating)}</div>` : ''}
        ${epTag ? `<div class="card-ep-tag">${escHtml(epTag)}</div>` : ''}
        ${progress > 0 ? `<div class="card-progress-bar"><div class="card-progress-fill" style="width:${Math.min(100, progress)}%"></div></div>` : ''}
      </div>
      <div class="poster-title">${escHtml(name)}</div>
      <div class="poster-sub">${escHtml([year, type === 'series' ? 'Dizi' : 'Film'].filter(Boolean).join(' · '))}</div>
    </div>
  `;
}

function buildRowHtml(rowId, title, cardsHtml) {
  if (!cardsHtml) return '';
  return `
    <section class="row-section">
      <div class="row-head">
        <h2 class="row-title"><span class="row-title-accent"></span>${escHtml(title)}</h2>
        <div class="row-nav-btns">
          <button class="icon-btn" style="width:30px;height:30px" data-scroll-row="${rowId}" data-dir="-1">‹</button>
          <button class="icon-btn" style="width:30px;height:30px" data-scroll-row="${rowId}" data-dir="1">›</button>
        </div>
      </div>
      <div class="row-track" id="row-${rowId}">${cardsHtml}</div>
    </section>
  `;
}

function buildBentoHtml() {
  const items = getHeroItems();
  if (!items.length) {
    return `<div class="skeleton" style="height:440px;margin-bottom:28px"></div>`;
  }
  const idx = ((bentoIndex % items.length) + items.length) % items.length;
  const main = items[idx];
  const side1 = items[(idx + 1) % items.length];
  const side2 = items[(idx + 2) % items.length];

  const mainBg = main.background || `https://images.metahub.space/background/medium/${main.id}/img`;
  const mainYear = (main.releaseInfo || '').toString().slice(0, 4);
  const genres = (main.genres || []).slice(0, 3).map(g => `<span class="meta-chip">${escHtml(state.config.turkishSynopsis !== false ? trGenre(g) : g)}</span>`).join('');
  const heroTrKey = `desc:${main.id}`;
  const heroDesc = (state.config.turkishSynopsis !== false && state.trTextCache[heroTrKey])
    ? state.trTextCache[heroTrKey]
    : (main.description || '');
  if (main.description && state.config.turkishSynopsis !== false && !state.trTextCache[heroTrKey]) {
    requestTurkishTranslations([{ key: heroTrKey, text: main.description }], () => {
      const descEl = document.querySelector('#bento-main-card .bento-desc');
      if (descEl && state.trTextCache[heroTrKey]) {
        descEl.textContent = state.trTextCache[heroTrKey];
      }
    });
  }
  setAmbilightForGenres(main.genres || []);

  const sideCard = (it, targetIdx) => {
    if (!it) return '<div></div>';
    const poster = it.poster || `https://images.metahub.space/poster/medium/${it.id}/img`;
    const yr = (it.releaseInfo || '').toString().slice(0, 4);
    return `
      <div class="bento-side" data-bento-pick="${targetIdx}" data-open-id="${escHtml(it.id)}" data-open-type="${escHtml(it.type || 'movie')}">
        <img src="${escHtml(poster)}" alt="${escHtml(it.name || '')}" />
        <div class="bento-side-grad">
          <div style="display:flex;justify-content:flex-end">
            ${it.imdbRating ? `<span class="imdb-pill">★ ${escHtml(it.imdbRating)}</span>` : ''}
          </div>
          <div>
            <div class="bento-side-title">${escHtml(it.name || '')}</div>
            <div class="bento-side-sub">${escHtml([yr, it.type === 'series' ? 'Dizi' : 'Film'].filter(Boolean).join(' · '))}</div>
          </div>
        </div>
      </div>
    `;
  };

  return `
    <div class="bento-header">
      <div class="bento-tabs">
        <button class="bento-tab ${bentoTab === 'featured' ? 'active' : ''}" data-bento-tab="featured">Öne Çıkanlar</button>
        <button class="bento-tab ${bentoTab === 'movies' ? 'active' : ''}" data-bento-tab="movies">Popüler Filmler</button>
        <button class="bento-tab ${bentoTab === 'series' ? 'active' : ''}" data-bento-tab="series">Popüler Diziler</button>
      </div>
      <div style="font-size:12px;color:var(--text-muted)">${idx + 1} / ${items.length}</div>
    </div>

    <div class="bento-grid">
      <div class="bento-main" id="bento-main-card" data-open-id="${escHtml(main.id)}" data-open-type="${escHtml(main.type || 'movie')}">
        <img class="bento-main-bg" src="${escHtml(mainBg)}" alt="${escHtml(main.name || '')}"
             onerror="this.src='${escHtml(main.poster || '')}'" />
        <div class="bento-main-trailer" id="bento-trailer-slot"></div>

        <button class="bento-arrow left" id="bento-prev" title="Önceki">‹</button>
        <button class="bento-arrow right" id="bento-next" title="Sonraki">›</button>

        <div class="bento-top-controls">
          <button class="icon-btn" id="bento-mute-btn" title="Fragman Sesi">${bentoTrailerMuted ? HERO_VOL_OFF : HERO_VOL_ON}</button>
        </div>

        <div class="bento-main-overlay">
          <div class="bento-badge-row">
            ${main.imdbRating ? `<span class="imdb-pill">★ IMDb ${escHtml(main.imdbRating)}</span>` : ''}
            ${mainYear ? `<span class="meta-chip">${escHtml(mainYear)}</span>` : ''}
            <span class="meta-chip">${main.type === 'series' ? 'Dizi' : 'Film'}</span>
            ${genres}
          </div>
          <div class="bento-title">${escHtml(main.name || '')}</div>
          <div class="bento-desc">${escHtml(heroDesc)}</div>
          <div class="bento-actions">
            <button class="d-btn-primary" style="height:40px;padding:0 20px;font-size:13.5px" data-hero-watch="${escHtml(main.id)}" data-hero-type="${escHtml(main.type || 'movie')}">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor"><polygon points="6 4 20 12 6 20 6 4"/></svg>
              <span>İzle</span>
            </button>
            <button class="d-btn-secondary" style="height:40px;padding:0 16px;font-size:13px" data-hero-detail="${escHtml(main.id)}" data-hero-type="${escHtml(main.type || 'movie')}">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>
              <span>Detaylar</span>
            </button>
            ${state.config.roulette ? `
              <button class="d-btn-secondary" style="height:40px;padding:0 15px;font-size:13px" id="bento-roulette-btn">
                <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>
                <span>Ne İzlesem?</span>
              </button>
            ` : ''}
          </div>
        </div>
      </div>

      ${sideCard(side1, (idx + 1) % items.length)}
      ${sideCard(side2, (idx + 2) % items.length)}
    </div>
  `;
}

function scheduleBentoTrailer() {
  clearTimeout(bentoTrailerTimer);
  if (bentoTrailerCtrl) {
    bentoTrailerCtrl.destroy();
    bentoTrailerCtrl = null;
  }
  const slot = document.getElementById('bento-trailer-slot');
  if (!slot) return;
  slot.innerHTML = '';
  slot.classList.remove('playing');

  const items = getHeroItems();
  const main = items[((bentoIndex % items.length) + items.length) % items.length];
  if (!main?.id) return;

  bentoTrailerTimer = setTimeout(async () => {
    if (state.route !== 'home') return;
    try {
      const imdbId = String(main.id || '').startsWith('tt') ? main.id : null;
      let ytId = main.trailers?.[0]?.source || main.trailerStreams?.[0]?.ytId || state.metaEnrich?.[main.id]?.trailerYtId || null;
      if (!imdbId && !ytId) {
        const metaRes = await api.fetchMeta(main.type || 'movie', main.id);
        const m = metaRes?.meta;
        ytId = m?.trailers?.[0]?.source || m?.trailerStreams?.[0]?.ytId || null;
      }
      if ((!imdbId && !ytId) || state.route !== 'home') return;
      const curSlot = document.getElementById('bento-trailer-slot');
      if (!curSlot) return;
      bentoTrailerCtrl = await mountNativeTrailer(curSlot, {
        imdbId,
        ytId,
        muted: bentoTrailerMuted,
        volume: 70,
        startAtSec: 6,
        showTurkishVtt: false,
      });
    } catch {}
  }, 450);
}

export async function removeFromLibraryAndHistory(ids, callbacks = null) {
  closeCwDropdown();
  hideHoverCard();
  const idList = Array.isArray(ids) ? ids : [ids];
  if (!idList.length) return;

  state.hiddenLibIds = [...new Set([...(state.hiddenLibIds || []), ...idList])];
  state.dismissedCw = [...new Set([...(state.dismissedCw || []), ...idList])];
  await Promise.all([
    saveJsonKey('cc_hidden_lib', state.hiddenLibIds),
    saveJsonKey('cc_dismissed_cw', state.dismissedCw),
  ]);

  if (state.lastPlayed && idList.includes(state.lastPlayed.id)) {
    state.lastPlayed = null;
    await saveJsonKey('cc_last_played', null);
  }

  for (const id of idList) {
    const libItem = (state.library || []).find(x => x._id === id);
    if (libItem) {
      const updated = {
        ...libItem,
        removed: true,
        temp: true,
        _mtime: new Date().toISOString(),
        state: {
          ...(libItem.state || {}),
          timeOffset: 0,
          timeWatched: 0,
          video_id: null,
          flaggedWatched: 0,
          lastWatched: null,
        },
      };
      const idx = state.library.findIndex(x => x._id === id);
      if (idx >= 0) state.library[idx] = updated;
      if (state.session) {
        api.updateLibrary(updated).catch(() => {});
      }
    }
  }

  toast(idList.length === 1 ? '🗑 Kitaplık ve geçmişten kaldırıldı' : `🗑 ${idList.length} içerik kitaplıktan kaldırıldı`);
  callbacks?.refreshActiveView?.();
}

export async function dismissContinueWatching(id, markWatched = false, callbacks = null) {
  closeCwDropdown();
  hideHoverCard();

  // Add to local dismissed set so it disappears instantly even before cloud sync finishes
  state.dismissedCw = [...new Set([...(state.dismissedCw || []), id])];
  await saveJsonKey('cc_dismissed_cw', state.dismissedCw);

  if (state.lastPlayed?.id === id) {
    state.lastPlayed = null;
    await saveJsonKey('cc_last_played', null);
  }

  // Update Stremio library state in memory & sync to Stremio Cloud!
  const libItem = (state.library || []).find(x => x._id === id);
  if (libItem) {
    const updated = {
      ...libItem,
      _mtime: new Date().toISOString(),
      state: {
        ...(libItem.state || {}),
        timeOffset: 0,
        video_id: null,
        flaggedWatched: markWatched ? 1 : (libItem.state?.flaggedWatched || 0),
        lastWatched: new Date().toISOString(),
      },
    };
    const idx = state.library.findIndex(x => x._id === id);
    if (idx >= 0) state.library[idx] = updated;
    if (state.session) {
      api.updateLibrary(updated).catch(() => {});
    }
  }

  if (markWatched && !state.watchStats.watchedIds.includes(id)) {
    state.watchStats.watchedIds.push(id);
    await saveJsonKey('cc_watch_stats', state.watchStats);
  }

  toast(markWatched ? '✓ İzlendi olarak işaretlendi ve Devam Et\'ten kaldırıldı' : '✕ Kaldığın Yerden Devam Et\'ten kaldırıldı');
  if (callbacks && state.route === 'home') renderHome(callbacks);
}

export function closeCwDropdown() {
  if (activeCwMenu) {
    activeCwMenu.remove();
    activeCwMenu = null;
  }
  document.querySelectorAll('.cw-menu-btn.open').forEach(b => b.classList.remove('open'));
}

function openCwDropdown(btn, callbacks) {
  closeCwDropdown();
  hideHoverCard();
  btn.classList.add('open');

  const id = btn.dataset.cwMenu;
  const type = btn.dataset.cwType;
  const name = btn.dataset.cwName;
  const mode = btn.dataset.cwMode || 'cw'; // cw | lib | col
  const colId = btn.dataset.cwCol || '';
  const card = btn.closest('.poster-card');
  const rect = btn.getBoundingClientRect();

  const removeLabel = mode === 'col'
    ? '✕ Koleksiyondan Çıkar'
    : mode === 'lib'
      ? '🗑 Kitaplık & Geçmişten Kaldır'
      : '✕ Devam Et\'ten Kaldır';

  const menu = document.createElement('div');
  menu.className = 'cw-dropdown';
  menu.style.left = `${Math.min(window.innerWidth - 234, Math.max(12, rect.left))}px`;
  menu.style.top = `${Math.min(window.innerHeight - 196, rect.bottom + 6)}px`;
  menu.innerHTML = `
    <button class="cw-drop-item" data-act="watch">▶ Hemen İzle</button>
    <button class="cw-drop-item" data-act="queue">🍿 İzleme Sırasına Ekle</button>
    <button class="cw-drop-item" data-act="watched">✓ İzlendi İşaretle</button>
    <button class="cw-drop-item" data-act="col">📁 Koleksiyona Ekle</button>
    <button class="cw-drop-item danger" data-act="remove">${removeLabel}</button>
  `;
  document.body.appendChild(menu);
  activeCwMenu = menu;

  menu.querySelector('[data-act="watch"]').onclick = (e) => {
    e.stopPropagation();
    closeCwDropdown();
    callbacks.openDetail(type, id, { openWatch: true });
  };
  menu.querySelector('[data-act="queue"]').onclick = async (e) => {
    e.stopPropagation();
    closeCwDropdown();
    await toggleWatchQueue({
      id,
      type,
      name,
      poster: card?.dataset.poster || `https://images.metahub.space/poster/medium/${id}/img`,
      imdbRating: card?.dataset.rating || '',
      year: card?.dataset.year || '',
    });
    if (state.route === 'home') renderHome(callbacks);
  };
  menu.querySelector('[data-act="watched"]').onclick = (e) => {
    e.stopPropagation();
    dismissContinueWatching(id, true, callbacks);
  };
  menu.querySelector('[data-act="col"]').onclick = (e) => {
    e.stopPropagation();
    closeCwDropdown();
    callbacks.openCollectionPicker({
      id,
      type,
      name,
      poster: card?.dataset.poster || `https://images.metahub.space/poster/medium/${id}/img`,
      imdbRating: card?.dataset.rating || '',
      year: card?.dataset.year || '',
    });
  };
  menu.querySelector('[data-act="remove"]').onclick = async (e) => {
    e.stopPropagation();
    if (mode === 'col' && colId) {
      closeCwDropdown();
      const col = state.collections.find(c => c.id === colId);
      if (col) {
        col.items = (col.items || []).filter(x => x.id !== id);
        await saveJsonKey('cc_collections', state.collections);
        toast(`"${col.name}" koleksiyonundan çıkarıldı`);
        callbacks?.refreshActiveView?.();
      }
    } else if (mode === 'lib') {
      removeFromLibraryAndHistory([id], callbacks);
    } else {
      dismissContinueWatching(id, false, callbacks);
    }
  };

  setTimeout(() => {
    const onDocClick = (ev) => {
      if (!menu.contains(ev.target) && ev.target !== btn) {
        closeCwDropdown();
        document.removeEventListener('click', onDocClick);
      }
    };
    document.addEventListener('click', onDocClick);
  }, 10);
}

function getContinueWatchingItems() {
  const dismissed = new Set(state.dismissedCw || []);
  const hidden = new Set(state.hiddenLibIds || []);
  const out = [];
  const seen = new Set();

  // Sort Stremio library by most recently watched so active shows (e.g. Tracker S2 E5) appear FIRST!
  const sortedLib = [...(state.library || [])].sort((a, b) => {
    const ta = Date.parse(a?.state?.lastWatched || a?._mtime || '') || 0;
    const tb = Date.parse(b?.state?.lastWatched || b?._mtime || '') || 0;
    return tb - ta;
  });

  for (const it of sortedLib) {
    if (it.removed || dismissed.has(it._id) || hidden.has(it._id)) continue;
    const st = it.state || {};
    const hasProgress = (st.timeOffset > 30) || Boolean(st.video_id) || (it.type === 'series' && Boolean(st.watched));
    if (hasProgress && !st.flaggedWatched) {
      const pct = st.duration > 0 ? Math.max(4, Math.min(99, Math.round((st.timeOffset / st.duration) * 100))) : 10;
      let epTag = '';
      if (st.video_id && st.video_id.includes(':')) {
        const parts = st.video_id.split(':');
        if (parts.length >= 3) epTag = `S${parts[1]} E${parts[2]}`;
      }
      if (!seen.has(it._id)) {
        seen.add(it._id);
        const enr = state.metaEnrich?.[it._id] || {};
        out.push({
          id: it._id,
          type: it.type || 'movie',
          name: it.name || it._id,
          poster: it.poster || `https://images.metahub.space/poster/medium/${it._id}/img`,
          year: it.year || enr.releaseInfo || '',
          imdbRating: enr.imdbRating || '',
          description: enr.description || '',
          genres: enr.genres || [],
          runtime: enr.runtime || '',
          progress: pct,
          epTag,
        });
      }
    }
  }
  if (state.lastPlayed && !seen.has(state.lastPlayed.id) && !dismissed.has(state.lastPlayed.id)) {
    const lp = state.lastPlayed;
    const enr = state.metaEnrich?.[lp.id] || {};
    const pct = lp.duration > 0 ? Math.round((lp.time / lp.duration) * 100) : 15;
    out.unshift({
      id: lp.id,
      type: lp.type,
      name: lp.name,
      poster: lp.poster,
      year: enr.releaseInfo || '',
      imdbRating: enr.imdbRating || '',
      description: enr.description || '',
      genres: enr.genres || [],
      runtime: enr.runtime || '',
      progress: pct,
      epTag: lp.season && lp.episode ? `S${lp.season} E${lp.episode}` : '',
    });
  }
  return out.slice(0, 16);
}

export async function enrichItemsBatch(items, onDone) {
  if (enrichInFlight) return;
  const missing = items
    .filter(it => {
      const id = it.id || it._id;
      return id && String(id).startsWith('tt') && !state.metaEnrich?.[id];
    })
    .slice(0, 24)
    .map(it => ({ id: it.id || it._id, type: it.type || 'movie' }));
  if (!missing.length) return;

  enrichInFlight = true;
  try {
    const map = await api.enrichItems(missing);
    if (map && typeof map === 'object' && Object.keys(map).length) {
      Object.assign(state.metaEnrich, map);
      onDone?.();
    }
  } catch {}
  enrichInFlight = false;
}

function getForYouItems() {
  const genres = Object.entries(state.watchStats.genreCounts || {})
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([g]) => g.toLowerCase());
  const pool = [...(state.catalogCache.topMovies || []), ...(state.catalogCache.topSeries || [])];
  if (!genres.length) return pool.slice(0, 14);
  const scored = pool
    .map(it => {
      const gs = (it.genres || []).map(x => x.toLowerCase());
      const hits = gs.filter(g => genres.includes(g)).length;
      return { it, hits: hits * 10 + (parseFloat(it.imdbRating) || 0) };
    })
    .sort((a, b) => b.hits - a.hits);
  return scored.slice(0, 16).map(x => x.it);
}

function formatAiringCountdown(airstamp) {
  const diffMs = new Date(airstamp).getTime() - Date.now();
  if (isNaN(diffMs)) return 'Yakında';
  const hrs = Math.round(diffMs / 3600000);
  if (hrs <= 0) return 'Bugün Yayında';
  if (hrs < 24) return `${hrs} saat sonra`;
  const days = Math.ceil(hrs / 24);
  return `${days} gün sonra`;
}

export function renderResumeDock(callbacks) {
  const dock = document.getElementById('resume-dock');
  if (!dock) return;
  if (!state.config.resumeDock || state.route !== 'home') {
    dock.classList.add('hidden');
    return;
  }
  const cw = getContinueWatchingItems();
  const item = cw[0];
  if (!item) {
    dock.classList.add('hidden');
    return;
  }
  dock.innerHTML = `
    <img src="${escHtml(item.poster)}" alt="" />
    <div style="min-width:0;max-width:240px">
      <div style="font-size:12.5px;font-weight:700;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(item.name)}</div>
      <div style="font-size:11px;color:var(--text-muted)">${item.epTag ? escHtml(item.epTag) + ' · ' : ''}%${item.progress || 10} izlendi</div>
    </div>
    <button class="btn btn-primary btn-sm" id="dock-resume-btn">▶ Devam Et</button>
    <button class="icon-btn" style="width:28px;height:28px;border:none" id="dock-close-btn">✕</button>
  `;
  dock.classList.remove('hidden');
  dock.querySelector('#dock-resume-btn').onclick = () => callbacks.openDetail(item.type, item.id, { openWatch: true });
  dock.querySelector('#dock-close-btn').onclick = () => dock.classList.add('hidden');
}

export function attachPosterCardEvents(container, callbacks) {
  let overCwBtn = false;

  container.querySelectorAll('.cw-menu-btn').forEach(btn => {
    btn.onmouseenter = (e) => {
      e.stopPropagation();
      overCwBtn = true;
      clearTimeout(hoverOpenTimer);
      hideHoverCard();
    };
    btn.onmouseleave = () => {
      overCwBtn = false;
    };
    btn.onclick = (e) => {
      e.stopPropagation();
      clearTimeout(hoverOpenTimer);
      hideHoverCard();
      playUiSound('click');
      openCwDropdown(btn, callbacks);
    };
  });

  container.querySelectorAll('.poster-card').forEach(card => {
    card.onclick = () => {
      closeCwDropdown();
      hideHoverCard();
      playUiSound('open');
      callbacks.openDetail(card.dataset.type, card.dataset.id);
    };

    let prefetchTimer = null;
    card.onmouseenter = () => {
      clearTimeout(hoverCloseTimer);
      prefetchTimer = setTimeout(() => {
        api.prefetch(card.dataset.type, card.dataset.id, false);
      }, 220);
      if (state.config.hoverCards) {
        clearTimeout(hoverOpenTimer);
        hoverOpenTimer = setTimeout(() => {
          const modalOpen = !document.getElementById('modal-root')?.classList.contains('hidden');
          const drawerOpen = !document.getElementById('watch-drawer')?.classList.contains('hidden');
          if (!activeCwMenu && !overCwBtn && !modalOpen && !drawerOpen) showHoverCard(card, callbacks);
        }, 950);
      }
    };
    card.onmouseleave = () => {
      clearTimeout(prefetchTimer);
      clearTimeout(hoverOpenTimer);
      hoverCloseTimer = setTimeout(hideHoverCard, 220);
    };
  });

  // Immediately dismiss hover preview card on scroll so it never lingers or blocks content
  const contentArea = document.getElementById('content-area');
  if (contentArea && !contentArea.dataset.ccScrollHideBound) {
    contentArea.dataset.ccScrollHideBound = '1';
    contentArea.addEventListener('scroll', () => {
      clearTimeout(hoverOpenTimer);
      hideHoverCard();
    }, { passive: true });
  }
}

async function showHoverCard(card, callbacks) {
  const hc = document.getElementById('hover-card');
  if (!hc) return;

  const rect = card.getBoundingClientRect();
  const id = card.dataset.id;
  const type = card.dataset.type;
  const name = card.dataset.name;
  const isCw = card.dataset.cw === '1';
  const isLib = card.dataset.lib === '1';

  const enr = state.metaEnrich?.[id] || {};
  let rating = card.dataset.rating || enr.imdbRating || '';
  let year = card.dataset.year || (enr.releaseInfo || '').slice(0, 4);
  let runtime = card.dataset.runtime || enr.runtime || '';
  let genres = card.dataset.genres || (enr.genres || []).slice(0, 3).join(' · ');
  let desc = card.dataset.desc || enr.description || '';
  let ytId = enr.trailerYtId || null;
  const bg = enr.background || `https://images.metahub.space/background/medium/${id}/img`;

  let left = rect.left + rect.width / 2 - 172;
  left = Math.max(82, Math.min(window.innerWidth - 360, left));
  let top = rect.top - 32;
  top = Math.max(70, Math.min(window.innerHeight - 365, top));

  hoverMuted = true;
  hc.style.left = `${left}px`;
  hc.style.top = `${top}px`;

  const paintHc = () => {
    const metaLine = [year, runtime, type === 'series' ? 'Dizi' : 'Film'].filter(Boolean).join(' · ');
    const trKey = `desc:${id}`;
    const shownDesc = (state.config.turkishSynopsis !== false && state.trTextCache[trKey]) ? state.trTextCache[trKey] : desc;
    if (desc && state.config.turkishSynopsis !== false && !state.trTextCache[trKey]) {
      requestTurkishTranslations([{ key: trKey, text: desc }], () => {
        if (hc.dataset.activeId === id && !hc.classList.contains('hidden')) {
          const dEl = hc.querySelector('#hc-desc-text');
          if (dEl && state.trTextCache[trKey]) dEl.textContent = state.trTextCache[trKey];
        }
      });
    }
    const inQueue = (state.watchQueue || []).some(x => x.id === id);
    hc.innerHTML = `
      <div class="hover-card-media">
        <img class="hover-card-img" src="${escHtml(bg)}" onerror="this.src='${escHtml(card.dataset.poster)}'" alt="" />
        <div class="hover-card-trailer" id="hc-trailer-slot"></div>
        <div class="hover-card-media-grad"></div>
        ${rating ? `<div class="card-imdb-badge" style="top:10px;right:10px">★ ${escHtml(rating)}</div>` : ''}
        <button class="hover-card-mute hidden" id="hc-mute" title="Fragman Sesi">🔇</button>
      </div>
      <div class="hover-card-body">
        <div style="font-size:15px;font-weight:800;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-bottom:3px">${escHtml(name)}</div>
        <div style="font-size:11.5px;color:var(--text-muted);margin-bottom:5px">${escHtml(metaLine)}${genres ? ` · ${escHtml(genres)}` : ''}</div>
        ${shownDesc ? `<div id="hc-desc-text" style="font-size:12px;color:#cfd4e0;line-height:1.45;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;margin-bottom:12px">${escHtml(shownDesc)}</div>` : `<div style="height:8px"></div>`}
        <div style="display:flex;gap:7px">
          <button class="btn btn-primary btn-sm" style="flex:1" id="hc-watch">▶ İzle</button>
          <button class="btn btn-sm" id="hc-open">ℹ Detay</button>
          <button class="btn btn-sm" id="hc-queue" title="${inQueue ? 'Sıradan Çıkar' : 'İzleme Sırasına Ekle'}">${inQueue ? '✓🍿' : '🍿'}</button>
          <button class="btn btn-sm" id="hc-col" title="Koleksiyona Ekle">+</button>
          ${isLib
            ? `<button class="btn btn-sm" id="hc-lib-remove" title="Kitaplık & Geçmişten Kaldır" style="color:#fda4af">🗑</button>`
            : isCw
              ? `<button class="btn btn-sm" id="hc-dismiss" title="Devam Et'ten Kaldır" style="color:#fda4af">✕</button>`
              : ''}
        </div>
      </div>
    `;

    hc.querySelector('#hc-watch').onclick = () => {
      hideHoverCard();
      callbacks.openDetail(type, id, { openWatch: true });
    };
    hc.querySelector('#hc-open').onclick = () => {
      hideHoverCard();
      callbacks.openDetail(type, id);
    };
    hc.querySelector('#hc-queue').onclick = async () => {
      await toggleWatchQueue({ id, type, name, poster: card.dataset.poster, imdbRating: rating, year });
      paintHc();
      if (state.route === 'home') renderHome(callbacks);
    };
    hc.querySelector('#hc-col').onclick = () => {
      hideHoverCard();
      callbacks.openCollectionPicker({ id, type, name, poster: card.dataset.poster, imdbRating: rating, year });
    };
    hc.querySelector('#hc-dismiss')?.addEventListener('click', () => {
      dismissContinueWatching(id, false, callbacks);
    });
    hc.querySelector('#hc-lib-remove')?.addEventListener('click', () => {
      removeFromLibraryAndHistory([id], callbacks);
    });
    const muteBtn = hc.querySelector('#hc-mute');
    if (muteBtn) {
      muteBtn.onclick = (e) => {
        e.stopPropagation();
        hoverMuted = !hoverMuted;
        muteBtn.textContent = hoverMuted ? '🔇' : '🔊';
        hoverTrailerCtrl?.setMuted(hoverMuted);
      };
    }
  };

  hc.dataset.activeId = id;
  paintHc();
  hc.classList.remove('hidden');

  hc.onmouseenter = () => clearTimeout(hoverCloseTimer);
  hc.onmouseleave = () => { hoverCloseTimer = setTimeout(hideHoverCard, 180); };

  // Fetch cached meta (0-2ms!) to get full rating/synopsis + trailer ytId for the live clip!
  try {
    if (!ytId || !rating || !desc) {
      const res = await api.fetchMeta(type, id);
      const m = res?.meta;
      if (m && hc.dataset.activeId === id && !hc.classList.contains('hidden')) {
        rating = m.imdbRating || rating;
        year = (m.releaseInfo || '').slice(0, 4) || year;
        runtime = m.runtime || runtime;
        genres = (m.genres || []).slice(0, 3).join(' · ') || genres;
        desc = m.description || desc;
        ytId = m.trailers?.[0]?.source || m.trailerStreams?.[0]?.ytId || ytId;
        state.metaEnrich[id] = {
          id,
          imdbRating: rating,
          releaseInfo: m.releaseInfo || year,
          runtime,
          description: desc,
          genres: m.genres || [],
          background: m.background || bg,
          trailerYtId: ytId,
        };
        paintHc();
      }
    }

    // Mount PURE NATIVE HTML5 <video> trailer clip starting at 12s (ZERO YouTube pause/UI!)
    const imdbId = String(id || '').startsWith('tt') ? id : null;
    if ((imdbId || ytId) && hc.dataset.activeId === id && !hc.classList.contains('hidden')) {
      const slot = document.getElementById('hc-trailer-slot');
      const muteBtn = document.getElementById('hc-mute');
      if (slot) {
        if (hoverTrailerCtrl) {
          hoverTrailerCtrl.destroy();
          hoverTrailerCtrl = null;
        }
        hoverTrailerCtrl = await mountNativeTrailer(slot, {
          imdbId,
          ytId,
          muted: true,
          volume: 70,
          startAtSec: 12,
          showTurkishVtt: false,
          onReady: () => muteBtn?.classList.remove('hidden'),
        });
      }
    }
  } catch {}
}

export function hideHoverCard() {
  clearTimeout(hoverOpenTimer);
  clearTimeout(hoverCloseTimer);
  if (hoverTrailerCtrl) {
    hoverTrailerCtrl.destroy();
    hoverTrailerCtrl = null;
  }
  const hc = document.getElementById('hover-card');
  if (hc) {
    hc.dataset.activeId = '';
    hc.innerHTML = '';
    hc.classList.add('hidden');
  }
}

export function stopBentoTrailer() {
  clearTimeout(bentoTrailerTimer);
  if (bentoTrailerCtrl) {
    bentoTrailerCtrl.destroy();
    bentoTrailerCtrl = null;
  }
  const slot = document.getElementById('bento-trailer-slot');
  if (slot) {
    slot.innerHTML = '';
    slot.classList.remove('playing');
  }
}

export async function loadHomeCatalogs(onUpdated) {
  const [popM, popS, topM, topS] = await Promise.all([
    api.fetchCatalog('movie', 'top').catch(() => ({ metas: [] })),
    api.fetchCatalog('series', 'top').catch(() => ({ metas: [] })),
    api.fetchCatalog('movie', 'imdbRating').catch(() => ({ metas: [] })),
    api.fetchCatalog('series', 'imdbRating').catch(() => ({ metas: [] })),
  ]);
  state.catalogCache.popularMovies = popM?.metas || [];
  state.catalogCache.popularSeries = popS?.metas || [];
  state.catalogCache.topMovies = topM?.metas || [];
  state.catalogCache.topSeries = topS?.metas || [];
  onUpdated?.();

  if (state.config.airingStrip) {
    const seriesIds = (state.library || [])
      .filter(x => !x.removed && x.type === 'series' && String(x._id || '').startsWith('tt'))
      .slice(0, 16)
      .map(x => x._id);
    if (seriesIds.length) {
      api.airingFetch(seriesIds).then(arr => {
        if (Array.isArray(arr) && arr.length) {
          state.catalogCache.airing = arr;
          // Quiet crimson dot on Takvim sidebar nav if newly aired episodes exist (zero popup!)
          const newCnt = arr.filter(a => a.kind === 'released').length;
          const calBtn = document.querySelector('.nav-item[data-route="calendar"]');
          if (calBtn) calBtn.classList.toggle('has-new-ep', newCnt > 0);
          if (state.route === 'home') onUpdated?.();
        }
      }).catch(() => {});
    }
  }
}

export function renderHome(callbacks) {
  const el = document.getElementById('view-home');
  if (!el) return;

  const cw = getContinueWatchingItems();
  const popMovies = state.catalogCache.popularMovies || [];
  const popSeries = state.catalogCache.popularSeries || [];
  const topMovies = state.catalogCache.topMovies || [];
  const topSeries = state.catalogCache.topSeries || [];
  const airing = state.catalogCache.airing || [];

  // Enrich Continue Watching items with IMDb ratings, years & trailer IDs in parallel via Rust!
  if (cw.length) {
    enrichItemsBatch(cw, () => {
      if (state.route === 'home') renderHome(callbacks);
    });
  }

  let html = buildBentoHtml();

  if (!state.addons?.length && !localStorage.getItem('cc_welcome_dismissed')) {
    html += `
      <div class="cc-row" style="margin-bottom:22px;border-color:var(--crimson-border);background:linear-gradient(90deg, rgba(220,26,40,0.10), rgba(17,17,24,0.92))">
        <div class="cc-row-info">
          <div class="cc-row-title">ZapCine'e Hoş Geldin — %100 Yerel & Bağımsız</div>
          <div class="cc-row-desc">Hesap gerekmeden Canlı TV izleyebilir, yerel 4K MKV dosyalarını pencereye sürükleyebilir veya Eklentiler sekmesinden uyumlu manifest.json kaynakları ekleyebilirsin.</div>
        </div>
        <div style="display:flex;gap:8px;flex-shrink:0">
          ${!state.crimsonAccount?.signed_in ? `<button class="btn btn-soft btn-sm" id="home-open-account">Şifreli Hesap Aç</button>` : ''}
          <button class="btn btn-primary btn-sm" id="home-go-addons">Eklentiler</button>
          <button class="icon-btn" style="width:32px;height:32px" id="home-welcome-dismiss" title="Gizle">✕</button>
        </div>
      </div>
    `;
  }

  // Customizable Home Row Order & Visibility (Update E)
  const hiddenRows = new Set(state.config.hiddenHomeRows || []);
  const defaultOrder = ['cw', 'queue', 'airing', 'collections', 'pop-movies', 'pop-series', 'for-you', 'top-movies', 'top-series'];
  const rowOrder = Array.isArray(state.config.homeRowOrder) && state.config.homeRowOrder.length
    ? [...new Set([...state.config.homeRowOrder, ...defaultOrder])]
    : defaultOrder;

  const builders = {
    cw: () => cw.length
      ? buildRowHtml('cw', 'Kaldığın Yerden Devam Et', cw.map(it => posterCardHtml(it, { progress: it.progress, epTag: it.epTag, isCw: true })).join(''))
      : '',
    queue: () => (state.watchQueue || []).length
      ? buildRowHtml('queue', `🍿 İzleme Sırası (${state.watchQueue.length})`, state.watchQueue.map(it => posterCardHtml(it)).join(''))
      : '',
    airing: () => {
      if (!state.config.airingStrip || !airing.length) return '';
      const hasNew = airing.some(a => a.kind === 'released');
      const title = hasNew ? 'Dizi Radarı · Yeni & Yaklaşan Bölümler' : 'Yaklaşan Yeni Bölümler & Sezonlar';
      return buildRowHtml('airing', title, airing.map(a => {
        const isNew = a.kind === 'released';
        const isAnnounced = a.kind === 'announced_season';
        const badgeText = isNew
          ? (a.daysAgo === 0 ? 'YENİ · Bugün Düştü' : a.daysAgo === 1 ? 'YENİ · Dün Düştü' : `YENİ · ${a.daysAgo} gün önce`)
          : isAnnounced
            ? (a.premiereDate ? formatAiringCountdown(a.premiereDate) : 'Sezon Duyuruldu')
            : formatAiringCountdown(a.airstamp);
        const epSub = isAnnounced
          ? `Sezon ${a.season}${a.episodeOrder ? ` · ${a.episodeOrder} Bölüm` : ' · Yeni Sezon'}`
          : `S${a.season} E${a.episode} · ${a.epName || ''}`;
        return `
          <div class="airing-card ${isNew ? 'newly-aired' : ''}" data-open-id="${escHtml(a.id)}" data-open-type="series">
            <img src="${escHtml(a.poster)}" alt="" />
            <div class="airing-info">
              <div class="airing-show">${escHtml(a.showName)}</div>
              <div class="airing-ep">${escHtml(epSub)}</div>
              <span class="airing-countdown ${isNew ? 'new' : ''}">${escHtml(badgeText)}</span>
            </div>
          </div>
        `;
      }).join(''));
    },
    collections: () => (state.config.collectionsRow && state.collections.length)
      ? state.collections
          .filter(c => c.items?.length)
          .map(col => buildRowHtml(`col-${col.id}`, `📁 ${col.name}`, col.items.map(it => posterCardHtml(it, { colId: col.id })).join('')))
          .join('')
      : '',
    'pop-movies': () => popMovies.length
      ? buildRowHtml('pop-movies', 'Top 10 Popüler Filmler', popMovies.slice(0, 20).map((m, i) => posterCardHtml(m, { rank: i < 10 ? i + 1 : null })).join(''))
      : '',
    'pop-series': () => popSeries.length
      ? buildRowHtml('pop-series', 'Top 10 Popüler Diziler', popSeries.slice(0, 20).map((s, i) => posterCardHtml(s, { rank: i < 10 ? i + 1 : null })).join(''))
      : '',
    'for-you': () => (state.config.forYouRow && (topMovies.length || topSeries.length))
      ? buildRowHtml('for-you', 'Zevkine Göre Seçtiklerimiz', getForYouItems().map(it => posterCardHtml(it)).join(''))
      : '',
    'top-movies': () => topMovies.length
      ? buildRowHtml('top-movies', 'En Yüksek IMDb Filmler', topMovies.slice(0, 20).map(m => posterCardHtml(m)).join(''))
      : '',
    'top-series': () => topSeries.length
      ? buildRowHtml('top-series', 'En Yüksek IMDb Diziler', topSeries.slice(0, 20).map(s => posterCardHtml(s)).join(''))
      : '',
  };

  for (const key of rowOrder) {
    if (hiddenRows.has(key)) continue;
    if (builders[key]) html += builders[key]();
  }

  el.innerHTML = html;

  el.querySelectorAll('[data-bento-tab]').forEach(btn => {
    btn.onclick = () => {
      playUiSound('click');
      bentoTab = btn.dataset.bentoTab;
      bentoIndex = 0;
      renderHome(callbacks);
    };
  });

  const prevBtn = el.querySelector('#bento-prev');
  const nextBtn = el.querySelector('#bento-next');
  if (prevBtn) prevBtn.onclick = (e) => { e.stopPropagation(); playUiSound('click'); bentoIndex--; renderHome(callbacks); };
  if (nextBtn) nextBtn.onclick = (e) => { e.stopPropagation(); playUiSound('click'); bentoIndex++; renderHome(callbacks); };

  const muteBtn = el.querySelector('#bento-mute-btn');
  if (muteBtn) {
    muteBtn.onclick = (e) => {
      e.stopPropagation();
      bentoTrailerMuted = !bentoTrailerMuted;
      muteBtn.innerHTML = bentoTrailerMuted ? HERO_VOL_OFF : HERO_VOL_ON;
      bentoTrailerCtrl?.setMuted(bentoTrailerMuted);
    };
  }

  const mainCard = el.querySelector('#bento-main-card');
  if (mainCard) {
    mainCard.onclick = () => {
      playUiSound('open');
      callbacks.openDetail(mainCard.dataset.openType, mainCard.dataset.openId);
    };
  }
  el.querySelectorAll('[data-hero-watch]').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      callbacks.openDetail(btn.dataset.heroType, btn.dataset.heroWatch, { openWatch: true });
    };
  });
  el.querySelectorAll('[data-hero-detail]').forEach(btn => {
    btn.onclick = (e) => {
      e.stopPropagation();
      callbacks.openDetail(btn.dataset.heroType, btn.dataset.heroDetail);
    };
  });
  const rBtn = el.querySelector('#bento-roulette-btn');
  if (rBtn) rBtn.onclick = (e) => { e.stopPropagation(); callbacks.openRoulette(); };

  el.querySelectorAll('.bento-side').forEach(side => {
    side.onclick = () => {
      playUiSound('open');
      callbacks.openDetail(side.dataset.openType, side.dataset.openId);
    };
  });

  el.querySelectorAll('.airing-card').forEach(ac => {
    ac.onclick = () => callbacks.openDetail(ac.dataset.openType, ac.dataset.openId);
  });

  el.querySelectorAll('[data-scroll-row]').forEach(btn => {
    btn.onclick = () => {
      const track = document.getElementById(`row-${btn.dataset.scrollRow}`);
      if (track) track.scrollBy({ left: Number(btn.dataset.dir) * 580, behavior: 'smooth' });
    };
  });

  const openAcc = el.querySelector('#home-open-account');
  if (openAcc) openAcc.onclick = () => callbacks.openAccount?.();
  const goAddons = el.querySelector('#home-go-addons');
  if (goAddons) goAddons.onclick = () => callbacks.navigate?.('addons');
  const dismissWelcome = el.querySelector('#home-welcome-dismiss');
  if (dismissWelcome) {
    dismissWelcome.onclick = () => {
      localStorage.setItem('cc_welcome_dismissed', '1');
      renderHome(callbacks);
    };
  }

  attachPosterCardEvents(el, callbacks);
  el.querySelectorAll('.row-track').forEach(track => enhanceHorizontalTrack(track, { wheelHorizontal: false }));
  renderResumeDock(callbacks);
  scheduleBentoTrailer();
}
