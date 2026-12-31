# Crimson Cinema — Zero-Knowledge E2EE Sync Server

Deploy your own **100% Zero-Knowledge, End-to-End Encrypted** account & settings sync backend on **Cloudflare Workers + KV** in under 2 minutes (**\$0/month** on Cloudflare's Free Tier: 100,000 requests/day).

## Why This Is Legally & Cryptographically Safe
- **Zero-Knowledge E2EE:** All encryption happens on the user's device via **Argon2id (64 MiB, 3 rounds) → HKDF-SHA256 → AES-256-GCM**. The server **never receives the user's password or `vault_key`**.
- **Server-Side PBKDF2 Re-Hashing:** Even the separated `auth_key` is re-hashed on the server with 100,000 rounds of PBKDF2-SHA256 + random per-user salt before storage, and verified in constant time.
- **Zero Copyrighted Content:** Only opaque encrypted user preference/bookmark blobs (max 2 MiB) are stored. No media, streams, torrents, or content indexes exist anywhere on the server.

## 2-Minute Deployment

```bash
cd sync-server
npx wrangler login
npx wrangler kv namespace create CRIMSON_VAULTS
# Paste the returned KV namespace `id` into wrangler.toml
npx wrangler deploy
```

Wrangler outputs your permanent HTTPS endpoint (e.g. `https://crimson-sync-server.<your-subdomain>.workers.dev`).
Paste that HTTPS URL into **Crimson Cinema → Hesap → Crimson Bulut Sunucusu**!
