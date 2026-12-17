// Soup or Broth? — vanilla ES module. No build step, no dependencies.
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const plural = (n, one, many = one + "s") => n + " " + (n === 1 ? one : many);
const pct = (part, total) => (total ? Math.round((100 * part) / total) : 0);

const KEYS = {
  progress: "soup-or-broth:v1:progress",
  player: "soup-or-broth:v1:player",
};

const BOWL_ICON = (cls = "") =>
  `<svg class="${cls}" viewBox="0 0 64 64" aria-hidden="true"><path d="M9 30h46c0 13.5-10.2 23-23 23S9 43.5 9 30z" fill="currentColor"/><path d="M22 24c0-4.5 4.2-4.5 4.2-9M32 24c0-4.5 4.2-4.5 4.2-9M42 24c0-4.5 4.2-4.5 4.2-9" fill="none" stroke="#d8a23c" stroke-width="3.2" stroke-linecap="round"/></svg>`;

let deck = null;
let lbCache = null;
let lbCacheAt = 0;
let renderToken = 0;
let gameTimer = null;
let busy = false;
let toastTimer = null;

const state = {
  view: "home",
  answers: {},
  order: [],
  savedSnapshot: null,
  player: null,
};

// ---------- storage ----------
function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function loadState() {
  const p = loadJSON(KEYS.progress, null);
  if (p && typeof p === "object") {
    state.answers = p.answers && typeof p.answers === "object" && !Array.isArray(p.answers) ? p.answers : {};
    state.order = Array.isArray(p.order) ? p.order.filter((x) => typeof x === "string") : [];
    state.savedSnapshot = typeof p.savedSnapshot === "string" ? p.savedSnapshot : null;
  }
  const pl = loadJSON(KEYS.player, null);
  if (pl && typeof pl.id === "string" && typeof pl.name === "string" && typeof pl.secret === "string") state.player = pl;
}

function sanitizeProgress() {
  const answers = {};
  for (const [id, v] of Object.entries(state.answers)) {
    if (deck.byId.has(id) && (v === "soup" || v === "broth")) answers[id] = v;
  }
  const order = [];
  for (const id of state.order) if (answers[id] && !order.includes(id)) order.push(id);
  for (const id of Object.keys(answers)) if (!order.includes(id)) order.push(id);
  state.answers = answers;
  state.order = order;
}

function persistProgress() {
  try {
    localStorage.setItem(KEYS.progress, JSON.stringify({ answers: state.answers, order: state.order, savedSnapshot: state.savedSnapshot }));
  } catch { /* private mode — the game still works for this session */ }
}
function persistPlayer() {
  try { localStorage.setItem(KEYS.player, JSON.stringify(state.player)); } catch { /* ignore */ }
}
function resetProgress() {
  state.answers = {};
  state.order = [];
  state.savedSnapshot = null;
  persistProgress();
}
const countAnswered = () => state.order.filter((id) => state.answers[id]).length;
const answersKey = () => JSON.stringify(Object.entries(state.answers).sort(([a], [b]) => a.localeCompare(b)));
const isSaved = () => !!(state.player && deck && countAnswered() === deck.items.length && state.savedSnapshot === answersKey());

// ---------- api ----------
async function api(path, options = {}) {
  const res = await fetch(path, { ...options, headers: { "content-type": "application/json", ...(options.headers || {}) } });
  let data = null;
  try { data = await res.json(); } catch { /* non-json */ }
  if (!res.ok) {
    const err = new Error((data && data.message) || "Request failed. Check your connection and try again.");
    err.status = res.status;
    err.code = data && data.error;
    throw err;
  }
  return data;
}

async function fetchLeaderboard(force = false) {
  const now = Date.now();
  if (!force && lbCache && now - lbCacheAt < 15000) return lbCache;
  lbCache = await api("/api/leaderboard");
  lbCacheAt = Date.now();
  return lbCache;
}

// ---------- shared bits ----------
function headerHTML(active) {
  const link = (href, label, key) => `<a href="${href}"${active === key ? ' aria-current="page"' : ""}>${label}</a>`;
  return `<header class="site-header">
    <a class="brand" href="#/">${BOWL_ICON()}<span>Soup <em>or</em> Broth?</span></a>
    <nav class="site-nav" aria-label="Main">${link("#/play", "Play", "play")}${link("#/leaderboard", "Leaderboard", "leaderboard")}${link("#/compare", "Compare", "compare")}</nav>
  </header>`;
}

function footerHTML() {
  return `<footer class="site-footer"><p>${deck.items.length} dishes · <a href="credits.html">Photo credits</a> · part of <a href="https://reason.place/">reason.place</a></p></footer>`;
}

function toast(msg) {
  const el = $("#toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("show"), 2400);
}

function agreementFor(answers, consensusMap) {
  let answered = 0, agree = 0, soup = 0, broth = 0;
  for (const item of deck.items) {
    const choice = answers[item.id];
    if (!choice) continue;
    answered++;
    if (choice === "soup") soup++;
    else broth++;
    const c = consensusMap && consensusMap[item.id];
    if (!c || !c.total || c.majority === null || c.majority === choice) agree++;
  }
  return { answered, agree, soup, broth, agreement: answered ? Math.round((100 * agree) / answered) : null };
}

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, "");
  const [path, qs] = raw.split("?");
  return { path: path || "", params: new URLSearchParams(qs || "") };
}

function navigate(hash) {
  if (location.hash === hash) render();
  else location.hash = hash;
}

// ---------- router ----------
async function render() {
  const { path, params } = parseRoute();
  const token = ++renderToken;
  if (gameTimer) { clearTimeout(gameTimer); gameTimer = null; }
  busy = false;
  window.scrollTo(0, 0);
  if (path === "play") { state.view = "game"; renderGame(); return; }
  if (path === "results") { state.view = "results"; await renderResults(token); return; }
  if (path === "leaderboard") { state.view = "leaderboard"; await renderLeaderboard(token); return; }
  if (path === "compare") { state.view = "compare"; await renderCompare(token, params); return; }
  state.view = "home";
  renderHome(token);
}

// ---------- home ----------
function renderHome() {
  const total = deck.items.length;
  const answered = countAnswered();
  const complete = answered >= total;
  const saved = isSaved();
  const picks = ["ramen", "consomme", "borscht"].map((id) => deck.byId.get(id)).filter(Boolean);
  while (picks.length < 3) picks.push(deck.items[picks.length]);

  let primary, secondary = "";
  if (complete && saved) {
    primary = { href: "#/results", label: "See your results" };
    secondary = `<button class="btn btn-ghost" id="reset-btn" type="button">Play again</button>`;
  } else if (complete) {
    primary = { href: "#/results", label: "Finish & save your results" };
    secondary = `<button class="btn btn-ghost" id="reset-btn" type="button">Start over</button>`;
  } else if (answered > 0) {
    primary = { href: "#/play", label: `Resume · ${answered} of ${total}` };
    secondary = `<button class="btn btn-ghost" id="reset-btn" type="button">Start over</button>`;
  } else {
    primary = { href: "#/play", label: "Start playing" };
  }

  $("#app").innerHTML = `${headerHTML("")}
  <main class="home">
    <section class="hero">
      <div class="hero-copy">
        <p class="eyebrow">The definitive* kitchen debate</p>
        <h1><span>Soup</span> <em>or</em> <span>Broth?</span></h1>
        <p class="lede">${total} dishes from around the world. One impossible question. Swipe left for <strong class="t-soup">soup</strong>, right for <strong class="t-broth">broth</strong> — then see how your palate compares with the crowd.</p>
        <div class="hero-actions">
          <a class="btn btn-primary" href="${primary.href}">${esc(primary.label)}</a>
          ${secondary}
        </div>
        <p class="hero-stats" id="home-stats">Warming the pot…</p>
      </div>
      <div class="hero-art" aria-hidden="true">
        <figure class="art-card art-back"><img src="${esc(picks[1].image)}" alt=""></figure>
        <figure class="art-card art-mid"><img src="${esc(picks[2].image)}" alt=""></figure>
        <figure class="art-card art-front"><img src="${esc(picks[0].image)}" alt=""><figcaption>${esc(picks[0].name)}<span>Soup or broth?</span></figcaption></figure>
        <span class="art-stamp stamp-soup">Soup</span>
        <span class="art-stamp stamp-broth">Broth</span>
      </div>
    </section>
    <section class="how" aria-label="How to play">
      <div class="how-card"><span class="how-num">1</span><h2>Swipe</h2><p>Drag the card left for soup, right for broth. Tap it for a dish description, or use the buttons and arrow keys.</p></div>
      <div class="how-card"><span class="how-num">2</span><h2>Resume anytime</h2><p>Every answer is kept in this browser, so you can close the tab and pick up exactly where you left off.</p></div>
      <div class="how-card"><span class="how-num">3</span><h2>Face the crowd</h2><p>Add your name at the end. You'll see how often you agree with everyone else — and how you compare with a friend.</p></div>
    </section>
    ${footerHTML()}
  </main>`;

  $("#reset-btn")?.addEventListener("click", () => {
    if (confirm("Clear your answers and start a fresh round?")) {
      resetProgress();
      navigate("#/play");
    }
  });

  const token = renderToken;
  fetchLeaderboard().then((data) => {
    if (renderToken !== token || state.view !== "home") return;
    const el = $("#home-stats");
    if (!el) return;
    el.textContent = data.totalPlayers
      ? `${plural(data.totalPlayers, "player")} at the table · ${plural(data.totalAnswers, "vote")} cast`
      : "No votes yet — be the first to the table.";
  }).catch(() => {
    if (renderToken !== token || state.view !== "home") return;
    const el = $("#home-stats");
    if (el) el.textContent = `${total} dishes · 1 impossible question`;
  });
}

// ---------- game ----------
function currentIndex() {
  return deck.items.findIndex((it) => !state.answers[it.id]);
}
function currentItem() {
  const idx = currentIndex();
  return idx < 0 ? null : deck.items[idx];
}

function cardHTML(item, pos) {
  const info = pos === 0 ? `<button class="card-info" type="button" aria-label="About ${esc(item.name)}" title="About this dish">i</button>` : "";
  return `<article class="card card-${pos}" data-id="${esc(item.id)}">
    <img src="${esc(item.image)}" alt="${esc(item.name)}" draggable="false" decoding="async">
    ${info}
    <div class="card-shade"></div>
    <div class="card-meta">
      <span class="card-origin">${esc(item.origin)}</span>
      <h2 class="card-name">${esc(item.name)}</h2>
    </div>
    <div class="stamp stamp-soup" aria-hidden="true">Soup</div>
    <div class="stamp stamp-broth" aria-hidden="true">Broth</div>
  </article>`;
}

function renderGame() {
  const total = deck.items.length;
  if (countAnswered() >= total) { navigate("#/results"); return; }
  $("#app").innerHTML = `<div class="game">
    <header class="game-bar">
      <a class="game-home" href="#/" aria-label="Back to home">${BOWL_ICON()}</a>
      <div class="progress-wrap">
        <div class="progress" id="progress" role="progressbar" aria-label="Deck progress" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="0"><span class="progress-fill"></span></div>
        <span class="progress-count"><strong>0</strong> / ${total}</span>
      </div>
      <button class="icon-btn" id="undo" type="button" aria-label="Undo last answer" title="Undo last answer (Z)">↶</button>
    </header>
    <main class="game-stage">
      <div class="deck" id="deck"></div>
      <div class="game-actions">
        <button class="choice-btn choice-soup" id="btn-soup" type="button"><span class="arrow" aria-hidden="true">←</span> Soup</button>
        <button class="choice-btn choice-broth" id="btn-broth" type="button">Broth <span class="arrow" aria-hidden="true">→</span></button>
      </div>
      <p class="game-hint"><span class="hint-tap">Tap the card for a description</span><span class="hint-touch"> · swipe left or right to call it</span><span class="hint-keys"> · drag, or use <kbd>←</kbd> <kbd>→</kbd> · <kbd>Z</kbd> to undo</span></p>
    </main>
  </div>`;

  $("#btn-soup").addEventListener("click", () => commit("soup"));
  $("#btn-broth").addEventListener("click", () => commit("broth"));
  $("#undo").addEventListener("click", undo);
  renderDeck();
  updateProgressUI();
}

function preloadNext(idx) {
  const next = deck.items[idx + 1];
  if (next) { const img = new Image(); img.src = next.image; }
}

function renderDeck() {
  const deckEl = $("#deck");
  if (!deckEl) return;
  const idx = currentIndex();
  if (idx < 0) return;
  const slice = deck.items.slice(idx, idx + 3);
  deckEl.innerHTML = slice.map((item, i) => cardHTML(item, i)).join("");
  wireDrag();
  const infoBtn = $("#deck .card-0 .card-info");
  if (infoBtn) infoBtn.addEventListener("click", (e) => { e.stopPropagation(); openDishInfo(currentItem()); });
  preloadNext(idx);
}

function wireDrag() {
  const card = $("#deck .card-0");
  if (!card) return;
  const stampSoup = card.querySelector(".stamp-soup");
  const stampBroth = card.querySelector(".stamp-broth");
  let dragging = false, pid = null, sx = 0, sy = 0, dx = 0, dy = 0, t0 = 0;

  const paint = () => {
    if (!dragging) return;
    const rot = Math.max(-18, Math.min(18, dx / 16));
    card.style.transform = `translate(${dx}px, ${dy * 0.22}px) rotate(${rot}deg)`;
    stampSoup.style.opacity = dx < 0 ? String(Math.min(1, -dx / 78)) : "0";
    stampBroth.style.opacity = dx > 0 ? String(Math.min(1, dx / 78)) : "0";
  };

  card.addEventListener("pointerdown", (e) => {
    if (e.target.closest(".card-info")) return;
    if (busy || dragging || (e.pointerType === "mouse" && e.button !== 0)) return;
    dragging = true;
    pid = e.pointerId;
    sx = e.clientX; sy = e.clientY; dx = 0; dy = 0; t0 = performance.now();
    try { card.setPointerCapture(pid); } catch { /* ignore */ }
    card.classList.add("dragging");
    e.preventDefault();
  });

  card.addEventListener("pointermove", (e) => {
    if (!dragging || e.pointerId !== pid) return;
    dx = e.clientX - sx;
    dy = e.clientY - sy;
    paint();
  });

  const finish = (e) => {
    if (!dragging || e.pointerId !== pid) return;
    dragging = false;
    try { card.releasePointerCapture(pid); } catch { /* ignore */ }
    card.classList.remove("dragging");
    const elapsed = Math.max(1, performance.now() - t0);
    const vx = dx / elapsed;
    const threshold = Math.min(96, Math.max(56, card.offsetWidth * 0.26));
    const fling = Math.abs(dx) > threshold || (Math.abs(vx) > 0.55 && Math.abs(dx) > 28);
    if (fling) {
      commit(dx < 0 ? "soup" : "broth");
      return;
    }
    card.style.transition = "transform 0.28s cubic-bezier(0.2, 0.8, 0.3, 1)";
    card.style.transform = "";
    stampSoup.style.opacity = "0";
    stampBroth.style.opacity = "0";
    setTimeout(() => { card.style.transition = ""; }, 300);
    if (Math.hypot(dx, dy) < 9 && elapsed < 600) openDishInfo(currentItem());
  };
  card.addEventListener("pointerup", finish);
  card.addEventListener("pointercancel", finish);
}

function creditHTML(item) {
  const c = item.credit || {};
  const author = esc(c.author || "Wikimedia Commons contributor");
  const lic = c.license ? (c.licenseUrl ? `<a href="${esc(c.licenseUrl)}" target="_blank" rel="license noopener">${esc(c.license)}</a>` : esc(c.license)) : "";
  const src = c.filePage ? `<a href="${esc(c.filePage)}" target="_blank" rel="noopener">Original photo</a>` : "";
  return [author, lic, src].filter(Boolean).join(" · ");
}

function openDishInfo(item) {
  if (!item) return;
  const old = document.getElementById("dish-dialog");
  if (old) old.remove();
  const dlg = document.createElement("dialog");
  dlg.className = "dish-dialog";
  dlg.id = "dish-dialog";
  dlg.setAttribute("aria-labelledby", "dish-title");
  dlg.innerHTML = `<div class="dish-sheet">
    <img class="dish-sheet-img" src="${esc(item.image)}" alt="${esc(item.name)}">
    <div class="dish-sheet-body">
      <p class="eyebrow">${esc(item.origin)}</p>
      <h2 id="dish-title">${esc(item.name)}</h2>
      <p class="dish-desc">${esc(item.description || "")}</p>
      <p class="dish-credit">Photo: ${creditHTML(item)}</p>
      <button class="btn btn-primary dish-close" type="button">Back to the deck</button>
    </div>
  </div>`;
  document.body.appendChild(dlg);
  const close = () => { if (dlg.open) dlg.close(); };
  dlg.addEventListener("click", (e) => { if (e.target === dlg) close(); });
  dlg.addEventListener("close", () => dlg.remove());
  dlg.querySelector(".dish-close").addEventListener("click", close);
  dlg.showModal();
}

function updateProgressUI() {
  if (!deck) return;
  const total = deck.items.length;
  const done = countAnswered();
  const bar = $("#progress");
  const fill = $(".progress-fill");
  const count = $(".progress-count");
  if (bar) bar.setAttribute("aria-valuenow", String(done));
  if (fill) fill.style.width = `${(100 * done) / total}%`;
  if (count) count.innerHTML = `<strong>${done}</strong> / ${total}`;
  const undoBtn = $("#undo");
  if (undoBtn) undoBtn.disabled = state.order.length === 0;
}

function commit(choice) {
  if (busy || state.view !== "game") return;
  const idx = currentIndex();
  if (idx < 0) return;
  const item = deck.items[idx];
  const card = $("#deck .card-0");
  busy = true;
  state.answers[item.id] = choice;
  state.order.push(item.id);
  persistProgress();
  updateProgressUI();

  const dir = choice === "soup" ? -1 : 1;
  if (card) {
    const stamp = card.querySelector(choice === "soup" ? ".stamp-soup" : ".stamp-broth");
    if (stamp) stamp.style.opacity = "1";
    card.style.transition = "transform 0.32s cubic-bezier(0.25, 0.7, 0.3, 1), opacity 0.32s ease";
    card.style.transform = `translate(${dir * 125}%, 24px) rotate(${dir * 22}deg)`;
    card.style.opacity = "0";
  }
  gameTimer = setTimeout(() => {
    gameTimer = null;
    busy = false;
    if (state.view !== "game") return;
    if (currentIndex() < 0) navigate("#/results");
    else renderDeck();
  }, 300);
}

function undo() {
  if (busy || state.view !== "game") return;
  const last = state.order.pop();
  if (!last) return;
  delete state.answers[last];
  persistProgress();
  updateProgressUI();
  renderDeck();
}

window.addEventListener("keydown", (e) => {
  if (state.view !== "game") return;
  if (document.querySelector("dialog.dish-dialog[open]")) return;
  const tag = (e.target && e.target.tagName) || "";
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;
  if (e.repeat) return;
  const k = e.key;
  if (k === "ArrowLeft") { e.preventDefault(); commit("soup"); }
  else if (k === "ArrowRight") { e.preventDefault(); commit("broth"); }
  else if (k === "i" || k === "I") { e.preventDefault(); openDishInfo(currentItem()); }
  else if (k === "Backspace" || k === "z" || k === "Z" || k === "u" || k === "U") { e.preventDefault(); undo(); }
});

// ---------- results ----------
function reviewListHTML(answers, consensus) {
  return `<details class="review-details"><summary>Review all ${deck.items.length} calls</summary>
    <ol class="review-grid">${deck.items.map((item) => {
      const choice = answers[item.id];
      const c = consensus && consensus[item.id];
      const crowd = c && c.total ? `${pct(c.soup, c.total)}% soup · ${plural(c.total, "vote")}` : "No crowd votes yet";
      return `<li><img class="thumb" src="${esc(item.image)}" alt="" loading="lazy"><div class="r-main"><span class="r-name">${esc(item.name)}</span><span class="r-crowd">${crowd}</span></div><span class="tag tag-${choice}">${choice}</span></li>`;
    }).join("")}</ol>
  </details>`;
}

async function renderResults(token) {
  const app = $("#app");
  const total = deck.items.length;
  const answered = countAnswered();
  if (answered === 0) { navigate("#/play"); return; }
  if (answered < total) {
    app.innerHTML = `${headerHTML("play")}
    <main class="page">
      <div class="page-head"><p class="eyebrow">Your run so far</p><h1>${answered} of ${total} dishes</h1><p>Finish the deck to save your results and join the leaderboard.</p></div>
      <div class="panel empty-state">
        <h2>Still simmering</h2>
        <p>You've made ${plural(answered, "call")} so far. Pick up where you left off — your progress is saved in this browser.</p>
        <a class="btn btn-primary" href="#/play">Resume</a>
      </div>
    </main>${footerHTML()}`;
    return;
  }

  let lb = null;
  try { lb = await fetchLeaderboard(); } catch { lb = null; }
  if (renderToken !== token || state.view !== "results") return;

  const saved = isSaved();
  const summary = agreementFor(state.answers, lb && lb.consensus);
  const soupPct = pct(summary.soup, total);
  const brothPct = 100 - soupPct;

  if (!saved) {
    const prefill = state.player ? state.player.name : "";
    app.innerHTML = `${headerHTML("")}
    <main class="page">
      <div class="page-head"><p class="eyebrow">${total} of ${total} · done</p><h1>That's a full deck.</h1><p>You called <strong>${summary.soup} soups</strong> and <strong>${summary.broth} broths</strong>. Add your name to save your answers and see how you compare with the crowd.</p></div>
      <section class="panel save-panel">
        <h2>Who's at the table?</h2>
        <p class="muted">Your name appears on the leaderboard next to your answers, so pick something you don't mind friends seeing. You can update your answers later from this browser.</p>
        <form id="save-form" novalidate>
          <label class="field-label" for="name-input">Your name</label>
          <div class="name-row">
            <input id="name-input" name="name" type="text" maxlength="24" autocomplete="nickname" placeholder="e.g. Joel" value="${esc(prefill)}" required>
            <button class="btn btn-primary" id="save-btn" type="submit">Save my results</button>
          </div>
          <p class="form-error" id="name-error" role="alert"></p>
          <p class="form-note">Only your name and these answers are stored. Names are visible on the leaderboard; your session secret stays in this browser.</p>
        </form>
        <p class="form-note start-over-note">Rather not save? <button class="link-btn" id="start-over" type="button">Start over and clear your answers</button></p>
      </section>
      <section class="panel">
        ${reviewListHTML(state.answers, lb && lb.consensus)}
      </section>
    </main>${footerHTML()}`;
    $("#name-input")?.focus();
    $("#start-over").addEventListener("click", () => {
      if (confirm("Clear your answers and start a fresh round?")) {
        resetProgress();
        navigate("#/play");
      }
    });
    $("#save-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = $("#name-input");
      const errEl = $("#name-error");
      const btn = $("#save-btn");
      const name = input.value.normalize("NFKC").replace(/[\u0000-\u001f\u007f<>]/g, "").replace(/\s+/g, " ").trim();
      errEl.textContent = "";
      if (name.length < 2 || name.length > 24 || !/[\p{L}\p{N}]/u.test(name)) {
        errEl.textContent = "Names need 2–24 characters, including a letter or number.";
        input.focus();
        return;
      }
      const sameName = state.player && state.player.name.normalize("NFKC").toLowerCase() === name.toLowerCase();
      const usableSecret = sameName && /^[A-Za-z0-9_-]{16,80}$/.test(state.player.secret);
      const secret = usableSecret ? state.player.secret : crypto.randomUUID();
      btn.disabled = true;
      btn.textContent = "Saving…";
      try {
        const data = await api("/api/players", { method: "POST", body: JSON.stringify({ name, secret, answers: state.answers }) });
        state.player = { id: data.player.id, name: data.player.name, secret };
        persistPlayer();
        state.savedSnapshot = answersKey();
        persistProgress();
        lbCache = null; lbCacheAt = 0;
        toast(data.updated ? "Answers updated on the board" : "Saved to the leaderboard");
        render();
      } catch (err) {
        btn.disabled = false;
        btn.textContent = "Save my results";
        errEl.textContent = err.message || "Couldn't save your results. Try again.";
        if (err.code === "name_taken") input.select();
      }
    });
    return;
  }

  // Saved view
  const me = state.player;
  const players = (lb && lb.players) || [];
  const totalAnswers = lb ? lb.totalAnswers : 0;
  const hasCrowd = !!(lb && players.length > 1);
  const myRow = players.find((p) => p.id === me.id);
  const agreement = summary.agreement;
  const contra = [];
  if (lb && lb.consensus) {
    for (const item of deck.items) {
      const choice = state.answers[item.id];
      const c = lb.consensus[item.id];
      if (!c || !c.total || c.majority === null || c.majority === choice) continue;
      const margin = Math.abs(c.soup - c.broth) / c.total;
      contra.push({ item, choice, c, margin });
    }
    contra.sort((a, b) => a.margin - b.margin);
  }
  const contraHTML = contra.slice(0, 6).map(({ item, choice, c }) => {
    const other = choice === "soup" ? "broth" : "soup";
    const majorityPct = pct(c[other], c.total);
    return `<li><img class="thumb" src="${esc(item.image)}" alt="" loading="lazy"><div class="c-main"><span class="c-name">${esc(item.name)}</span><span class="c-sub">You said <strong>${choice}</strong> · ${majorityPct}% of ${plural(c.total, "vote")} said ${other}</span></div><span class="tag tag-${choice}">${choice}</span></li>`;
  }).join("");

  let crowdNote;
  if (!lb) crowdNote = "Couldn't reach the leaderboard just now — your answers are saved. Refresh to see how the crowd voted.";
  else if (!hasCrowd) crowdNote = "You're first to the table — crowd agreement will get more interesting once a friend has played.";
  else crowdNote = `You matched the majority on ${summary.agree} of ${total} dishes. Ties count for everyone.`;

  app.innerHTML = `${headerHTML("")}
  <main class="page">
    <div class="page-head">
      <p class="eyebrow">Your results</p>
      <h1>That's a full deck.</h1>
    </div>
    <section class="panel">
      <div class="result-top">
        <h2>Your palate</h2>
        <span class="pill">Saved as ${esc(me.name)}</span>
      </div>
      <p class="big-line">You called <strong>${summary.soup} soups</strong> and <strong>${summary.broth} broths</strong>.</p>
      <div class="split-wrap">
        <div class="split-bar" role="img" aria-label="${soupPct}% soup, ${brothPct}% broth"><span class="s-soup" style="width:${soupPct}%"></span><span class="s-broth" style="flex:1"></span></div>
        <div class="split-labels"><span class="l-soup">Soup ${soupPct}%</span><span class="l-broth">Broth ${brothPct}%</span></div>
      </div>
      <div class="stat-grid">
        <div class="stat"><span class="stat-num">${!hasCrowd || agreement === null ? "—" : agreement + "%"}</span><span class="stat-label">agree with the crowd</span></div>
        <div class="stat"><span class="stat-num">${hasCrowd ? summary.agree : "—"}</span><span class="stat-label">calls with the majority</span></div>
        <div class="stat"><span class="stat-num">${hasCrowd ? total - summary.agree : "—"}</span><span class="stat-label">against the grain</span></div>
      </div>
      <p class="muted">${crowdNote}${myRow && myRow.rank ? ` You're currently <strong>#${myRow.rank}</strong> on the leaderboard.` : ""}</p>
      <div class="result-actions">
        <a class="btn btn-primary" href="#/leaderboard">See the leaderboard</a>
        <a class="btn" href="#/compare">Compare with a friend</a>
        <button class="btn btn-ghost" id="play-again" type="button">Start over</button>
      </div>
    </section>
    ${contra.length && hasCrowd ? `<section class="panel">
      <h2>Against the grain</h2>
      <p class="muted">The calls where the crowd leaned the other way.</p>
      <ul class="contrarian-list">${contraHTML}</ul>
    </section>` : ""}
    <section class="panel">${reviewListHTML(state.answers, lb && lb.consensus)}</section>
  </main>${footerHTML()}`;

  $("#play-again")?.addEventListener("click", () => {
    if (confirm("Clear your answers and start a fresh round? Your leaderboard entry stays until you save again.")) {
      resetProgress();
      navigate("#/play");
    }
  });
}

// ---------- leaderboard ----------
function currentPlayerId() {
  return state.player && state.player.id ? state.player.id : null;
}

async function renderLeaderboard(token) {
  const app = $("#app");
  app.innerHTML = `${headerHTML("leaderboard")}
  <main class="page">
    <div class="page-head"><p class="eyebrow">The crowd</p><h1>Leaderboard</h1><p>Ranked by how often each player agrees with the crowd's majority verdict. Answer ${10}+ dishes to qualify; ties count for everyone.</p></div>
    <div class="loading">Tallying the votes…</div>
  </main>${footerHTML()}`;

  let data;
  try {
    data = await fetchLeaderboard(true);
  } catch (err) {
    if (renderToken !== token || state.view !== "leaderboard") return;
    app.innerHTML = `${headerHTML("leaderboard")}
    <main class="page">
      <div class="page-head"><p class="eyebrow">The crowd</p><h1>Leaderboard</h1></div>
      <div class="panel error-panel"><h2>The kitchen is quiet</h2><p class="muted">${esc(err.message || "Couldn't load the leaderboard.")}</p><button class="btn btn-primary" id="retry-lb" type="button">Try again</button></div>
    </main>${footerHTML()}`;
    $("#retry-lb")?.addEventListener("click", () => navigate("#/leaderboard"));
    return;
  }
  if (renderToken !== token || state.view !== "leaderboard") return;

  const total = deck.items.length;
  const me = currentPlayerId();
  const players = data.players;

  const rows = players.map((p) => {
    const isMe = p.id === me;
    const soupShare = pct(p.soup, p.answered);
    return `<li class="board-row ${isMe ? "is-me " : ""}${p.ranked ? "" : "is-unranked"}">
      <span class="rank${p.rank && p.rank <= 3 ? " top" : ""}">${p.rank ? "#" + p.rank : "—"}</span>
      <div class="board-main">
        <div class="board-name">${esc(p.name)}${isMe ? '<span class="you">you</span>' : ""}</div>
        <div class="board-sub">${p.answered} / ${total} answered · ${soupShare}% soup · ${100 - soupShare}% broth${p.ranked ? "" : ` · needs ${data.minRanked} to rank`}</div>
      </div>
      <div class="board-score"><strong>${p.agreement === null ? "—" : p.agreement + "%"}</strong><span>match</span></div>
      <button class="btn btn-small compare-btn" type="button" data-compare="${esc(p.id)}">Compare</button>
    </li>`;
  }).join("");

  const divisive = deck.items.map((item) => ({ item, c: data.consensus[item.id] }))
    .filter(({ c }) => c && c.total >= 2 && c.soup > 0 && c.broth > 0)
    .sort((a, b) => Math.abs(a.c.soup - a.c.broth) / a.c.total - Math.abs(b.c.soup - b.c.broth) / b.c.total || b.c.total - a.c.total)
    .slice(0, 6);
  const divisiveHTML = divisive.map(({ item, c }) => {
    const sp = pct(c.soup, c.total);
    return `<li class="divisive-item"><img class="thumb" src="${esc(item.image)}" alt="" loading="lazy"><div class="d-main"><div class="d-name">${esc(item.name)}</div><div class="d-bar" aria-hidden="true"><span class="s-soup" style="width:${sp}%"></span><span class="s-broth" style="flex:1"></span></div><div class="d-counts">${sp}% soup · ${100 - sp}% broth · ${plural(c.total, "vote")}</div></div></li>`;
  }).join("");

  app.innerHTML = `${headerHTML("leaderboard")}
  <main class="page">
    <div class="page-head"><p class="eyebrow">The crowd</p><h1>Leaderboard</h1><p>Ranked by how often each player agrees with the crowd's majority verdict. Answer ${data.minRanked}+ dishes to qualify; ties count for everyone.</p></div>
    ${players.length === 0 ? `<div class="panel empty-state"><h2>No one's at the table yet</h2><p>Be the first to take on the deck and set the consensus everyone else will be measured against.</p><a class="btn btn-primary" href="#/play">Start playing</a></div>` : `
      <div class="board-stats"><span>${plural(data.totalPlayers, "player")}</span><span>·</span><span>${plural(data.totalAnswers, "vote")} cast</span>${data.totalPlayers === 1 ? '<span>·</span><span>Invite a friend so there is a crowd to agree with</span>' : ""}</div>
      <ol class="board">${rows}</ol>
    `}
    <section class="panel" style="margin-top:18px">
      <h2>The crowd's closest calls</h2>
      ${divisive.length ? `<p class="muted" style="margin-top:0">The dishes splitting the room most evenly right now.</p><ul class="divisive" style="list-style:none;padding:0;margin:0">${divisiveHTML}</ul>` : '<p class="muted" style="margin:0">Divisive dishes will appear here once a few more votes are in.</p>'}
    </section>
  </main>${footerHTML()}`;

  $$(".compare-btn", app).forEach((btn) => btn.addEventListener("click", () => {
    const id = btn.dataset.compare;
    const meId = currentPlayerId();
    if (meId && meId !== id) navigate(`#/compare?a=${encodeURIComponent(meId)}&b=${encodeURIComponent(id)}`);
    else navigate(`#/compare?b=${encodeURIComponent(id)}`);
  }));
}

// ---------- compare ----------
async function renderCompare(token, params) {
  const app = $("#app");
  app.innerHTML = `${headerHTML("compare")}
  <main class="page">
    <div class="page-head"><p class="eyebrow">Head to head</p><h1>Compare two people</h1><p>Pick two players to see where your taste buds agree — and exactly which dishes you'd argue about.</p></div>
    <div class="loading">Finding the players…</div>
  </main>${footerHTML()}`;

  let data;
  try {
    data = await fetchLeaderboard();
  } catch (err) {
    if (renderToken !== token || state.view !== "compare") return;
    app.innerHTML = `${headerHTML("compare")}
    <main class="page"><div class="page-head"><p class="eyebrow">Head to head</p><h1>Compare two people</h1></div>
    <div class="panel error-panel"><h2>The kitchen is quiet</h2><p class="muted">${esc(err.message || "Couldn't load players.")}</p><button class="btn btn-primary" id="retry-compare" type="button">Try again</button></div></main>${footerHTML()}`;
    $("#retry-compare")?.addEventListener("click", () => navigate("#/compare"));
    return;
  }
  if (renderToken !== token || state.view !== "compare") return;

  const players = data.players;
  const valid = (id) => players.some((p) => p.id === id);
  const meId = currentPlayerId();
  const me = meId && valid(meId) ? meId : null;
  let a = params.get("a");
  let b = params.get("b");
  if (b && !a) {
    if (me && me !== b) a = me;
    else a = (players.find((p) => p.id !== b) || {}).id || null;
    if (a === b) a = null;
  }
  if (!a || !valid(a)) a = me || (players[0] && players[0].id) || null;
  if (!b || !valid(b) || b === a) b = ((players.find((p) => p.id !== a) || {}).id) || null;

  if (players.length < 2) {
    app.innerHTML = `${headerHTML("compare")}
    <main class="page">
      <div class="page-head"><p class="eyebrow">Head to head</p><h1>Compare two people</h1></div>
      <div class="panel empty-state"><h2>${players.length === 1 ? "One player so far" : "No players yet"}</h2><p>Comparisons need two people at the table. Play your round, then send the link to a friend and compare when they've finished.</p><a class="btn btn-primary" href="#/play">Play the deck</a></div>
    </main>${footerHTML()}`;
    return;
  }

  const opts = (sel) => players.map((p) => `<option value="${esc(p.id)}"${p.id === sel ? " selected" : ""}>${esc(p.name)}${p.id === me ? " (you)" : ""} · ${p.answered}/${deck.items.length}</option>`).join("");

  app.innerHTML = `${headerHTML("compare")}
  <main class="page">
    <div class="page-head"><p class="eyebrow">Head to head</p><h1>Compare two people</h1><p>Pick two players to see where your taste buds agree — and exactly which dishes you'd argue about.</p></div>
    <section class="panel">
      <div class="compare-picker">
        <div class="picker-field"><label for="pick-a">First player</label><select id="pick-a">${opts(a)}</select></div>
        <span class="vs-badge" aria-hidden="true">vs</span>
        <div class="picker-field"><label for="pick-b">Second player</label><select id="pick-b">${opts(b)}</select></div>
      </div>
      <div id="compare-body" class="loading">Comparing…</div>
    </section>
  </main>${footerHTML()}`;

  const go = () => {
    const na = $("#pick-a").value, nb = $("#pick-b").value;
    if (na === nb) { toast("Pick two different players to compare"); return; }
    navigate(`#/compare?a=${encodeURIComponent(na)}&b=${encodeURIComponent(nb)}`);
  };
  $("#pick-a").addEventListener("change", go);
  $("#pick-b").addEventListener("change", go);

  if (!a || !b) return;
  let cmp;
  try {
    cmp = await api(`/api/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`);
  } catch (err) {
    if (renderToken !== token || state.view !== "compare") return;
    const body = $("#compare-body");
    if (body) { body.className = "error-panel"; body.innerHTML = `<p class="muted">${esc(err.message || "Couldn't compare those players.")}</p><button class="btn" id="retry-cmp" type="button">Try again</button>`; $("#retry-cmp")?.addEventListener("click", () => navigate(`#/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`)); }
    return;
  }
  if (renderToken !== token || state.view !== "compare") return;

  const A = cmp.a, B = cmp.b, stats = cmp.stats;
  const labelA = A.id === me ? `${A.name} (you)` : A.name;
  const labelB = B.id === me ? `${B.name} (you)` : B.name;
  const onlyA = Object.keys(A.answers).filter((id) => !(id in B.answers)).length;
  const onlyB = Object.keys(B.answers).filter((id) => !(id in A.answers)).length;

  const splitItems = [], bothSoupItems = [], bothBrothItems = [], onlyAItems = [], onlyBItems = [];
  for (const item of deck.items) {
    const ca = A.answers[item.id], cb = B.answers[item.id];
    if (ca && cb) {
      if (ca !== cb) splitItems.push({ item, ca, cb });
      else if (ca === "soup") bothSoupItems.push({ item, ca, cb });
      else bothBrothItems.push({ item, ca, cb });
    } else if (ca) onlyAItems.push({ item, ca });
    else if (cb) onlyBItems.push({ item, cb });
  }
  const agreeItems = [...bothSoupItems, ...bothBrothItems];

  const splitItemHTML = ({ item, ca, cb }) => `<li><img class="thumb" src="${esc(item.image)}" alt="" loading="lazy"><div class="cmp-main"><span class="cmp-name">${esc(item.name)}</span><div class="cmp-calls"><span class="cmp-tag who">${esc(A.name)}</span><span class="cmp-tag ${ca}">${ca}</span><span class="cmp-tag who">${esc(B.name)}</span><span class="cmp-tag ${cb}">${cb}</span></div></div></li>`;
  const agreeItemHTML = ({ item, ca }) => `<li><img class="thumb" src="${esc(item.image)}" alt="" loading="lazy"><div class="cmp-main"><span class="cmp-name">${esc(item.name)}</span><div class="cmp-calls"><span class="cmp-tag ${ca}">Both ${ca}</span></div></div></li>`;
  const onlyItemHTML = ({ item, ca }, person) => `<li><img class="thumb" src="${esc(item.image)}" alt="" loading="lazy"><div class="cmp-main"><span class="cmp-name">${esc(item.name)}</span><div class="cmp-calls"><span class="cmp-tag who">${esc(person)}</span><span class="cmp-tag ${ca}">${ca}</span></div></div></li>`;

  const splitHTML = splitItems.map(splitItemHTML).join("");
  const agreeHTML = agreeItems.map(agreeItemHTML).join("");

  const filters = {
    "both-soup": { title: "Both called soup", items: bothSoupItems, html: bothSoupItems.map(agreeItemHTML).join(""), empty: "No dishes where you both called soup." },
    "both-broth": { title: "Both called broth", items: bothBrothItems, html: bothBrothItems.map(agreeItemHTML).join(""), empty: "No dishes where you both called broth." },
    "split": { title: "Where you split", items: splitItems, html: splitHTML, empty: "No disagreements on the dishes you both answered." },
    "only-a": { title: `Only ${labelA} answered`, items: onlyAItems, html: onlyAItems.map((x) => onlyItemHTML(x, A.name)).join(""), empty: `${A.name} hasn't answered any dish on their own.` },
    "only-b": { title: `Only ${labelB} answered`, items: onlyBItems, html: onlyBItems.map((x) => onlyItemHTML(x, B.name)).join(""), empty: `${B.name} hasn't answered any dish on their own.` },
  };
  const defaultHTML = `
    <div class="compare-section">
      <h2>Where you split · ${splitItems.length}</h2>
      ${splitItems.length ? `<ul class="compare-list">${splitHTML}</ul>` : '<p class="empty-note">No disagreements on the dishes you both answered.</p>'}
    </div>
    <div class="compare-section">
      <details class="review-details"${splitItems.length === 0 ? " open" : ""}><summary>Where you agreed · ${agreeItems.length}</summary>
        ${agreeItems.length ? `<ul class="compare-list" style="margin-top:12px">${agreeHTML}</ul>` : '<p class="empty-note" style="margin-top:10px">Nothing in common yet.</p>'}
      </details>
    </div>`;

  const body = $("#compare-body");
  body.className = "";
  body.innerHTML = `
    <div class="compare-hero">
      <p class="compare-names"><strong>${esc(labelA)}</strong> <span>vs</span> <strong>${esc(labelB)}</strong></p>
      <div class="compare-score">${stats.agreement === null ? "—" : stats.agreement + "<small>%</small>"}</div>
      <p class="compare-sub">${stats.common ? `${stats.agree} of ${plural(stats.common, "shared dish", "shared dishes")} matched` : "You haven't both answered the same dish yet"}</p>
      <div class="compare-chips" role="group" aria-label="Filter dishes">
        <button class="chip" type="button" data-filter="both-soup" aria-pressed="false">Both soup · ${stats.bothSoup}</button>
        <button class="chip" type="button" data-filter="both-broth" aria-pressed="false">Both broth · ${stats.bothBroth}</button>
        <button class="chip" type="button" data-filter="split" aria-pressed="false">Split · ${stats.split}</button>
        <button class="chip" type="button" data-filter="only-a" aria-pressed="false">${esc(A.name)} only · ${onlyA}</button>
        <button class="chip" type="button" data-filter="only-b" aria-pressed="false">${esc(B.name)} only · ${onlyB}</button>
      </div>
    </div>
    <div id="compare-results"></div>
    <div class="compare-actions">
      <button class="btn btn-primary" id="copy-compare" type="button">Copy link to this comparison</button>
      <a class="btn" href="#/leaderboard">Back to leaderboard</a>
    </div>`;

  const resultsEl = $("#compare-results");
  const chipEls = $$(".compare-chips .chip", body);
  let activeFilter = null;
  const paintFilter = (key) => {
    activeFilter = key;
    chipEls.forEach((chip) => chip.setAttribute("aria-pressed", chip.dataset.filter === key ? "true" : "false"));
    if (!key) { resultsEl.innerHTML = defaultHTML; return; }
    const f = filters[key];
    resultsEl.innerHTML = `<div class="compare-section">
      <div class="compare-section-head">
        <h2>${esc(f.title)} · ${f.items.length}</h2>
        <button class="link-btn filter-clear" type="button">Show all</button>
      </div>
      ${f.items.length ? `<ul class="compare-list">${f.html}</ul>` : `<p class="empty-note">${esc(f.empty)}</p>`}
    </div>`;
    $(".filter-clear", resultsEl).addEventListener("click", () => {
      paintFilter(null);
      const chip = chipEls.find((c) => c.dataset.filter === key);
      if (chip) chip.focus();
    });
  };
  chipEls.forEach((chip) => chip.addEventListener("click", () => {
    paintFilter(activeFilter === chip.dataset.filter ? null : chip.dataset.filter);
  }));
  paintFilter(null);

  $("#copy-compare").addEventListener("click", async () => {
    const link = `${location.origin}${location.pathname}#/compare?a=${encodeURIComponent(a)}&b=${encodeURIComponent(b)}`;
    try {
      await navigator.clipboard.writeText(link);
      toast("Comparison link copied");
    } catch {
      window.prompt("Copy this comparison link:", link);
    }
  });
}

// ---------- boot ----------
async function init() {
  try {
    const res = await fetch("deck.json", { cache: "no-cache" });
    if (!res.ok) throw new Error("Couldn't load the deck.");
    const data = await res.json();
    deck = { title: data.title, items: data.items, byId: new Map(data.items.map((i) => [i.id, i])) };
  } catch (err) {
    $("#app").innerHTML = `<main class="noscript"><h1>Soup or Broth?</h1><p>${esc(err.message || "Couldn't load the deck.")}</p></main>`;
    return;
  }
  loadState();
  sanitizeProgress();
  window.addEventListener("hashchange", render);
  render();
}

init();
