# Open Media Addon Protocol (HTTP + JSON)

Crimson Cinema is **100% local-first** and requires **no central account or cloud server**.
It supports any third-party or self-hosted **Open Media Addon** that exposes a standard read-only HTTP + JSON `manifest.json` interface.

---

## 1. Installing an Addon

Paste any reachable manifest URL into **Eklentiler → URL'den Kur**:

```text
https://your-addon.example.com/manifest.json
```

Crimson Cinema fetches the manifest, validates the JSON structure, and saves the addon **locally in SQLite** (`%APPDATA%\crimson-cinema\crimson.db`).

---

## 2. Manifest Format (`GET /manifest.json`)

```json
{
  "id": "org.example.myaddon",
  "version": "1.0.0",
  "name": "Example Public Media Addon",
  "description": "Provides open-access catalog, stream, or subtitle resources.",
  "logo": "https://your-addon.example.com/logo.png",
  "resources": ["catalog", "meta", "stream", "subtitles"],
  "types": ["movie", "series"],
  "idPrefixes": ["tt"],
  "catalogs": [
    {
      "type": "movie",
      "id": "public-classics",
      "name": "Public Domain Classics"
    }
  ]
}
```

---

## 3. Resource Endpoints

### Catalog (`GET /catalog/{type}/{id}.json` or `/catalog/{type}/{id}/{extra}.json`)
Returns `{ "metas": [ ... ] }` where each item includes `id`, `type`, `name`, `poster`, `releaseInfo`, and optional `imdbRating`.

### Metadata (`GET /meta/{type}/{id}.json`)
Returns `{ "meta": { ... } }`. Crimson Cinema already ships with its own independent built-in catalog & metadata engine (IMDb GraphQL + TVMaze + optional TMDB API key), so metadata addons are optional.

### Streams (`GET /stream/{type}/{id}.json`)
For movies, `id` is typically an IMDb ID (`tt0133093`). For series episodes, `id` is `tt0903747:1:1` (`imdbId:season:episode`).

```json
{
  "streams": [
    {
      "name": "Direct 4K",
      "title": "Public.Domain.Film.2160p.WEB-DL.mkv",
      "url": "https://cdn.example.com/video.mkv"
    },
    {
      "name": "Open P2P",
      "title": "Open.Movie.1080p.mkv",
      "infoHash": "0123456789abcdef0123456789abcdef01234567",
      "fileIdx": 0
    }
  ]
}
```

- Direct HTTP/HTTPS `url` streams play immediately through native `libmpv`.
- `infoHash` streams are handled automatically by Crimson Cinema's built-in **pure-Rust `librqbit` P2P HTTP Range server** (`127.0.0.1:11470`) with zero external runtime dependencies.

### Subtitles (`GET /subtitles/{type}/{id}.json`)
Returns `{ "subtitles": [ { "id": "...", "url": "https://.../sub.srt", "lang": "tur" } ] }`.

---

## 4. Parallel Execution & Health Guard

When resolving streams or subtitles, Crimson Cinema's Rust backend queries all enabled addons concurrently with:
- Per-addon timeouts and adaptive circuit-breaking (`AddonHealth`).
- Automatic language/quality parsing, duplicate deduplication, and optional live HTTP Range health checks.
- Local SQLite caching so repeated lookups return in milliseconds.
