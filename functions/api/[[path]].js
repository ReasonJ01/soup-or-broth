// Soup or Broth? API — a Cloudflare Pages Function backed by D1.
// Routes: GET /api/health, GET /api/leaderboard, POST /api/players, GET /api/compare?a=&b=
import { ITEM_ID_SET } from "../_lib/deck.js";

const MAX_NAME = 24;
const MIN_RANKED = 10;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
const fail = (status, error, message) => json({ error, message }, status);

const sha256 = async (text) => {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("");
};

const newId = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
};

function cleanName(raw) {
  if (typeof raw !== "string") return null;
  const name = raw.normalize("NFKC").replace(/[\u0000-\u001f\u007f<>]/g, "").replace(/\s+/g, " ").trim();
  if (name.length < 2 || name.length > MAX_NAME) return null;
  if (!/[\p{L}\p{N}]/u.test(name)) return null;
  return name;
}
const nameKey = (name) => name.normalize("NFKC").toLowerCase();
const validSecret = (s) => typeof s === "string" && /^[A-Za-z0-9_-]{16,80}$/.test(s);

async function getConsensus(db) {
  const { results } = await db
    .prepare("SELECT item_id, choice, COUNT(*) AS c FROM answers GROUP BY item_id, choice")
    .all();
  const map = {};
  for (const id of ITEM_ID_SET) map[id] = { soup: 0, broth: 0, total: 0, majority: null };
  for (const r of results) {
    const entry = map[r.item_id];
    if (!entry) continue;
    if (r.choice === "soup") entry.soup = r.c;
    else if (r.choice === "broth") entry.broth = r.c;
  }
  let totalAnswers = 0;
  for (const entry of Object.values(map)) {
    entry.total = entry.soup + entry.broth;
    entry.majority = entry.soup > entry.broth ? "soup" : entry.broth > entry.soup ? "broth" : null;
    totalAnswers += entry.total;
  }
  return { map, totalAnswers };
}

function summarise(answers, map) {
  let answered = 0, soup = 0, broth = 0, agree = 0;
  for (const [id, choice] of Object.entries(answers)) {
    const entry = map[id];
    if (!entry) continue;
    answered++;
    if (choice === "soup") soup++;
    else broth++;
    // A tie (or no votes) counts as agreement either way.
    if (entry.majority === null || entry.majority === choice) agree++;
  }
  return { answered, soup, broth, agree, agreement: answered ? Math.round((100 * agree) / answered) : null };
}

async function leaderboard(db) {
  const [consensus, playersRes, answersRes] = await Promise.all([
    getConsensus(db),
    db.prepare("SELECT id, name, created_at, updated_at FROM players ORDER BY created_at, id").all(),
    db.prepare("SELECT player_id, item_id, choice FROM answers").all(),
  ]);
  const byPlayer = new Map();
  for (const r of answersRes.results) {
    let a = byPlayer.get(r.player_id);
    if (!a) byPlayer.set(r.player_id, (a = {}));
    a[r.item_id] = r.choice;
  }
  const players = playersRes.results
    .map((p) => {
      const s = summarise(byPlayer.get(p.id) || {}, consensus.map);
      return {
        id: p.id, name: p.name, answered: s.answered, soup: s.soup, broth: s.broth,
        agree: s.agree, agreement: s.agreement, ranked: s.answered >= MIN_RANKED, updatedAt: p.updated_at,
      };
    })
    .filter((p) => p.answered > 0);

  players.sort((x, y) => {
    if (x.ranked !== y.ranked) return x.ranked ? -1 : 1;
    if (x.ranked && x.agreement !== y.agreement) return y.agreement - x.agreement;
    if (x.answered !== y.answered) return y.answered - x.answered;
    return x.name.localeCompare(y.name, "en", { sensitivity: "base" });
  });
  let rank = 0;
  for (const p of players) p.rank = p.ranked ? ++rank : null;

  return {
    players,
    consensus: consensus.map,
    totalPlayers: players.length,
    totalAnswers: consensus.totalAnswers,
    minRanked: MIN_RANKED,
  };
}

export async function onRequest({ request, env }) {
  const url = new URL(request.url);
  const path = url.pathname.replace(/\/+$/, "");
  const method = request.method;

  if (!path.startsWith("/api/")) return fail(404, "not_found", "Unknown endpoint.");
  if (!env.DB) return fail(500, "no_database", "Database binding is not configured.");

  try {
    if (path === "/api/health" && method === "GET") return json({ ok: true });

    if (path === "/api/leaderboard") {
      if (method !== "GET") return fail(405, "method_not_allowed", "Use GET.");
      return json(await leaderboard(env.DB));
    }

    if (path === "/api/compare") {
      if (method !== "GET") return fail(405, "method_not_allowed", "Use GET.");
      const a = url.searchParams.get("a");
      const b = url.searchParams.get("b");
      if (!a || !b) return fail(400, "missing_players", "Pick two players to compare.");
      if (a === b) return fail(400, "same_player", "Pick two different players.");
      const [pa, pb] = await Promise.all([
        env.DB.prepare("SELECT id, name FROM players WHERE id = ?").bind(a).first(),
        env.DB.prepare("SELECT id, name FROM players WHERE id = ?").bind(b).first(),
      ]);
      if (!pa || !pb) return fail(404, "not_found", "One of those players could not be found.");
      const { results } = await env.DB.prepare(
        "SELECT player_id, item_id, choice FROM answers WHERE player_id IN (?, ?)"
      ).bind(a, b).all();
      const A = {}, B = {};
      for (const r of results) {
        if (!ITEM_ID_SET.has(r.item_id)) continue;
        (r.player_id === a ? A : B)[r.item_id] = r.choice;
      }
      let common = 0, agree = 0, bothSoup = 0, bothBroth = 0, split = 0;
      for (const id of Object.keys(A)) {
        if (!(id in B)) continue;
        common++;
        if (A[id] === B[id]) {
          agree++;
          if (A[id] === "soup") bothSoup++;
          else bothBroth++;
        } else split++;
      }
      return json({
        a: { id: pa.id, name: pa.name, answers: A },
        b: { id: pb.id, name: pb.name, answers: B },
        stats: { common, agree, agreement: common ? Math.round((100 * agree) / common) : null, bothSoup, bothBroth, split },
      });
    }

    if (path === "/api/players") {
      if (method !== "POST") return fail(405, "method_not_allowed", "Use POST.");
      const body = await request.json().catch(() => null);
      if (!body || typeof body !== "object" || Array.isArray(body)) return fail(400, "bad_json", "Send a JSON object.");
      const name = cleanName(body.name);
      if (!name) return fail(400, "bad_name", `Names need 2–${MAX_NAME} characters, including a letter or number.`);
      if (!validSecret(body.secret)) return fail(400, "bad_secret", "Missing or invalid session secret.");
      if (!body.answers || typeof body.answers !== "object" || Array.isArray(body.answers)) {
        return fail(400, "bad_answers", "Send answers as an object of dish ids to soup or broth.");
      }
      const answers = {};
      for (const [id, choice] of Object.entries(body.answers)) {
        if (!ITEM_ID_SET.has(id)) return fail(400, "unknown_item", "That dish is not on the menu.");
        if (choice !== "soup" && choice !== "broth") return fail(400, "bad_choice", "Every answer must be soup or broth.");
        answers[id] = choice;
      }
      const entries = Object.entries(answers);
      if (!entries.length) return fail(400, "empty_answers", "Answer at least one dish before saving.");

      const key = nameKey(name);
      const secretHash = await sha256(body.secret);
      const now = Date.now();
      const existing = await env.DB.prepare("SELECT id, secret_hash FROM players WHERE name_key = ?").bind(key).first();
      const insertAnswers = (playerId) =>
        entries.map(([itemId, choice]) =>
          env.DB.prepare("INSERT INTO answers (player_id, item_id, choice) VALUES (?, ?, ?)").bind(playerId, itemId, choice)
        );

      if (existing) {
        if (existing.secret_hash !== secretHash) {
          return fail(409, "name_taken", "That name is already on the board. Add a surname or initial, or save from the device you first used.");
        }
        await env.DB.batch([
          env.DB.prepare("UPDATE players SET name = ?, updated_at = ? WHERE id = ?").bind(name, now, existing.id),
          env.DB.prepare("DELETE FROM answers WHERE player_id = ?").bind(existing.id),
          ...insertAnswers(existing.id),
        ]);
        return json({ player: { id: existing.id, name }, updated: true, answered: entries.length });
      }

      const id = newId();
      try {
        await env.DB.batch([
          env.DB.prepare(
            "INSERT INTO players (id, name, name_key, secret_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
          ).bind(id, name, key, secretHash, now, now),
          ...insertAnswers(id),
        ]);
      } catch (e) {
        const raced = await env.DB.prepare("SELECT id FROM players WHERE name_key = ?").bind(key).first();
        if (raced) return fail(409, "name_taken", "That name is already on the board. Add a surname or initial, or save from the device you first used.");
        throw e;
      }
      return json({ player: { id, name }, updated: false, answered: entries.length }, 201);
    }

    return fail(404, "not_found", "Unknown endpoint.");
  } catch (e) {
    console.error("soup-or-broth api error", e);
    return fail(500, "server_error", "Something went wrong in the kitchen. Try again in a moment.");
  }
}
