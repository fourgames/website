// Market section 7, two ways to use the niches for deciding what to make next:
//   My games in their niches: each of our games (index.json games), the niche Claude put it in, how that
//     niche is doing (crowding, hit chance, typical earnings) and its closest rivals and recent hits.
//   Idea checker: type a game idea in a sentence or two; Claude places it in a niche, and this shows that
//     niche's numbers and what happened after its breakout hits (view E's follow-ups).
// Both ask the server (server/gamedata/nichecheck.py: POST niches/mine and niches/idea), which runs the niche
// job's own classify prompt and list (server/steamdata/niches.py) and spends from its cap: paused or capped
// there, they say so and spend nothing. A game is sorted once (then read back free); an idea costs about
// $0.003 the first time in an hour and $0.0002 after (the niche list is cached). With ctx.dataOverride
// there's no server, and a local guess from the sample data stands in, marked as such.
//
// The numbers come from market-niches.js (nicheData rows); nicheFacts() is the pure part, for the test.

import { likeness, followUps, noPlayersVs } from "./market-niche-views.js";

const HIT = 90;
const PREFIX = "mkv-niches-";
const RIVALS = 5;
const IDEAS_KEPT = 8;

const num = (n) => n == null || !Number.isFinite(n) ? "–" : Math.round(n).toLocaleString("en-US");
const pct = (x) => x == null || !Number.isFinite(x) ? "–" : `${Math.round(x * 100)}%`;
const times = (x) => x == null || !Number.isFinite(x) ? "–" : `×${x.toFixed(x >= 10 ? 0 : 1)}`;
const usd = (n) => n == null || !Number.isFinite(n) ? "–" : n >= 1e6 ? `$${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${Math.round(n)}`;
const storeUrl = (appid) => `https://store.steampowered.com/app/${appid}/`;
const month = (day) => new Date(day * 86400000).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

const MIN_RIVAL_REVIEWS = 10;

// --- The numbers (no DOM) ------------------------------------------------------------------

// One niche's numbers and games, for a game of ours (`self`: its row in games.json, for its tags) or an idea.
// rivals: the niche's other games, most alike first when we know our game's tags (else most reviewed);
// hits: its paid games out in the last year that earned a hit, most made first.
export function nicheFacts(d, nid, today, self = null) {
  if (nid == null) return null;
  const row = d.rows.find((r) => r.id === Number(nid)) || null;
  const games = d.sorted.filter((g) => (g.niche || []).includes(Number(nid)) && (!self || g.appid !== self.appid));
  const withLike = games.map((g) => ({ ...g, like: self ? likeness(self, g) : null }));
  const order = (a, b) => self ? (b.like - a.like) || b.reviews - a.reviews : b.reviews - a.reviews || b.day - a.day;
  // A rival players have actually bought (10+ reviews) first: a game nobody plays isn't competition.
  const played = withLike.filter((g) => g.reviews >= MIN_RIVAL_REVIEWS).sort(order);
  const rivals = [...played, ...withLike.filter((g) => !(g.reviews >= MIN_RIVAL_REVIEWS)).sort(order)].slice(0, RIVALS);
  const hits = withLike.filter((g) => g.earn != null && g.earn >= HIT && today - g.day <= 365).sort((a, b) => (b.rev || 0) - (a.rev || 0)).slice(0, RIVALS);
  return { row, rivals, hits, n: games.length };
}

// Crowding in plain words, from releases in the niche among the sorted games; none while under half
// the games are sorted (the counts are far too low then).
function crowding(row, cov) {
  if (!row || cov < 0.5) return null;
  if (row.rel90 >= 10 || row.last12 >= 40) return ["crowded", "is-warn"];
  if (row.last12 >= 12) return ["busy", null];
  return ["quiet", "is-ok"];
}

// --- The view --------------------------------------------------------------------------------

export function mineAndIdea(ctx, v, d, today, paint) {
  const h = ctx.h;
  v.mine ||= { state: "idle", data: null, error: null };
  v.idea ||= { state: "idle", error: null, list: loadIdeas(ctx) };
  const own = (ctx.ownGames ? ctx.ownGames() : []).filter((g) => g && g.appId);
  if (own.length && v.mine.state === "idle") loadMine(ctx, v, d, own, paint);
  return h("div.mmn-mine",
    h("section.mm-section", h("h2", "My games in their niches"),
      h("p.mm-sub", "The niche Claude put each of our games in, from its store page, and how that niche is doing. Rivals and hits come from the games sorted so far."),
      mineBody(ctx, v, d, today, own, paint)),
    h("section.mm-section", h("h2", "Idea checker"),
      h("p.mm-sub", "Describe a game idea in a sentence or two: what you do and the setting. Claude places it in a niche the same way it sorts Steam games, and this shows how that niche is doing and what happened after its breakout hits."),
      ideaBody(ctx, v, d, today, paint)));
}

function mineBody(ctx, v, d, today, own, paint) {
  const h = ctx.h, m = v.mine;
  if (!own.length) return h("p.mm-note", "None of our games is in the dashboard's game list yet.");
  if (m.state === "loading" && !m.data) return h("p.mm-note", "Asking the server which niche each game is in (a game not sorted yet is sorted now)…");
  if (m.error && !m.data) return h("div", h("p.mm-note.mm-stale", m.error), h("button.mm-btn", { type: "button", onclick: () => loadMine(ctx, v, d, own, paint, true) }, "Try again"));
  const got = m.data?.games || {};
  const cards = own.map((g) => {
    const placed = got[String(g.appId)];
    const self = d.all.find((x) => x.appid === g.appId) || null;
    const head = h("div.mmn-mine-head", h("a.mm-link", { href: storeUrl(g.appId), target: "_blank", rel: "noopener" }, h("b", g.name)));
    if (!placed) return h("div.mmn-card", head, h("p.mm-small.mm-dim", m.data?.missing?.includes(g.appId) ? "Not in the server's Steam data yet (no store page, or too new)." : "Not sorted yet."));
    if (!placed.niche) {
      return h("div.mmn-card", head, placed.proposed
        ? h("p.mmn-words", "No niche in the list fits it well. Claude proposed a new one: ", h("b", placed.proposed), placed.proposedFamily ? ` (under ${placed.proposedFamily})` : "", ". It joins the list once a few more games share it.")
        : h("p.mm-small.mm-dim", "Not sorted yet."));
    }
    return h("div.mmn-card", head, nicheBlock(ctx, d, today, placed.niche, placed.niche2, self));
  });
  return h("div",
    m.data?.stopped ? h("p.mm-small.mmn-pending", `Some games aren't sorted: ${m.data.stopped}`) : null,
    m.data?.sortedNow ? h("p.mm-small.mm-dim", `Sorted ${m.data.sortedNow} of our games just now for $${(m.data.usd || 0).toFixed(4)} (from the niche spend cap).`) : null,
    m.fake ? h("p.mm-small.mm-dim", "Sample answer: there's no server in this test view, so each game gets the niche of the sorted game most like it.") : null,
    ...cards,
    h("p.mm-small", h("button.mmn-linkbtn", { type: "button", onclick: () => loadMine(ctx, v, d, own, paint, true) }, m.state === "loading" ? "Checking…" : "Check again"),
      h("span.mm-dim", " (a game whose store text changed is sorted again)")));
}

// One niche: what it is, its numbers, rivals and recent hits. Used for our games and ideas alike.
function nicheBlock(ctx, d, today, niche, niche2, self) {
  const h = ctx.h, f = nicheFacts(d, niche.id, today, self), r = f.row;
  const cov = d.sorted.length / Math.max(1, d.total);
  const crowd = crowding(r, cov);
  const games = (n) => `${num(n)} game${n === 1 ? "" : "s"}`;
  const link = (g) => h("a.mm-link", { href: storeUrl(g.appid), target: "_blank", rel: "noopener" }, g.name);
  return h("div",
    h("p.mmn-words", h("b", niche.name), niche.familyName && niche.familyName !== niche.name ? h("span.mm-dim", ` · ${niche.familyName}`) : null,
      niche2 ? h("span.mm-dim", ` (also ${niche2.name})`) : null),
    niche.about ? h("p.mmn-about.mm-dim", niche.about) : null,
    r && r.games ? h("div.mmn-facts",
      fact(h, "Crowding", crowd ? h("span.mmn-state", { class: crowd[1] }, crowd[0]) : h("b", `${games(r.games)} sorted`),
        `${crowd ? `${games(r.games)} in 3 years, ` : `in 3 years (only ${cov < 0.1 ? (cov * 100).toFixed(1) : Math.round(cov * 100)}% of games are sorted yet), `}${num(r.rel90)} in the last 90 days, ${num(r.soon)} coming soon${r.growth > 0 ? ` · growth ${r.growth === Infinity ? "new" : times(r.growth)}` : ""}`),
      fact(h, "Hit chance", h("b", pct(r.hitRate)), `${times(r.lift)} Steam's ${pct(d.base.hit)} · ${num(r.hits)} of ${num(r.paid)} paid games (${r.sure})`),
      fact(h, "Typical paid game", h("b", usd(r.medRev)), r.medEarn != null ? `earn index ${Math.round(r.medEarn)}` : ""),
      fact(h, "Found no players", h("b", r.noPlayers == null ? "–" : pct(r.noPlayers)),
        r.noPlayers == null ? "too few games out 3+ months to tell" : `${num(r.unfound)} of ${num(r.aged)} games out 3+ months have no review${noPlayersVs(r, d.base.noPlayers) ? ` · ${noPlayersVs(r, d.base.noPlayers)}` : ""}`))
      : h("p.mm-small.mm-dim", `No other game in this niche is sorted yet (${num(d.sorted.length)} of ${num(d.total)} games are so far), so there are no numbers for it yet.`),
    f.rivals.length ? h("p.mm-small", h("b", self ? "Closest rivals: " : "Biggest in it: "), ...f.rivals.flatMap((g, i) => [i ? " · " : "", link(g),
      h("span.mm-dim", ` (${month(g.day)}, ${num(g.reviews)} reviews${g.rev != null ? `, ${usd(g.rev)}` : ""}${self && g.like != null ? `, ${pct(g.like)} alike` : ""})`)])) : null,
    h("p.mm-small", h("b", "Recent hits: "), f.hits.length ? f.hits.flatMap((g, i) => [i ? " · " : "", link(g), h("span.mm-dim", ` (${month(g.day)}, ${usd(g.rev)}, earn ${g.earn})`)])
      : h("span.mm-dim", "none in the last year among the sorted games")));
}

const fact = (h, label, value, sub) => h("div.mmn-fact", h("span.mm-dim", label), h("div", value), sub ? h("span.mm-small.mm-dim", sub) : null);

function ideaBody(ctx, v, d, today, paint) {
  const h = ctx.h, s = v.idea;
  if (!s.input) {
    s.input = h("textarea.mm-select.mmn-idea", { rows: "3", maxlength: "1500", placeholder: "e.g. You run a night-shift laundromat for monsters: sort, wash and fold their strange clothes before dawn.", "aria-label": "Your game idea" });
  }
  const go = () => checkIdea(ctx, v, d, paint);
  const busy = s.state === "loading";
  return h("div",
    s.input,
    h("div.mmn-ctl-row",
      h("button.mm-btn", { type: "button", disabled: busy || null, onclick: go }, busy ? "Claude is placing it…" : "Place my idea"),
      h("span.mm-small.mm-dim", ctx.dataOverride ? "Test view: a local guess stands in for Claude." : "About $0.003 (less when asked again within the hour), from the niche spend cap. Paused or capped above: it won't run.")),
    s.error ? h("p.mm-note.mm-stale", s.error) : null,
    ...s.list.map((it, i) => ideaResult(ctx, v, d, today, it, i, paint)));
}

function ideaResult(ctx, v, d, today, it, i, paint) {
  const h = ctx.h, r = it.result;
  const drop = h("button.mmn-linkbtn", { type: "button", title: "Remove this idea from the list", onclick: () => { v.idea.list.splice(i, 1); saveIdeas(ctx, v.idea.list); paint(); } }, "remove");
  const head = h("div.mmn-mine-head", h("span", h("b", "“"), it.text, h("b", "”")), h("span.mm-small.mm-dim", ` ${new Date(it.at * 1000).toLocaleDateString("en-GB")}${it.fake ? " · sample guess" : ""} · `, drop));
  if (!r.niche) {
    return h("div.mmn-card", head, h("p.mmn-words", "No niche in the list fits it. Claude would call it ", h("b", r.proposed || "something new"),
      r.proposedFamily ? ` (under ${r.proposedFamily})` : "", ": possibly a gap, or just something nobody has made yet. Try describing it another way to see its nearest niche."));
  }
  if (!v.ideaFollow) v.ideaFollow = new Map();
  if (!v.ideaFollow.has(r.niche.id)) v.ideaFollow.set(r.niche.id, followUps(d.all, today, (g) => (g.niche || []).includes(r.niche.id)));
  const after = v.ideaFollow.get(r.niche.id).slice(0, 3);
  return h("div.mmn-card", head, nicheBlock(ctx, d, today, r.niche, r.niche2, null),
    h("p.mm-small", h("b", "After a hit: "), after.length
      ? after.flatMap((x, k) => [k ? " · " : "", h("a.mm-link", { href: storeUrl(x.hit.appid), target: "_blank", rel: "noopener" }, x.hit.name),
        h("span.mm-dim", ` (${month(x.hit.day)}): ${num(x.n)} similar games after it, ${num(x.hits)} hits${x.best ? `; best ${x.best.name}, ${usd(x.best.rev)}` : ""}`)])
      : h("span.mm-dim", "no breakout hit in this niche among the sorted games yet (view E shows them by Steam tags)")));
}

// --- Talking to the server (or the local stand-in) ---------------------------------------------

async function loadMine(ctx, v, d, own, paint, again = false) {
  const m = v.mine;
  if (m.state === "loading") return;
  m.state = "loading"; m.error = null;
  if (again) paint();
  try {
    if (ctx.dataOverride) {
      await new Promise((ok) => setTimeout(ok, 300));
      m.data = fakeMine(d, own); m.fake = true;
    } else {
      m.data = await (await ctx.adminSend("niches/mine", "POST", { appids: own.slice(0, 20).map((g) => g.appId) })).json();
    }
    m.state = "done";
  } catch (e) {
    if (e.signedOut) { m.state = "idle"; return; }
    m.state = "error";
    m.error = [404, 405].includes(e.status) || /HTTP 40[45]\b/.test(e.message || "")
      ? "The game-data server isn't running the niche check yet: it needs a restart with the new code (server/gamedata/nichecheck.py)."
      : e.name === "TimeoutError" ? "The server didn't answer in time; try again." : `Couldn't get our games' niches: ${e.reason || e.message || e}`;
  }
  paint();
}

async function checkIdea(ctx, v, d, paint) {
  const s = v.idea, text = s.input.value.trim();
  if (text.length < 10) { s.error = "Say a little more: what you do in it, and the setting."; paint(); return; }
  s.state = "loading"; s.error = null; paint();
  try {
    const result = ctx.dataOverride
      ? await new Promise((ok) => setTimeout(() => ok(fakeIdea(d, text)), 500))
      : await (await ctx.adminSend("niches/idea", "POST", { text })).json();
    s.list.unshift({ text, at: Math.floor(Date.now() / 1000), result, fake: !!ctx.dataOverride || null });
    s.list = s.list.slice(0, IDEAS_KEPT);
    saveIdeas(ctx, s.list);
    s.input.value = "";
  } catch (e) {
    if (!e.signedOut) s.error = [404, 405].includes(e.status) || /HTTP 40[45]\b/.test(e.message || "")
      ? "The game-data server isn't running the idea checker yet: it needs a restart with the new code (server/gamedata/nichecheck.py)."
      : e.name === "TimeoutError" ? "Claude didn't answer in time; try again." : `${e.reason || e.message || e}`;
  } finally {
    s.state = "idle";
  }
  paint();
}

function loadIdeas(ctx) {
  try { const l = JSON.parse(ctx.store.get(`${PREFIX}ideas`) || "[]"); return Array.isArray(l) ? l.filter((x) => x && x.result) : []; } catch { return []; }
}
function saveIdeas(ctx, list) { try { ctx.store.set(`${PREFIX}ideas`, JSON.stringify(list)); } catch {} }

const info = (d, id) => {
  const n = d.listed[id];
  return n ? { id: Number(id), name: n[0], about: n[2] || "", family: n[1], familyName: d.families[n[1]]?.[0] || "" } : null;
};

// The test view's stand-ins: each of our games gets the niche of the sorted game most like it on tags.
export function fakeMine(d, own) {
  const games = {};
  for (const g of own) {
    const self = d.all.find((x) => x.appid === g.appId);
    if (self?.niche?.length) { games[g.appId] = { name: g.name, niche: info(d, self.niche[0]), niche2: null, proposed: null }; continue; }
    let best = null, bestLike = -1;
    if (self) for (const x of d.sorted) { const l = likeness(self, x); if (l > bestLike) { bestLike = l; best = x; } }
    best ||= d.sorted[0];
    games[g.appId] = { name: g.name, niche: best ? info(d, best.niche[0]) : null, niche2: null, proposed: best ? null : "unknown" };
  }
  return { games, sortedNow: 0, usd: 0, stopped: null, missing: [] };
}

// And an idea: the sorted niche whose name and about share the most words with it.
export function fakeIdea(d, text) {
  const words = new Set(text.toLowerCase().match(/[a-z]{4,}/g) || []);
  const stem = (w) => w.replace(/(ing|ers|er|es|s)$/, "");
  const stems = new Set([...words].map(stem));
  let best = null, score = 0;
  for (const r of d.rows) {
    const n = d.listed[r.id] || [];
    const s = ((`${n[0] || ""} ${n[2] || ""}`).toLowerCase().match(/[a-z]{4,}/g) || []).filter((w) => stems.has(stem(w))).length + r.games / 1000;
    if (s > score) { score = s; best = r.id; }
  }
  return { niche: best == null ? null : info(d, best), niche2: null, proposed: best == null ? "something new" : null, proposedFamily: null, model: "sample", usd: 0 };
}

export const MINE_CSS = `
.mkv-merged .mmn-mine .mmn-card { margin: 8px 0; }
.mkv-merged .mmn-mine-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; margin-bottom: 2px; }
.mkv-merged .mmn-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 8px 14px; margin: 6px 0; }
.mkv-merged .mmn-fact { display: flex; flex-direction: column; gap: 1px; font-size: 0.9rem; }
.mkv-merged .mmn-fact > .mm-dim:first-child { font-size: 0.76rem; text-transform: uppercase; letter-spacing: 0.03em; }
.mkv-merged .mmn-idea { width: 100%; box-sizing: border-box; resize: vertical; min-height: 4.2em; margin: 4px 0 6px; }
.mkv-merged .mmn-mine .mmn-ctl-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; }
`;
