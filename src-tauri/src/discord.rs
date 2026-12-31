use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{Read, Write};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Verified public Discord Application ID for media watching RPC (user can optionally override in Settings).
pub const DEFAULT_DISCORD_CLIENT_ID: &str = "1511758462089035988";
/// Permanent Cloudflare CDN HTTPS URL of the bespoke Crimson Cinema emblem (verified HTTP 200 on media.discordapp.net).
const CRIMSON_LOGO_URL: &str = "https://iili.io/3BPgUVh7.png";

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct DiscordStatus {
    pub enabled: bool,
    pub connected: bool,
    pub username: Option<String>,
    pub client_id: String,
    pub last_error: Option<String>,
}

#[derive(Debug, Clone)]
struct ActivityPayload {
    details: String,
    state: String,
    poster_url: Option<String>,
    large_text: Option<String>,
    imdb_id: Option<String>,
    started_at: u64,
    ends_at: Option<u64>,
    paused: bool,
    is_watching: bool,
}

enum DiscordCmd {
    SetEnabled(bool),
    SetClientId(String),
    SetActivity(ActivityPayload),
    Clear,
    Shutdown,
}

/// Persistent pure-Rust Discord Rich Presence IPC client over Windows Named Pipe (`\\.\pipe\discord-ipc-0..9`).
/// Keeps the pipe handle persistently open on a dedicated worker thread so Discord NEVER drops the activity!
pub struct DiscordRpc {
    tx: Sender<DiscordCmd>,
    status: Arc<RwLock<DiscordStatus>>,
    session_started_at: u64,
}

impl DiscordRpc {
    pub fn new(initial_client_id: Option<String>) -> Self {
        let cid = initial_client_id
            .map(|s| s.trim().to_string())
            .filter(|s| s.len() >= 15 && s.chars().all(|c| c.is_ascii_digit()))
            .unwrap_or_else(|| DEFAULT_DISCORD_CLIENT_ID.to_string());

        let status = Arc::new(RwLock::new(DiscordStatus {
            enabled: true,
            connected: false,
            username: None,
            client_id: cid.clone(),
            last_error: None,
        }));

        let session_started_at = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);

        let (tx, rx) = mpsc::channel::<DiscordCmd>();
        let st_clone = status.clone();
        std::thread::Builder::new()
            .name("crimson-discord-rpc".to_string())
            .spawn(move || worker_loop(rx, st_clone, cid))
            .ok();

        Self {
            tx,
            status,
            session_started_at,
        }
    }

    pub fn get_status(&self) -> DiscordStatus {
        self.status.read().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn set_enabled(&self, val: bool) {
        let _ = self.tx.send(DiscordCmd::SetEnabled(val));
    }

    pub fn set_client_id(&self, client_id: String) {
        let clean = client_id.trim().to_string();
        let effective = if clean.len() >= 15 && clean.chars().all(|c| c.is_ascii_digit()) {
            clean
        } else {
            DEFAULT_DISCORD_CLIENT_ID.to_string()
        };
        let _ = self.tx.send(DiscordCmd::SetClientId(effective));
    }

    pub fn set_watching(
        &self,
        title: String,
        subtitle: String,
        poster_url: Option<String>,
        elapsed_secs: Option<u64>,
        remaining_secs: Option<u64>,
        paused: bool,
        imdb_id: Option<String>,
        large_text: Option<String>,
    ) {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let started_at = match elapsed_secs {
            Some(el) if el > 0 && now > el => now - el,
            _ => now,
        };
        let ends_at = remaining_secs.filter(|&r| r > 5).map(|r| now + r);
        let _ = self.tx.send(DiscordCmd::SetActivity(ActivityPayload {
            details: title,
            state: subtitle,
            poster_url,
            large_text,
            imdb_id,
            started_at,
            ends_at,
            paused,
            is_watching: true,
        }));
    }

    pub fn set_browsing(
        &self,
        details: String,
        state_text: String,
        poster_url: Option<String>,
        imdb_id: Option<String>,
        large_text: Option<String>,
    ) {
        let _ = self.tx.send(DiscordCmd::SetActivity(ActivityPayload {
            details,
            state: state_text,
            poster_url,
            large_text,
            imdb_id,
            started_at: self.session_started_at,
            ends_at: None,
            paused: false,
            is_watching: false,
        }));
    }

    pub fn clear(&self) {
        let _ = self.tx.send(DiscordCmd::Clear);
    }

    pub fn shutdown(&self) {
        let _ = self.tx.send(DiscordCmd::Shutdown);
    }
}

#[cfg(target_os = "windows")]
fn open_pipe() -> Option<std::fs::File> {
    use std::fs::OpenOptions;
    for i in 0..10 {
        let path = format!(r"\\.\pipe\discord-ipc-{i}");
        if let Ok(f) = OpenOptions::new().read(true).write(true).open(&path) {
            return Some(f);
        }
    }
    None
}

#[cfg(not(target_os = "windows"))]
fn open_pipe() -> Option<std::fs::File> {
    None
}

fn send_frame(pipe: &mut std::fs::File, opcode: u32, payload: &Value) -> std::io::Result<(u32, Option<Value>)> {
    let bytes = payload.to_string().into_bytes();
    let len = bytes.len() as u32;
    pipe.write_all(&opcode.to_le_bytes())?;
    pipe.write_all(&len.to_le_bytes())?;
    pipe.write_all(&bytes)?;
    pipe.flush()?;

    let mut hdr = [0u8; 8];
    pipe.read_exact(&mut hdr)?;
    let rop = u32::from_le_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]);
    let rlen = u32::from_le_bytes([hdr[4], hdr[5], hdr[6], hdr[7]]) as usize;
    if rlen > 0 && rlen < 131_072 {
        let mut buf = vec![0u8; rlen];
        pipe.read_exact(&mut buf)?;
        let parsed = serde_json::from_slice::<Value>(&buf).ok();
        return Ok((rop, parsed));
    }
    Ok((rop, None))
}

fn connect_and_handshake(client_id: &str) -> Result<(std::fs::File, Option<String>), String> {
    let mut pipe = open_pipe().ok_or_else(|| "Discord masaüstü uygulaması açık değil".to_string())?;
    let handshake = json!({ "v": 1, "client_id": client_id });
    let (op, resp) = send_frame(&mut pipe, 0, &handshake).map_err(|e| format!("IPC okuma/yazma hatası: {e}"))?;
    if op == 2 {
        let msg = resp
            .as_ref()
            .and_then(|v| v.get("message").and_then(|m| m.as_str()))
            .unwrap_or("Geçersiz Client ID");
        return Err(msg.to_string());
    }
    let username = resp.as_ref().and_then(|v| {
        v.pointer("/data/user/global_name")
            .or_else(|| v.pointer("/data/user/username"))
            .and_then(|u| u.as_str())
            .map(|s| s.to_string())
    });
    Ok((pipe, username))
}

fn push_activity(pipe: &mut std::fs::File, act: &ActivityPayload) -> Result<(), String> {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let details = clamp_rpc_str(&act.details, 120);
    let raw_state = if act.is_watching && act.paused {
        format!("Duraklatıldı · {}", act.state)
    } else {
        act.state.clone()
    };
    let state_str = clamp_rpc_str(&raw_state, 120);

    let hover_text = act
        .large_text
        .as_deref()
        .map(|s| s.trim())
        .filter(|s| s.len() >= 2)
        .unwrap_or("Crimson Cinema · Native 4K");

    let mut assets = json!({
        "large_image": CRIMSON_LOGO_URL,
        "large_text": clamp_rpc_str(hover_text, 120)
    });
    if let Some(ref url) = act.poster_url {
        let clean = url.trim();
        if clean.starts_with("https://") && clean.len() < 250 {
            assets["large_image"] = json!(clean);
            assets["small_image"] = json!(CRIMSON_LOGO_URL);
            assets["small_text"] = json!(if act.is_watching && act.paused {
                "Duraklatıldı · Crimson Cinema"
            } else {
                "Crimson Cinema · Rust 4K"
            });
        }
    }

    // name: "Crimson Cinema" + type: 3 = Watching ("Crimson Cinema izliyor") + status_display_type: 2!
    let mut activity = json!({
        "name": "Crimson Cinema",
        "type": 3,
        "status_display_type": 2,
        "details": details,
        "state": state_str,
        "assets": assets
    });

    // Attach clickable IMDb link button whenever viewing or watching a real IMDb title (tt...)!
    if let Some(ref raw_tt) = act.imdb_id {
        let tt = raw_tt.split(':').next().unwrap_or(raw_tt).trim();
        if tt.starts_with("tt") && tt.len() >= 6 && tt.len() <= 16 {
            activity["buttons"] = json!([
                {
                    "label": "IMDb Sayfası",
                    "url": format!("https://www.imdb.com/title/{tt}/")
                }
            ]);
        }
    }

    if act.is_watching && !act.paused {
        if let Some(end_ts) = act.ends_at {
            activity["timestamps"] = json!({ "start": act.started_at, "end": end_ts });
        } else {
            activity["timestamps"] = json!({ "start": act.started_at });
        }
    } else if !act.is_watching {
        activity["timestamps"] = json!({ "start": act.started_at });
    }

    let pid = std::process::id();
    let frame = json!({
        "cmd": "SET_ACTIVITY",
        "args": { "pid": pid, "activity": activity },
        "nonce": format!("cc-{now}")
    });

    let (op, resp) = send_frame(pipe, 1, &frame).map_err(|e| e.to_string())?;
    if op == 2 {
        return Err(resp.map(|v| v.to_string()).unwrap_or_else(|| "Discord bağlantıyı kapattı".to_string()));
    }
    Ok(())
}

fn send_clear(pipe: &mut std::fs::File) {
    let pid = std::process::id();
    let frame = json!({
        "cmd": "SET_ACTIVITY",
        "args": { "pid": pid, "activity": Value::Null },
        "nonce": "cc-clear"
    });
    let _ = send_frame(pipe, 1, &frame);
}

fn clamp_rpc_str(s: &str, max_chars: usize) -> String {
    let t = s.trim();
    if t.chars().count() < 2 {
        return "Crimson Cinema".to_string();
    }
    t.chars().take(max_chars).collect()
}

fn worker_loop(rx: Receiver<DiscordCmd>, status: Arc<RwLock<DiscordStatus>>, mut client_id: String) {
    let mut enabled = true;
    let mut pipe: Option<std::fs::File> = None;
    let mut last_activity: Option<ActivityPayload> = None;
    let mut dirty = false;

    let update_status = |st: &Arc<RwLock<DiscordStatus>>, en: bool, conn: bool, user: Option<String>, cid: &str, err: Option<String>| {
        if let Ok(mut g) = st.write() {
            g.enabled = en;
            g.connected = conn;
            if user.is_some() || !conn {
                g.username = user;
            }
            g.client_id = cid.to_string();
            g.last_error = err;
        }
    };

    loop {
        // Wake periodically (every 8s) ONLY to auto-connect if Discord wasn't open yet!
        let cmd = match rx.recv_timeout(Duration::from_secs(8)) {
            Ok(c) => Some(c),
            Err(mpsc::RecvTimeoutError::Timeout) => None,
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        };

        if let Some(c) = cmd {
            match c {
                DiscordCmd::Shutdown => {
                    if let Some(ref mut p) = pipe {
                        send_clear(p);
                    }
                    drop(pipe);
                    update_status(&status, false, false, None, &client_id, None);
                    break;
                }
                DiscordCmd::SetEnabled(val) => {
                    enabled = val;
                    if !enabled {
                        if let Some(ref mut p) = pipe {
                            send_clear(p);
                        }
                        pipe = None;
                        dirty = false;
                        update_status(&status, false, false, None, &client_id, None);
                    } else {
                        dirty = true;
                        update_status(&status, true, pipe.is_some(), None, &client_id, None);
                    }
                }
                DiscordCmd::SetClientId(new_id) => {
                    if new_id != client_id {
                        if let Some(ref mut p) = pipe {
                            send_clear(p);
                        }
                        pipe = None;
                        client_id = new_id;
                        dirty = true;
                        update_status(&status, enabled, false, None, &client_id, None);
                    }
                }
                DiscordCmd::Clear => {
                    last_activity = None;
                    dirty = false;
                    if let Some(ref mut p) = pipe {
                        send_clear(p);
                    }
                }
                DiscordCmd::SetActivity(act) => {
                    last_activity = Some(act);
                    dirty = true;
                }
            }
        }

        if !enabled {
            continue;
        }

        let Some(ref act) = last_activity else {
            continue;
        };

        // Ensure persistent pipe connection is open
        if pipe.is_none() {
            match connect_and_handshake(&client_id) {
                Ok((p, user)) => {
                    pipe = Some(p);
                    dirty = true;
                    update_status(&status, true, true, user, &client_id, None);
                }
                Err(err) => {
                    update_status(&status, true, false, None, &client_id, Some(err));
                    continue;
                }
            }
        }

        if !dirty {
            continue;
        }

        // Push activity over the persistent open pipe; if Discord restarted, reconnect once cleanly!
        if let Some(ref mut p) = pipe {
            if let Err(err) = push_activity(p, act) {
                pipe = None;
                if let Ok((mut new_p, user)) = connect_and_handshake(&client_id) {
                    if push_activity(&mut new_p, act).is_ok() {
                        pipe = Some(new_p);
                        dirty = false;
                        update_status(&status, true, true, user, &client_id, None);
                    } else {
                        update_status(&status, true, false, None, &client_id, Some(err));
                    }
                } else {
                    update_status(&status, true, false, None, &client_id, Some(err));
                }
            } else {
                dirty = false;
            }
        }
    }
}
