use libloading::{Library, Symbol};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::ffi::{CStr, CString};
use std::os::raw::{c_char, c_int, c_void};
use std::path::PathBuf;
use std::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct MpvState {
    pub active: bool,
    pub loaded: bool,
    pub external_window: bool,
    pub paused: bool,
    pub time: f64,
    pub duration: f64,
    pub volume: f64,
    pub speed: f64,
    pub panscan: f64,
    pub hwdec: String,
    pub video_codec: String,
    pub audio_codec: String,
    pub fps: f64,
    pub container_fps: f64,
    pub cache_duration: f64,
    pub primaries: String,
    pub glsl_shaders: String,
    pub width: i64,
    pub height: i64,
    pub dropped_frames: i64,
    pub tracks: Value,
    pub chapters: Value,
    pub sid: String,
    pub aid: String,
    pub audio_device: String,
    pub audio_device_list: Value,
    pub vf: String,
    pub dll_path: Option<String>,
    pub last_error: Option<String>,
}

type FnCreate = unsafe extern "C" fn() -> *mut c_void;
type FnInitialize = unsafe extern "C" fn(*mut c_void) -> c_int;
type FnTerminate = unsafe extern "C" fn(*mut c_void);
type FnSetOptionString = unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int;
type FnSetPropertyString = unsafe extern "C" fn(*mut c_void, *const c_char, *const c_char) -> c_int;
type FnGetPropertyString = unsafe extern "C" fn(*mut c_void, *const c_char) -> *mut c_char;
type FnCommand = unsafe extern "C" fn(*mut c_void, *const *const c_char) -> c_int;
type FnFree = unsafe extern "C" fn(*mut c_void);

struct MpvHandle {
    _lib: Library,
    ctx: *mut c_void,
    fn_set_opt: FnSetOptionString,
    fn_set_prop: FnSetPropertyString,
    fn_get_prop: FnGetPropertyString,
    fn_command: FnCommand,
    fn_free: FnFree,
    fn_terminate: FnTerminate,
    dll_path: String,
    external_window: bool,
}

unsafe impl Send for MpvHandle {}

impl Drop for MpvHandle {
    fn drop(&mut self) {
        if !self.ctx.is_null() {
            unsafe { (self.fn_terminate)(self.ctx) };
            self.ctx = std::ptr::null_mut();
        }
    }
}

pub struct MpvEngine {
    inner: Mutex<Option<MpvHandle>>,
    active: Mutex<bool>,
    last_error: Mutex<Option<String>>,
    active_shader_id: Mutex<String>,
    current_url: Mutex<Option<String>>,
}

impl MpvEngine {
    pub fn new() -> Self {
        Self {
            inner: Mutex::new(None),
            active: Mutex::new(false),
            last_error: Mutex::new(None),
            active_shader_id: Mutex::new("off".to_string()),
            current_url: Mutex::new(None),
        }
    }

    pub fn current_url(&self) -> Option<String> {
        self.current_url.lock().ok()?.clone()
    }

    pub fn find_libmpv_path() -> Option<PathBuf> {
        let mut candidates = Vec::new();
        if let Ok(exe) = std::env::current_exe() {
            if let Some(dir) = exe.parent() {
                candidates.push(dir.join("libmpv-2.dll"));
                candidates.push(dir.join("bin").join("libmpv-2.dll"));
                candidates.push(dir.join("runtime").join("libmpv-2.dll"));
            }
        }
        if let Some(roaming) = dirs::data_dir() {
            candidates.push(roaming.join("zapcine").join("libmpv-2.dll"));
            candidates.push(roaming.join("crimson-cinema").join("libmpv-2.dll"));
        }
        if let Ok(cwd) = std::env::current_dir() {
            candidates.push(cwd.join("release").join("libmpv-2.dll"));
            candidates.push(cwd.join("bin").join("libmpv-2.dll"));
        }
        candidates.push(PathBuf::from("libmpv-2.dll"));
        candidates.into_iter().find(|p| p.exists())
    }

    fn ensure_init(&self, wid: Option<i64>, external_window: bool) -> Result<(), String> {
        let mut guard = self.inner.lock().map_err(|_| "MPV lock error".to_string())?;
        if let Some(existing) = guard.as_ref() {
            if existing.external_window == external_window {
                return Ok(());
            }
            // Mode changed (embedded <-> external): re-create libmpv context cleanly
            *guard = None;
        }

        let dll = Self::find_libmpv_path().ok_or_else(|| {
            let msg = "libmpv-2.dll bulunamadı (bin/ klasöründe olmalı)".to_string();
            *self.last_error.lock().unwrap() = Some(msg.clone());
            msg
        })?;

        unsafe {
            let lib = Library::new(&dll).map_err(|e| format!("libmpv yüklenemedi: {e}"))?;
            let fn_create: Symbol<FnCreate> = lib.get(b"mpv_create\0").map_err(|e| e.to_string())?;
            let fn_init: Symbol<FnInitialize> = lib.get(b"mpv_initialize\0").map_err(|e| e.to_string())?;
            let fn_terminate: Symbol<FnTerminate> = lib.get(b"mpv_terminate_destroy\0").map_err(|e| e.to_string())?;
            let fn_set_opt: Symbol<FnSetOptionString> = lib.get(b"mpv_set_option_string\0").map_err(|e| e.to_string())?;
            let fn_set_prop: Symbol<FnSetPropertyString> = lib.get(b"mpv_set_property_string\0").map_err(|e| e.to_string())?;
            let fn_get_prop: Symbol<FnGetPropertyString> = lib.get(b"mpv_get_property_string\0").map_err(|e| e.to_string())?;
            let fn_command: Symbol<FnCommand> = lib.get(b"mpv_command\0").map_err(|e| e.to_string())?;
            let fn_free: Symbol<FnFree> = lib.get(b"mpv_free\0").map_err(|e| e.to_string())?;

            let ctx = fn_create();
            if ctx.is_null() {
                return Err("mpv_create başarısız".to_string());
            }

            let set_opt = |k: &str, v: &str| {
                if let (Ok(ck), Ok(cv)) = (CString::new(k), CString::new(v)) {
                    fn_set_opt(ctx, ck.as_ptr(), cv.as_ptr());
                }
            };

            set_opt("hwdec", "auto-safe");
            set_opt("vo", "gpu");
            set_opt("gpu-api", "d3d11");
            set_opt("background-color", "#000000");
            set_opt("keep-open", "yes");
            set_opt("volume-max", "200");
            set_opt("cache", "yes");
            set_opt("demuxer-max-bytes", "150MiB");
            set_opt("demuxer-max-back-bytes", "50MiB");
            set_opt("tls-verify", "no");
            set_opt("sub-auto", "no");
            set_opt("sub-visibility", "yes");
            set_opt("sub-font-size", "46");
            set_opt("sub-border-size", "2.4");
            set_opt("sub-shadow-offset", "1.5");
            set_opt("alang", "eng,en,en-US,en-GB,en-us,en-gb,orig,und,tur,tr");
            set_opt("ytdl", "no");

            if !external_window {
                if let Some(hwnd) = wid {
                    set_opt("wid", &hwnd.to_string());
                    set_opt("osc", "no");
                    set_opt("osd-level", "0");
                    set_opt("input-default-bindings", "no");
                    set_opt("input-vo-keyboard", "no");
                }
            } else {
                set_opt("osc", "yes");
                set_opt("title", "ZapCine — 4K HDR Player");
                set_opt("force-window", "yes");
            }

            let rc = fn_init(ctx);
            if rc < 0 {
                fn_terminate(ctx);
                return Err(format!("mpv_initialize hata kodu: {rc}"));
            }

            let handle = MpvHandle {
                fn_set_opt: *fn_set_opt,
                fn_set_prop: *fn_set_prop,
                fn_get_prop: *fn_get_prop,
                fn_command: *fn_command,
                fn_free: *fn_free,
                fn_terminate: *fn_terminate,
                ctx,
                _lib: lib,
                dll_path: dll.to_string_lossy().to_string(),
                external_window,
            };
            *guard = Some(handle);
            *self.last_error.lock().unwrap() = None;
        }
        Ok(())
    }

    pub fn play_url(
        &self,
        url: &str,
        wid: Option<i64>,
        external_window: bool,
        start_sec: Option<f64>,
        alang: Option<&str>,
    ) -> Result<(), String> {
        self.ensure_init(wid, external_window)?;
        let guard = self.inner.lock().map_err(|_| "MPV lock error".to_string())?;
        let h = guard.as_ref().ok_or("MPV hazır değil")?;

        // Apply preferred audio language BEFORE loadfile so dual/multi-audio MKVs (e.g. ITA+ENG)
        // natively start on English (or user's chosen language) from frame 0!
        let _ = self.set_prop_locked(h, "referrer", "");
        if let Some(al) = alang {
            let _ = self.set_prop_locked(h, "alang", al);
        }
        // Always set or reset `start` BEFORE loadfile so Resume starts directly at the saved second
        // (and subsequent episodes never inherit a stale resume position!).
        let start_val = format_mpv_start_pos(start_sec);
        let _ = self.set_prop_locked(h, "start", &start_val);

        let c_cmd = CString::new("loadfile").unwrap();
        let c_url = CString::new(url).map_err(|_| "Geçersiz akış URL".to_string())?;
        let c_mode = CString::new("replace").unwrap();
        let args = [c_cmd.as_ptr(), c_url.as_ptr(), c_mode.as_ptr(), std::ptr::null()];
        let rc = unsafe { (h.fn_command)(h.ctx, args.as_ptr()) };
        if rc < 0 {
            return Err(format!("loadfile hatası: {rc}"));
        }
        let _ = self.set_prop_locked(h, "pause", "no");
        *self.current_url.lock().unwrap() = Some(url.to_string());
        *self.active.lock().unwrap() = true;
        Ok(())
    }

    /// Live TV / Satellite HLS playback with browser Referer, Chrome UA & automatic network reconnect!
    pub fn play_live_url(
        &self,
        url: &str,
        referer: Option<&str>,
        wid: Option<i64>,
        external_window: bool,
    ) -> Result<(), String> {
        self.ensure_init(wid, external_window)?;
        let guard = self.inner.lock().map_err(|_| "MPV lock error".to_string())?;
        let h = guard.as_ref().ok_or("MPV hazır değil")?;

        let _ = self.set_prop_locked(h, "start", "none");
        // Live TV defaults to Turkish audio first so multi-audio Turkish channels (and custom M3U kids/cartoon feeds)
        // NEVER inherit the VOD English audio preference!
        let _ = self.set_prop_locked(h, "alang", "tur,tr,tr-TR,Turkish,und,eng");
        let _ = self.set_prop_locked(h, "aid", "auto");
        let _ = self.set_prop_locked(
            h,
            "user-agent",
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        );
        let _ = self.set_prop_locked(h, "referrer", referer.unwrap_or(""));
        let _ = self.set_prop_locked(
            h,
            "demuxer-lavf-o",
            "reconnect=1,reconnect_streamed=1,reconnect_delay_max=4",
        );
        // Always lock onto the highest-resolution HLS variant (e.g. 2560x1440 2K on TRT / 1920x1080 on ATV/Kanal D)
        // instead of starting on the lowest bitrate rung in master.m3u8!
        let _ = self.set_prop_locked(h, "hls-bitrate", "max");
        let _ = self.set_prop_locked(h, "vid", "auto");
        let _ = self.set_prop_locked(h, "cache-secs", "8");

        let c_cmd = CString::new("loadfile").unwrap();
        let c_url = CString::new(url).map_err(|_| "Geçersiz canlı yayın URL".to_string())?;
        let c_mode = CString::new("replace").unwrap();
        let args = [c_cmd.as_ptr(), c_url.as_ptr(), c_mode.as_ptr(), std::ptr::null()];
        let rc = unsafe { (h.fn_command)(h.ctx, args.as_ptr()) };
        if rc < 0 {
            return Err(format!("Canlı yayın başlatılamadı: {rc}"));
        }
        let _ = self.set_prop_locked(h, "pause", "no");
        *self.current_url.lock().unwrap() = Some(url.to_string());
        *self.active.lock().unwrap() = true;
        Ok(())
    }

    pub fn stop(&self) -> Result<(), String> {
        *self.active.lock().unwrap() = false;
        let guard = self.inner.lock().map_err(|_| "MPV lock error".to_string())?;
        if let Some(h) = guard.as_ref() {
            let _ = self.set_prop_locked(h, "start", "none");
            let c_cmd = CString::new("stop").unwrap();
            let args = [c_cmd.as_ptr(), std::ptr::null()];
            unsafe { (h.fn_command)(h.ctx, args.as_ptr()) };
        }
        Ok(())
    }

    pub fn destroy(&self) {
        *self.active.lock().unwrap() = false;
        if let Ok(mut guard) = self.inner.lock() {
            *guard = None;
        }
    }

    fn set_prop_locked(&self, h: &MpvHandle, name: &str, value: &str) -> Result<(), String> {
        let cn = CString::new(name).map_err(|_| "Invalid prop name".to_string())?;
        let cv = CString::new(value).map_err(|_| "Invalid prop value".to_string())?;
        let rc = unsafe { (h.fn_set_prop)(h.ctx, cn.as_ptr(), cv.as_ptr()) };
        if rc < 0 {
            let rc2 = unsafe { (h.fn_set_opt)(h.ctx, cn.as_ptr(), cv.as_ptr()) };
            if rc2 < 0 {
                return Err(format!("mpv prop '{name}'='{value}' error: {rc}"));
            }
        }
        Ok(())
    }

    fn get_prop_locked(&self, h: &MpvHandle, name: &str) -> Option<String> {
        let cn = CString::new(name).ok()?;
        let ptr = unsafe { (h.fn_get_prop)(h.ctx, cn.as_ptr()) };
        if ptr.is_null() {
            return None;
        }
        let s = unsafe { CStr::from_ptr(ptr).to_string_lossy().into_owned() };
        unsafe { (h.fn_free)(ptr as *mut c_void) };
        Some(s)
    }

    pub fn set_property(&self, name: &str, value: &str) -> Result<(), String> {
        let allowed = [
            "pause",
            "volume",
            "mute",
            "speed",
            "panscan",
            "brightness",
            "contrast",
            "gamma",
            "saturation",
            "sid",
            "aid",
            "alang",
            "start",
            "audio-device",
            "audio-spdif",
            "vf",
            "sub-delay",
            "sub-scale",
            "sub-pos",
            "sub-visibility",
            "glsl-shaders",
            "video-aspect-override",
            "af",
            "tone-mapping",
            "hdr-compute-peak",
            "target-trc",
            "gamut-mapping-mode",
            "chapter",
        ];
        if !allowed.contains(&name) {
            return Err(format!("İzin verilmeyen MPV özelliği: {name}"));
        }
        let guard = self.inner.lock().map_err(|_| "MPV lock error".to_string())?;
        let h = guard.as_ref().ok_or("MPV aktif değil")?;
        self.set_prop_locked(h, name, value)
    }

    pub fn set_shader_paths(&self, preset_id: &str, paths: &str) -> Result<(), String> {
        *self.active_shader_id.lock().unwrap() = preset_id.to_string();
        let guard = self.inner.lock().map_err(|_| "MPV lock error".to_string())?;
        if let Some(h) = guard.as_ref() {
            self.set_prop_locked(h, "glsl-shaders", paths)?;
        }
        Ok(())
    }

    pub fn active_shader(&self) -> String {
        self.active_shader_id.lock().unwrap().clone()
    }

    pub fn seek(&self, seconds: f64, absolute: bool) -> Result<(), String> {
        let guard = self.inner.lock().map_err(|_| "MPV lock error".to_string())?;
        let h = guard.as_ref().ok_or("MPV aktif değil")?;
        let c_cmd = CString::new("seek").unwrap();
        let c_val = CString::new(format!("{seconds:.2}")).unwrap();
        let c_mode = CString::new(if absolute { "absolute" } else { "relative" }).unwrap();
        let args = [c_cmd.as_ptr(), c_val.as_ptr(), c_mode.as_ptr(), std::ptr::null()];
        let rc = unsafe { (h.fn_command)(h.ctx, args.as_ptr()) };
        if rc < 0 {
            return Err(format!("seek hatası: {rc}"));
        }
        Ok(())
    }

    /// Live GPU HDR -> SDR Tone Mapping profiles (libmpv hardware pipeline, 0% CPU overhead)
    pub fn set_tone_mapping(&self, profile: &str) -> Result<String, String> {
        let (tm, peak) = match profile {
            "bt2390" => ("bt.2390", "yes"),
            "spline" => ("spline", "yes"),
            "hable" => ("hable", "no"),
            "clip" => ("clip", "no"),
            _ => ("auto", "yes"),
        };
        let guard = self.inner.lock().map_err(|_| "MPV lock error".to_string())?;
        if let Some(h) = guard.as_ref() {
            let _ = self.set_prop_locked(h, "tone-mapping", tm);
            let _ = self.set_prop_locked(h, "hdr-compute-peak", peak);
        }
        Ok(profile.to_string())
    }

    /// HDMI Bitstream Passthrough (AC3/EAC3/DTS/TrueHD direct to AVR/Soundbar)
    pub fn set_passthrough(&self, enabled: bool) -> Result<bool, String> {
        let val = if enabled { "ac3,eac3,dts,dts-hd,truehd" } else { "" };
        let guard = self.inner.lock().map_err(|_| "MPV lock error".to_string())?;
        if let Some(h) = guard.as_ref() {
            let _ = self.set_prop_locked(h, "audio-spdif", val);
        }
        Ok(enabled)
    }

    /// A1: Hardware libmpv audio equalizer / loudness normalization profiles (0% extra JS overhead)
    pub fn set_audio_profile(&self, profile: &str) -> Result<String, String> {
        let af = match profile {
            "cinema" => "lavfi=[dynaudnorm=f=150:g=15:p=0.9]",
            "dialogue" => "lavfi=[dynaudnorm=f=120:g=13,equalizer=f=300:t=q:w=1:g=-3,equalizer=f=2200:t=q:w=1.2:g=5,equalizer=f=4500:t=q:w=1.2:g=3]",
            "night" => "lavfi=[dynaudnorm=f=100:g=11:m=15:p=0.85,highpass=f=85]",
            "bass" => "lavfi=[equalizer=f=70:t=q:w=1.2:g=5,equalizer=f=140:t=q:w=1.2:g=3]",
            _ => "",
        };
        let guard = self.inner.lock().map_err(|_| "MPV lock error".to_string())?;
        if let Some(h) = guard.as_ref() {
            let _ = self.set_prop_locked(h, "af", af);
        }
        Ok(profile.to_string())
    }

    /// A4: Native 4K PNG frame capture straight from libmpv GPU pipeline to Pictures/ZapCine/
    pub fn take_screenshot(&self, title_hint: &str, include_subs: bool) -> Result<String, String> {
        let guard = self.inner.lock().map_err(|_| "MPV lock error".to_string())?;
        let h = guard.as_ref().ok_or("MPV aktif değil")?;
        let dir = dirs::picture_dir()
            .or_else(dirs::home_dir)
            .unwrap_or_else(|| PathBuf::from("."))
            .join("ZapCine");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;

        let clean_title: String = title_hint
            .chars()
            .map(|c| if c.is_alphanumeric() || c == ' ' || c == '-' { c } else { '_' })
            .take(40)
            .collect();
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let file = dir.join(format!("{}-{ts}.png", clean_title.trim()));
        let file_str = file.to_string_lossy().to_string();

        let c_cmd = CString::new("screenshot-to-file").unwrap();
        let c_path = CString::new(file_str.clone()).map_err(|_| "Geçersiz dosya yolu".to_string())?;
        let c_mode = CString::new(if include_subs { "subtitles" } else { "video" }).unwrap();
        let args = [c_cmd.as_ptr(), c_path.as_ptr(), c_mode.as_ptr(), std::ptr::null()];
        let rc = unsafe { (h.fn_command)(h.ctx, args.as_ptr()) };
        if rc < 0 {
            return Err(format!("Ekran görüntüsü alınamadı: {rc}"));
        }
        Ok(file_str)
    }

    pub fn get_state(&self) -> MpvState {
        let mut st = MpvState {
            active: *self.active.lock().unwrap(),
            last_error: self.last_error.lock().unwrap().clone(),
            dll_path: Self::find_libmpv_path().map(|p| p.to_string_lossy().to_string()),
            glsl_shaders: self.active_shader_id.lock().unwrap().clone(),
            ..Default::default()
        };
        let guard = match self.inner.lock() {
            Ok(g) => g,
            Err(_) => return st,
        };
        let Some(h) = guard.as_ref() else { return st };
        st.loaded = true;
        st.external_window = h.external_window;
        st.dll_path = Some(h.dll_path.clone());
        st.paused = self.get_prop_locked(h, "pause").as_deref() == Some("yes");
        st.time = self.get_prop_locked(h, "time-pos").and_then(|v| v.parse().ok()).unwrap_or(0.0);
        st.duration = self.get_prop_locked(h, "duration").and_then(|v| v.parse().ok()).unwrap_or(0.0);
        st.volume = self.get_prop_locked(h, "volume").and_then(|v| v.parse().ok()).unwrap_or(100.0);
        st.speed = self.get_prop_locked(h, "speed").and_then(|v| v.parse().ok()).unwrap_or(1.0);
        st.panscan = self.get_prop_locked(h, "panscan").and_then(|v| v.parse().ok()).unwrap_or(0.0);
        st.hwdec = self.get_prop_locked(h, "hwdec-current").unwrap_or_else(|| "auto".to_string());
        st.video_codec = self.get_prop_locked(h, "video-codec").unwrap_or_default();
        st.audio_codec = self.get_prop_locked(h, "audio-codec-name").unwrap_or_default();
        st.fps = self.get_prop_locked(h, "estimated-vf-fps").and_then(|v| v.parse().ok()).unwrap_or(0.0);
        st.container_fps = self
            .get_prop_locked(h, "container-fps")
            .and_then(|v| v.parse().ok())
            .filter(|&x: &f64| x > 1.0)
            .unwrap_or(st.fps);
        st.cache_duration = self.get_prop_locked(h, "demuxer-cache-duration").and_then(|v| v.parse().ok()).unwrap_or(0.0);
        st.primaries = self.get_prop_locked(h, "video-params/primaries").unwrap_or_default();
        st.width = self.get_prop_locked(h, "video-params/w").and_then(|v| v.parse().ok()).unwrap_or(0);
        st.height = self.get_prop_locked(h, "video-params/h").and_then(|v| v.parse().ok()).unwrap_or(0);
        st.dropped_frames = self.get_prop_locked(h, "frame-drop-count").and_then(|v| v.parse().ok()).unwrap_or(0);
        st.sid = self.get_prop_locked(h, "sid").unwrap_or_else(|| "no".to_string());
        st.aid = self.get_prop_locked(h, "aid").unwrap_or_else(|| "1".to_string());
        st.audio_device = self.get_prop_locked(h, "audio-device").unwrap_or_else(|| "auto".to_string());
        st.vf = self.get_prop_locked(h, "vf").unwrap_or_default();
        st.audio_device_list = self
            .get_prop_locked(h, "audio-device-list")
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .unwrap_or_else(|| Value::Array(vec![]));
        st.tracks = self
            .get_prop_locked(h, "track-list")
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .unwrap_or_else(|| Value::Array(vec![]));
        st.chapters = self
            .get_prop_locked(h, "chapter-list")
            .and_then(|raw| serde_json::from_str::<Value>(&raw).ok())
            .unwrap_or_else(|| Value::Array(vec![]));
        st
    }
}

pub fn format_mpv_start_pos(start_sec: Option<f64>) -> String {
    match start_sec {
        Some(s) if s.is_finite() && s > 2.0 => format!("+{s:.1}"),
        _ => "none".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_mpv_start_pos_formatting() {
        assert_eq!(format_mpv_start_pos(None), "none");
        assert_eq!(format_mpv_start_pos(Some(0.0)), "none");
        assert_eq!(format_mpv_start_pos(Some(1.8)), "none");
        assert_eq!(format_mpv_start_pos(Some(236.0)), "+236.0");
        assert_eq!(format_mpv_start_pos(Some(f64::NAN)), "none");
    }
}
