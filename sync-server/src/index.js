/**
 * ZapCine — Zero-Knowledge End-to-End Encrypted (E2EE) Sync Server
 * Runtime: Cloudflare Workers + Workers KV (Free Tier: 100,000 req/day = $0/month)
 *
 * SECURITY & COPYRIGHT GUARANTEES:
 * 1. Zero-Knowledge: The client derives two separated keys via Argon2id + HKDF-SHA256.
 *    Only `auth_key_hex` is sent here; `vault_key` NEVER leaves the user's device.
 * 2. Server-Side Re-Hashing: `auth_key_hex` is hashed AGAIN using WebCrypto PBKDF2-SHA256
 *    (100,000 iterations + per-user random server salt) before storing in KV.
 * 3. Constant-Time Verification: Auth hashes are compared in constant time.
 * 4. Optimistic Concurrency: `expected_rev` prevents multi-device silent overwrites (HTTP 409).
 * 5. Rate Limiting & Hard Caps: Per-IP rate limit + 2 MiB max opaque vault envelope.
 * 6. Zero Copyrighted Content: Only opaque AES-256-GCM encrypted personal config JSON blobs
 *    are stored — this server CANNOT read, index, or host any media or stream content.
 */

const MAX_BODY_BYTES = 2 * 1024 * 1024 + 16384; // 2 MiB + envelope overhead
const RATE_LIMIT_WINDOW_SEC = 60;
const RATE_LIMIT_MAX_AUTH = 20;

const SECURITY_HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cache-Control': 'no-store',
};

function jsonRes(obj, status = 200) {
  return new Response(JSON.stringify(obj), { status, headers: SECURITY_HEADERS });
}

function normalizeUser(raw) {
  const u = String(raw || '').trim().toLowerCase();
  if (u.length < 3 || u.length > 64) return null;
  if (!/^[a-z0-9._\-@+]+$/.test(u)) return null;
  return u;
}

function isValidHex64(s) {
  return typeof s === 'string' && /^[0-9a-f]{64}$/i.test(s);
}

function toB64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function fromB64(str) {
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function constantTimeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function hashAuthKey(authKeyHex, serverSaltBytes) {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    'raw',
    enc.encode(authKeyHex.toLowerCase()),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt: serverSaltBytes, iterations: 100000, hash: 'SHA-256' },
    baseKey,
    256
  );
  return new Uint8Array(bits);
}

async function checkRateLimit(env, req, scope) {
  const ip = req.headers.get('CF-Connecting-IP') || 'local';
  const bucket = Math.floor(Date.now() / (RATE_LIMIT_WINDOW_SEC * 1000));
  const key = `rl:${scope}:${ip}:${bucket}`;
  const cur = Number((await env.CRIMSON_VAULTS.get(key)) || '0');
  if (cur >= RATE_LIMIT_MAX_AUTH) return false;
  await env.CRIMSON_VAULTS.put(key, String(cur + 1), { expirationTtl: RATE_LIMIT_WINDOW_SEC + 10 });
  return true;
}

async function readJsonLimited(req) {
  const cl = Number(req.headers.get('Content-Length') || '0');
  if (cl > MAX_BODY_BYTES) throw new Error('PAYLOAD_TOO_LARGE');
  const txt = await req.text();
  if (txt.length > MAX_BODY_BYTES) throw new Error('PAYLOAD_TOO_LARGE');
  return JSON.parse(txt);
}

function validateVaultEnvelope(vault, username) {
  if (!vault || typeof vault !== 'object') return false;
  if ((vault.format !== 'ZCVAULT1' && vault.format !== 'CCVAULT1') || vault.cipher !== 'aes-256-gcm') return false;
  if (vault.username !== username) return false;
  if (typeof vault.salt_b64 !== 'string' || typeof vault.nonce_b64 !== 'string' || typeof vault.ciphertext_b64 !== 'string') {
    return false;
  }
  if (!Number.isInteger(vault.rev) || vault.rev < 1) return false;
  return true;
}

async function authenticateBearer(env, req) {
  const user = normalizeUser(req.headers.get('X-Crimson-User'));
  const auth = req.headers.get('Authorization') || '';
  const token = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  if (!user || !isValidHex64(token)) return null;

  const raw = await env.CRIMSON_VAULTS.get(`user:${user}`);
  if (!raw) return null;
  const record = JSON.parse(raw);
  const srvSalt = fromB64(record.server_salt_b64);
  const expected = fromB64(record.auth_hash_b64);
  const actual = await hashAuthKey(token, srvSalt);
  if (!constantTimeEqual(actual, expected)) return null;
  return { user, record };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname;

    if (req.method === 'GET' && path === '/health') {
      return jsonRes({ ok: true, service: 'zapcine-zero-knowledge-sync', format: 'ZCVAULT1' });
    }

    // 1. Fetch client Argon2id salt (returns uniform 404 if unknown)
    if (req.method === 'GET' && path === '/v1/salt') {
      if (!(await checkRateLimit(env, req, 'salt'))) {
        return jsonRes({ error: 'Çok fazla istek, lütfen biraz bekleyin.' }, 429);
      }
      const user = normalizeUser(url.searchParams.get('username'));
      if (!user) return jsonRes({ error: 'Geçersiz kullanıcı adı.' }, 400);
      const raw = await env.CRIMSON_VAULTS.get(`user:${user}`);
      if (!raw) return jsonRes({ error: 'Kullanıcı adı veya parola hatalı.' }, 404);
      const rec = JSON.parse(raw);
      return jsonRes({ salt_b64: rec.client_salt_b64 });
    }

    // 2. Register new Zero-Knowledge account + initial encrypted vault
    if (req.method === 'POST' && path === '/v1/register') {
      if (!(await checkRateLimit(env, req, 'auth'))) {
        return jsonRes({ error: 'Çok fazla deneme, lütfen 1 dakika bekleyin.' }, 429);
      }
      let body;
      try { body = await readJsonLimited(req); } catch { return jsonRes({ error: 'Geçersiz veya çok büyük istek.' }, 413); }

      const user = normalizeUser(body.username);
      if (!user || !isValidHex64(body.auth_key_hex) || typeof body.salt_b64 !== 'string') {
        return jsonRes({ error: 'Eksik veya geçersiz kayıt verisi.' }, 400);
      }
      if (!validateVaultEnvelope(body.vault, user)) {
        return jsonRes({ error: 'Geçersiz şifreli kasa biçimi.' }, 400);
      }
      const existing = await env.CRIMSON_VAULTS.get(`user:${user}`);
      if (existing) {
        return jsonRes({ error: 'Bu kullanıcı adı zaten kayıtlı.' }, 409);
      }

      const srvSalt = new Uint8Array(16);
      crypto.getRandomValues(srvSalt);
      const authHash = await hashAuthKey(body.auth_key_hex, srvSalt);

      await env.CRIMSON_VAULTS.put(`user:${user}`, JSON.stringify({
        client_salt_b64: body.salt_b64,
        server_salt_b64: toB64(srvSalt),
        auth_hash_b64: toB64(authHash),
        created_at: Math.floor(Date.now() / 1000),
      }));
      await env.CRIMSON_VAULTS.put(`vault:${user}`, JSON.stringify(body.vault));
      return jsonRes({ ok: true, rev: body.vault.rev }, 201);
    }

    // 3. Login & return opaque encrypted vault
    if (req.method === 'POST' && path === '/v1/login') {
      if (!(await checkRateLimit(env, req, 'auth'))) {
        return jsonRes({ error: 'Çok fazla deneme, lütfen 1 dakika bekleyin.' }, 429);
      }
      let body;
      try { body = await readJsonLimited(req); } catch { return jsonRes({ error: 'Geçersiz istek.' }, 400); }

      const user = normalizeUser(body.username);
      if (!user || !isValidHex64(body.auth_key_hex)) {
        return jsonRes({ error: 'Kullanıcı adı veya parola hatalı.' }, 401);
      }
      const raw = await env.CRIMSON_VAULTS.get(`user:${user}`);
      if (!raw) return jsonRes({ error: 'Kullanıcı adı veya parola hatalı.' }, 401);

      const rec = JSON.parse(raw);
      const actual = await hashAuthKey(body.auth_key_hex, fromB64(rec.server_salt_b64));
      if (!constantTimeEqual(actual, fromB64(rec.auth_hash_b64))) {
        return jsonRes({ error: 'Kullanıcı adı veya parola hatalı.' }, 401);
      }
      const vaultRaw = await env.CRIMSON_VAULTS.get(`vault:${user}`);
      return jsonRes({ ok: true, vault: vaultRaw ? JSON.parse(vaultRaw) : null });
    }

    // 4. Pull encrypted vault (GET /v1/vault)
    if (req.method === 'GET' && path === '/v1/vault') {
      const auth = await authenticateBearer(env, req);
      if (!auth) return jsonRes({ error: 'Yetkisiz erişim.' }, 401);
      const vaultRaw = await env.CRIMSON_VAULTS.get(`vault:${auth.user}`);
      if (!vaultRaw) return jsonRes({ error: 'Kasa bulunamadı.' }, 404);
      return jsonRes({ ok: true, vault: JSON.parse(vaultRaw) });
    }

    // 5. Push encrypted vault with optimistic concurrency check (PUT /v1/vault)
    if (req.method === 'PUT' && path === '/v1/vault') {
      const auth = await authenticateBearer(env, req);
      if (!auth) return jsonRes({ error: 'Yetkisiz erişim.' }, 401);
      let body;
      try { body = await readJsonLimited(req); } catch { return jsonRes({ error: 'Kasa 2 MB sınırını aşıyor.' }, 413); }

      if (!validateVaultEnvelope(body.vault, auth.user)) {
        return jsonRes({ error: 'Geçersiz kasa zarfı.' }, 400);
      }
      const curRaw = await env.CRIMSON_VAULTS.get(`vault:${auth.user}`);
      const curRev = curRaw ? (JSON.parse(curRaw).rev || 0) : 0;
      if (typeof body.expected_rev === 'number' && body.expected_rev < curRev) {
        return jsonRes({ error: 'Sürüm çakışması: başka bir cihaz daha güncel veri yüklemiş.', current_rev: curRev }, 409);
      }
      await env.CRIMSON_VAULTS.put(`vault:${auth.user}`, JSON.stringify(body.vault));
      return jsonRes({ ok: true, rev: body.vault.rev });
    }

    return jsonRes({ error: 'Bulunamadı.' }, 404);
  },
};
