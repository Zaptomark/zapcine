// Thin, typed Tauri v2 IPC + Event wrapper for ZapCine Rust Turbo Backend
const invoke = (cmd, args = {}) => {
  if (!window.__TAURI__?.core?.invoke) {
    return Promise.reject(new Error('Tauri IPC runtime hazır değil'));
  }
  return window.__TAURI__.core.invoke(cmd, args);
};

export const listen = (eventName, handler) => {
  if (!window.__TAURI__?.event?.listen) {
    return Promise.resolve(() => {});
  }
  return window.__TAURI__.event.listen(eventName, (ev) => handler(ev.payload));
};

export const api = {
  // Crimson Account & Zero-Knowledge E2EE Vault Sync (Argon2id + AES-256-GCM + DPAPI)
  accountStatus: () => invoke('account_status'),
  accountRegister: (username, password, mode, serverUrl = null, githubToken = null, includeSecrets = true) =>
    invoke('account_register', { username, password, mode, serverUrl, githubToken, includeSecrets }),
  accountLogin: (username, password, mode, serverUrl = null, githubToken = null) =>
    invoke('account_login', { username, password, mode, serverUrl, githubToken }),
  accountSync: (direction = 'auto') => invoke('account_sync', { direction }),
  accountUpdatePrefs: (includeSecrets = null, autoSync = null) =>
    invoke('account_update_prefs', { includeSecrets, autoSync }),
  accountLogout: () => invoke('account_logout'),
  accountExportVault: (username, password, includeSecrets = true) =>
    invoke('account_export_vault', { username, password, includeSecrets }),
  accountImportVault: (vaultJson, password) =>
    invoke('account_import_vault', { vaultJson, password }),

  // SQLite KV & Backup
  dbGet: (key) => invoke('db_get', { key }),
  dbSet: (key, value) => invoke('db_set', { key, value }),
  dbDelete: (key) => invoke('db_delete', { key }),
  dbExportBackup: () => invoke('db_export_backup'),
  dbImportBackup: (payload) => invoke('db_import_backup', { payload }),
  cacheClear: () => invoke('cache_clear'),
  systemHealth: () => invoke('system_health'),
  setTitlebarTheme: (palette) => invoke('window_set_titlebar_theme', { palette }),
  setPip: (enable) => invoke('window_set_pip', { enable }),

  // Stremio Account, Addons, Library & Catalogs
  login: (email, password) => invoke('stremio_login', { email, password }),
  getSession: () => invoke('stremio_get_session'),
  logout: () => invoke('stremio_logout'),
  getCachedAddons: () => invoke('stremio_get_cached_addons'),
  syncAddons: () => invoke('stremio_sync_addons'),
  saveAddons: (addons) => invoke('stremio_save_addons', { addons }),
  installAddon: (manifestUrl) => invoke('stremio_install_addon', { manifestUrl }),
  resetAddonHealth: () => invoke('stremio_reset_addon_health'),
  addonStore: () => invoke('stremio_addon_store'),
  benchmarkAddons: () => invoke('stremio_benchmark_addons'),
  openExternalUrl: (url) => invoke('open_external_url', { url }),
  getCachedLibrary: () => invoke('stremio_get_cached_library'),
  getLibrary: () => invoke('stremio_get_library'),
  updateLibrary: (item) => invoke('stremio_update_library', { item }),
  enrichItems: (items) => invoke('stremio_enrich_items', { items }),
  fetchCatalog: (mediaType, catalogId, extra = null, addonBase = null) =>
    invoke('stremio_fetch_catalog', { mediaType, catalogId, extra, addonBase }),
  searchAll: (query) => invoke('stremio_search_all', { query }),
  fetchMeta: (mediaType, id) => invoke('stremio_fetch_meta', { mediaType, id }),

  // Progressive Turbo Streams, Quick Play Race & Silent Prefetch
  fetchStreamsProgressive: (requestId, mediaType, id, forceRefresh = false) =>
    invoke('stremio_fetch_streams_progressive', { requestId, mediaType, id, forceRefresh }),
  probeStreams: (urls) => invoke('stremio_probe_streams', { urls }),
  quickPlayStream: (mediaType, id) => invoke('stremio_quick_play_stream', { mediaType, id }),
  prefetch: (mediaType, id, includeStreams = false) =>
    invoke('stremio_prefetch', { mediaType, id, includeStreams }).catch(() => {}),

  // Subtitle Studio v5 (4K Hash, Modular Providers, Rust SubSync, Lookahead Batch Translate, IntroDB & Airing)
  subsComputeHash: (url = null) => invoke('subs_compute_hash', { url }),
  subsSearch: (mediaType, imdbId, season, episode, streamName, movieHash = null, movieBytesize = null, titleHint = null, providers = null) =>
    invoke('subs_search', { mediaType, imdbId, season, episode, streamName, titleHint, movieHash, movieBytesize, providers }),
  subsClearCache: () => invoke('subs_clear_cache'),
  subsSyncReference: (subCues, refUrl, cleanSdh = true) =>
    invoke('subs_sync_reference', { subCues, refUrl, cleanSdh }),
  subsSyncPiecewise: (subCues, refUrl = null, refCues = null, cleanSdh = true, patchRecap = true, titleHint = null) =>
    invoke('subs_sync_piecewise', { subCues, refUrl, refCues, cleanSdh, patchRecap, titleHint }),
  subsExtractMkv: (subStreamIndex, cleanSdh = true, streamUrl = null) =>
    invoke('subs_extract_mkv', { subStreamIndex, cleanSdh, streamUrl }),
  subsSyncAudioVad: (subCues, currentSec, fpsScale = 1.0, streamUrl = null) =>
    invoke('subs_sync_audio_vad', { subCues, currentSec, fpsScale, streamUrl }),
  subsSolveTwoPoint: (subT1, videoT1, subT2, videoT2) =>
    invoke('subs_solve_two_point', { subT1, videoT1, subT2, videoT2 }),
  subsDownload: (url, cleanSdh = true) => invoke('subs_download', { url, cleanSdh }),
  subsParseLocal: (content, cleanSdh = true) => invoke('subs_parse_local', { content, cleanSdh }),
  subsTranslate: (text) => invoke('subs_translate', { text }),
  subsTranslateBatch: (texts) => invoke('subs_translate_batch', { texts }),
  subsTranslateStitched: (cues, titleHint = null) =>
    invoke('subs_translate_stitched', { cues, titleHint }),
  subsExportSrt: (cues, offset = 0, fpsScale = 1.0, titleHint = 'CrimsonSub') =>
    invoke('subs_export_srt', { cues, offset, fpsScale, titleHint }),
  introdbFetch: (imdbId, season = null, episode = null) =>
    invoke('introdb_fetch', { imdbId, season, episode }),
  airingFetch: (imdbIds) => invoke('airing_fetch', { imdbIds }),

  // Shaders & P2P Server
  shadersList: () => invoke('shaders_list'),
  shadersApply: (presetId) => invoke('shaders_apply', { presetId }),
  serverEnsureRunning: () => invoke('server_ensure_running'),

  // Turkish Localization, Discord RPC & Parallel Offline Downloads
  localizeMeta: (imdbId, mediaType, enDescription) =>
    invoke('localize_meta', { imdbId, mediaType, enDescription }),
  discordSetEnabled: (enabled) => invoke('discord_set_enabled', { enabled }).catch(() => {}),
  discordSetWatching: (
    title,
    subtitle,
    posterUrl = null,
    elapsedSecs = null,
    remainingSecs = null,
    paused = false,
    imdbId = null,
    largeText = null,
  ) =>
    invoke('discord_set_watching', {
      title, subtitle, posterUrl, elapsedSecs, remainingSecs, paused, imdbId, largeText,
    }).catch(() => {}),
  discordSetBrowsing: (details, stateText, posterUrl = null, imdbId = null, largeText = null) =>
    invoke('discord_set_browsing', { details, stateText, posterUrl, imdbId, largeText }).catch(() => {}),
  discordSetClientId: (clientId) => invoke('discord_set_client_id', { clientId }),
  discordClear: () => invoke('discord_clear').catch(() => {}),
  downloadStart: (mediaId, mediaType, title, poster, quality, url) =>
    invoke('download_start', { mediaId, mediaType, title, poster, quality, url }),
  downloadList: () => invoke('download_list'),
  downloadCancel: (id) => invoke('download_cancel', { id }),
  downloadDelete: (id) => invoke('download_delete', { id }),
  trailerResolve: (imdbId, ytId, withSubs = false) =>
    invoke('trailer_resolve', { imdbId: imdbId || null, ytId: ytId || null, withSubs: !!withSubs }),

  // v3.0 Engines: Poster Fallback, Batch TR, X-Ray, OST, Real-Debrid, 4K Watcher, Thumbs, Monitors, QR Remote & Watch Party
  resolvePoster: (imdbId) => invoke('resolve_poster', { imdbId }),
  translateBatch: (items) => invoke('translate_texts_batch', { items }),
  xrayFetch: (imdbId, mediaType, fallbackDesc = '', season = null, episode = null) =>
    invoke('xray_fetch', { imdbId, mediaType, fallbackDesc, season, episode }),
  personFilmography: (personName, imdbNameId = null) =>
    invoke('person_filmography', { personName, imdbNameId }),
  ostFetch: (title, year = null) => invoke('ost_fetch', { title, year }),
  extrasVideosFetch: (imdbId) => invoke('extras_videos_fetch', { imdbId }),

  // Trakt.tv Two-Way Scrobble & History Sync
  traktStatus: () => invoke('trakt_status'),
  traktDeviceCode: (clientId, clientSecret) => invoke('trakt_device_code', { clientId, clientSecret }),
  traktPollToken: () => invoke('trakt_poll_token'),
  traktSaveToken: (clientId, accessToken) => invoke('trakt_save_token', { clientId, accessToken }),
  traktDisconnect: () => invoke('trakt_disconnect'),
  traktScrobble: (action, mediaType, imdbId, season = null, episode = null, progress = 0) =>
    invoke('trakt_scrobble', { action, mediaType, imdbId, season, episode, progress }).catch(() => false),
  traktMarkHistory: (mediaType, imdbId, season = null, episode = null, watched = true) =>
    invoke('trakt_mark_history', { mediaType, imdbId, season, episode, watched }).catch(() => false),
  traktPullWatched: () => invoke('trakt_pull_watched'),

  // Local Library & External Drive Scanner
  localFoldersGet: () => invoke('local_folders_get'),
  localFoldersAdd: (path) => invoke('local_folders_add', { path }),
  localFoldersRemove: (path) => invoke('local_folders_remove', { path }),
  localLibGetCached: () => invoke('local_lib_get_cached'),
  localLibScan: () => invoke('local_lib_scan'),
  localPickFolder: () => invoke('local_pick_folder'),
  rdDashboard: () => invoke('rd_dashboard'),
  rdUnrestrict: (link) => invoke('rd_unrestrict', { link }),
  rdDelete: (kind, id) => invoke('rd_delete', { kind, id }),
  rdSaveKey: (key) => invoke('rd_save_key', { key }),
  alertsCheck4k: (items) => invoke('alerts_check_4k', { items }),
  playerExtractThumb: (seconds, streamUrl = null) =>
    invoke('player_extract_thumb', { streamUrl, seconds }),
  componentsProbe: () => invoke('components_probe'),
  checkUpdate: () => invoke('app_check_update'),
  shadersDownloadAll: () => invoke('shaders_download_all'),
  monitorsList: () => invoke('monitors_list'),
  moveToMonitor: (monitorIndex, fullscreen = true) =>
    invoke('window_move_to_monitor', { monitorIndex, fullscreen }),
  remoteStart: () => invoke('remote_start'),
  remoteStop: () => invoke('remote_stop'),
  remoteStatus: () => invoke('remote_status'),
  remoteUpdateState: (payload) => invoke('remote_update_state', { payload }).catch(() => {}),
  wpJoinOrCreate: (roomCode, username) =>
    invoke('wp_join_or_create', { roomCode: roomCode || null, username }),
  wpBroadcast: (payload) => invoke('wp_broadcast', { payload }).catch(() => {}),
  wpLeave: () => invoke('wp_leave').catch(() => {}),
  wpStatus: () => invoke('wp_status'),

  // Native libmpv Player
  mpvPlay: (url, infoHash, fileIdx, externalWindow = false, startSec = 0, alang = null) =>
    invoke('mpv_play', {
      url,
      infoHash,
      fileIdx,
      externalWindow,
      startSec: startSec > 2 ? Number(startSec) : null,
      alang: alang ?? null,
    }),
  mpvSyncZorder: () => invoke('mpv_sync_zorder'),
  mpvStop: () => invoke('mpv_stop'),
  mpvSet: (prop, value) => invoke('mpv_set', { prop, value: String(value) }),
  mpvSeek: (seconds, absolute = true) => invoke('mpv_seek', { seconds, absolute }),
  mpvState: () => invoke('mpv_state'),
  mpvDestroy: () => invoke('mpv_destroy'),
  mpvSetAudioProfile: (profile) => invoke('mpv_set_audio_profile', { profile }),
  mpvSetToneMapping: (profile) => invoke('mpv_set_tone_mapping', { profile }),
  mpvSetPassthrough: (enabled) => invoke('mpv_set_passthrough', { enabled: !!enabled }),
  mpvToggleAutocrop: (enable, currentSec = 0, streamUrl = null) =>
    invoke('mpv_toggle_autocrop', { enable: !!enable, currentSec, streamUrl }),
  mpvSaveClip: (currentSec, clipSecs = 15, title = 'CrimsonClip', streamUrl = null) =>
    invoke('mpv_save_clip', { currentSec, clipSecs, title, streamUrl }),
  mpvScreenshot: (title, includeSubs = false) => invoke('mpv_screenshot', { title, includeSubs }),
  mpvPlayLive: (url, referer = null, externalWindow = false) =>
    invoke('mpv_play_live', { url, referer, externalWindow }),

  // Live TV / Satellite Channels & Live EPG (Yayın Akışı)
  livetvListChannels: () => invoke('livetv_list_channels'),
  livetvResolveChannel: (channelId, sources) => invoke('livetv_resolve_channel', { channelId, sources }),
  livetvImportM3u: (input) => invoke('livetv_import_m3u', { input }),
  livetvClearCustom: () => invoke('livetv_clear_custom'),
  livetvFetchEpgChannel: (channelId, channelName) =>
    invoke('livetv_fetch_epg_channel', { channelId, channelName }).catch(() => null),
  livetvFetchEpgBatch: (channels) =>
    invoke('livetv_fetch_epg_batch', { channels }).catch(() => ({})),

  // Atomic Native Win32 Fullscreen with debounce & UI button icon sync
  _fsLastAt: 0,
  _fsState: false,
  isFullscreenSync() {
    return !!this._fsState;
  },
  async isFullscreen() {
    try {
      const v = await invoke('window_is_fullscreen');
      this._fsState = !!v;
      return this._fsState;
    } catch {
      return !!this._fsState;
    }
  },
  _syncFullscreenIcons(isFs) {
    const enterSvg = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
    const exitSvg = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="3" y1="21" x2="10" y2="14"/></svg>`;
    const topBtn = document.getElementById('btn-fullscreen');
    if (topBtn) {
      topBtn.innerHTML = isFs ? exitSvg : enterSvg;
      topBtn.title = isFs ? 'Tam Ekrandan Çık (F11)' : 'Tam Ekran (F11)';
    }
    const pBtn = document.getElementById('p-fs-btn');
    if (pBtn) {
      pBtn.innerHTML = isFs ? exitSvg : enterSvg;
      pBtn.title = isFs ? 'Tam Ekrandan Çık (F / F11)' : 'Tam Ekran (F / F11)';
    }
  },
  async toggleFullscreen(target = null) {
    const now = Date.now();
    if (target === null && now - this._fsLastAt < 260) {
      return this._fsState;
    }
    this._fsLastAt = now;
    try {
      const next = !!(await invoke('window_toggle_fullscreen', {
        target: target === null ? null : !!target,
      }));
      this._fsState = next;
      this._syncFullscreenIcons(next);
      return next;
    } catch {
      return this._fsState;
    }
  },
};
