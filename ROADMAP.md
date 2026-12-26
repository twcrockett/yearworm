# Yearworm — Roadmap

## Current State (June 2026)

A Flask music guessing game deployed on Render. Users listen to a 30-second iTunes preview and guess the release year.

### What's Live
- **4 game modes:** Daily Competitive (timed, 1 guess), Daily Casual (hints, multiple guesses), Free Normal (score-based, game over at 0), Free Unlimited (keep going, track average)
- **iTunes API integration** with multi-strategy search and in-memory caching
- **Custom audio player** with autoplay, progress bar, volume memory
- **Worm health bar** — 10-segment score visualization with emoji face states
- **Timeline feedback** — visual bar showing guess vs. actual year after each round
- **Results page** — full page (not a popup) with round cards, copy results, Apple Music links
- **Daily completion tracking** via localStorage (mode-specific keys)

### Architecture
- **Backend:** Flask (`app.py`), ~560 lines. Routes serve templates. API endpoints handle game logic via Flask sessions.
- **Frontend:** Vanilla JS (`static/common.js`), ~540 lines. `YearwormGame` class manages all game state. CSS view-switching via `data-view` attribute.
- **Data:** `songs.json` (~1,341 songs) and `curated_songs.json` (17 dates) committed to git.
- **Hosting:** Render free tier. Gunicorn WSGI.
- **Structural CSS:** `.page-shell`, `.site-header`, `.mode-card`, `.content-card`, `.btn-primary`/`.btn-secondary`/`.btn-ghost`, `.form-input`, `.timeline`, `.worm-bar`, `.round-card`

### Known Limitations
- Song data is in JSON files — updating requires git push + Render redeploy
- No admin UI — curation uses Python CLI scripts (`util/curation.py`)
- No persistent user data — sessions are server-side, localStorage is client-side
- iTunes API adds 1-3s latency per uncached song lookup
- No Spotify/YouTube links (only Apple Music via iTunes `trackViewUrl`)

---

## Roadmap

### Next Up
- **Custom domain** — `yearworm.twcrockett.com` via Cloudflare CNAME + Render custom domain
- **Visual styling** — Y2K/botanical theme, worm mascot SVG assets, color palette, backgrounds (Taylor's work)
- **Admin interface** — password-protected Flask blueprint for song curation + daily scheduling
- **Database migration** — move from JSON files to persistent storage (see Data Migration Path below)

### Later
- **Spotify/YouTube links** alongside Apple Music post-reveal
- **Decade/artist hover cards** — Wikipedia summary or manually curated blurbs
- **Shareable results URL** — encode round results in URL params
- **Stats page** — personal streak, best score, songs discovered count
- **Daily challenge archive** — replay past days

### Wishlist
- **Email reminders** — SendGrid notification when tomorrow's daily is uncurated
- **User accounts** — optional login for persistent stats
- **Anonymous leaderboard** — daily competitive scores (score + date only)
- **Song submission** — users suggest songs via the site

---

## Data Migration Path

Currently: `songs.json` and `curated_songs.json` as git-committed flat files.

**When to migrate:** When the admin interface is built (editing songs requires git push today).

**Options:**
1. **SQLite + Render persistent disk** ($7/mo) — simplest migration, `sqlite3` is built into Python
2. **External Postgres** — Render managed ($7/mo) or Supabase/Neon free tier
3. **Turso (libSQL)** — SQLite-compatible, free tier generous, edge-ready

**Schema sketch:**
```sql
songs(id, title, artist, year, active, added_at)
daily_curated(id, date, song_id, position)
preview_cache(song_id, preview_url, track_view_url, cached_at)
```

**Migration script:** Read existing JSON, insert into DB. The `util/` scripts become admin endpoints.

**Why SQLAlchemy ORM:** Swap connection string from SQLite → Postgres without rewriting queries.

---

## Worm Asset List

SVG assets needed for full visual implementation. All live in `static/img/worm/`.

### Must Have (before styling phase)
1. `worm-happy.svg` — 70-100 pts (big smile)
2. `worm-neutral.svg` — 40-70 pts (flat expression)
3. `worm-worried.svg` — 20-40 pts (furrowed brow)
4. `worm-panicked.svg` — 1-20 pts (wide eyes)
5. `worm-dead.svg` — 0 pts (X eyes, flopped)
6. `worm-logo.svg` — high-res version of the headphones worm
7. `worm-eating-vinyl.svg` — for "worm has eaten X songs" copy

### Nice to Have
8. `worm-celebrate.svg` — exact year / ≤1 year off reaction
9. `worm-facepalm.svg` — 25+ years off reaction
10. `worm-shrug.svg` — 10-25 years off / no preview available

### Game Mode Icons
11. `worm-competitive.svg` — stopwatch energy
12. `worm-casual.svg` — relaxed, cup of something
13. `worm-freeplay.svg` — adventurous, explorer
14. `worm-unlimited.svg` — gleeful, arms wide

### Background Pattern
15. `worm-tile.svg` — simple outline silhouette, ~20-30px, tiled at low opacity as CSS background
