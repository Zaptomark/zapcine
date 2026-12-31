use qrcode::render::svg;
use qrcode::QrCode;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::net::UdpSocket;
use std::sync::{Arc, Mutex, RwLock};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio::sync::oneshot;

/* ---------------- 1. MOBILE QR WI-FI REMOTE SERVER ---------------- */
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RemoteStatus {
    pub running: bool,
    pub url: String,
    pub qr_svg: String,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct RemoteNowPlaying {
    pub active: bool,
    pub title: String,
    pub subtitle: String,
    pub paused: bool,
    pub time: f64,
    pub duration: f64,
    pub volume: f64,
    pub sub_offset: f64,
}

pub struct MobileRemoteServer {
    status: Arc<RwLock<RemoteStatus>>,
    now_playing: Arc<RwLock<RemoteNowPlaying>>,
    stop_tx: Mutex<Option<oneshot::Sender<()>>>,
}

fn detect_lan_ip() -> String {
    if let Ok(sock) = UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("8.8.8.8:80").is_ok() {
            if let Ok(addr) = sock.local_addr() {
                return addr.ip().to_string();
            }
        }
    }
    "127.0.0.1".to_string()
}

fn render_qr_svg(data: &str) -> String {
    match QrCode::new(data.as_bytes()) {
        Ok(code) => code
            .render::<svg::Color>()
            .min_dimensions(196, 196)
            .dark_color(svg::Color("#ffffff"))
            .light_color(svg::Color("#12121a"))
            .quiet_zone(true)
            .build(),
        Err(_) => String::new(),
    }
}

impl MobileRemoteServer {
    pub fn new() -> Arc<Self> {
        Arc::new(Self {
            status: Arc::new(RwLock::new(RemoteStatus::default())),
            now_playing: Arc::new(RwLock::new(RemoteNowPlaying::default())),
            stop_tx: Mutex::new(None),
        })
    }

    pub fn get_status(&self) -> RemoteStatus {
        self.status.read().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn update_now_playing(&self, np: RemoteNowPlaying) {
        if let Ok(mut g) = self.now_playing.write() {
            *g = np;
        }
    }

    pub fn stop(&self) {
        if let Ok(mut g) = self.stop_tx.lock() {
            if let Some(tx) = g.take() {
                let _ = tx.send(());
            }
        }
        if let Ok(mut st) = self.status.write() {
            *st = RemoteStatus::default();
        }
    }

    pub async fn start(self: &Arc<Self>, app: AppHandle) -> Result<RemoteStatus, String> {
        if let Ok(st) = self.status.read() {
            if st.running {
                return Ok(st.clone());
            }
        }

        let listener = TcpListener::bind("0.0.0.0:0")
            .await
            .map_err(|e| format!("Kumanda portu açılamadı: {e}"))?;
        let port = listener.local_addr().map(|a| a.port()).unwrap_or(0);
        let ip = detect_lan_ip();
        let url = format!("http://{ip}:{port}");
        let qr_svg = render_qr_svg(&url);

        let info = RemoteStatus {
            running: true,
            url,
            qr_svg,
            port,
        };
        if let Ok(mut st) = self.status.write() {
            *st = info.clone();
        }

        let (tx, mut rx) = oneshot::channel::<()>();
        if let Ok(mut g) = self.stop_tx.lock() {
            *g = Some(tx);
        }

        let np_ref = self.now_playing.clone();
        let st_ref = self.status.clone();
        tauri::async_runtime::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut rx => {
                        break;
                    }
                    accept_res = listener.accept() => {
                        let Ok((socket, _)) = accept_res else { continue };
                        let app_c = app.clone();
                        let np_c = np_ref.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = handle_remote_http(socket, app_c, np_c).await;
                        });
                    }
                }
            }
            if let Ok(mut st) = st_ref.write() {
                st.running = false;
            }
        });

        Ok(info)
    }
}

const REMOTE_HTML: &str = r##"<!DOCTYPE html>
<html lang="tr">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no" />
<title>Crimson Cinema Kumanda</title>
<style>
*{box-sizing:border-box;margin:0;padding:0;-webkit-tap-highlight-color:transparent}
body{background:#09090d;color:#f4f4f8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;min-height:100vh;padding:18px 16px 32px;display:flex;flex-direction:column;gap:14px;max-width:460px;margin:0 auto}
.brand{display:flex;align-items:center;justify-content:space-between}
.brand h1{font-size:17px;font-weight:900;letter-spacing:1.4px}
.brand h1 span{color:#dc1a28}
.pill{font-size:11px;font-weight:700;padding:4px 10px;border-radius:99px;background:rgba(220,26,40,.18);border:1px solid rgba(220,26,40,.45);color:#fda4af}
.card{background:#13131b;border:1px solid rgba(255,255,255,.08);border-radius:18px;padding:16px}
.np-title{font-size:16px;font-weight:800;margin-bottom:4px}
.np-sub{font-size:12.5px;color:#9ca3af;margin-bottom:10px}
.bar{height:5px;background:rgba(255,255,255,.12);border-radius:99px;overflow:hidden}
.bar-fill{height:100%;background:#dc1a28;width:0%;transition:width .3s}
.times{display:flex;justify-content:space-between;font-size:11px;color:#9ca3af;margin-top:5px}
.grid3{display:grid;grid-template-columns:1fr 1.25fr 1fr;gap:10px}
.grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.grid4{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}
button{height:54px;border-radius:14px;border:1px solid rgba(255,255,255,.1);background:#1a1a24;color:#fff;font-size:15px;font-weight:700;cursor:pointer;active:scale(.96)}
button:active{transform:scale(.95);background:#252534}
.primary{background:linear-gradient(135deg,#e50914,#b20710);border-color:#e50914;font-size:20px;height:62px}
.sm{height:42px;font-size:12.5px}
label{font-size:11.5px;color:#9ca3af;font-weight:700;display:block;margin-bottom:8px;text-transform:uppercase;letter-spacing:.7px}
input[type=range]{width:100%;accent-color:#dc1a28;height:6px}
.search-row{display:flex;gap:8px}
.search-row input{flex:1;height:42px;border-radius:12px;border:1px solid rgba(255,255,255,.12);background:#0f0f16;color:#fff;padding:0 12px;font-size:14px;outline:none}
</style>
</head>
<body>
  <div class="brand">
    <h1>CRIMSON <span>CINEMA</span></h1>
    <span class="pill" id="st-badge">Bağlı</span>
  </div>

  <div class="card">
    <div class="np-title" id="np-title">Beklemede</div>
    <div class="np-sub" id="np-sub">Bilgisayarda bir içerik oynatıldığında burada görünür</div>
    <div class="bar"><div class="bar-fill" id="np-fill"></div></div>
    <div class="times"><span id="t-cur">00:00</span><span id="t-tot">00:00</span></div>
  </div>

  <div class="card" style="display:flex;flex-direction:column;gap:12px">
    <div class="grid3">
      <button onclick="send('seek',-10)">↺ 10s</button>
      <button class="primary" id="btn-pp" onclick="send('play_pause')">⏯</button>
      <button onclick="send('seek',10)">10s ↻</button>
    </div>
    <div class="grid3">
      <button class="sm" onclick="send('seek',-30)">-30s</button>
      <button class="sm" onclick="send('fullscreen')">⛶ Tam Ekran</button>
      <button class="sm" onclick="send('seek',30)">+30s</button>
    </div>
    <div class="grid2">
      <button class="sm" onclick="send('xray')">🎬 X-Ray</button>
      <button class="sm" onclick="send('next_ep')">⏭ Sonraki Bölüm</button>
    </div>
  </div>

  <div class="card">
    <label>🔊 Ses Seviyesi (<span id="vol-lbl">100</span>%)</label>
    <input type="range" id="vol-rng" min="0" max="150" value="100" oninput="volChange(this.value)" />
  </div>

  <div class="card">
    <label>💬 Altyazı Senkronu (<span id="sub-lbl">0.0s</span>)</label>
    <div class="grid4">
      <button class="sm" onclick="send('sub_offset',-0.5)">-0.5s</button>
      <button class="sm" onclick="send('sub_offset',-0.1)">-0.1s</button>
      <button class="sm" onclick="send('sub_offset',0.1)">+0.1s</button>
      <button class="sm" onclick="send('sub_offset',0.5)">+0.5s</button>
    </div>
  </div>

  <div class="card">
    <label>🔍 PC'de Ara & Gezin</label>
    <div class="search-row" style="margin-bottom:10px">
      <input id="q-inp" placeholder="Film veya dizi ara..." />
      <button class="sm" style="width:74px" onclick="doSearch()">Ara</button>
    </div>
    <div class="grid4">
      <button class="sm" onclick="send('nav','home')">🏠</button>
      <button class="sm" onclick="send('nav','discover')">🧭</button>
      <button class="sm" onclick="send('nav','library')">📚</button>
      <button class="sm" onclick="send('tv_mode')">📺 TV</button>
    </div>
  </div>

<script>
function fmt(s){s=Math.max(0,Math.floor(s||0));const m=Math.floor(s/60),sc=s%60;return String(m).padStart(2,'0')+':'+String(sc).padStart(2,'0');}
async function send(action,value=null){
  try{await fetch('/api/cmd',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action,value})});}catch{}
}
let vt=null;
function volChange(v){document.getElementById('vol-lbl').textContent=v;clearTimeout(vt);vt=setTimeout(()=>send('volume',Number(v)),80);}
function doSearch(){const q=document.getElementById('q-inp').value.trim();if(q)send('search',q);}
async function poll(){
  try{
    const r=await fetch('/api/state');const d=await r.json();
    document.getElementById('st-badge').textContent=d.active?(d.paused?'Duraklatıldı':'Oynatılıyor'):'Menüde';
    document.getElementById('np-title').textContent=d.title||'Crimson Cinema';
    document.getElementById('np-sub').textContent=d.subtitle||'Bilgisayarda hazır';
    document.getElementById('btn-pp').textContent=d.paused?'▶':'⏸';
    document.getElementById('t-cur').textContent=fmt(d.time);
    document.getElementById('t-tot').textContent=fmt(d.duration);
    document.getElementById('np-fill').style.width=(d.duration>0?Math.min(100,(d.time/d.duration)*100):0)+'%';
    document.getElementById('vol-lbl').textContent=Math.round(d.volume||100);
    document.getElementById('vol-rng').value=Math.round(d.volume||100);
    document.getElementById('sub-lbl').textContent=((d.sub_offset||0)>=0?'+':'')+(d.sub_offset||0).toFixed(1)+'s';
  }catch{document.getElementById('st-badge').textContent='Bağlantı Yok';}
}
poll();setInterval(poll,1500);
</script>
</body>
</html>"##;

async fn handle_remote_http(
    mut socket: tokio::net::TcpStream,
    app: AppHandle,
    np: Arc<RwLock<RemoteNowPlaying>>,
) -> Result<(), String> {
    let mut reader = BufReader::new(&mut socket);
    let mut req_line = String::new();
    if reader.read_line(&mut req_line).await.unwrap_or(0) == 0 {
        return Ok(());
    }
    let parts: Vec<&str> = req_line.split_whitespace().collect();
    if parts.len() < 2 {
        return Ok(());
    }
    let method = parts[0];
    let path = parts[1].split('?').next().unwrap_or("/");

    let mut content_len: usize = 0;
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).await.unwrap_or(0);
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("content-length") {
                content_len = v.trim().parse().unwrap_or(0);
            }
        }
    }

    let mut body_bytes = vec![0u8; content_len.min(16384)];
    if content_len > 0 && content_len <= 16384 {
        let _ = reader.read_exact(&mut body_bytes).await;
    }

    let (status, ctype, resp_body) = match (method, path) {
        ("GET", "/") => ("200 OK", "text/html; charset=utf-8", REMOTE_HTML.to_string()),
        ("GET", "/api/state") => {
            let snap = np.read().map(|g| g.clone()).unwrap_or_default();
            (
                "200 OK",
                "application/json",
                serde_json::to_string(&snap).unwrap_or_else(|_| "{}".into()),
            )
        }
        ("POST", "/api/cmd") => {
            if let Ok(val) = serde_json::from_slice::<Value>(&body_bytes) {
                let _ = app.emit("remote-command", val);
            }
            ("200 OK", "application/json", r#"{"ok":true}"#.to_string())
        }
        _ => ("404 Not Found", "text/plain", "Not Found".to_string()),
    };

    let raw = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {ctype}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\n\r\n{}",
        resp_body.len(),
        resp_body
    );
    let _ = socket.write_all(raw.as_bytes()).await;
    Ok(())
}

/* ---------------- 2. WATCH PARTY REAL-TIME SYNC ENGINE (GLOBAL SSE RELAY) ---------------- */
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct WatchPartyStatus {
    pub active: bool,
    pub room_code: String,
    pub is_host: bool,
    pub username: String,
    pub client_id: String,
}

pub struct WatchPartyEngine {
    http: Client,
    status: Arc<RwLock<WatchPartyStatus>>,
    stop_tx: Mutex<Option<oneshot::Sender<()>>>,
}

impl WatchPartyEngine {
    pub fn new(http: Client) -> Arc<Self> {
        Arc::new(Self {
            http,
            status: Arc::new(RwLock::new(WatchPartyStatus::default())),
            stop_tx: Mutex::new(None),
        })
    }

    pub fn get_status(&self) -> WatchPartyStatus {
        self.status.read().map(|g| g.clone()).unwrap_or_default()
    }

    pub fn leave(&self) {
        let cur = self.get_status();
        if cur.active {
            let http = self.http.clone();
            let code = cur.room_code.clone();
            let user = cur.username.clone();
            let cid = cur.client_id.clone();
            tauri::async_runtime::spawn(async move {
                let _ = publish_wp_msg(&http, &code, json!({ "kind": "leave", "sender": cid, "user": user })).await;
            });
        }
        if let Ok(mut g) = self.stop_tx.lock() {
            if let Some(tx) = g.take() {
                let _ = tx.send(());
            }
        }
        if let Ok(mut st) = self.status.write() {
            *st = WatchPartyStatus::default();
        }
    }

    pub async fn join_or_create(
        self: &Arc<Self>,
        app: AppHandle,
        room_code: Option<String>,
        username: String,
    ) -> Result<WatchPartyStatus, String> {
        self.leave();

        let is_host = room_code.as_deref().map(|s| s.trim().is_empty()).unwrap_or(true);
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis())
            .unwrap_or(0);
        let code = if is_host {
            let n = ((now_ms ^ 0x5A3C) % 9000) + 1000;
            format!("CRIMSON-{n}")
        } else {
            room_code
                .unwrap_or_default()
                .trim()
                .to_uppercase()
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
                .take(24)
                .collect()
        };
        if code.len() < 4 {
            return Err("Geçersiz oda kodu".to_string());
        }

        let client_id = format!("u-{}", now_ms % 1_000_000_000);
        let clean_user = if username.trim().is_empty() {
            "İzleyici".to_string()
        } else {
            username.trim().chars().take(24).collect()
        };

        let st = WatchPartyStatus {
            active: true,
            room_code: code.clone(),
            is_host,
            username: clean_user.clone(),
            client_id: client_id.clone(),
        };
        if let Ok(mut g) = self.status.write() {
            *g = st.clone();
        }

        let (tx, mut rx) = oneshot::channel::<()>();
        if let Ok(mut g) = self.stop_tx.lock() {
            *g = Some(tx);
        }

        let http_c = self.http.clone();
        let code_c = code.clone();
        let cid_c = client_id.clone();
        let user_c = clean_user.clone();

        tauri::async_runtime::spawn(async move {
            let topic = format!("crimson-wp-{}", code_c.to_lowercase());
            let sse_url = format!("https://ntfy.sh/{topic}/sse");
            let mut joined_announced = false;

            loop {
                tokio::select! {
                    _ = &mut rx => break,
                    res = http_c.get(&sse_url).header("Accept", "text/event-stream").send() => {
                        let Ok(mut resp) = res else {
                            tokio::time::sleep(Duration::from_secs(2)).await;
                            continue;
                        };
                        if !joined_announced {
                            joined_announced = true;
                            let _ = publish_wp_msg(&http_c, &code_c, json!({
                                "kind": "join",
                                "sender": cid_c,
                                "user": user_c
                            })).await;
                        }
                        let mut buf = String::new();
                        loop {
                            tokio::select! {
                                _ = &mut rx => return,
                                chunk = resp.chunk() => {
                                    match chunk {
                                        Ok(Some(bytes)) => {
                                            buf.push_str(&String::from_utf8_lossy(&bytes));
                                            while let Some(pos) = buf.find('\n') {
                                                let line = buf[..pos].trim().to_string();
                                                buf.drain(..=pos);
                                                if let Some(data_str) = line.strip_prefix("data:") {
                                                    if let Ok(outer) = serde_json::from_str::<Value>(data_str.trim()) {
                                                        if let Some(msg_str) = outer.get("message").and_then(|v| v.as_str()) {
                                                            if let Ok(inner) = serde_json::from_str::<Value>(msg_str) {
                                                                if inner.get("sender").and_then(|v| v.as_str()) != Some(cid_c.as_str()) {
                                                                    let _ = app.emit("watchparty-event", inner);
                                                                }
                                                            }
                                                        }
                                                    }
                                                }
                                            }
                                        }
                                        _ => break,
                                    }
                                }
                            }
                        }
                        tokio::time::sleep(Duration::from_secs(2)).await;
                    }
                }
            }
        });

        Ok(st)
    }

    pub async fn broadcast(&self, mut payload: Value) -> Result<(), String> {
        let st = self.get_status();
        if !st.active {
            return Err("Aktif Watch Party odası yok".to_string());
        }
        if let Some(obj) = payload.as_object_mut() {
            obj.insert("sender".to_string(), json!(st.client_id));
            obj.insert("user".to_string(), json!(st.username));
        }
        publish_wp_msg(&self.http, &st.room_code, payload).await
    }
}

async fn publish_wp_msg(http: &Client, room_code: &str, payload: Value) -> Result<(), String> {
    let topic = format!("crimson-wp-{}", room_code.to_lowercase());
    let url = format!("https://ntfy.sh/{topic}");
    http.post(&url)
        .body(payload.to_string())
        .timeout(Duration::from_secs(5))
        .send()
        .await
        .map_err(|e| e.to_string())?;
    Ok(())
}
