# Soup or Broth? — notes for agents

Live: https://soup.reason.place/ (Cloudflare Pages project `soup-or-broth`, Git integration on `main`, Pages Function API + D1 binding `DB`).

- `public/` is served as static assets; `public/app.js` is a dependency-free ES module and `public/style.css` holds all styles.
- `functions/api/[[path]].js` is the whole API; `functions/_lib/deck.js` is generated and lists valid dish ids.
- Never edit `public/deck.json`, `public/credits.html` or `functions/_lib/deck.js` by hand: edit `data/deck.json` / photos, then run `npm run build`.
- Local browser state uses `soup-or-broth:v1:progress` and `soup-or-broth:v1:player` in localStorage. Bump the `v1` key prefix if the saved shape changes incompatibly.
- Each deck item in `data/deck.json` carries a `description` shown in the tap/`i` dish-info dialog. Keep descriptions out of the swipe logic.
- The results screen has a **Start over** action (both unsaved and saved views) that clears local progress but keeps the stored player id/secret so saving again updates the same player.
- The API stores only a SHA-256 of each player's secret; the client generates the secret and keeps it in localStorage. Re-submitting an existing name with a different secret must return 409.
- Leaderboard agreement: per dish, majority is a strict count; only matching a strict majority counts as agreement (ties have no majority to match). Players need 10+ answers to rank.
- Verify changes against the deployed site or `wrangler pages dev`, including resume-after-reload, name conflict (409), and compare.
