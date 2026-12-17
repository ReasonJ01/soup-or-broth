# Soup or Broth?

A swipe deck game: 50 soups, broths and brothy things from around the world. Swipe left for **soup**, right for **broth** (tap any card for a short description of the dish), and at the end add your name to save your answers. Results are scored by how often you agree with the crowd's majority verdict, with a leaderboard and a head-to-head comparison for any two players.

Live at **https://soup.reason.place/**.

- Static frontend in `public/` (plain HTML/CSS/ES module — no framework, no build step needed to run).
- API in `functions/api/[[path]].js` (Cloudflare Pages Function) with a D1 database.
- `data/deck.json` is the source of truth for dishes and photo credits; `node scripts/build-deck.mjs` regenerates `public/deck.json`, `public/credits.html` and `functions/_lib/deck.js`.
- Deployed by the Cloudflare Pages Git integration on push to `main`.

## Playing

- Swipe / drag the card left for soup, right for broth; or use the buttons or arrow keys. `Z` / Backspace undoes.
- Tap or click the top card (or its `i` button, or press `I`) to open a sheet with the dish's origin, description and photo credit; Escape, the backdrop or the button closes it.
- Progress is saved after every answer in `localStorage` (`soup-or-broth:v1:progress`), so a reload resumes at the first unanswered dish. The progress bar shows answered / 50.
- After finishing, use **Start over** on the results screen (saved or unsaved) to clear local answers and play a fresh round.
- After the last card you enter a display name. The browser keeps a player id + secret (`soup-or-broth:v1:player`) so replaying from the same browser updates your entry rather than duplicating it.
- Leaderboard ranks players with 10+ answers by agreement % with the crowd. An item's majority is soup or broth by simple count; agreement requires matching a strict majority, so a tie has no majority to match. Equal scores break on answered count, then name.
- Compare any two players by shared answers: agreement %, both-soup / both-broth / split counts, and the dishes where they differ. Share links use `#/compare?a=<id>&b=<id>`.

## API

All responses JSON, `Cache-Control: no-store`.

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Liveness check |
| GET | `/api/leaderboard` | Players with agreement stats + per-dish consensus (`{soup, broth, total, majority}`) |
| POST | `/api/players` | Save or update a player: `{name, secret, answers: {dishId: "soup"|"broth"}}` |
| GET | `/api/compare?a=<id>&b=<id>` | Two players' answers and agreement stats |

Names are 2–24 characters (letters/numbers required), unique case-insensitively. The `secret` is at least 16 characters from `[A-Za-z0-9_-]`; only its SHA-256 is stored. Re-submitting a taken name with the wrong secret returns `409 name_taken`. Answer keys are validated against the generated dish list.

## Schema

`migrations/0001_init.sql` creates:

- `players(id, name, name_key UNIQUE, secret_hash, created_at, updated_at)`
- `answers(player_id, item_id, choice CHECK soup|broth, PRIMARY KEY(player_id, item_id))`

Apply with wrangler (`npx wrangler d1 execute soup-or-broth --remote --file migrations/0001_init.sql`) or through the D1 HTTP API. The Pages project needs a D1 binding named `DB`.

## Develop

Requires Node 22+.

```sh
npm install
npm run build                 # rebuilds deck.json, credits.html, functions/_lib/deck.js
npx wrangler pages dev public --d1 DB=soup-or-broth
```

For local Functions with a local database, create it and apply the schema first:

```sh
npx wrangler d1 execute soup-or-broth --local --file migrations/0001_init.sql
npm run dev
```

The production project is a Cloudflare Pages project `soup-or-broth` with production branch `main`, no build command, output directory `public`, D1 binding `DB` → database `soup-or-broth`, and custom domain `soup.reason.place`.

## Adding or editing dishes

1. Edit `data/deck.json` (each item: `id`, `name`, `origin`, `description`, `image`, `credit`). The deck is capped at 50 cards in the UI copy; update copy if you change that.
2. Put a 4:5 JPEG in `public/img/<id>.jpg` (the deck is built for 720×900 crops).
3. Run `npm run build` to refresh `public/deck.json`, `public/credits.html` and the API's id allow-list in `functions/_lib/deck.js`.
4. Commit and push.

## Photos

All 50 dish photos are from Wikimedia Commons under their respective licences (CC BY, CC BY-SA, CC0, public domain and similar). Per-photo attribution, licence links and source links are in `public/credits.html` (also linked in the game footer) and in `data/deck.json`.
