import { api, listen } from './api.js';
import {
  state, loadPersistentState, renderTopbarAvatar, toast, playUiSound,
} from './store.js';
import {
  loadHomeCatalogs, renderHome, stopBentoTrailer, hideHoverCard, renderResumeDock, closeCwDropdown,
} from './home.js';
import {
  renderDiscover, renderLibrary, renderCalendar, renderLiveTv, renderAddons, renderSearch, renderSettings,
} from './views.js';
import { initGamepadSupport } from './gamepad.js';
import {
  renderDetail, clearDetailBackground, closeWatchDrawer, refreshActiveDetailProgress,
} from './detail.js';
import {
  startPlayback, startLivePlayback, stopPlayerAndExit, isPlayerActive, handlePlayerKeyDown, handlePlayerKeyUp,
  handleWatchPartyEvent, handleRemotePlayerCommand,
} from './player.js';
import { loadLocalSubtitleText } from './substudio.js';
import {
  openCrimsonAccountModal, openLoginModal, openControlCenter, openCommandPalette, openRouletteModal,
  openDiaryModal, openHeatmapModal, openFranchiseModal, openCastModal,
  openCollectionPicker, openProfileSwitcherModal, openRemoteModal,
  openWatchPartyModal, openQueueModal, openOstModal, closeModal,
} from './modals.js';

const callbacks = {
  navigate: (route) => navigate(route),
  openDetail: (type, id, opts = {}) => openDetail(type, id, opts),
  openAccount: () => openCrimsonAccountModal(callbacks),
  openLogin: () => openLoginModal(async () => {
    await loadHomeCatalogs(() => {
      if (state.route === 'home') renderHome(callbacks);
    });
    refreshActiveView();
  }),
  openRoulette: () => openRouletteModal(callbacks),
  openControlCenter: (tab = 'modules') => openControlCenter(callbacks, tab),
  openDiaryModal: (meta) => openDiaryModal(meta),
  openHeatmapModal: (meta, onPick) => openHeatmapModal(meta, onPick),
  openFranchiseModal: (meta) => openFranchiseModal(meta, callbacks),
  openCastModal: (person, nmId = null) => openCastModal(person, callbacks, nmId),
  openCollectionPicker: (item) => openCollectionPicker(item),
  openProfiles: () => openProfileSwitcherModal(callbacks),
  openOstModal: (meta) => openOstModal(meta),
  openWatchParty: () => openWatchPartyModal(callbacks),
  openSearch: (q) => { setActiveView('search'); renderSearch(q, callbacks); },
  startPlayback: (opts) => startPlayback({ ...opts, callbacks }),
  startLivePlayback: (opts) => startLivePlayback({ ...opts, callbacks }),
  refreshActiveView: () => refreshActiveView(),
};

function syncDiscordForRoute(route) {
  if (state.config.discordRpc === false || isPlayerActive()) return;
  if (route === 'detail') return; // detail.js pushes rich poster + IMDb rating & button once meta resolves

  const wp = state.watchParty?.active ? ` · Watch Party (${state.watchParty.roomCode})` : '';
  const map = {
    home: ['ZapCine', `Ana Sayfa · Ne izlesem diye bakınıyor${wp}`],
    discover: ['Keşfet · ZapCine', `Film & dizi keşfediyor${wp}`],
    library: ['Kitaplık · ZapCine', `İzleme listesine göz atıyor${wp}`],
    calendar: ['Yayın Takvimi · ZapCine', `Yeni bölüm tarihlerini kontrol ediyor${wp}`],
    livetv: ['Canlı TV · ZapCine', `Canlı yayın listesine göz atıyor${wp}`],
    search: ['Arama · ZapCine', `Katalogda arama yapıyor${wp}`],
    addons: ['ZapCine', 'Eklentileri yönetiyor'],
    settings: ['ZapCine', 'Ayarları özelleştiriyor'],
  };
  const [details, stText] = map[route] || ['ZapCine', 'Katalogda geziniyor'];
  api.discordSetBrowsing(details, stText, null, null, 'ZapCine · Rust Native 4K');
}

function setActiveView(route) {
  hideHoverCard();
  closeCwDropdown();
  if (route !== 'home') stopBentoTrailer();
  if (route !== 'detail') clearDetailBackground();

  state.route = route;
  document.body.classList.toggle('route-detail', route === 'detail');

  document.querySelectorAll('.view').forEach(v => v.classList.remove('active'));
  document.getElementById(`view-${route}`)?.classList.add('active');

  document.querySelectorAll('.nav-item[data-route]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.route === route);
  });

  const backBtn = document.getElementById('btn-back');
  if (backBtn) backBtn.classList.toggle('hidden', route !== 'detail' && route !== 'search');

  const content = document.getElementById('content-area');
  if (content) content.scrollTop = 0;

  renderResumeDock(callbacks);
  syncDiscordForRoute(route);
}

function navigate(route) {
  playUiSound('click');
  setActiveView(route);
  if (route === 'home') renderHome(callbacks);
  else if (route === 'discover') renderDiscover(callbacks, true);
  else if (route === 'library') renderLibrary(callbacks);
  else if (route === 'calendar') renderCalendar(callbacks);
  else if (route === 'livetv') renderLiveTv(callbacks);
  else if (route === 'addons') renderAddons(callbacks);
  else if (route === 'settings') renderSettings(callbacks);
}

async function openDetail(type, id, opts = {}) {
  if (isPlayerActive()) {
    await stopPlayerAndExit(true);
  }
  if (state.route !== 'detail') {
    state.history.push(state.route);
  }
  setActiveView('detail');
  renderDetail(type, id, callbacks, opts);
}

function refreshActiveView() {
  if (state.route === 'home') renderHome(callbacks);
  else if (state.route === 'discover') renderDiscover(callbacks, false);
  else if (state.route === 'library') renderLibrary(callbacks);
  else if (state.route === 'calendar') renderCalendar(callbacks);
  else if (state.route === 'livetv') renderLiveTv(callbacks);
  else if (state.route === 'addons') renderAddons(callbacks);
  else if (state.route === 'settings') renderSettings(callbacks);
}

function bindGlobalEvents() {
  // Sidebar nav
  document.getElementById('brand-btn').onclick = () => navigate('home');
  document.querySelectorAll('.nav-item[data-route]').forEach(btn => {
    btn.onclick = () => navigate(btn.dataset.route);
  });

  // Back button
  document.getElementById('btn-back').onclick = () => {
    const prev = state.history.pop() || 'home';
    navigate(prev);
  };

  // Global search
  const searchInp = document.getElementById('global-search');
  let searchDebounce = null;
  searchInp.onkeydown = (e) => {
    if (e.key === 'Enter') {
      const q = searchInp.value.trim();
      if (q.length >= 2) {
        setActiveView('search');
        renderSearch(q, callbacks);
      }
    }
  };
  searchInp.oninput = () => {
    clearTimeout(searchDebounce);
    const q = searchInp.value.trim();
    if (q.length >= 3) {
      searchDebounce = setTimeout(() => {
        setActiveView('search');
        renderSearch(q, callbacks);
      }, 450);
    }
  };

  // Topbar actions (Clean monochrome Tools Hub dropdown + Crimson Control Center + Fullscreen + Profile)
  document.getElementById('btn-cmd-hint').onclick = () => openCommandPalette(callbacks);

  const toolsBtn = document.getElementById('btn-tools-hub');
  const toolsDrop = document.getElementById('tools-dropdown');
  const syncToolsMeta = () => {
    const qCnt = (state.watchQueue || []).length;
    const wpOn = Boolean(state.watchParty?.active);
    const tvOn = Boolean(state.config.tvMode);
    const qEl = document.getElementById('tool-queue-cnt');
    const wpEl = document.getElementById('tool-wp-badge');
    const tvEl = document.getElementById('tool-tv-state');
    const dot = document.getElementById('tools-active-dot');
    if (qEl) qEl.textContent = qCnt > 0 ? String(qCnt) : '';
    if (wpEl) {
      wpEl.textContent = wpOn ? 'Aktif' : '';
      wpEl.classList.toggle('on', wpOn);
    }
    if (tvEl) {
      tvEl.textContent = tvOn ? 'Açık' : 'Kapalı';
      tvEl.classList.toggle('on', tvOn);
    }
    dot?.classList.toggle('hidden', !wpOn && !tvOn && qCnt === 0);
  };
  const closeToolsDrop = () => {
    toolsDrop?.classList.add('hidden');
    toolsBtn?.classList.remove('open');
  };
  toolsBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    const opening = toolsDrop?.classList.contains('hidden');
    if (opening) {
      syncToolsMeta();
      toolsDrop?.classList.remove('hidden');
      toolsBtn.classList.add('open');
    } else {
      closeToolsDrop();
    }
  });
  document.addEventListener('click', (e) => {
    if (toolsDrop && !toolsDrop.classList.contains('hidden') && !document.getElementById('tools-menu-wrap')?.contains(e.target)) {
      closeToolsDrop();
    }
  });

  document.getElementById('tool-queue')?.addEventListener('click', () => { closeToolsDrop(); openQueueModal(callbacks); });
  document.getElementById('tool-watchparty')?.addEventListener('click', () => { closeToolsDrop(); openWatchPartyModal(callbacks); });
  document.getElementById('tool-remote')?.addEventListener('click', () => { closeToolsDrop(); openRemoteModal(); });
  document.getElementById('tool-roulette')?.addEventListener('click', () => { closeToolsDrop(); openRouletteModal(callbacks); });
  document.getElementById('tool-tv-mode')?.addEventListener('click', async () => {
    closeToolsDrop();
    state.config.tvMode = !state.config.tvMode;
    document.body.classList.toggle('cc-tv-mode', state.config.tvMode);
    await api.dbSet('cc_config', JSON.stringify(state.config)).catch(() => {});
    syncToolsMeta();
    toast(state.config.tvMode ? 'Koltuk / TV Modu Açıldı' : 'Masaüstü Moduna Dönüldü');
  });
  document.getElementById('btn-control-center').onclick = () => openControlCenter(callbacks, 'modules');
  document.getElementById('btn-fullscreen').onclick = (e) => {
    e.currentTarget.blur();
    api.toggleFullscreen();
  };
  document.getElementById('btn-profile').onclick = () => {
    openProfileSwitcherModal(callbacks);
  };

  // Hidden File Inputs: Avatar Upload (compressed cleanly to 256px JPEG in SQLite!)
  document.getElementById('avatar-file-input').onchange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const img = new Image();
      img.onload = async () => {
        const c = document.createElement('canvas');
        const size = 256;
        c.width = size;
        c.height = size;
        const ctx = c.getContext('2d');
        const min = Math.min(img.width, img.height);
        const sx = (img.width - min) / 2;
        const sy = (img.height - min) / 2;
        ctx.drawImage(img, sx, sy, min, min, 0, 0, size, size);
        const dataUrl = c.toDataURL('image/jpeg', 0.88);
        state.avatar = dataUrl;
        const avatarKey = state.activeProfileId && state.activeProfileId !== 'default'
          ? `p:${state.activeProfileId}:cc_avatar`
          : 'cc_avatar';
        await api.dbSet(avatarKey, dataUrl);
        renderTopbarAvatar();
        if (state.route === 'settings') renderSettings(callbacks);
        toast('📷 Profil fotoğrafın güncellendi!');
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
    e.target.value = '';
  };

  // JSON Backup Restore
  document.getElementById('backup-file-input').onchange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        const count = await api.dbImportBackup(parsed);
        await loadPersistentState();
  syncDiscordForRoute('home');
        refreshActiveView();
        closeModal();
        toast(`✓ Yedek geri yüklendi (${count} kayıt)`);
      } catch (err) {
        toast('Geçersiz yedek dosyası: ' + err);
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  // Local .srt/.vtt Subtitle File
  document.getElementById('local-sub-input').onchange = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => loadLocalSubtitleText(String(reader.result || ''), file.name);
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  // Global Keyboard Shortcuts (capture phase so focused range sliders/buttons never eat arrow keys during playback!)
  window.addEventListener('keydown', (e) => {
    if (e.key === 'F11') {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (!e.repeat) api.toggleFullscreen();
      return;
    }

    // Player shortcuts have top priority while watching
    if (isPlayerActive()) {
      if (handlePlayerKeyDown(e)) return;
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openCommandPalette(callbacks);
      return;
    }
    if (e.altKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      openControlCenter(callbacks, 'modules');
      return;
    }
    if (e.key === 'Escape') {
      const modalOpen = !document.getElementById('modal-root')?.classList.contains('hidden');
      if (modalOpen) { closeModal(); return; }
      const drawerOpen = !document.getElementById('watch-drawer')?.classList.contains('hidden');
      if (drawerOpen) { closeWatchDrawer(); return; }
      if (api.isFullscreenSync()) {
        e.preventDefault();
        api.toggleFullscreen(false);
        return;
      }
    }
  }, true);

  window.addEventListener('keyup', (e) => {
    if (isPlayerActive()) handlePlayerKeyUp(e);
  });

  // Feature #7: Instant Paste-to-Play (Ctrl+V magnet:? or direct video URL anywhere outside inputs!)
  window.addEventListener('paste', (e) => {
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    const raw = (e.clipboardData?.getData('text') || '').trim();
    if (!raw) return;

    if (/^magnet:\?/i.test(raw)) {
      const mHash = raw.match(/xt=urn:btih:([a-fA-F0-9]{32,40}|[A-Za-z2-7]{32})/i);
      if (!mHash) return;
      e.preventDefault();
      const infoHash = mHash[1].toLowerCase();
      const mDn = raw.match(/[?&]dn=([^&]+)/i);
      let title = 'Magnet Akışı';
      if (mDn) {
        try { title = decodeURIComponent(mDn[1].replace(/\+/g, ' ')).slice(0, 64); } catch {}
      }
      callbacks.startPlayback({
        meta: { id: `magnet:${infoHash}`, type: 'movie', name: title, poster: '' },
        episode: null,
        stream: { info_hash: infoHash, file_idx: 0, filename: title, quality: 'P2P Magnet', is_rd_cached: false },
        streamId: `magnet:${infoHash}`,
      });
      return;
    }

    if (/^https?:\/\/\S+/i.test(raw) && (/\.(mkv|mp4|m3u8|webm|mov|ts|avi)(\?|$)/i.test(raw) || /real-debrid\.com\/d\/|alldebrid|torbox|debrid/i.test(raw))) {
      e.preventDefault();
      const cleanName = decodeURIComponent(raw.split('/').pop()?.split('?')[0] || 'Direkt Video').slice(0, 64);
      callbacks.startPlayback({
        meta: { id: `url:${Date.now()}`, type: 'movie', name: cleanName, poster: '' },
        episode: null,
        stream: { url: raw, filename: cleanName, quality: 'Direkt Akış', is_rd_cached: true },
        streamId: `url:${cleanName}`,
      });
    }
  });
}

async function boot() {
  bindGlobalEvents();
  initGamepadSupport();
  await loadPersistentState();
  syncDiscordForRoute('home');

  // C2: Live Rust multi-part download progress listener
  listen('download-progress', (dl) => {
    if (!dl?.id) return;
    const idx = (state.offlineDownloads || []).findIndex(x => x.id === dl.id);
    if (idx >= 0) state.offlineDownloads[idx] = dl;
    else state.offlineDownloads.unshift(dl);
    if (dl.status === 'completed') {
      toast(`✓ Çevrimdışı indirme tamamlandı: ${dl.title}`);
    }
    if (state.route === 'library') renderLibrary(callbacks);
  });

  // v3.0: Mobile QR Wi-Fi Remote & Watch Party real-time listeners
  listen('remote-command', (cmd) => handleRemotePlayerCommand(cmd, callbacks));
  listen('watchparty-event', (ev) => handleWatchPartyEvent(ev, callbacks));

  // v3.0: Silent background 4K Quality Drop check (8s after startup if user has tracked items)
  setTimeout(async () => {
    const tracked = (state.watchAlerts || []).filter(a => !a.has4k);
    if (!tracked.length) return;
    try {
      const res = await api.alertsCheck4k(tracked.map(a => [a.id, a.type || 'movie']));
      let foundNames = [];
      for (const r of (res || [])) {
        const item = state.watchAlerts.find(x => x.id === r.id);
        if (item) {
          item.has4k = !!r.has_4k;
          item.bestLabel = r.best_label || '';
          item.checkedAt = Date.now();
          if (r.has_4k) foundNames.push(item.name);
        }
      }
      if (foundNames.length) {
        await api.dbSet('cc_watch_alerts', JSON.stringify(state.watchAlerts)).catch(() => {});
        // Quietly update Library view if open (zero surprise startup popup spam!)
        if (state.route === 'library') renderLibrary(callbacks);
      }
    } catch {}
  }, 8000);

  // C3: Native Tauri Drag-and-Drop Local 4K Video (.mkv/.mp4) Player!
  listen('tauri://drag-drop', (payload) => {
    const paths = payload?.paths || [];
    const videoPath = paths.find(p => /\.(mkv|mp4|avi|webm|mov|m4v|ts)$/i.test(p));
    if (videoPath) {
      const fileName = videoPath.split(/[\\/]/).pop() || 'Yerel Video';
      toast(`🎬 Yerel 4K dosya açılıyor: ${fileName}`);
      callbacks.startPlayback({
        meta: { id: `local:${fileName}`, type: 'movie', name: fileName, poster: '' },
        episode: null,
        stream: { url: videoPath, filename: fileName, quality: 'Yerel 4K', is_rd_cached: true },
        streamId: `local:${fileName}`,
      });
    }
  });

  // Instant 0ms offline/local library paint from SQLite cache
  const cachedLib = await api.getCachedLibrary().catch(() => []);
  if (Array.isArray(cachedLib) && cachedLib.length) {
    state.library = cachedLib;
  }

  // Listen to background stale-while-revalidate catalog updates
  listen('catalog-updated', ({ mediaType, catalogId, data }) => {
    const metas = data?.metas || [];
    if (!metas.length) return;
    if (mediaType === 'movie' && catalogId === 'top') state.catalogCache.popularMovies = metas;
    else if (mediaType === 'series' && catalogId === 'top') state.catalogCache.popularSeries = metas;
    else if (mediaType === 'movie' && catalogId === 'imdbRating') state.catalogCache.topMovies = metas;
    else if (mediaType === 'series' && catalogId === 'imdbRating') state.catalogCache.topSeries = metas;
    if (state.route === 'home') renderHome(callbacks);
  });

  // Load Home catalogs (0-2ms from SQLite cache on warm boot!)
  loadHomeCatalogs(() => {
    if (state.route === 'home') renderHome(callbacks);
  });
  renderHome(callbacks);

  // Sync optional Stremio import bridge silently in background if user connected it
  let lastCloudLibSyncAt = 0;
  const syncCloudLibrary = async () => {
    if (!state.session) return;
    lastCloudLibSyncAt = Date.now();
    try {
      const l = await api.getLibrary();
      if (Array.isArray(l) && l.length) {
        state.library = l;
        if (state.route === 'home') renderHome(callbacks);
        else if (state.route === 'library') renderLibrary(callbacks);
        else if (state.route === 'detail') refreshActiveDetailProgress(true);
      }
    } catch {}
  };

  if (state.session) {
    Promise.all([
      api.syncAddons().then(a => { if (Array.isArray(a)) state.addons = a; }).catch(() => {}),
      syncCloudLibrary(),
    ]).then(() => {
      if (state.route === 'addons') renderAddons(callbacks);
    });
  } else {
    // 100% Local-First mode: ensure SQLite local library is loaded even with zero external account
    api.getLibrary().then(l => {
      if (Array.isArray(l) && l.length) {
        state.library = l;
        if (state.route === 'home') renderHome(callbacks);
        else if (state.route === 'library') renderLibrary(callbacks);
      }
    }).catch(() => {});
  }

  // Silent background GitHub Releases update check (12s after boot; notifies ONLY when a newer version exists!)
  setTimeout(async () => {
    try {
      const info = await api.checkUpdate();
      state.updateInfo = info;
      if (info?.update_available) {
        toast(`ZapCine v${info.latest_version} yayında — Ayarlar'dan tek tıkla güncelleyebilirsin`, 4200);
      }
    } catch {}
  }, 12000);

  // Auto-sync Crimson Account E2EE Vault on boot if signed in (silently pulls newer revision from another PC!)
  if (state.crimsonAccount?.signed_in && state.crimsonAccount?.auto_sync) {
    api.accountSync('auto').then(async (res) => {
      if (res?.action === 'pulled') {
        await loadPersistentState();
        const lib = await api.getLibrary().catch(() => []);
        if (Array.isArray(lib)) state.library = lib;
        refreshActiveView();
        toast(`Bulut kasa eşitlendi (Sürüm #${res.rev})`);
      }
    }).catch(() => {});
  }

  // Auto-sync Stremio Cloud watched progress whenever user switches back to Crimson Cinema (throttled 45s)
  window.addEventListener('focus', () => {
    if (state.session && !isPlayerActive() && Date.now() - lastCloudLibSyncAt > 45000) {
      syncCloudLibrary();
    }
  });
}

boot();
