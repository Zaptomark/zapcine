import { api } from './api.js';
import {
  state, escHtml, toast, fmtTime, persistConfig, saveJsonKey,
  renderTopbarAvatar, playUiSound, switchProfile, loadPersistentState,
} from './store.js';

export function closeModal() {
  const root = document.getElementById('modal-root');
  if (root) {
    root.classList.add('hidden');
    root.innerHTML = '';
  }
}

function showModal(innerHtml, widthPx = 680) {
  const root = document.getElementById('modal-root');
  if (!root) return null;
  root.innerHTML = `<div class="modal-card" style="width:${widthPx}px">${innerHtml}</div>`;
  root.classList.remove('hidden');
  root.onclick = (e) => { if (e.target === root) closeModal(); };
  return root.querySelector('.modal-card');
}

/* ---------------- 0. CRIMSON ACCOUNT & ZERO-KNOWLEDGE E2EE VAULT MODAL ---------------- */
function evaluatePasswordStrength(pw) {
  const s = String(pw || '');
  let score = 0;
  if (s.length >= 10) score++;
  if (s.length >= 14) score++;
  if (/[a-z]/.test(s) && /[A-Z]/.test(s)) score++;
  if (/\d/.test(s)) score++;
  if (/[^A-Za-z0-9]/.test(s)) score++;
  const ok = s.length >= 10 && /[a-z]/.test(s) && /[A-Z]/.test(s) && /\d/.test(s);
  const label = !s ? 'En az 10 karakter, büyük/küçük harf ve rakam'
    : !ok ? 'Zayıf — en az 10 karakter, büyük harf, küçük harf ve rakam gerekli'
    : score >= 5 ? 'Çok Güçlü (Argon2id + AES-256-GCM)'
    : score >= 4 ? 'Güçlü'
    : 'Kabul Edilebilir';
  const color = !s ? 'var(--text-dim)' : !ok ? '#fda4af' : score >= 4 ? '#34d399' : '#fbbf24';
  return { score, ok, label, color, pct: Math.min(100, score * 20) };
}

function fmtSyncTime(unixSec) {
  if (!unixSec) return 'Henüz eşitlenmedi';
  try {
    return new Date(unixSec * 1000).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' });
  } catch {
    return String(unixSec);
  }
}

export async function openCrimsonAccountModal(callbacks) {
  const status = await api.accountStatus().catch(() => ({ signed_in: false }));
  state.crimsonAccount = status;
  let tab = status.signed_in ? 'manage' : 'register'; // 'register' | 'login' | 'file' | 'manage'
  let mode = status.mode && status.mode !== 'none' ? status.mode : 'github_gist'; // 'github_gist' | 'server' | 'local'
  let savedServerUrl = localStorage.getItem('cc_sync_server_url') || '';

  const modeLabel = (m) => m === 'github_gist' ? 'GitHub Özel Kasa (Gizli Gist)'
    : m === 'server' ? 'ZapCine Bulut Sunucusu (HTTPS)'
    : 'Yerel Şifreli Kasa (Çevrimdışı)';

  const render = () => {
    const acc = state.crimsonAccount || { signed_in: false };

    if (acc.signed_in && tab !== 'file') {
      const card = showModal(`
        <div class="modal-head">
          <div>
            <div style="font-size:18px;font-weight:800;display:flex;align-items:center;gap:8px">
              <span>ZapCine Hesabı · @${escHtml(acc.username)}</span>
              <span class="sbadge rd">E2EE Aktif</span>
            </div>
            <div style="font-size:12px;color:var(--text-muted);margin-top:2px">
              ${escHtml(modeLabel(acc.mode))} · ${escHtml(acc.cipher_spec || 'AES-256-GCM')} · ${escHtml(acc.kdf_spec || 'Argon2id')} · ${acc.dpapi_protected ? 'Windows DPAPI Korumalı' : 'Yerel Kasa'}
            </div>
          </div>
          <button class="icon-btn" id="m-close">✕</button>
        </div>
        <div class="modal-body" style="gap:12px">
          <div class="bento-tabs">
            <button class="bento-tab active" data-acc-tab="manage">Hesap & Bulut Kasa</button>
            <button class="bento-tab" data-acc-tab="file">.zcvault Dosya Yedek</button>
          </div>

          <div class="cc-row" style="border-color:rgba(16,185,129,0.35);background:rgba(16,185,129,0.06)">
            <div class="cc-row-info">
              <div class="cc-row-title">Uçtan Uca Şifreli Bulut Kasa · Sürüm #${acc.rev || 1}</div>
              <div class="cc-row-desc">
                Son eşitleme: <b>${escHtml(fmtSyncTime(acc.last_sync_at))}</b>
                ${acc.server_url ? ` · Sunucu: ${escHtml(acc.server_url)}` : ''}
                ${acc.gist_id ? ` · Gizli Gist: ${escHtml(acc.gist_id.slice(0, 10))}…` : ''}
              </div>
            </div>
            <button class="btn btn-primary btn-sm" id="acc-sync-auto">Şimdi Eşitle</button>
          </div>

          <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
            <button class="btn btn-soft btn-sm" id="acc-sync-push" style="justify-content:center">Buluta Şifreli Yükle ↑</button>
            <button class="btn btn-sm" id="acc-sync-pull" style="justify-content:center">Buluttan Geri Yükle ↓</button>
          </div>

          <div class="cc-row">
            <div class="cc-row-info">
              <div class="cc-row-title">Otomatik Arka Plan Eşitleme</div>
              <div class="cc-row-desc">Ayarlar, kurulu eklentiler, kitaplık ve Canlı TV favorileri değiştiğinde 15 sn sonra sessizce şifrelenip eşitlenir.</div>
            </div>
            <label class="toggle-switch">
              <input type="checkbox" id="acc-auto-sync" ${acc.auto_sync !== false ? 'checked' : ''} />
              <span class="toggle-slider"></span>
            </label>
          </div>

          <div class="cc-row">
            <div class="cc-row-info">
              <div class="cc-row-title">Kişisel API Anahtarlarını Kasaya Dahil Et (E2EE)</div>
              <div class="cc-row-desc">TMDB, Real-Debrid, Trakt ve çeviri anahtarların yalnızca kendi cihaz anahtarınla şifrelenerek taşınır.</div>
            </div>
            <label class="toggle-switch">
              <input type="checkbox" id="acc-inc-sec" ${acc.include_secrets !== false ? 'checked' : ''} />
              <span class="toggle-slider"></span>
            </label>
          </div>

          <div style="font-size:11.5px;color:var(--text-dim);line-height:1.5;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,0.03);border:1px solid var(--border)">
            <b>Zero-Knowledge Güvenlik:</b> Parolan ve kasa anahtarın asla cihazından dışarı çıkmaz. Buluta yalnızca AES-256-GCM şifreli kişisel yapılandırma zarfı gönderilir; telifli içerik veya medya dosyası saklanmaz.
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;padding-top:6px;border-top:1px solid var(--border)">
            <button class="btn btn-sm" id="acc-logout" style="color:#fda4af">Oturumu Kapat</button>
            <button class="btn btn-sm" id="acc-done">Kapat</button>
          </div>
        </div>
      `, 580);

      card.querySelector('#m-close').onclick = closeModal;
      card.querySelector('#acc-done').onclick = closeModal;
      card.querySelectorAll('[data-acc-tab]').forEach(b => {
        b.onclick = () => { tab = b.dataset.accTab; render(); };
      });
      const runSync = async (dir, btn) => {
        const old = btn.textContent;
        btn.disabled = true;
        btn.textContent = 'Şifreleniyor...';
        try {
          const res = await api.accountSync(dir);
          state.crimsonAccount = await api.accountStatus().catch(() => state.crimsonAccount);
          if (res.action === 'pulled') {
            await loadPersistentState();
            const lib = await api.getLibrary().catch(() => []);
            if (Array.isArray(lib)) state.library = lib;
            callbacks?.refreshActiveView?.();
          }
          toast(res.message || 'Eşitleme tamamlandı');
          render();
        } catch (err) {
          toast('Eşitleme hatası: ' + err);
          btn.disabled = false;
          btn.textContent = old;
        }
      };
      card.querySelector('#acc-sync-auto').onclick = (e) => runSync('auto', e.currentTarget);
      card.querySelector('#acc-sync-push').onclick = (e) => runSync('push', e.currentTarget);
      card.querySelector('#acc-sync-pull').onclick = (e) => runSync('pull', e.currentTarget);
      card.querySelector('#acc-auto-sync').onchange = async (e) => {
        state.crimsonAccount = await api.accountUpdatePrefs(null, e.target.checked);
        toast(e.target.checked ? 'Otomatik şifreli eşitleme açıldı' : 'Otomatik eşitleme kapatıldı');
      };
      card.querySelector('#acc-inc-sec').onchange = async (e) => {
        state.crimsonAccount = await api.accountUpdatePrefs(e.target.checked, null);
        toast(e.target.checked ? 'Kişisel API anahtarları şifreli kasaya dahil edilecek' : 'Kişisel API anahtarları kasadan hariç tutulacak');
      };
      card.querySelector('#acc-logout').onclick = async () => {
        await api.accountLogout();
        state.crimsonAccount = await api.accountStatus().catch(() => ({ signed_in: false }));
        toast('ZapCine Hesabı oturumu kapatıldı (yerel verilerin korundu)');
        callbacks?.refreshActiveView?.();
        tab = 'login';
        render();
      };
      return;
    }

    if (tab === 'file') {
      const card = showModal(`
        <div class="modal-head">
          <div>
            <div style="font-size:18px;font-weight:800">Taşınabilir Şifreli Kasa (.zcvault)</div>
            <div style="font-size:12px;color:var(--text-muted)">Sunucusuz, çevrimdışı AES-256-GCM + Argon2id şifreli yedek oluştur veya yeni bilgisayara yükle.</div>
          </div>
          <button class="icon-btn" id="m-close">✕</button>
        </div>
        <div class="modal-body" style="gap:14px">
          <div class="bento-tabs">
            ${acc.signed_in
              ? `<button class="bento-tab" data-acc-tab="manage">Hesap & Bulut Kasa</button>`
              : `<button class="bento-tab" data-acc-tab="register">Hesap Oluştur</button><button class="bento-tab" data-acc-tab="login">Giriş Yap</button>`}
            <button class="bento-tab active" data-acc-tab="file">.zcvault Dosya Yedek</button>
          </div>

          <div class="cc-row" style="flex-direction:column;align-items:stretch;gap:10px">
            <div class="cc-row-title">1. Şifreli .zcvault Dosyası Dışa Aktar</div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
              <input class="text-input" id="vf-exp-user" value="${escHtml(acc.username || '')}" placeholder="Kullanıcı adı (ör: sinema)..." />
              <input class="text-input" id="vf-exp-pass" type="password" placeholder="Güçlü parola (min 10 krk)..." />
            </div>
            <button class="btn btn-primary btn-sm" id="vf-exp-btn" style="align-self:flex-end">Şifrele & .zcvault İndir</button>
          </div>

          <div class="cc-row" style="flex-direction:column;align-items:stretch;gap:10px">
            <div class="cc-row-title">2. Şifreli .zcvault Dosyasından Geri Yükle</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap">
              <input class="text-input" id="vf-imp-pass" type="password" style="flex:1;min-width:200px" placeholder="Kasa parolanı gir..." />
              <input type="file" id="vf-imp-file" accept=".zcvault,.ccvault,.json" style="display:none" />
              <button class="btn btn-soft btn-sm" id="vf-imp-btn">.zcvault Seç & Geri Yükle</button>
            </div>
          </div>
        </div>
      `, 560);

      card.querySelector('#m-close').onclick = closeModal;
      card.querySelectorAll('[data-acc-tab]').forEach(b => {
        b.onclick = () => { tab = b.dataset.accTab; render(); };
      });
      card.querySelector('#vf-exp-btn').onclick = async () => {
        const u = card.querySelector('#vf-exp-user').value.trim();
        const p = card.querySelector('#vf-exp-pass').value;
        try {
          const vaultStr = await api.accountExportVault(u, p, true);
          const blob = new Blob([vaultStr], { type: 'application/json' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = `zapcine-vault-${u || 'backup'}-${new Date().toISOString().slice(0, 10)}.zcvault`;
          a.click();
          setTimeout(() => URL.revokeObjectURL(url), 1000);
          toast('AES-256-GCM şifreli .zcvault yedeği indirildi');
        } catch (err) {
          toast('Şifreleme hatası: ' + err);
        }
      };
      const fileInp = card.querySelector('#vf-imp-file');
      card.querySelector('#vf-imp-btn').onclick = () => {
        if (!card.querySelector('#vf-imp-pass').value) return toast('Önce kasa parolasını girin');
        fileInp.click();
      };
      fileInp.onchange = (e) => {
        const f = e.target.files?.[0];
        if (!f) return;
        const reader = new FileReader();
        reader.onload = async () => {
          try {
            const pass = card.querySelector('#vf-imp-pass').value;
            const res = await api.accountImportVault(String(reader.result || ''), pass);
            await loadPersistentState();
            const lib = await api.getLibrary().catch(() => []);
            if (Array.isArray(lib)) state.library = lib;
            callbacks?.refreshActiveView?.();
            closeModal();
            toast(`@${res.username} kasası çözüldü — ${res.keys_restored} veri grubu geri yüklendi`);
          } catch (err) {
            toast('Çözme hatası: ' + err);
          }
        };
        reader.readAsText(f);
        e.target.value = '';
      };
      return;
    }

    const isReg = tab === 'register';
    const card = showModal(`
      <div class="modal-head">
        <div>
          <div style="font-size:18px;font-weight:800">${isReg ? 'ZapCine Hesabı Oluştur' : 'ZapCine Hesabına Giriş Yap'}</div>
          <div style="font-size:12px;color:var(--text-muted);margin-top:2px">
            Eklentilerin, ayarların, kitaplığın ve izleme geçmişin cihazında <b>Argon2id + AES-256-GCM</b> ile şifrelenir.
          </div>
        </div>
        <button class="icon-btn" id="m-close">✕</button>
      </div>
      <form class="modal-body" id="crimson-acc-form" style="gap:12px">
        <div class="bento-tabs">
          <button type="button" class="bento-tab ${isReg ? 'active' : ''}" data-acc-tab="register">Hesap Oluştur</button>
          <button type="button" class="bento-tab ${!isReg ? 'active' : ''}" data-acc-tab="login">Giriş Yap</button>
          <button type="button" class="bento-tab" data-acc-tab="file">.zcvault Dosya</button>
        </div>

        <div style="display:flex;flex-direction:column;gap:6px">
          <label style="font-size:11.5px;font-weight:700;color:var(--text-muted)">BULUT SENKRONİZASYON ALTYAPISI</label>
          <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px">
            ${[
              ['github_gist', 'GitHub Özel Kasa', 'Ücretsiz · Sunucusuz'],
              ['server', 'Bulut Sunucusu', 'Kendi HTTPS Worker'],
              ['local', 'Yerel Kasa', 'Yalnızca Bu Cihaz'],
            ].map(([mId, mTitle, mSub]) => `
              <button type="button" class="shader-card ${mode === mId ? 'active' : ''}" data-acc-mode="${mId}" style="padding:9px 10px;text-align:left">
                <div style="font-size:12.5px;font-weight:700">${mTitle}</div>
                <div style="font-size:10.5px;color:var(--text-muted);margin-top:2px">${mSub}</div>
              </button>
            `).join('')}
          </div>
        </div>

        <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
          <div style="display:flex;flex-direction:column;gap:5px">
            <label style="font-size:12px;font-weight:700;color:var(--text-muted)">Kullanıcı Adı veya E-posta</label>
            <input class="text-input" id="acc-user" required placeholder="ornek_kullanici" autocomplete="username" />
          </div>
          <div style="display:flex;flex-direction:column;gap:5px">
            <label style="font-size:12px;font-weight:700;color:var(--text-muted)">Ana Şifreleme Parolası</label>
            <input class="text-input" id="acc-pass" type="password" required placeholder="${isReg ? 'En az 10 krk (Aa1...)' : '••••••••••'}" autocomplete="${isReg ? 'new-password' : 'current-password'}" />
          </div>
        </div>

        ${isReg ? `
          <div style="display:flex;flex-direction:column;gap:4px">
            <div style="height:4px;border-radius:99px;background:rgba(255,255,255,0.08);overflow:hidden">
              <div id="acc-pw-bar" style="height:100%;width:0%;background:#fda4af;transition:width .2s,background .2s"></div>
            </div>
            <div id="acc-pw-hint" style="font-size:11px;color:var(--text-dim)">En az 10 karakter, büyük harf, küçük harf ve rakam zorunludur.</div>
          </div>
        ` : ''}

        ${mode === 'github_gist' ? `
          <div style="display:flex;flex-direction:column;gap:5px">
            <div style="display:flex;justify-content:space-between;align-items:center">
              <label style="font-size:12px;font-weight:700;color:var(--text-muted)">GitHub Token (Yalnızca 'gist' izni)</label>
              <button type="button" class="btn btn-sm" id="acc-open-gh-tok" style="height:24px;font-size:11px;padding:0 8px">Token Oluştur ↗</button>
            </div>
            <input class="text-input" id="acc-gh-tok" type="password" required placeholder="ghp_... veya github_pat_..." />
            <div style="font-size:11px;color:var(--text-dim)">Kasan yalnızca senin gizli GitHub Gist'inde <b>AES-256-GCM şifreli</b> saklanır. Sunucu maliyeti $0, telif/gizlilik riski 0.</div>
          </div>
        ` : ''}

        ${mode === 'server' ? `
          <div style="display:flex;flex-direction:column;gap:5px">
            <label style="font-size:12px;font-weight:700;color:var(--text-muted)">Zero-Knowledge Sync Sunucusu (HTTPS)</label>
            <input class="text-input" id="acc-srv-url" required value="${escHtml(savedServerUrl)}" placeholder="https://zapcine-sync.senin-alanin.workers.dev" />
            <div style="font-size:11px;color:var(--text-dim)">Repondaki <code>sync-server/</code> Cloudflare Worker'ını 2 dakikada ücretsiz kurup adresini buraya girebilirsin.</div>
          </div>
        ` : ''}

        ${isReg ? `
          <label class="cc-row" style="cursor:pointer;padding:10px 12px">
            <div class="cc-row-info">
              <div class="cc-row-title" style="font-size:12.5px">Kişisel API Anahtarlarını (TMDB / Trakt / RD) Şifreli Kasaya Dahil Et</div>
              <div class="cc-row-desc" style="font-size:11px">Anahtarlar yalnızca senin parolanla AES-256-GCM şifrelenerek saklanır.</div>
            </div>
            <input type="checkbox" id="acc-reg-secrets" checked style="accent-color:var(--crimson);width:17px;height:17px" />
          </label>
        ` : ''}

        <div style="font-size:11px;color:var(--text-dim);line-height:1.45;padding:8px 10px;border-radius:10px;background:rgba(255,255,255,0.03);border:1px solid var(--border)">
          <b>Güvenlik Protokolü:</b> Argon2id (64 MB) · HKDF-SHA256 anahtar ayrımı · AES-256-GCM · Windows DPAPI yerel oturum kilidi · Brute-force hız sınırlayıcı. Parolanı unutursan Zero-Knowledge gereği kimse kurtaramaz.
        </div>

        <div id="acc-err" style="font-size:12px;color:#fda4af;display:none"></div>
        <div style="display:flex;justify-content:flex-end;gap:10px">
          <button type="button" class="btn btn-sm" id="acc-cancel">Vazgeç</button>
          <button type="submit" class="btn btn-primary btn-sm" id="acc-submit">${isReg ? 'Şifreli Hesap Oluştur' : 'Giriş Yap & Kasayı Çöz'}</button>
        </div>
      </form>
    `, 580);

    card.querySelector('#m-close').onclick = closeModal;
    card.querySelector('#acc-cancel').onclick = closeModal;
    card.querySelectorAll('[data-acc-tab]').forEach(b => {
      b.onclick = () => { tab = b.dataset.accTab; render(); };
    });
    card.querySelectorAll('[data-acc-mode]').forEach(b => {
      b.onclick = () => { mode = b.dataset.accMode; render(); };
    });
    card.querySelector('#acc-open-gh-tok')?.addEventListener('click', () => {
      api.openExternalUrl('https://github.com/settings/tokens/new?scopes=gist&description=ZapCine+Encrypted+Vault').catch(() => {});
    });

    if (isReg) {
      const pwInp = card.querySelector('#acc-pass');
      const bar = card.querySelector('#acc-pw-bar');
      const hint = card.querySelector('#acc-pw-hint');
      pwInp?.addEventListener('input', () => {
        const st = evaluatePasswordStrength(pwInp.value);
        if (bar) { bar.style.width = `${st.pct}%`; bar.style.background = st.color; }
        if (hint) { hint.textContent = st.label; hint.style.color = st.color; }
      });
    }

    card.querySelector('#crimson-acc-form').onsubmit = async (e) => {
      e.preventDefault();
      const btn = card.querySelector('#acc-submit');
      const errEl = card.querySelector('#acc-err');
      errEl.style.display = 'none';

      const user = card.querySelector('#acc-user').value.trim();
      const pass = card.querySelector('#acc-pass').value;
      const srv = mode === 'server' ? (card.querySelector('#acc-srv-url')?.value.trim() || '') : null;
      const ghTok = mode === 'github_gist' ? (card.querySelector('#acc-gh-tok')?.value.trim() || '') : null;
      const incSec = isReg ? Boolean(card.querySelector('#acc-reg-secrets')?.checked) : true;

      if (srv) {
        savedServerUrl = srv;
        localStorage.setItem('cc_sync_server_url', srv);
      }

      btn.disabled = true;
      btn.textContent = isReg ? 'Argon2id Anahtar Türetiliyor...' : 'Kasa Çözülüyor...';
      try {
        if (isReg) {
          const st = await api.accountRegister(user, pass, mode, srv, ghTok, incSec);
          state.crimsonAccount = st;
          toast(`ZapCine Hesabı oluşturuldu (@${st.username}) — ayarların & eklentilerin şifrelenip kaydedildi`);
          callbacks?.refreshActiveView?.();
          tab = 'manage';
          render();
        } else {
          const res = await api.accountLogin(user, pass, mode, srv, ghTok);
          state.crimsonAccount = res.status;
          await loadPersistentState();
          const lib = await api.getLibrary().catch(() => []);
          if (Array.isArray(lib)) state.library = lib;
          callbacks?.refreshActiveView?.();
          toast(`Hoş geldin @${res.status.username}! ${res.keys_restored} şifreli veri grubu geri yüklendi`);
          closeModal();
        }
      } catch (err) {
        errEl.textContent = String(err);
        errEl.style.display = 'block';
        btn.disabled = false;
        btn.textContent = isReg ? 'Şifreli Hesap Oluştur' : 'Giriş Yap & Kasayı Çöz';
      }
    };
  };

  render();
}

/* ---------------- 1. OPTIONAL STREMIO IMPORT BRIDGE MODAL ---------------- */
export function openLoginModal(onLoggedIn) {
  const card = showModal(`
    <div class="modal-head">
      <div>
        <div style="font-size:18px;font-weight:800">Stremio'dan İçe Aktar (Opsiyonel Köprü)</div>
        <div style="font-size:12px;color:var(--text-muted)">ZapCine hesap olmadan tamamen yerel çalışır. İstersen mevcut Stremio eklentilerini ve izleme geçmişini tek seferde yerel SQLite veritabanına aktarabilir, ardından bağlantıyı güvenle kesebilirsin.</div>
      </div>
      <button class="icon-btn" id="m-close">✕</button>
    </div>
    <form class="modal-body" id="login-form">
      <div style="display:flex;flex-direction:column;gap:6px">
        <label style="font-size:12px;font-weight:700;color:var(--text-muted)">Stremio E-posta</label>
        <input class="text-input" type="email" id="login-email" required placeholder="ornek@gmail.com" />
      </div>
      <div style="display:flex;flex-direction:column;gap:6px">
        <label style="font-size:12px;font-weight:700;color:var(--text-muted)">Şifre</label>
        <input class="text-input" type="password" id="login-pass" required placeholder="••••••••" />
      </div>
      <div id="login-err" style="font-size:12.5px;color:#fda4af;display:none"></div>
      <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:6px">
        <button type="button" class="btn btn-sm" id="login-cancel">Vazgeç</button>
        <button type="submit" class="btn btn-primary btn-sm" id="login-submit">İçe Aktar & Bağlan</button>
      </div>
    </form>
  `, 480);

  card.querySelector('#m-close').onclick = closeModal;
  card.querySelector('#login-cancel').onclick = closeModal;
  card.querySelector('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    const btn = card.querySelector('#login-submit');
    const errEl = card.querySelector('#login-err');
    btn.disabled = true;
    btn.textContent = 'İçe aktarılıyor...';
    errEl.style.display = 'none';
    try {
      const email = card.querySelector('#login-email').value.trim();
      const pass = card.querySelector('#login-pass').value;
      const sess = await api.login(email, pass);
      state.session = sess;
      const [addons, lib] = await Promise.all([
        api.getCachedAddons().catch(() => []),
        api.getLibrary().catch(() => []),
      ]);
      state.addons = Array.isArray(addons) ? addons : [];
      state.library = Array.isArray(lib) ? lib : [];
      renderTopbarAvatar();
      closeModal();
      toast(`İçe aktarma tamamlandı! ${state.addons.length} eklenti ve kitaplık yerel veritabanına kaydedildi.`);
      onLoggedIn?.();
    } catch (err) {
      errEl.textContent = String(err);
      errEl.style.display = 'block';
      btn.disabled = false;
      btn.textContent = 'İçe Aktar & Bağlan';
    }
  };
}

/* ---------------- 2. CRIMSON KONTROL MERKEZİ (Alt+C, 4 Tabs) ---------------- */
const MODULES_LIST = [
  ['autoTrSub', 'Altyazı', 'Otomatik TR Altyazı & Senkron Hafızası', 'Bölüm açılınca en uyumlu TR altyazıyı yükler, dizi senkron ayarını hatırlar.'],
  ['dualSub', 'Altyazı', 'Çift Altyazı & Kelime Çeviri', 'Stüdyo içinde 2. dil (EN) ve duraklatınca kelimeye tıkla-çevir.'],
  ['liveTranslate', 'Altyazı', 'Canlı EN → TR Otomatik Çeviri', 'TR altyazı yoksa İngilizce altyazıyı anlık Türkçeye çevirir.'],
  ['cleanSdh', 'Altyazı', 'SDH & Reklam Temizleyici', '[müzik], (efekt) ve site reklamı satırlarını otomatik temizler.'],
  ['upNext', 'Oynatıcı', 'Sonraki Bölüm Geri Sayım', 'Bölüm sonu yaklaşınca sağ altta Netflix tarzı geri sayım kartı.'],
  ['cinemaZoom', 'Oynatıcı', 'Sinema Zoom / 21:9 Kırpma', 'Oynatıcıda Shift+Z ile siyah bantları doldur.'],
  ['nightComfort', 'Oynatıcı', 'Gece Konforu & Diyalog Boost', 'Göz yormayan gece modu ve %135 net diyalog ses profili.'],
  ['speedChip', 'Oynatıcı', 'Hız Çipi & Basılı Tut 2× (X)', 'Tek tık 1x–2x hız seçimi ve X tuşuna basılı tutunca geçici 2x.'],
  ['sleepTimer', 'Oynatıcı', 'Akıllı Uyku Zamanlayıcısı', 'Süre veya bölüm sonunda sesi yumuşakça kısarak duraklatır.'],
  ['liveEndTime', 'Oynatıcı', 'Canlı Bitiş Saati Göstergesi', 'Detayda ve oynatıcıda içeriğin saat kaçta biteceğini gösterir.'],
  ['sceneBookmarks', 'Oynatıcı', 'Sahne Yer İmi & Favori Anlar', 'İzlerken Shift+B veya An butonuyla sahne saniyesini notla kaydet.'],
  ['resumeDock', 'Ana Sayfa', 'Yüzen Devam Et Mini Barı', 'Ana sayfanın altında son kaldığın içeriğe tek tıkla dönme barı.'],
  ['hoverCards', 'Ana Sayfa', 'Hover Önizleme Kartları', 'Afiş üzerinde 0.65s bekleyince IMDb, özet ve hızlı buton kartı.'],
  ['roulette', 'Ana Sayfa', 'Bugün Ne İzlesem? (Rulet)', 'Tür ve minimum IMDb puanına göre akıllı rastgele öneri seçici.'],
  ['collectionsRow', 'Ana Sayfa', 'Özel Koleksiyon Satırları', 'Kendi yerel listelerini oluştur ve Ana Sayfa\'da satır olarak gör.'],
  ['airingStrip', 'Ana Sayfa', 'Yaklaşan Yeni Bölümler Şeridi', 'Takip ettiğin dizilerin sonraki bölüm geri sayım şeridi.'],
  ['forYouRow', 'Ana Sayfa', 'Zevkine Göre Seçtiklerimiz', 'İzleme geçmişine göre yerel öneri satırı.'],
  ['episodeHeatmap', 'Detay', 'Dizi Bölüm IMDb Isı Haritası', 'Tüm sezon ve bölümlerin renk kodlu IMDb puan tablosu.'],
  ['franchiseGuide', 'Detay', 'Seri / Evren Rehberi', 'Bir serinin tüm filmlerini kronolojik sırayla listeler.'],
  ['cinemaDiary', 'Detay', 'Sinema Günlüğü & PNG Kart', 'İçeriklere 1–10 puan/yorum ver, şık PNG İzledim Kartı indir.'],
  ['castExplorer', 'Detay', 'Oyuncu & Yönetmen Keşfi', 'Detayda oyuncu adına tıklayınca diğer yapımlarını listele.'],
  ['quickPlay', 'Kaynaklar', 'Tek Tıkla Hızlı İzle', 'En iyi RD+ / yüksek kaliteli kaynağı tek tıkla doğrudan başlat.'],
  ['autoSkipIntro', 'Oynatıcı', 'Otomatik İntro Atlama (Binge Modu)', 'TheIntroDB verisi gelince 1.5 sn yumuşak geri sayımla introyu otomatik atlar.'],
  ['turkishSynopsis', 'Detay', 'Türkçe Özet & Türler (Otomatik)', 'Ana Sayfa, Hover Kart, Detay ve bölüm açıklamalarını otomatik Türkçe gösterir.'],
  ['xrayOnPause', 'Oynatıcı', 'Prime Tarzı X-Ray Oyuncu Paneli', 'İzlerken O tuşu veya X-Ray butonuyla fotoğraflı oyuncu kadrosu ve özet açar.'],
  ['seekThumbnails', 'Oynatıcı', 'Netflix Kare Önizlemesi (Scrubbing)', 'İlerleme çubuğunda gezinirken o saniyedeki gerçek video karesini gösterir.'],
  ['autoPreloadNext', 'Oynatıcı', 'Sonraki Bölümü Arka Planda Ön-İndir (Opsiyonel)', 'Açıkken dizide %25 geçilince sonraki bölümü arka planda indirip 0 sn yüklemeyle hazırlar.'],
  ['discordRpc', 'Sistem', 'Discord Rich Presence', 'İzlediğin film/diziyi ve bölüm bilgisini canlı Discord profilinde gösterir.'],
  ['liveTv', 'Sistem', 'Canlı TV / M3U Oynatıcı Modülü (Opsiyonel)', 'Sol menüde kendi yasal .m3u / .m3u8 yayın listelerini oynatabileceğin opsiyonel Canlı TV sekmesini açar/kapatır.'],
  ['closeToTray', 'Sistem', 'Kapatınca Sistem Tepsisine Küçült', 'Pencereyi kapattığında arka planda tek ZapCine tepsi simgesinde bekler.'],
  ['gamepadMode', 'Kontrol', 'Gamepad / Koltuk Modu (Xbox & PS5)', 'Oyun koluyla arayüzde gezinme ve oynatıcıyı yönetme.'],
  ['ambilight', 'Atmosfer', 'Dinamik Ortam Işığı (Ambilight)', 'Aktif içeriğin türüne göre üst kenarda hafif dinamik sinema ışığı.'],
  ['uiSounds', 'Atmosfer', 'Minimal Arayüz Sesleri (PS5)', 'Geçişlerde ve tıklamalarda ultra yumuşak WebAudio efektleri.'],
];

const PALETTES = [
  ['netflix', 'Netflix Kırmızısı', '#e50914'],
  ['bordo', 'Koyu Bordo', '#9f1239'],
  ['cherry', 'Kiraz Kızılı', '#c81e3a'],
  ['ruby', 'Kan Yakutu', '#b91c3a'],
];

export async function openControlCenter(callbacks, activeTab = 'modules') {
  const health = await api.systemHealth().catch(() => ({}));
  const card = showModal(`
    <div class="modal-head">
      <div style="display:flex;align-items:center;gap:10px">
        <span style="font-size:19px;font-weight:900">ZapCine Kontrol Merkezi</span>
        <span class="sbadge q4k">v4.0 RUST</span>
      </div>
      <button class="icon-btn" id="m-close">✕</button>
    </div>
    <div class="modal-tabs">
      <button class="modal-tab ${activeTab === 'modules' ? 'active' : ''}" data-ctab="modules">🎛 Modüller & Tema</button>
      <button class="modal-tab ${activeTab === 'rows' ? 'active' : ''}" data-ctab="rows">📐 Ana Sayfa Satırları</button>
      <button class="modal-tab ${activeTab === 'stats' ? 'active' : ''}" data-ctab="stats">📊 İstatistik & Anlar</button>
      <button class="modal-tab ${activeTab === 'diary' ? 'active' : ''}" data-ctab="diary">📖 Günlük & Kelime</button>
      <button class="modal-tab ${activeTab === 'system' ? 'active' : ''}" data-ctab="system">⚙ Sistem & Yedek</button>
    </div>
    <div class="modal-body" id="cc-body"></div>
  `, 700);

  card.querySelector('#m-close').onclick = closeModal;
  card.querySelectorAll('[data-ctab]').forEach(t => {
    t.onclick = () => {
      playUiSound('click');
      openControlCenter(callbacks, t.dataset.ctab);
    };
  });

  const body = card.querySelector('#cc-body');

  if (activeTab === 'modules') {
    body.innerHTML = `
      <div style="font-size:11px;font-weight:800;letter-spacing:1px;color:var(--text-muted);flex-shrink:0">TEMA KIRMIZI TONU (Windows Başlık Çubuğu Dahil)</div>
      <div class="palette-grid">
        ${PALETTES.map(([id, name, hex]) => `
          <button class="palette-card ${state.config.palette === id ? 'active' : ''}" data-pal="${id}">
            <span class="palette-dot" style="background:${hex};box-shadow:0 0 10px ${hex}"></span>
            <span>${name}</span>
          </button>
        `).join('')}
      </div>
      <div style="font-size:11px;font-weight:800;letter-spacing:1px;color:var(--text-muted);margin-top:4px;flex-shrink:0">AKTİF MODÜLLER (${MODULES_LIST.length})</div>
      ${MODULES_LIST.map(([key, cat, title, desc]) => `
        <div class="cc-row">
          <div class="cc-row-info">
            <div class="cc-row-title"><span class="cc-row-cat">${cat}</span><span>${title}</span></div>
            <div class="cc-row-desc">${desc}</div>
          </div>
          <label class="toggle-switch">
            <input type="checkbox" data-mod-key="${key}" ${state.config[key] ? 'checked' : ''} />
            <span class="toggle-slider"></span>
          </label>
        </div>
      `).join('')}
    `;

    body.querySelectorAll('[data-pal]').forEach(btn => {
      btn.onclick = async () => {
        playUiSound('click');
        state.config.palette = btn.dataset.pal;
        await persistConfig();
        openControlCenter(callbacks, 'modules');
      };
    });
    body.querySelectorAll('[data-mod-key]').forEach(inp => {
      inp.onchange = async () => {
        state.config[inp.dataset.modKey] = inp.checked;
        await persistConfig();
        callbacks.refreshActiveView?.();
      };
    });
  } else if (activeTab === 'rows') {
    const labels = {
      cw: '▶ Kaldığın Yerden Devam Et',
      queue: '🍿 İzleme Sırası (Maraton Kuyruğu)',
      airing: '📅 Yaklaşan Yeni Bölümler',
      collections: '📁 Özel Koleksiyonlarım',
      'pop-movies': '🔥 Top 10 Popüler Filmler',
      'pop-series': '📺 Top 10 Popüler Diziler',
      'for-you': '✨ Zevkine Göre Seçtiklerimiz',
      'top-movies': '★ En Yüksek IMDb Filmler',
      'top-series': '★ En Yüksek IMDb Diziler',
    };
    const defaultOrder = Object.keys(labels);
    let order = Array.isArray(state.config.homeRowOrder) && state.config.homeRowOrder.length
      ? [...new Set([...state.config.homeRowOrder, ...defaultOrder])]
      : [...defaultOrder];
    const hidden = new Set(state.config.hiddenHomeRows || []);

    body.innerHTML = `
      <div style="font-size:12.5px;color:var(--text-muted)">Ana Sayfa satırlarının sırasını ↑/↓ ile değiştir veya istemediğin satırları gizle.</div>
      ${order.map((k, idx) => `
        <div class="cc-row">
          <div class="cc-row-info">
            <div class="cc-row-title">${escHtml(labels[k] || k)}</div>
          </div>
          <div style="display:flex;gap:6px;align-items:center">
            <button class="icon-btn" style="width:28px;height:28px" data-row-move="${idx}" data-dir="-1" ${idx === 0 ? 'disabled' : ''}>↑</button>
            <button class="icon-btn" style="width:28px;height:28px" data-row-move="${idx}" data-dir="1" ${idx === order.length - 1 ? 'disabled' : ''}>↓</button>
            <label class="toggle-switch">
              <input type="checkbox" data-row-vis="${k}" ${!hidden.has(k) ? 'checked' : ''} />
              <span class="toggle-slider"></span>
            </label>
          </div>
        </div>
      `).join('')}
      <button class="btn btn-sm" id="rows-reset" style="align-self:flex-start">↺ Varsayılan Sıraya Dön</button>
    `;
    body.querySelectorAll('[data-row-move]').forEach(btn => {
      btn.onclick = async () => {
        const i = Number(btn.dataset.rowMove);
        const j = i + Number(btn.dataset.dir);
        if (j < 0 || j >= order.length) return;
        [order[i], order[j]] = [order[j], order[i]];
        state.config.homeRowOrder = order;
        await persistConfig();
        callbacks.refreshActiveView?.();
        openControlCenter(callbacks, 'rows');
      };
    });
    body.querySelectorAll('[data-row-vis]').forEach(inp => {
      inp.onchange = async () => {
        const k = inp.dataset.rowVis;
        if (inp.checked) hidden.delete(k);
        else hidden.add(k);
        state.config.hiddenHomeRows = [...hidden];
        await persistConfig();
        callbacks.refreshActiveView?.();
      };
    });
    body.querySelector('#rows-reset').onclick = async () => {
      state.config.homeRowOrder = [...defaultOrder];
      state.config.hiddenHomeRows = [];
      await persistConfig();
      callbacks.refreshActiveView?.();
      openControlCenter(callbacks, 'rows');
    };
  } else if (activeTab === 'stats') {
    const hrs = ((state.watchStats.totalMinutes || 0) / 60).toFixed(1);
    const topGenres = Object.entries(state.watchStats.genreCounts || {})
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5);
    body.innerHTML = `
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px;flex-shrink:0">
        <div class="cc-row" style="flex-direction:column;align-items:flex-start;gap:4px">
          <span style="font-size:11px;color:var(--text-muted)">TOPLAM İZLEME</span>
          <span style="font-size:22px;font-weight:900;color:var(--crimson)">${hrs} sa</span>
        </div>
        <div class="cc-row" style="flex-direction:column;align-items:flex-start;gap:4px">
          <span style="font-size:11px;color:var(--text-muted)">İZLENEN YAPIM</span>
          <span style="font-size:22px;font-weight:900">${(state.watchStats.watchedIds || []).length}</span>
        </div>
        <div class="cc-row" style="flex-direction:column;align-items:flex-start;gap:4px">
          <span style="font-size:11px;color:var(--text-muted)">SAHNE ANLARI</span>
          <span style="font-size:22px;font-weight:900">${state.bookmarks.length}</span>
        </div>
      </div>
      ${topGenres.length ? `<div class="cc-row"><div class="cc-row-info"><div class="cc-row-title">Favori Türlerin</div><div class="cc-row-desc">${topGenres.map(([g, c]) => `${g} (${c})`).join(' · ')}</div></div></div>` : ''}
      <div style="font-size:11px;font-weight:800;letter-spacing:1px;color:var(--text-muted);flex-shrink:0">KAYITLI SAHNE ANLARI (Shift+B)</div>
      ${!state.bookmarks.length
        ? `<div class="cc-row"><div class="cc-row-desc">Henüz kayıtlı sahne anın yok. İzlerken Shift+B veya An butonuna basarak kaydedebilirsin.</div></div>`
        : state.bookmarks.map(b => `
          <div class="cc-row">
            <div class="cc-row-info">
              <div class="cc-row-title">${escHtml(b.name)} ${b.season ? `S${b.season}E${b.episode}` : ''} <span class="sbadge q4k">${fmtTime(b.time)}</span></div>
              <div class="cc-row-desc">${escHtml(b.note)} · ${escHtml(b.date)}</div>
            </div>
            <button class="btn btn-sm" data-bm-open="${escHtml(b.mediaId)}" data-bm-type="${escHtml(b.type)}">Aç</button>
            <button class="icon-btn" style="width:30px;height:30px" data-bm-del="${escHtml(b.id)}">✕</button>
          </div>
        `).join('')}
    `;
    body.querySelectorAll('[data-bm-open]').forEach(b => {
      b.onclick = () => { closeModal(); callbacks.openDetail(b.dataset.bmType, b.dataset.bmOpen); };
    });
    body.querySelectorAll('[data-bm-del]').forEach(b => {
      b.onclick = async () => {
        state.bookmarks = state.bookmarks.filter(x => x.id !== b.dataset.bmDel);
        await saveJsonKey('cc_bookmarks', state.bookmarks);
        openControlCenter(callbacks, 'stats');
      };
    });
  } else if (activeTab === 'diary') {
    const entries = Object.values(state.diary || {}).sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    body.innerHTML = `
      <div style="display:flex;align-items:center;justify-content:space-between;flex-shrink:0">
        <span style="font-size:11px;font-weight:800;letter-spacing:1px;color:var(--text-muted)">SİNEMA GÜNLÜĞÜ (${entries.length})</span>
      </div>
      ${!entries.length
        ? `<div class="cc-row"><div class="cc-row-desc">Henüz puanladığın içerik yok. Detay ekranından "★ Puanla" ile günlüğüne ekle.</div></div>`
        : entries.map(d => `
          <div class="cc-row">
            <div class="cc-row-info">
              <div class="cc-row-title">${escHtml(d.name)} <span class="imdb-pill">★ ${d.rating}/10</span></div>
              <div class="cc-row-desc">${escHtml(d.note || 'Not yok')} · ${escHtml(d.date || '')}</div>
            </div>
            <button class="btn btn-soft btn-sm" data-png-id="${escHtml(d.id)}">🖼 PNG Kart</button>
          </div>
        `).join('')}

      <div style="display:flex;align-items:center;justify-content:space-between;margin-top:8px;flex-shrink:0">
        <span style="font-size:11px;font-weight:800;letter-spacing:1px;color:var(--text-muted)">KİŞİSEL KELİME DEFTERİ (${state.vocab.length})</span>
        ${state.vocab.length ? `<button class="btn btn-primary btn-sm" id="cc-export-csv">📥 Anki CSV İndir</button>` : ''}
      </div>
      ${!state.vocab.length
        ? `<div class="cc-row"><div class="cc-row-desc">İzlerken çift altyazıyı açıp duraklatarak İngilizce kelimelere tıklayıp defterine kaydedebilirsin.</div></div>`
        : state.vocab.slice(0, 30).map((v, i) => `
          <div class="cc-row">
            <div class="cc-row-info">
              <div class="cc-row-title">${escHtml(v.word)} → <span style="color:#fda4af">${escHtml(v.translation)}</span></div>
              <div class="cc-row-desc">${escHtml(v.context || '')}</div>
            </div>
            <button class="icon-btn" style="width:28px;height:28px" data-vocab-del="${i}">✕</button>
          </div>
        `).join('')}
    `;
    body.querySelectorAll('[data-png-id]').forEach(btn => {
      btn.onclick = () => exportWatchedCardPng(state.diary[btn.dataset.pngId]);
    });
    body.querySelector('#cc-export-csv')?.addEventListener('click', () => {
      const csv = 'Word,Translation,Context,Date\n' + state.vocab.map(v =>
        [v.word, v.translation, v.context, v.date].map(x => `"${String(x || '').replace(/"/g, '""')}"`).join(',')
      ).join('\n');
      downloadBlob(csv, 'crimson-vocab-anki.csv', 'text/csv;charset=utf-8');
      toast('Anki CSV indirildi!');
    });
    body.querySelectorAll('[data-vocab-del]').forEach(btn => {
      btn.onclick = async () => {
        state.vocab.splice(Number(btn.dataset.vocabDel), 1);
        await saveJsonKey('cc_vocab', state.vocab);
        openControlCenter(callbacks, 'diary');
      };
    });
  } else if (activeTab === 'system') {
    body.innerHTML = `
      <div class="cc-row">
        <div class="cc-row-info">
          <div class="cc-row-title">Rust + Tauri v2 + libmpv Çekirdek Durumu</div>
          <div class="cc-row-desc">
            Sürüm: <b>${escHtml(health.version || '1.0.0-rust')}</b> · SQLite Boyut: <b>${escHtml(health.dbKb || '0')} KB</b><br/>
            libmpv-2.dll: <b>${health.libmpvReady ? 'Hazır ✓' : 'Eksik'}</b> · P2P Sunucu: <b>${health.localServerOnline ? 'Çevrimiçi ✓' : 'Beklemede'}</b>
          </div>
        </div>
      </div>
      <div class="cc-row">
        <div class="cc-row-info">
          <div class="cc-row-title">Tek Tık JSON Yedek & Geri Yükle</div>
          <div class="cc-row-desc">Koleksiyonların, sinema günlüğün, sahne anların, kelime defterin ve tema ayarların (Stremio şifren hariç!) güvenle yedeklenir.</div>
        </div>
        <div style="display:flex;gap:8px">
          <button class="btn btn-primary btn-sm" id="cc-backup-dl">📥 Yedek İndir</button>
          <button class="btn btn-sm" id="cc-backup-ul">📤 Geri Yükle</button>
        </div>
      </div>
    `;
    body.querySelector('#cc-backup-dl').onclick = async () => {
      const data = await api.dbExportBackup();
      downloadBlob(JSON.stringify(data, null, 2), `zapcine-backup-${new Date().toISOString().slice(0, 10)}.json`, 'application/json');
      toast('JSON yedeği indirildi!');
    };
    body.querySelector('#cc-backup-ul').onclick = () => document.getElementById('backup-file-input')?.click();
  }
}

/* ---------------- 3. KOMUT PALETİ (Ctrl+K) ---------------- */
export function openCommandPalette(callbacks) {
  const card = showModal(`
    <div class="modal-head" style="padding:14px 18px">
      <input class="text-input" id="cmd-input" style="width:100%;border:none;background:transparent;font-size:15px" placeholder="Film/dizi ara veya komut yaz (rulet, tema, ayarlar, eklentiler)..." />
    </div>
    <div class="modal-body" id="cmd-results" style="max-height:420px;padding:10px 14px"></div>
  `, 580);

  const inp = card.querySelector('#cmd-input');
  const resEl = card.querySelector('#cmd-results');
  const staticCmds = [
    { label: '🎲 Bugün Ne İzlesem? (Rulet)', run: () => { closeModal(); openRouletteModal(callbacks); } },
    { label: '👥 Profil Değiştir (Kim İzliyor?)', run: () => { closeModal(); openProfileSwitcherModal(callbacks); } },
    { label: '📅 Yayın Takvimi (Yaklaşan Bölümler)', run: () => { closeModal(); callbacks.navigate('calendar'); } },
    { label: '🎛 Crimson Kontrol Merkezi (Alt+C)', run: () => { closeModal(); openControlCenter(callbacks); } },
    { label: '🧩 Eklentiler & Mağaza', run: () => { closeModal(); callbacks.navigate('addons'); } },
    { label: '⚙ Ayarlar & GLSL Shaders', run: () => { closeModal(); callbacks.navigate('settings'); } },
    { label: '📁 Kitaplık & Çevrimdışı İndirilenler', run: () => { closeModal(); callbacks.navigate('library'); } },
    { label: '🧭 Keşfet Katalogları', run: () => { closeModal(); callbacks.navigate('discover'); } },
  ];

  let searchTimer = null;
  const renderList = (cmds, media = []) => {
    resEl.innerHTML = [
      ...cmds.map((c, i) => `<div class="sub-item" data-cmd-i="${i}" style="font-size:13px;font-weight:700">${escHtml(c.label)}</div>`),
      ...media.slice(0, 8).map(m => `
        <div class="sub-item" data-m-id="${escHtml(m.id)}" data-m-type="${escHtml(m.type)}" style="display:flex;justify-content:space-between;align-items:center">
          <span style="font-size:13px;font-weight:700">${escHtml(m.name)} <span style="color:var(--text-muted);font-weight:500">(${(m.releaseInfo || '').slice(0, 4)})</span></span>
          ${m.imdbRating ? `<span class="imdb-pill">★ ${escHtml(m.imdbRating)}</span>` : ''}
        </div>
      `),
    ].join('') || `<div style="color:var(--text-muted);font-size:13px;padding:12px">Sonuç yok.</div>`;

    resEl.querySelectorAll('[data-cmd-i]').forEach(el => { el.onclick = () => cmds[Number(el.dataset.cmdI)].run(); });
    resEl.querySelectorAll('[data-m-id]').forEach(el => {
      el.onclick = () => { closeModal(); callbacks.openDetail(el.dataset.mType, el.dataset.mId); };
    });
  };

  renderList(staticCmds);
  setTimeout(() => inp.focus(), 20);
  inp.oninput = () => {
    const q = inp.value.trim().toLowerCase();
    const matched = staticCmds.filter(c => c.label.toLowerCase().includes(q));
    renderList(matched);
    clearTimeout(searchTimer);
    if (q.length >= 2) {
      searchTimer = setTimeout(async () => {
        try {
          const sr = await api.searchAll(q);
          renderList(matched, [...(sr.movies || []).slice(0, 5), ...(sr.series || []).slice(0, 5)]);
        } catch {}
      }, 280);
    }
  };
}

/* ---------------- 4. BUGÜN NE İZLESEM? (RULET) ---------------- */
export function openRouletteModal(callbacks) {
  let rType = 'movie';
  let minImdb = 7.0;
  let picked = null;

  const draw = () => {
    const card = showModal(`
      <div class="modal-head">
        <div style="font-size:18px;font-weight:800">🎲 Bugün Ne İzlesem?</div>
        <button class="icon-btn" id="m-close">✕</button>
      </div>
      <div class="modal-body">
        <div class="filter-bar" style="margin-bottom:0">
          <select class="select-input" id="r-type">
            <option value="movie" ${rType === 'movie' ? 'selected' : ''}>Film</option>
            <option value="series" ${rType === 'series' ? 'selected' : ''}>Dizi</option>
          </select>
          <div style="display:flex;align-items:center;gap:8px;flex:1">
            <span style="font-size:12.5px;color:var(--text-muted)">Min IMDb: <b id="r-imdb-val">${minImdb.toFixed(1)}</b></span>
            <input type="range" id="r-imdb" min="5" max="8.8" step="0.1" value="${minImdb}" style="flex:1;accent-color:var(--crimson)" />
          </div>
          <button class="btn btn-primary btn-sm" id="r-spin">🎲 Çevir!</button>
        </div>

        ${picked ? `
          <div class="cc-row" style="gap:16px;align-items:flex-start">
            <img src="${escHtml(picked.poster || '')}" style="width:110px;border-radius:10px;flex-shrink:0" />
            <div class="cc-row-info">
              <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px">
                <span style="font-size:18px;font-weight:800">${escHtml(picked.name)}</span>
                ${picked.imdbRating ? `<span class="imdb-pill">★ ${escHtml(picked.imdbRating)}</span>` : ''}
              </div>
              <div style="font-size:12px;color:var(--text-muted);margin-bottom:8px">${escHtml((picked.releaseInfo || '').slice(0, 4))} · ${(picked.genres || []).join(', ')}</div>
              <div style="font-size:13px;line-height:1.5;color:#d1d5db;margin-bottom:14px">${escHtml(picked.description || '')}</div>
              <button class="btn btn-primary btn-sm" id="r-open">▶ Detaya Git & İzle</button>
            </div>
          </div>
        ` : `<div style="text-align:center;color:var(--text-muted);padding:24px">Kriterini seç ve "Çevir!" butonuna bas.</div>`}
      </div>
    `, 600);

    card.querySelector('#m-close').onclick = closeModal;
    card.querySelector('#r-type').onchange = (e) => { rType = e.target.value; };
    card.querySelector('#r-imdb').oninput = (e) => {
      minImdb = Number(e.target.value);
      card.querySelector('#r-imdb-val').textContent = minImdb.toFixed(1);
    };
    card.querySelector('#r-spin').onclick = () => {
      const pool = rType === 'movie'
        ? [...(state.catalogCache.popularMovies || []), ...(state.catalogCache.topMovies || [])]
        : [...(state.catalogCache.popularSeries || []), ...(state.catalogCache.topSeries || [])];
      const eligible = pool.filter(x => (parseFloat(x.imdbRating) || 0) >= minImdb);
      if (!eligible.length) return toast('Bu puana uygun yapım bulunamadı');
      picked = eligible[Math.floor(Math.random() * eligible.length)];
      draw();
    };
    card.querySelector('#r-open')?.addEventListener('click', () => {
      closeModal();
      callbacks.openDetail(picked.type || rType, picked.id);
    });
  };
  draw();
}

/* ---------------- 5. SİNEMA GÜNLÜĞÜ + 1080×1350 PNG KART ---------------- */
export function openDiaryModal(meta) {
  const existing = state.diary?.[meta.id] || { rating: 8, note: '' };
  let rating = existing.rating || 8;
  const card = showModal(`
    <div class="modal-head">
      <div style="font-size:18px;font-weight:800">★ Sinema Günlüğü — ${escHtml(meta.name)}</div>
      <button class="icon-btn" id="m-close">✕</button>
    </div>
    <div class="modal-body">
      <div style="display:flex;gap:6px;flex-wrap:wrap">
        ${Array.from({ length: 10 }, (_, i) => i + 1).map(n => `
          <button class="bento-tab ${n === rating ? 'active' : ''}" data-rate="${n}" style="padding:7px 13px">${n}</button>
        `).join('')}
      </div>
      <textarea class="text-input" id="diary-note" style="height:100px;padding:12px;resize:none" placeholder="Bu yapım hakkında kısa sinema notun...">${escHtml(existing.note || '')}</textarea>
      <div style="display:flex;justify-content:space-between;gap:10px">
        <button class="btn btn-soft btn-sm" id="diary-png">🖼 1080×1350 PNG Kart İndir</button>
        <button class="btn btn-primary btn-sm" id="diary-save">Kaydet</button>
      </div>
    </div>
  `, 520);

  card.querySelector('#m-close').onclick = closeModal;
  card.querySelectorAll('[data-rate]').forEach(b => {
    b.onclick = () => {
      rating = Number(b.dataset.rate);
      card.querySelectorAll('[data-rate]').forEach(x => x.classList.toggle('active', Number(x.dataset.rate) === rating));
    };
  });
  const buildEntry = () => ({
    id: meta.id,
    type: meta.type,
    name: meta.name,
    poster: meta.poster || `https://images.metahub.space/poster/medium/${meta.id}/img`,
    imdbRating: meta.imdbRating || '',
    rating,
    note: card.querySelector('#diary-note').value.trim(),
    date: new Date().toISOString().slice(0, 10),
  });
  card.querySelector('#diary-save').onclick = async () => {
    state.diary[meta.id] = buildEntry();
    await saveJsonKey('cc_diary', state.diary);
    toast(`Günlüğüne kaydedildi: ★ ${rating}/10`);
    closeModal();
  };
  card.querySelector('#diary-png').onclick = () => exportWatchedCardPng(buildEntry());
}

function exportWatchedCardPng(entry) {
  if (!entry) return;
  const c = document.createElement('canvas');
  c.width = 1080;
  c.height = 1350;
  const ctx = c.getContext('2d');
  const grad = ctx.createLinearGradient(0, 0, 1080, 1350);
  grad.addColorStop(0, '#1c060c');
  grad.addColorStop(0.55, '#09090d');
  grad.addColorStop(1, '#120509');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, 1080, 1350);

  ctx.strokeStyle = '#e50914';
  ctx.lineWidth = 6;
  ctx.strokeRect(42, 42, 996, 1266);

  ctx.fillStyle = '#e50914';
  ctx.font = '800 32px Segoe UI, sans-serif';
  ctx.fillText('CRIMSON CINEMA · İZLEDİM KARTI', 84, 120);

  ctx.fillStyle = '#ffffff';
  ctx.font = '900 58px Segoe UI, sans-serif';
  ctx.fillText(String(entry.name || '').slice(0, 28), 84, 240);

  ctx.fillStyle = '#f5c518';
  ctx.font = '900 96px Segoe UI, sans-serif';
  ctx.fillText(`★ ${entry.rating}/10`, 84, 410);

  ctx.fillStyle = '#d1d5db';
  ctx.font = '500 34px Segoe UI, sans-serif';
  const noteLines = (entry.note || 'ZapCine ile izlendi.').match(/.{1,42}/g) || [];
  noteLines.slice(0, 6).forEach((ln, i) => ctx.fillText(ln, 84, 540 + i * 54));

  ctx.fillStyle = '#9ca3af';
  ctx.font = '600 28px Segoe UI, sans-serif';
  ctx.fillText(entry.date || new Date().toISOString().slice(0, 10), 84, 1230);

  const a = document.createElement('a');
  a.href = c.toDataURL('image/png');
  a.download = `crimson-card-${String(entry.name || 'film').replace(/[^a-z0-9]/gi, '_')}.png`;
  a.click();
  toast('🖼 1080×1350 PNG İzledim Kartı indirildi!');
}

/* ---------------- 6. EPISODE IMDB HEATMAP ---------------- */
export function openHeatmapModal(meta, onPickEpisode) {
  const videos = (meta.videos || []).filter(v => Number(v.season || 0) > 0);
  const bySeason = {};
  for (const v of videos) {
    (bySeason[Number(v.season)] ||= []).push(v);
  }
  const seasons = Object.keys(bySeason).map(Number).sort((a, b) => a - b);

  const card = showModal(`
    <div class="modal-head">
      <div>
        <div style="font-size:18px;font-weight:800">📊 Bölüm IMDb Isı Haritası — ${escHtml(meta.name)}</div>
        <div style="font-size:12px;color:var(--text-muted)">Herhangi bir bölüme tıklayarak kaynaklarını açabilirsin.</div>
      </div>
      <button class="icon-btn" id="m-close">✕</button>
    </div>
    <div class="modal-body heatmap-table">
      ${seasons.map(s => {
        const eps = bySeason[s].sort((a, b) => Number(a.episode ?? a.number) - Number(b.episode ?? b.number));
        return `
          <div class="hm-row">
            <span style="width:62px;font-size:12px;font-weight:800;color:var(--text-muted)">Sezon ${s}</span>
            ${eps.map(ep => {
              const num = Number(ep.episode ?? ep.number);
              const r = parseFloat(ep.rating);
              const cls = isNaN(r) ? '' : r >= 8.5 ? 'hm-great' : r >= 7.5 ? 'hm-good' : r >= 6.5 ? 'hm-mid' : 'hm-low';
              return `<button class="hm-cell ${cls}" data-hm-s="${s}" data-hm-e="${num}" title="S${s}E${num} ${escHtml(ep.name || '')}"><span>${isNaN(r) ? '—' : r.toFixed(1)}</span><span style="font-size:9px;opacity:0.75">E${num}</span></button>`;
            }).join('')}
          </div>
        `;
      }).join('')}
    </div>
  `, 740);

  card.querySelector('#m-close').onclick = closeModal;
  card.querySelectorAll('[data-hm-s]').forEach(btn => {
    btn.onclick = () => {
      closeModal();
      onPickEpisode(Number(btn.dataset.hmS), Number(btn.dataset.hmE));
    };
  });
}

/* ---------------- 7. FRANCHISE GUIDE & CAST EXPLORER ---------------- */
export async function openFranchiseModal(meta, callbacks) {
  const baseQuery = String(meta.name || '').split(/[:\-–—]/)[0].trim();
  const card = showModal(`
    <div class="modal-head">
      <div style="font-size:18px;font-weight:800">🎬 Seri / Evren Rehberi — ${escHtml(baseQuery)}</div>
      <button class="icon-btn" id="m-close">✕</button>
    </div>
    <div class="modal-body" id="fr-body"><div style="color:var(--text-muted)">Seri filmleri kronolojik sırayla aranıyor...</div></div>
  `, 620);
  card.querySelector('#m-close').onclick = closeModal;
  try {
    const res = await api.searchAll(baseQuery);
    const items = (res?.movies || [])
      .filter(m => String(m.name || '').toLowerCase().includes(baseQuery.toLowerCase()))
      .sort((a, b) => parseInt(a.releaseInfo || '9999', 10) - parseInt(b.releaseInfo || '9999', 10));
    const body = card.querySelector('#fr-body');
    body.innerHTML = items.length
      ? items.map((m, i) => `
        <div class="cc-row" style="cursor:pointer" data-open-id="${escHtml(m.id)}">
          <span class="sbadge q4k">#${i + 1}</span>
          <img src="${escHtml(m.poster || '')}" style="width:42px;height:62px;object-fit:cover;border-radius:7px" />
          <div class="cc-row-info">
            <div class="cc-row-title">${escHtml(m.name)} ${m.id === meta.id ? '<span class="sbadge rd">Şu an</span>' : ''}</div>
            <div class="cc-row-desc">${escHtml((m.releaseInfo || '').slice(0, 4))} ${m.imdbRating ? `· ★ ${m.imdbRating}` : ''}</div>
          </div>
        </div>
      `).join('')
      : `<div style="color:var(--text-muted)">Bu seri için başka yapım bulunamadı.</div>`;
    body.querySelectorAll('[data-open-id]').forEach(r => {
      r.onclick = () => { closeModal(); callbacks.openDetail('movie', r.dataset.openId); };
    });
  } catch (e) {
    card.querySelector('#fr-body').textContent = 'Yüklenemedi: ' + e;
  }
}

export async function openCastModal(personName, callbacks, imdbNameId = null) {
  const card = showModal(`
    <div class="modal-head">
      <div style="font-size:18px;font-weight:800" id="cast-modal-title">${escHtml(personName)} — Filmografi</div>
      <button class="icon-btn" id="m-close">✕</button>
    </div>
    <div class="modal-body" id="cast-body" style="gap:12px">
      <div style="color:var(--text-muted);font-size:13px">IMDb &amp; TVMaze filmografisi yükleniyor (diziler ve filmler)...</div>
    </div>
  `, 740);
  card.querySelector('#m-close').onclick = closeModal;

  try {
    const data = await api.personFilmography(personName, imdbNameId || null);
    const body = card.querySelector('#cast-body');
    const titleEl = card.querySelector('#cast-modal-title');
    if (titleEl && data?.name) titleEl.textContent = `${data.name} — Filmografi`;

    const knownFor = Array.isArray(data?.known_for) ? data.known_for : [];
    const series = Array.isArray(data?.series) ? data.series : [];
    const movies = Array.isArray(data?.movies) ? data.movies : [];
    const allMap = new Map();
    [...knownFor, ...series, ...movies].forEach(it => { if (it?.id && !allMap.has(it.id)) allMap.set(it.id, it); });
    const allItems = [...allMap.values()];

    let activeTab = series.length && movies.length ? 'featured' : (series.length ? 'series' : 'movies');
    let sortMode = 'popular'; // popular | newest | rating

    const sortList = (list) => {
      const arr = [...list];
      if (sortMode === 'newest') {
        arr.sort((a, b) => (Number(b.year || 0) - Number(a.year || 0)) || (Number(b.rating || 0) - Number(a.rating || 0)));
      } else if (sortMode === 'rating') {
        arr.sort((a, b) => (Number(b.rating || 0) - Number(a.rating || 0)) || (Number(b.votes || 0) - Number(a.votes || 0)));
      }
      return arr;
    };

    const renderBody = () => {
      let items = [];
      if (activeTab === 'featured') {
        const merged = [...knownFor];
        for (const x of [...series, ...movies]) {
          if (!merged.some(k => k.id === x.id)) merged.push(x);
          if (merged.length >= 24) break;
        }
        items = sortMode === 'popular' ? merged : sortList(merged);
      } else if (activeTab === 'series') {
        items = sortList(series);
      } else if (activeTab === 'movies') {
        items = sortList(movies);
      } else {
        items = sortList(allItems);
      }

      const ageStr = data?.birth_year ? `Doğum: ${data.birth_year}` : '';

      body.innerHTML = `
        <div style="display:flex;gap:14px;align-items:flex-start;padding:12px;border-radius:12px;background:rgba(255,255,255,0.035);border:1px solid var(--border)">
          ${data?.photo
            ? `<img src="${escHtml(data.photo)}" alt="${escHtml(data.name || personName)}" style="width:68px;height:96px;object-fit:cover;border-radius:10px;flex-shrink:0;background:rgba(255,255,255,0.06)" onerror="this.style.display='none'" />`
            : `<div style="width:68px;height:96px;border-radius:10px;flex-shrink:0;display:flex;align-items:center;justify-content:center;font-size:26px;font-weight:800;background:rgba(220,26,40,0.2);color:#fda4af">${escHtml((data?.name || personName || '?')[0].toUpperCase())}</div>`}
          <div style="min-width:0;flex:1">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span style="font-size:16px;font-weight:800">${escHtml(data?.name || personName)}</span>
              ${ageStr ? `<span class="sbadge meta">${escHtml(ageStr)}</span>` : ''}
              <span class="sbadge rd">${series.length} Dizi · ${movies.length} Film</span>
            </div>
            ${data?.bio_tr ? `<div style="font-size:12px;line-height:1.5;color:#d1d5db;margin-top:6px">${escHtml(data.bio_tr)}</div>` : ''}
          </div>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap">
          <div class="bento-tabs" style="gap:5px">
            <button type="button" class="bento-tab ${activeTab === 'featured' ? 'active' : ''}" data-ctab="featured" style="padding:5px 11px;font-size:12px">Öne Çıkanlar</button>
            <button type="button" class="bento-tab ${activeTab === 'series' ? 'active' : ''}" data-ctab="series" style="padding:5px 11px;font-size:12px">Diziler (${series.length})</button>
            <button type="button" class="bento-tab ${activeTab === 'movies' ? 'active' : ''}" data-ctab="movies" style="padding:5px 11px;font-size:12px">Filmler (${movies.length})</button>
            <button type="button" class="bento-tab ${activeTab === 'all' ? 'active' : ''}" data-ctab="all" style="padding:5px 11px;font-size:12px">Tümü (${allItems.length})</button>
          </div>
          <div style="display:flex;gap:4px">
            ${[
              ['popular', 'Popüler'],
              ['newest', 'En Yeni'],
              ['rating', 'IMDb ★'],
            ].map(([sk, sl]) => `
              <button type="button" class="btn btn-sm ${sortMode === sk ? 'btn-soft' : ''}" data-csort="${sk}" style="height:26px;padding:0 9px;font-size:11px">${sl}</button>
            `).join('')}
          </div>
        </div>

        ${!items.length ? `
          <div style="color:var(--text-muted);font-size:13px;padding:12px">Bu kategoride yapım bulunamadı.</div>
        ` : `
          <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:8px">
            ${items.map(m => {
              const posterUrl = m.poster || `https://images.metahub.space/poster/small/${m.id}/img`;
              const yrTxt = m.year ? (m.end_year && m.end_year !== m.year ? `${m.year}–${m.end_year}` : `${m.year}`) : '';
              const epTxt = m.media_type === 'series' && m.episodes > 0 ? `${m.episodes} bölüm` : '';
              const ratTxt = m.rating ? `★ ${Number(m.rating).toFixed(1)}` : '';
              const typeTxt = m.media_type === 'series' ? 'Dizi' : 'Film';
              return `
                <div class="cc-row" style="cursor:pointer;padding:8px 10px;gap:10px;align-items:center" data-c-id="${escHtml(m.id)}" data-c-type="${escHtml(m.media_type)}">
                  <img src="${escHtml(posterUrl)}" style="width:44px;height:66px;object-fit:cover;border-radius:7px;flex-shrink:0;background:rgba(255,255,255,0.06)" loading="lazy" onerror="this.style.visibility='hidden'" />
                  <div class="cc-row-info" style="min-width:0;flex:1">
                    <div class="cc-row-title" style="font-size:13px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(m.title)}</div>
                    ${m.character ? `<div style="font-size:11.5px;color:#fda4af;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;margin-top:1px">${escHtml(m.character)}</div>` : ''}
                    <div class="cc-row-desc" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-top:3px">
                      <span class="sbadge ${m.media_type === 'series' ? 'q2k' : 'meta'}" style="font-size:10px;padding:1px 6px">${typeTxt}</span>
                      ${yrTxt ? `<span>${escHtml(yrTxt)}</span>` : ''}
                      ${epTxt ? `<span>· ${escHtml(epTxt)}</span>` : ''}
                      ${ratTxt ? `<span style="color:#fbbf24;font-weight:700">· ${escHtml(ratTxt)}</span>` : ''}
                    </div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `}
      `;

      body.querySelectorAll('[data-ctab]').forEach(btn => {
        btn.onclick = () => { activeTab = btn.dataset.ctab; renderBody(); };
      });
      body.querySelectorAll('[data-csort]').forEach(btn => {
        btn.onclick = () => { sortMode = btn.dataset.csort; renderBody(); };
      });
      body.querySelectorAll('[data-c-id]').forEach(r => {
        r.onclick = () => {
          closeModal();
          callbacks.openDetail(r.dataset.cType, r.dataset.cId);
        };
      });
    };

    renderBody();
  } catch (e) {
    card.querySelector('#cast-body').innerHTML = `<div style="color:#fca5a5;font-size:13px">Filmografi yüklenemedi: ${escHtml(String(e))}</div>`;
  }
}

/* ---------------- 8. COLLECTION PICKER ---------------- */
export function openCollectionPicker(item) {
  const card = showModal(`
    <div class="modal-head">
      <div style="font-size:17px;font-weight:800">📁 Koleksiyona Ekle — ${escHtml(item.name)}</div>
      <button class="icon-btn" id="m-close">✕</button>
    </div>
    <div class="modal-body">
      <div style="display:flex;gap:8px;flex-shrink:0">
        <input class="text-input" id="new-col-name" style="flex:1" placeholder="Yeni koleksiyon oluştur..." />
        <button class="btn btn-primary btn-sm" id="new-col-add">+ Oluştur</button>
      </div>
      ${state.collections.map(c => {
        const has = (c.items || []).some(x => x.id === item.id);
        return `
          <div class="cc-row" style="cursor:pointer" data-pick-col="${escHtml(c.id)}">
            <div class="cc-row-title">📁 ${escHtml(c.name)} (${c.items?.length || 0})</div>
            <span class="sbadge ${has ? 'rd' : 'meta'}">${has ? '✓ Eklendi' : '+ Ekle'}</span>
          </div>
        `;
      }).join('')}
    </div>
  `, 460);

  card.querySelector('#m-close').onclick = closeModal;
  card.querySelector('#new-col-add').onclick = async () => {
    const nm = card.querySelector('#new-col-name').value.trim();
    if (!nm) return;
    state.collections.push({ id: String(Date.now()), name: nm, items: [item] });
    await saveJsonKey('cc_collections', state.collections);
    toast(`"${nm}" koleksiyonuna eklendi!`);
    closeModal();
  };
  card.querySelectorAll('[data-pick-col]').forEach(row => {
    row.onclick = async () => {
      const col = state.collections.find(c => c.id === row.dataset.pickCol);
      if (!col) return;
      col.items ||= [];
      const idx = col.items.findIndex(x => x.id === item.id);
      if (idx >= 0) { col.items.splice(idx, 1); toast(`"${col.name}" listesinden çıkarıldı`); }
      else { col.items.unshift(item); toast(`"${col.name}" listesine eklendi!`); }
      await saveJsonKey('cc_collections', state.collections);
      openCollectionPicker(item);
    };
  });
}

/* ---------------- 9. MULTI-PROFILE SWITCHER ("Kim İzliyor?") ---------------- */
export function openProfileSwitcherModal(callbacks) {
  const colors = ['#dc1a28', '#9f1239', '#e11d48', '#b45309', '#059669', '#2563eb'];
  let editingId = null;

  const draw = () => {
    const editingProf = editingId ? (state.profiles || []).find(x => x.id === editingId) : null;
    const card = showModal(`
      <div class="modal-head">
        <div>
          <div style="font-size:18px;font-weight:800">👥 Kim İzliyor? — Profil Seçimi</div>
          <div style="font-size:12px;color:var(--text-muted)">Ana profil dahil tüm profillerin adını, rengini ve fotoğrafını düzenleyebilirsin.</div>
        </div>
        <button class="icon-btn" id="m-close">✕</button>
      </div>
      <div class="modal-body">
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(145px,1fr));gap:12px">
          ${(state.profiles || []).map(p => {
            const active = p.id === state.activeProfileId;
            const isEd = p.id === editingId;
            const showPhoto = active && (state.avatar || (p.id === 'default' && state.session?.avatar));
            return `
              <div class="store-card" style="align-items:center;text-align:center;cursor:pointer;padding:16px 12px;${active ? 'border-color:var(--crimson);background:var(--crimson-soft)' : ''}${isEd ? ';box-shadow:0 0 0 2px var(--crimson)' : ''}" data-prof-pick="${escHtml(p.id)}">
                <div style="width:58px;height:58px;border-radius:50%;overflow:hidden;background:${escHtml(p.color || '#dc1a28')};display:grid;place-items:center;font-size:24px;font-weight:900;color:#fff;box-shadow:0 8px 20px rgba(0,0,0,0.4)">
                  ${showPhoto ? `<img src="${escHtml(showPhoto)}" style="width:100%;height:100%;object-fit:cover" />` : escHtml((p.name || 'P')[0].toUpperCase())}
                </div>
                <div style="font-size:13.5px;font-weight:700;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${escHtml(p.name)}</div>
                <div style="display:flex;gap:6px;align-items:center">
                  ${active ? `<span class="sbadge q4k">Aktif</span>` : `<span class="sbadge meta">Seç</span>`}
                  <button class="icon-btn" style="width:24px;height:24px;font-size:12px" data-prof-edit="${escHtml(p.id)}" title="Adını & Rengini Düzenle">✎</button>
                  ${p.id !== 'default' ? `<button class="icon-btn" style="width:24px;height:24px;font-size:11px" data-prof-del="${escHtml(p.id)}" title="Sil">✕</button>` : ''}
                </div>
              </div>
            `;
          }).join('')}
        </div>

        ${editingProf ? `
          <div class="cc-row" style="flex-direction:column;align-items:stretch;gap:12px;border-color:var(--crimson-border);background:rgba(220,26,40,0.07)">
            <div style="display:flex;align-items:center;justify-content:space-between">
              <div style="font-size:13px;font-weight:800">✎ Profili Düzenle: ${escHtml(editingProf.name)}</div>
              <button class="icon-btn" style="width:26px;height:26px;font-size:12px" id="edit-prof-cancel">✕</button>
            </div>
            <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
              <input class="text-input" id="edit-prof-name" style="flex:1;min-width:170px" value="${escHtml(editingProf.name)}" placeholder="Profil adı..." />
              <button class="btn btn-primary btn-sm" id="edit-prof-save">✓ Kaydet</button>
            </div>
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
              <div style="display:flex;align-items:center;gap:8px">
                <span style="font-size:12px;color:var(--text-muted)">Renk:</span>
                ${colors.map(c => `
                  <button data-edit-color="${escHtml(c)}" style="width:24px;height:24px;border-radius:50%;background:${escHtml(c)};border:${editingProf.color === c ? '2.5px solid #fff' : '2px solid transparent'};cursor:pointer;transition:transform 0.15s" title="${escHtml(c)}"></button>
                `).join('')}
              </div>
              <button class="btn btn-soft btn-sm" id="edit-prof-photo">📷 Fotoğraf Seç</button>
            </div>
          </div>
        ` : ''}

        <div class="cc-row" style="margin-top:4px">
          <input class="text-input" id="new-prof-name" style="flex:1" placeholder="Yeni profil adı (ör: Misafir, Kardeşim)..." />
          <button class="btn btn-primary btn-sm" id="new-prof-add">+ Profil Ekle</button>
        </div>

        <div style="display:flex;justify-content:space-between;align-items:center;padding-top:6px;border-top:1px solid var(--border);flex-wrap:wrap;gap:8px">
          <span style="font-size:12px;color:var(--text-muted)">
            ${state.crimsonAccount?.signed_in
              ? `ZapCine Hesabı: @${escHtml(state.crimsonAccount.username)} · E2EE #${state.crimsonAccount.rev || 1}`
              : 'ZapCine Hesabı: Bağlı değil (Yerel SQLite)'}
          </span>
          <div style="display:flex;gap:8px">
            <button class="btn btn-primary btn-sm" id="prof-crimson-acc">${state.crimsonAccount?.signed_in ? 'Şifreli Kasa' : 'Hesap Aç / Giriş'}</button>
            <button class="btn btn-sm" id="prof-settings">⚙ Ayarlar</button>
          </div>
        </div>
      </div>
    `, 580);

    card.querySelector('#m-close').onclick = closeModal;
    card.querySelector('#prof-crimson-acc')?.addEventListener('click', () => { closeModal(); callbacks.openAccount?.(); });
    card.querySelector('#prof-settings').onclick = () => { closeModal(); callbacks.navigate('settings'); };

    card.querySelectorAll('[data-prof-pick]').forEach(el => {
      el.onclick = async () => {
        const pid = el.dataset.profPick;
        await switchProfile(pid);
        const prof = state.profiles.find(x => x.id === pid);
        toast(`👤 Profil değişti: ${prof?.name || 'Ana Profil'}`);
        closeModal();
        callbacks.refreshActiveView?.();
      };
    });

    card.querySelectorAll('[data-prof-edit]').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        editingId = btn.dataset.profEdit;
        draw();
        setTimeout(() => {
          const inp = document.getElementById('edit-prof-name');
          inp?.focus();
          inp?.select();
        }, 20);
      };
    });

    if (editingProf) {
      const saveEdit = async () => {
        const nm = card.querySelector('#edit-prof-name')?.value.trim();
        if (!nm) return toast('Profil adı boş olamaz');
        editingProf.name = nm;
        await saveJsonKey('cc_profiles', state.profiles);
        renderTopbarAvatar();
        editingId = null;
        toast(`✓ Profil adı güncellendi: ${nm}`);
        draw();
        if (state.route === 'settings') callbacks.refreshActiveView?.();
      };
      card.querySelector('#edit-prof-save').onclick = saveEdit;
      card.querySelector('#edit-prof-name').onkeydown = (e) => { if (e.key === 'Enter') saveEdit(); };
      card.querySelector('#edit-prof-cancel').onclick = () => { editingId = null; draw(); };
      card.querySelectorAll('[data-edit-color]').forEach(sw => {
        sw.onclick = async () => {
          editingProf.color = sw.dataset.editColor;
          await saveJsonKey('cc_profiles', state.profiles);
          renderTopbarAvatar();
          draw();
        };
      });
      card.querySelector('#edit-prof-photo').onclick = async () => {
        if (state.activeProfileId !== editingProf.id) {
          await switchProfile(editingProf.id);
        }
        document.getElementById('avatar-file-input')?.click();
      };
    }

    card.querySelectorAll('[data-prof-del]').forEach(btn => {
      btn.onclick = async (e) => {
        e.stopPropagation();
        const pid = btn.dataset.profDel;
        state.profiles = state.profiles.filter(x => x.id !== pid);
        await saveJsonKey('cc_profiles', state.profiles);
        if (state.activeProfileId === pid) await switchProfile('default');
        if (editingId === pid) editingId = null;
        draw();
      };
    });

    const addNew = async () => {
      const nm = card.querySelector('#new-prof-name').value.trim();
      if (!nm) return;
      const newP = { id: `p-${Date.now()}`, name: nm, color: colors[state.profiles.length % colors.length] };
      state.profiles.push(newP);
      await saveJsonKey('cc_profiles', state.profiles);
      toast(`✓ "${nm}" profili oluşturuldu!`);
      draw();
    };
    card.querySelector('#new-prof-add').onclick = addNew;
    card.querySelector('#new-prof-name').onkeydown = (e) => { if (e.key === 'Enter') addNew(); };
  };
  draw();
}

function downloadBlob(content, filename, mime) {
  const blob = new Blob([content], { type: mime });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

/* ---------------- 10. MOBILE QR WI-FI REMOTE MODAL (UPDATE 2) ---------------- */
export async function openRemoteModal() {
  const draw = async () => {
    let st = await api.remoteStatus().catch(() => ({ running: false }));
    if (!st.running) {
      st = await api.remoteStart().catch((e) => ({ running: false, err: String(e) }));
    }
    const card = showModal(`
      <div class="modal-head">
        <div>
          <div style="font-size:18px;font-weight:800">📱 Telefonla Kablosuz QR Kumanda</div>
          <div style="font-size:12px;color:var(--text-muted)">Aynı Wi-Fi ağındaki telefondan kamerayla okut, bilgisayara dokunmadan yönet.</div>
        </div>
        <button class="icon-btn" id="m-close">✕</button>
      </div>
      <div class="modal-body" style="align-items:center;text-align:center">
        ${st.running ? `
          <div class="qr-wrap">${st.qr_svg || ''}</div>
          <div style="font-size:15px;font-weight:800;color:#fff;margin-top:4px">${escHtml(st.url)}</div>
          <div style="font-size:12px;color:var(--text-muted);max-width:420px">
            Oynat/Duraklat, ±10s/±30s sarma, ses sürgüsü, altyazı senkronu (±0.1s), X-Ray, TV Modu ve PC'de arama tek dokunuşla telefonunda!
          </div>
          <div style="display:flex;gap:8px;margin-top:4px">
            <button class="btn btn-soft btn-sm" id="rem-copy">📋 Adresi Kopyala</button>
            <button class="btn btn-sm" id="rem-stop" style="color:#fda4af">⏹ Kumandayı Kapat</button>
          </div>
        ` : `
          <div style="color:#fda4af;padding:24px">Kumanda başlatılamadı: ${escHtml(st.err || 'Bilinmeyen hata')}</div>
          <button class="btn btn-primary btn-sm" id="rem-retry">Tekrar Dene</button>
        `}
      </div>
    `, 520);

    card.querySelector('#m-close').onclick = closeModal;
    card.querySelector('#rem-copy')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(st.url).catch(() => {});
      toast('📋 Kumanda adresi kopyalandı!');
    });
    card.querySelector('#rem-stop')?.addEventListener('click', async () => {
      await api.remoteStop().catch(() => {});
      toast('📱 Kablosuz kumanda sunucusu durduruldu');
      closeModal();
    });
    card.querySelector('#rem-retry')?.addEventListener('click', draw);
  };
  await draw();
}

/* ---------------- 11. WATCH PARTY ROOM MODAL (UPDATE 1) ---------------- */
export function openWatchPartyModal(callbacks) {
  const draw = () => {
    const wp = state.watchParty || { active: false, roomCode: '', isHost: false, messages: [] };
    const activeProf = (state.profiles || []).find(p => p.id === state.activeProfileId)?.name || 'İzleyici';
    const card = showModal(`
      <div class="modal-head">
        <div>
          <div style="font-size:18px;font-weight:800">🤝 Watch Party — Birlikte İzle Odası</div>
          <div style="font-size:12px;color:var(--text-muted)">Arkadaşlarınla aynı saniyede oynat, duraklat ve canlı sohbet et (port ayarı gerekmez!).</div>
        </div>
        <button class="icon-btn" id="m-close">✕</button>
      </div>
      <div class="modal-body">
        ${wp.active ? `
          <div class="cc-row" style="border-color:var(--crimson);background:var(--crimson-soft)">
            <div class="cc-row-info">
              <div class="cc-row-title">🟢 Oda Aktif: <span style="font-size:16px;letter-spacing:1.2px">${escHtml(wp.roomCode)}</span></div>
              <div class="cc-row-desc">${wp.isHost ? 'Oda Sahibi sensin — oynat/duraklat ve sarma hareketlerin arkadaşlarına anında iletilir.' : 'Odaya katıldın — oda sahibinin oynat/duraklat komutlarıyla otomatik senkronize olursun.'}</div>
            </div>
            <div style="display:flex;gap:6px">
              <button class="btn btn-soft btn-sm" id="wp-copy-code">📋 Kodu Kopyala</button>
              <button class="btn btn-sm" id="wp-leave-btn" style="color:#fda4af">Odadan Çık</button>
            </div>
          </div>
          <div style="font-size:12px;color:var(--text-muted)">Herhangi bir film veya diziyi başlattığında oynatıcı üst çubuğundaki <b>🤝 Oda</b> butonundan canlı sohbeti açabilirsin.</div>
        ` : `
          <div class="cc-row">
            <div class="cc-row-info">
              <div class="cc-row-title">Yeni Watch Party Odası Kur</div>
              <div class="cc-row-desc">Tek tıkla benzersiz oda kodu oluştur ve arkadaşına gönder.</div>
            </div>
            <button class="btn btn-primary btn-sm" id="wp-create-btn">✨ Oda Kur</button>
          </div>
          <div class="cc-row">
            <input class="text-input" id="wp-join-inp" style="flex:1;text-transform:uppercase" placeholder="Arkadaşının oda kodu (ör: CRIMSON-4821)..." />
            <button class="btn btn-soft btn-sm" id="wp-join-btn">Katıl</button>
          </div>
        `}
      </div>
    `, 560);

    card.querySelector('#m-close').onclick = closeModal;
    card.querySelector('#wp-create-btn')?.addEventListener('click', async () => {
      try {
        const res = await api.wpJoinOrCreate(null, activeProf);
        state.watchParty = { active: true, roomCode: res.room_code, isHost: true, messages: [{ sys: true, text: `✨ Oda kuruldu: ${res.room_code}` }] };
        document.getElementById('btn-watchparty')?.classList.add('active');
        toast(`🤝 Watch Party odası kuruldu: ${res.room_code}`);
        draw();
      } catch (e) { toast('Oda kurulamadı: ' + e); }
    });
    const doJoin = async () => {
      const code = card.querySelector('#wp-join-inp')?.value.trim();
      if (!code) return toast('Lütfen bir oda kodu gir');
      try {
        const res = await api.wpJoinOrCreate(code, activeProf);
        state.watchParty = { active: true, roomCode: res.room_code, isHost: false, messages: [{ sys: true, text: `🤝 Odaya katıldın: ${res.room_code}` }] };
        document.getElementById('btn-watchparty')?.classList.add('active');
        toast(`🤝 Odaya katıldın: ${res.room_code}`);
        draw();
      } catch (e) { toast('Katılınamadı: ' + e); }
    };
    card.querySelector('#wp-join-btn')?.addEventListener('click', doJoin);
    card.querySelector('#wp-join-inp')?.addEventListener('keydown', (e) => { if (e.key === 'Enter') doJoin(); });
    card.querySelector('#wp-copy-code')?.addEventListener('click', () => {
      navigator.clipboard?.writeText(wp.roomCode).catch(() => {});
      toast(`📋 Oda kodu kopyalandı: ${wp.roomCode}`);
    });
    card.querySelector('#wp-leave-btn')?.addEventListener('click', async () => {
      await api.wpLeave();
      state.watchParty = { active: false, roomCode: '', isHost: false, messages: [] };
      document.getElementById('btn-watchparty')?.classList.remove('active');
      toast('Watch Party odasından çıkıldı');
      draw();
    });
  };
  draw();
}

/* ---------------- 12. MARATHON WATCH QUEUE MODAL (UPDATE E) ---------------- */
export function openQueueModal(callbacks) {
  const draw = () => {
    const q = state.watchQueue || [];
    const card = showModal(`
      <div class="modal-head">
        <div>
          <div style="font-size:18px;font-weight:800">🍿 İzleme Sırası (Maraton Kuyruğu)</div>
          <div style="font-size:12px;color:var(--text-muted)">Biri bitince 10 saniye geri sayımla sıradaki filme otomatik geçer.</div>
        </div>
        <button class="icon-btn" id="m-close">✕</button>
      </div>
      <div class="modal-body">
        ${!q.length ? `
          <div style="text-align:center;color:var(--text-muted);padding:26px">
            İzleme sıran boş. Herhangi bir filmin detay sayfasından veya hover kartındaki <b>🍿</b> butonundan sıraya ekleyebilirsin.
          </div>
        ` : `
          <div style="display:flex;justify-content:space-between;align-items:center">
            <span style="font-size:12.5px;color:var(--text-muted)">${q.length} yapım sırada</span>
            <div style="display:flex;gap:8px">
              <button class="btn btn-primary btn-sm" id="q-start-first">▶ Sırayı Başlat</button>
              <button class="btn btn-sm" id="q-clear-all">🗑 Temizle</button>
            </div>
          </div>
          ${q.map((it, idx) => `
            <div class="cc-row">
              <img src="${escHtml(it.poster || '')}" style="width:40px;height:58px;border-radius:7px;object-fit:cover;background:#1a1a24" onerror="this.style.display='none'" />
              <div class="cc-row-info">
                <div class="cc-row-title">#${idx + 1} · ${escHtml(it.name)}</div>
                <div class="cc-row-desc">${escHtml([it.year, it.type === 'series' ? 'Dizi' : 'Film', it.imdbRating ? '★ ' + it.imdbRating : ''].filter(Boolean).join(' · '))}</div>
              </div>
              <div style="display:flex;gap:6px">
                <button class="icon-btn" style="width:28px;height:28px" data-q-move="${idx}" data-dir="-1" ${idx === 0 ? 'disabled' : ''}>↑</button>
                <button class="icon-btn" style="width:28px;height:28px" data-q-move="${idx}" data-dir="1" ${idx === q.length - 1 ? 'disabled' : ''}>↓</button>
                <button class="icon-btn" style="width:28px;height:28px;color:#fda4af" data-q-del="${idx}">✕</button>
              </div>
            </div>
          `).join('')}
        `}
      </div>
    `, 580);

    card.querySelector('#m-close').onclick = closeModal;
    card.querySelector('#q-start-first')?.addEventListener('click', () => {
      const first = q[0];
      if (!first) return;
      closeModal();
      callbacks.openDetail(first.type, first.id, { openWatch: true });
    });
    card.querySelector('#q-clear-all')?.addEventListener('click', async () => {
      state.watchQueue = [];
      await saveJsonKey('cc_watch_queue', []);
      callbacks.refreshActiveView?.();
      draw();
    });
    card.querySelectorAll('[data-q-move]').forEach(btn => {
      btn.onclick = async () => {
        const i = Number(btn.dataset.qMove);
        const j = i + Number(btn.dataset.dir);
        if (j < 0 || j >= state.watchQueue.length) return;
        [state.watchQueue[i], state.watchQueue[j]] = [state.watchQueue[j], state.watchQueue[i]];
        await saveJsonKey('cc_watch_queue', state.watchQueue);
        callbacks.refreshActiveView?.();
        draw();
      };
    });
    card.querySelectorAll('[data-q-del]').forEach(btn => {
      btn.onclick = async () => {
        state.watchQueue.splice(Number(btn.dataset.qDel), 1);
        await saveJsonKey('cc_watch_queue', state.watchQueue);
        callbacks.refreshActiveView?.();
        draw();
      };
    });
  };
  draw();
}

/* ---------------- 13. SOUNDTRACK (OST) EXPLORER MODAL (UPDATE H) ---------------- */
let ostAudioEl = null;
export async function openOstModal(meta) {
  const stopAudio = () => {
    if (ostAudioEl) {
      try { ostAudioEl.pause(); ostAudioEl.src = ''; } catch {}
      ostAudioEl = null;
    }
  };
  stopAudio();

  const card = showModal(`
    <div class="modal-head">
      <div>
        <div style="font-size:18px;font-weight:800">🎵 Soundtrack (OST) — ${escHtml(meta?.name || '')}</div>
        <div style="font-size:12px;color:var(--text-muted)">30 sn anlık önizleme dinle veya tek tıkla Spotify / YouTube Music'te aç.</div>
      </div>
      <button class="icon-btn" id="m-close">✕</button>
    </div>
    <div class="modal-body" id="ost-body">
      <div class="skeleton" style="height:58px"></div>
      <div class="skeleton" style="height:58px"></div>
      <div class="skeleton" style="height:58px"></div>
    </div>
  `, 620);

  card.querySelector('#m-close').onclick = () => { stopAudio(); closeModal(); };
  const body = card.querySelector('#ost-body');

  const tracks = await api.ostFetch(meta?.name || '', (meta?.releaseInfo || '').slice(0, 4)).catch(() => []);
  if (!tracks.length) {
    const q = encodeURIComponent(`${meta?.name || ''} soundtrack`);
    body.innerHTML = `
      <div style="text-align:center;padding:24px;color:var(--text-muted)">
        <div style="margin-bottom:14px">Bu yapım için doğrudan önizleme kaydı bulunamadı.</div>
        <div style="display:flex;gap:10px;justify-content:center">
          <button class="btn btn-soft btn-sm" id="ost-sp-fb">Spotify'da Ara</button>
          <button class="btn btn-sm" id="ost-yt-fb">YouTube Music'te Ara</button>
        </div>
      </div>
    `;
    body.querySelector('#ost-sp-fb').onclick = () => api.openExternalUrl(`https://open.spotify.com/search/${q}`);
    body.querySelector('#ost-yt-fb').onclick = () => api.openExternalUrl(`https://music.youtube.com/search?q=${q}`);
    return;
  }

  let playingIdx = -1;
  const paint = () => {
    body.innerHTML = tracks.map((t, i) => `
      <div class="cc-row" style="${playingIdx === i ? 'border-color:var(--crimson);background:var(--crimson-soft)' : ''}">
        <div style="display:flex;align-items:center;gap:12px;min-width:0;flex:1">
          ${t.artwork ? `<img src="${escHtml(t.artwork)}" style="width:44px;height:44px;border-radius:8px;object-fit:cover;flex-shrink:0" />` : ''}
          <div class="cc-row-info">
            <div class="cc-row-title" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(t.title)}</div>
            <div class="cc-row-desc" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${escHtml(t.artist)}${t.album ? ` · ${escHtml(t.album)}` : ''}</div>
          </div>
        </div>
        <div style="display:flex;gap:6px;flex-shrink:0">
          ${t.preview_url ? `<button class="btn ${playingIdx === i ? 'btn-primary' : 'btn-soft'} btn-sm" data-ost-play="${i}">${playingIdx === i ? '⏸ Dur' : '▶ Dinle'}</button>` : ''}
          <button class="btn btn-sm" data-ost-ext="${escHtml(t.spotify_url)}" title="Spotify">Spotify</button>
          <button class="btn btn-sm" data-ost-ext="${escHtml(t.ytmusic_url)}" title="YouTube Music">YT</button>
        </div>
      </div>
    `).join('');

    body.querySelectorAll('[data-ost-play]').forEach(btn => {
      btn.onclick = () => {
        const idx = Number(btn.dataset.ostPlay);
        if (playingIdx === idx) {
          stopAudio();
          playingIdx = -1;
          paint();
          return;
        }
        stopAudio();
        ostAudioEl = new Audio(tracks[idx].preview_url);
        ostAudioEl.volume = 0.75;
        ostAudioEl.onended = () => { playingIdx = -1; paint(); };
        ostAudioEl.play().catch(() => {});
        playingIdx = idx;
        paint();
      };
    });
    body.querySelectorAll('[data-ost-ext]').forEach(btn => {
      btn.onclick = () => api.openExternalUrl(btn.dataset.ostExt);
    });
  };
  paint();
}
