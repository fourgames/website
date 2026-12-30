// The Market page's 7th section, "Experimental: niches". Steam's tags are too broad to plan a game by
// ("Cleaning" is popular, but which kind?), so the server has Claude read each recent game's store text
// and file it under a fine niche (server/steamdata/niches.py): families like "cleaning sim", split into
// niches like "power-washing sim" or "crime-scene cleanup". This shows, with the same success numbers as
// the rest of Market.
// The page opens on the gap finder (market-niche-gaps.js): the niches where few games come out and the ones
// that did sold, a fixed card each with its games' store art. Folded under it: "After a hit"
// (market-niche-views.js: a breakout game, then the same-kind games that came after it), our own games and
// the idea checker (market-niche-mine.js) and every niche in a table. The bar on top is the sorting: what it's
// doing, what it has cost, its cap and the pause button.
//
// Success = the earn index (a paid game's estimated revenue as a percentile among the paid games out the
// same fortnight, market.py), so games of every age compare fairly; a hit is earn index 90+. Rates are
// pulled toward the average as if each niche also had PRIOR average games, so a lucky handful can't top
// the list. Data: games.json and upcoming.json's "niche" column (niche ids) and games.json's "niches"
// ({families: {id: [name, tag]}, niches: {id: [name, family, about, added]}}).
//
// The sorting bar: pause or resume niche sorting and its spend cap (ctx.niches() / ctx.setNiches(),
// niches.json in the data repo, like research games), and what the server's job is doing and why
// (files.status: market/niches-status, written every 10 minutes by niches.py auto). The job also stops
// when the dashboard's credit guard pauses Claude (free credit only, unless that's turned off).
//
// Contract: nicheView(ctx, files, redraw) returns one element. files = { overview, games, upcoming, status, statusError }.
// The pure part, nicheData(), is exported for the test (market-niches.test.mjs).

import { afterView, followUps } from "./market-niche-views.js";
import { gapsView, nicheKit, GAPS_CSS } from "./market-niche-gaps.js";
import { mineAndIdea, MINE_CSS } from "./market-niche-mine.js";

const PREFIX = "mkv-niches-";
const DEFAULT_CAP = 20;
// Who may sort the games (server/steamdata/niches.py SORT_MODELS), and roughly what about 450 new or changed
// games a day cost with each, at half-price batches.
const MODELS = [["claude-haiku-5-5", "Haiku 5.5", "about $1 a month"], ["claude-sonnet-5-6", "Sonnet 5.6", "about $20 a month"],
  ["claude-opus-5-6", "Opus 5.6", "about $45 a month"],
  ["mix", "Sonnet for released games, Haiku for coming soon", "$86 once, then about $9 a month"]];
// "mix" also sorts the released games Haiku did before again, once, most reviews first: about this many games and dollars (2026-12-30).
const MIX_GAMES = 74000, MIX_USD = 86;    // niches.py DEFAULT_CAP: dollars spent on niches in all, unless set
const STATE_WORDS = {
  paused: ["Paused", "is-warn"], capped: ["Stopped at the cap", "is-warn"], credit: ["Stopped: credit", "is-warn"],
  stopping: ["Stopping", "is-warn"], waiting: ["Waiting for store texts", null], running: ["Sorting", "is-ok"], idle: ["Up to date", "is-ok"],
};
const HIT = 90;            // earn index 90+: top 10% of its launch fortnight by estimated revenue
const PRIOR = 30;          // shrinkage: as if each niche also had 30 games at the average rate
const MIN_AGE = 14;        // days out before a game's earn index says anything
const RECENT = 365;        // "recent": out in the last year
const SPAN = 3 * 365;      // games.json holds three years
const NEW_RULES = { minRecent: 8, minGrowth: 1.3, minLift: 1.2, minPaid: 5 };
const PAGE = 25;
const INDIE = 492;

const num = (n) => n == null || !Number.isFinite(n) ? "–" : Math.round(n).toLocaleString("en-US");
const pct = (x, d = 0) => x == null || !Number.isFinite(x) ? "–" : `${(x * 100).toFixed(d)}%`;
const times = (x) => x == null || !Number.isFinite(x) ? "–" : `×${x.toFixed(x >= 10 ? 0 : 1)}`;
const usd = (n) => n == null || !Number.isFinite(n) ? "–" : n >= 1e6 ? `$${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${Math.round(n)}`;
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const confidence = (n) => n >= 100 ? "solid" : n >= 40 ? "likely" : "thin data";
const shrink = (hits, n, base) => (hits + PRIOR * base) / (n + PRIOR);
const storeUrl = (appid) => `https://store.steampowered.com/app/${appid}/`;

// --- The numbers (no DOM) ------------------------------------------------------------------

function unpack(file, upcoming = false) {
  if (!file?.columns) return [];
  const c = Object.fromEntries(file.columns.map((n, i) => [n, i]));
  const FREE = file.flags?.free ?? 32;
  return file.rows.map((r) => ({
    appid: r[c.appid], name: r[c.name], day: r[c.day], niche: c.niche == null ? null : r[c.niche] || null,
    tags: (r[c.tags] || []).slice(0, 5), allTags: r[c.tags] || [],
    godot: !!((r[c.flags] || 0) & (file.flags?.godot || 0)),
    ai: !!((r[c.flags] || 0) & (file.flags?.ai || 0)),   // its store page says it uses AI-generated content
    free: upcoming ? false : !!((r[c.flags] || 0) & FREE),
    earn: upcoming ? null : r[c.earn] ?? null, rev: upcoming ? null : r[c.rev] ?? null,
    reviews: upcoming ? 0 : r[c.reviews] || 0,
    price: r[c.price] ?? null,
    // Its patch and update posts (null: not read yet): in the last 90 days, the newest's day, all their days (big games only).
    upd90: c.upd90 == null ? null : r[c.upd90] ?? null, updLast: c.updLast == null ? null : r[c.updLast] ?? null,
    updDays: c.updDays == null ? null : r[c.updDays] ?? null,
  }));
}

// Crowding counts only games players found: at least one review. Over half of new Steam games get under
// 10 reviews and many none at all, so every release would mostly count games nobody bought.
export const RIVAL_MIN_REVIEWS = 1;
const isRival = (g) => (g.reviews || 0) >= RIVAL_MIN_REVIEWS;
// "Found no players": of a niche's games out 3+ months, the share still without a single review. High means a
// low-effort game dies there: the quality bar is high. Needs at least NO_PLAYERS_MIN such games to show.
export const NO_PLAYERS_AGE = 90, NO_PLAYERS_MIN = 10;

// One row per niche over `list` (released games) and `soon` (coming soon), with Steam's rates in `base`.
function rowsFor(list, soon, listed, families, base, today) {
  const by = new Map();
  const row = (id) => {
    let r = by.get(id);
    if (!r) {
      const [name, fam, about, added] = listed[id] || [`niche ${id}`, null, "", null];
      r = { id: Number(id), name, about, added, family: fam, familyName: families[fam]?.[0] || "", games: 0, paid: 0, hits: 0,
        earns: [], revs: [], halves: [0, 0, 0, 0, 0, 0], halfHits: [0, 0, 0, 0, 0, 0], rel90: 0, last12: 0, prev24: 0, rPaid: 0, rHits: 0, soon: 0, best: [], aged: 0, unfound: 0 };
      by.set(id, r);
    }
    return r;
  };
  for (const g of list) {
    const age = today - g.day, rival = isRival(g);
    for (const id of g.niche || []) {
      const r = row(id);
      // Crowding counts rivals only (games with a review); hit chance and earnings use every paid game.
      if (rival) {
        r.games++;
        if (age <= 90) r.rel90++;
        if (age <= RECENT) r.last12++; else if (age <= SPAN) r.prev24++;
      }
      const half = 5 - Math.min(5, Math.max(0, Math.floor(age / (SPAN / 6))));
      if (rival) r.halves[half]++;
      if (age >= NO_PLAYERS_AGE) { r.aged++; if (!g.reviews) r.unfound++; }
      if (g.earn != null && g.earn >= HIT) r.halfHits[half]++;
      if (g.earn != null && age >= MIN_AGE) {
        r.paid++; r.earns.push(g.earn); if (g.rev != null) r.revs.push(g.rev);
        const hit = g.earn >= HIT;
        if (hit) r.hits++;
        if (age <= RECENT) { r.rPaid++; if (hit) r.rHits++; }
        r.best.push(g);
      }
    }
  }
  for (const g of soon) for (const id of g.niche || []) row(id).soon++;
  const out = [];
  for (const r of by.values()) {
    r.hitRate = shrink(r.hits, r.paid, base.hit);
    r.lift = base.hit ? r.hitRate / base.hit : null;
    r.recentRate = shrink(r.rHits, r.rPaid, base.recentHit);
    r.recentLift = base.recentHit ? r.recentRate / base.recentHit : null;
    r.medEarn = median(r.earns);
    r.medRev = median(r.revs);
    // Its share of releases in the last year against its share in the two years before.
    const a = base.last12 ? r.last12 / base.last12 : 0, b = base.prev24 ? r.prev24 / base.prev24 : 0;
    r.growth = b > 0 ? a / b : r.last12 >= NEW_RULES.minRecent ? Infinity : null;
    r.sure = confidence(r.paid);
    r.noPlayers = r.aged >= NO_PLAYERS_MIN ? r.unfound / r.aged : null;
    r.best = r.best.sort((x, y) => y.earn - x.earn || y.reviews - x.reviews).slice(0, 6);
    delete r.earns; delete r.revs;
    out.push(r);
  }
  return out;
}

// The files as they would have been on an earlier day: only games out by then. Sales figures stay today's, and what
// was announced back then isn't known, so nothing is coming soon.
export function filesOn(files, day) {
  const g = files.games, at = g?.columns?.indexOf("day") ?? -1;
  return at < 0 ? files : { ...files, games: { ...g, rows: g.rows.filter((r) => r[at] <= day) }, upcoming: null };
}

export function nicheData(files, today) {
  const g = files.games;
  const listed = g?.niches?.niches || {}, families = g?.niches?.families || {};
  const all = unpack(g);
  const sorted = all.filter((x) => x.niche && x.niche.length);
  const soon = unpack(files.upcoming, true).filter((x) => x.niche && x.niche.length);
  // Steam's rates over every game in the file, sorted or not: the earn index is a percentile among all
  // paid games out the same fortnight, so ~10% are hits whatever got sorted first (the biggest games are).
  // Release shares (for growth) are counted among the sorted games, so a part-sorted set compares like with like.
  let paid = 0, hits = 0, rPaid = 0, rHits = 0, last12 = 0, prev24 = 0;
  let aged = 0, unfound = 0;
  for (const x of all) if (today - x.day >= NO_PLAYERS_AGE) { aged++; if (!x.reviews) unfound++; }
  for (const x of sorted) {
    if (!isRival(x)) continue;
    const age = today - x.day;
    if (age <= RECENT) last12++; else if (age <= SPAN) prev24++;
  }
  for (const x of all) {
    const age = today - x.day;
    if (x.earn == null || age < MIN_AGE) continue;
    paid++; if (x.earn >= HIT) hits++;
    if (age <= RECENT) { rPaid++; if (x.earn >= HIT) rHits++; }
  }
  const base = { hit: paid ? hits / paid : 0.1, recentHit: rPaid ? rHits / rPaid : 0.1, last12, prev24, paid, noPlayers: aged ? unfound / aged : null };
  const rows = rowsFor(sorted, soon, listed, families, base, today);
  return { rows, base, all, sorted, soon, total: all.length, families, listed, hasColumn: !!g?.columns?.includes("niche") };
}

// Niches taking a growing share of releases whose recent paid games earn a hit more often than Steam's.
// Ranked by the recent hit chance (what predicts doing well), growth beside it.
export function newNiches(rows, rules = NEW_RULES) {
  return rows.filter((r) => r.last12 >= rules.minRecent && r.growth != null && r.growth >= rules.minGrowth
    && r.rPaid >= rules.minPaid && r.recentLift != null && r.recentLift >= rules.minLift)
    .sort((a, b) => b.recentLift - a.recentLift || b.growth - a.growth);
}

// The niches inside one family, or among the games with one Steam tag in their first five.
export function insideGroup(data, kind, id, today) {
  if (kind === "family") return data.rows.filter((r) => String(r.family) === String(id));
  if (kind === "tag") {
    const t = Number(id);
    return rowsFor(data.sorted.filter((x) => x.tags.includes(t)), data.soon.filter((x) => x.tags.includes(t)), data.listed, data.families, data.base, today);
  }
  return data.rows;
}

// --- The view --------------------------------------------------------------------------------

let kept = null, kit = null;

// The niches and their cards for the other Market pages, worked out once per set of files.
export function nicheMarket(ctx, files, paint) {
  if (!files.games || !files.upcoming) return null;
  if (!kit || kit.games !== files.games || kit.upcoming !== files.upcoming) {
    const today = files.overview?.today ?? Math.floor(Date.now() / 86400000), data = nicheData(files, today);
    kit = { games: files.games, upcoming: files.upcoming, make: (p) => nicheKit(ctx, files, data, today, newNiches(data.rows), p), by: new Map() };
  }
  if (!kit.by.has(paint)) kit.by.set(paint, kit.make(paint));
  return kit.by.get(paint);
}

// Another view (the summary on top) opens a niche: its row and the preset list to show it in.
let want = null;
export const openNiche = (key, list = "chance") => { want = { key, list }; };

export function nicheView(ctx, files, redraw) {
  const today = files.overview?.today ?? Math.floor(Date.now() / 86400000);
  if (!kept || kept.games !== files.games || kept.upcoming !== files.upcoming) {
    kept = { games: files.games, upcoming: files.upcoming, data: nicheData(files, today), shown: PAGE, open: null, sort: { key: "lift", dir: -1 }, follow: new Map() };
    try {
      const s = JSON.parse(ctx.store.get(`${PREFIX}group`) || "null");
      kept.group = s && typeof s === "object" ? s : { kind: "all", id: null };
    } catch { kept.group = { kind: "all", id: null }; }
    // A link from the weekly Discord post can name what to open: gaps, after or table (used once).
    const view = ctx.store.get(`${PREFIX}view`);
    kept.sections = new Set(view === "after" || view === "table" ? [view] : []);
    try { ctx.store.set(`${PREFIX}view`, ""); } catch {}
  }
  const v = kept, h = ctx.h, d = v.data;
  if (want) { v.want = want; v.ago = 0; v.group = { kind: "all", id: null }; want = null; }
  const paint = () => redraw();
  const settings = () => controls(ctx, v, files, paint);
  if (!d.all.length) return h("div", h("p.mm-note", "The market's game list hasn't loaded."), settings());
  const tagName = (id) => files.overview?.tags?.[id] || `tag ${id}`;
  const setGroup = (kind, id) => {
    v.group = { kind, id }; v.shown = PAGE; v.open = null; v.afterOpen = null; v.afterShown = 10;
    try { ctx.store.set(`${PREFIX}group`, JSON.stringify(v.group)); } catch {}
    paint();
  };

  // A folded section, drawn only once it's opened.
  const fold = (key, title, draw, open = v.sections.has(key)) => {
    const el = h("details.mmn-fold", { open: open || null }, h("summary", title));
    if (open) el.append(draw());
    el.addEventListener("toggle", () => {
      if (el.open === v.sections.has(key)) return;
      if (el.open) v.sections.add(key); else v.sections.delete(key);
      if (el.open && el.childElementCount === 1) el.append(draw());
    });
    return el;
  };

  // The filter of the two lists: every niche, one of Claude's families, or one Steam tag.
  const pickBar = () => {
    const famCounts = new Map();
    for (const r of d.rows) famCounts.set(r.family, (famCounts.get(r.family) || 0) + r.games);
    const famOpts = [...famCounts.entries()].filter(([f]) => d.families[f]).sort((a, b) => b[1] - a[1]);
    const tagCounts = new Map();
    for (const x of d.sorted.length >= 500 ? d.sorted : d.all) for (const t of x.tags) if (t !== INDIE) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
    const tagOpts = [...tagCounts.entries()].filter(([, n]) => n >= 30).sort((a, b) => b[1] - a[1]).slice(0, 150);
    const value = v.group.kind === "all" ? "all" : `${v.group.kind}:${v.group.id}`;
    const opt = (key, label) => h("option", { value: key, selected: value === key || null }, label);
    return h("div.mm-filterbar", h("label.mmn-pick", h("b", "Show "), h("select.mm-select", { "aria-label": "Show the niches of",
      onchange: (e) => { const [kind, id] = e.target.value === "all" ? ["all", null] : e.target.value.split(":"); setGroup(kind, id); } },
    opt("all", "Every niche"),
    famOpts.length ? h("optgroup", { label: "A family (Claude's)" }, ...famOpts.map(([f, n]) => opt(`family:${f}`, `${d.families[f][0]} (${num(n)})`))) : null,
    h("optgroup", { label: "A Steam tag" }, ...tagOpts.map(([t, n]) => opt(`tag:${t}`, `${tagName(t)} (${num(n)})`))))));
  };

  const after = () => {
    const key = `${v.group.kind}:${v.group.id}`;
    if (!v.follow.has(key)) {
      const fam = v.group.kind === "family" ? String(v.group.id) : null, tag = v.group.kind === "tag" ? Number(v.group.id) : null;
      const inFam = (g) => (g.niche || []).some((n) => String(d.listed[n]?.[1]) === fam);
      v.follow.set(key, followUps(d.all, today, fam ? inFam : tag != null ? (g) => g.tags.includes(tag) : () => true));
    }
    return h("div", pickBar(), afterView(ctx, v.follow.get(key), d.base.hit, v, paint, today));
  };
  const everyNiche = () => {
    const rows = sortRows(insideGroup(d, v.group.kind, v.group.id, today).filter((r) => r.games >= (v.group.kind === "all" ? 10 : 3)), v.sort);
    return h("div", pickBar(), rows.length ? table(ctx, v, rows.slice(0, v.shown), { paint, sortable: true }) : h("p.mm-note", "No niche with enough games here yet."),
      rows.length > v.shown ? h("button.mm-btn.mm-more", { type: "button", onclick: () => { v.shown += PAGE; paint(); } }, `Show more (${num(rows.length - v.shown)} more)`) : null);
  };
  const how = () => h("div",
    h("p.mm-small", `Claude read each game's store page and filed it under a niche: what you actually do in it. ${num(d.sorted.length)} of ${num(d.total)} games from the last three years have one so far, in ${num(Object.keys(d.listed).length)} niches. Single games can be filed wrong. Money is estimated from reviews and price. Sorting stops by itself at the cap, and when your Claude credit runs low.`),
    h("p.mm-small", `A hit is a paid game whose estimated revenue beat 90% of the paid games out the same fortnight, so games of every age compare fairly (${pct(d.base.hit)} of paid games on Steam). Only small games are judged here (indie, or $24.99 or less), and adult games are left out; "new last year" counts every game with at least one review. The best niches come first by hit rate, pulled toward Steam's average when a niche has few games, so two lucky games don't top the list.`));

  const fam = v.group.kind === "family" && d.families[v.group.id] ? { id: v.group.id, name: d.families[v.group.id][0], clear: () => setGroup("all", null) } : null;
  const main = !d.hasColumn || !d.sorted.length
    ? h("p.mm-note.mm-stale", !d.hasColumn ? "The server's market files don't have niches yet (they're added on the next nightly build)." : "No game has been sorted into a niche yet.")
    : gapsView(ctx, v, d, files, today, newNiches(d.rows), fam, paint, (then) => { const past = nicheData(filesOn(files, then), then); return [past, newNiches(past.rows)]; });
  const spent = files.status?.spent, cap = Number((ctx.niches ? ctx.niches() : {}).capUsd) || DEFAULT_CAP;
  return h("div.mmn", main,
    fold("after", "After a big hit: did the next ones sell?", after),
    fold("mine", "My games and idea checker", () => mineAndIdea(ctx, v, d, today, paint)),
    fold("table", "Every niche in a table", everyNiche),
    fold("job", `Claude's sorting${spent == null ? "" : `: $${spent.toFixed(2)} of $${cap} used`}`, settings),
    fold("how", "How this works", how));
}

// One bar on top: what the server's job is doing, what it has cost so far against the cap, and the pause
// button, like a research game's.
function controls(ctx, v, files, paint) {
  const h = ctx.h, set = ctx.niches ? ctx.niches() : {}, st = files.status;
  const paused = !!set.paused, cap = Number(set.capUsd) > 0 ? Number(set.capUsd) : DEFAULT_CAP;
  const model = MODELS.some(([id]) => id === set.model) ? set.model : MODELS[0][0];
  const money = (n) => n == null || !Number.isFinite(n) ? "–" : `$${n.toFixed(2)}`;
  const save = (fields, done) => { if (ctx.setNiches) { ctx.setNiches(fields, done); paint(); } };
  const pending = st && (st.paused !== paused || (st.cap != null && Math.abs(st.cap - cap) > 0.001) || (st.model && st.model !== model));
  const [label, cls] = paused ? STATE_WORDS.paused : STATE_WORDS[st?.state] || ["Not started", null];
  v.capInput ||= h("input.mm-select.mmn-cap", { type: "number", min: "1", step: "1", inputmode: "decimal", "aria-label": "Spending cap in dollars",
    onkeydown: (e) => { if (e.key === "Enter") v.saveCap(); } });
  if (document.activeElement !== v.capInput) v.capInput.value = String(cap);
  v.saveCap = () => {
    const n = Math.round(parseFloat(v.capInput.value) * 100) / 100;
    if (!(n > 0)) { v.capInput.value = String(cap); return; }
    if (n !== cap) save({ capUsd: n }, `Niche sorting stops at $${n.toFixed(2)} spent`);
  };
  const left = ctx.creditLeft ? ctx.creditLeft() : null, spent = st?.spent;
  return h("div.mmn-ctl", { role: "group", "aria-label": "Niche sorting with Claude" },
    h("div.mmn-ctl-row",
      h("span", "Claude sorting"), h("span.mmn-state", { class: cls }, label),
      h("span.mmn-spent", h("b", money(spent)), " spent of $", v.capInput, " cap", h("button.mm-btn", { type: "button", onclick: v.saveCap }, "Save cap")),
      h("label.mmn-spent", "Model ", h("select.mm-select.mmn-model", { onchange: (e) => {
        const id = e.target.value, need = Math.ceil(((spent || 0) + MIX_USD * 1.1) / 10) * 10;
        if (id === "mix" && !window.confirm(`Sonnet will sort about ${MIX_GAMES.toLocaleString("en-US")} released games again, for about $${MIX_USD} of your Claude credit. The ones with most reviews go first.\n\n`
          + (cap < need ? `It stops at your cap: you've used ${money(spent)} of ${money(cap)}. To do them all, also raise the cap to $${need}.` : `Your cap (${money(cap)}) leaves room for it.`))) { e.target.value = model; return; }
        save({ model: id }, id === "mix" ? "Sonnet starts on the released games within 15 minutes" : `New games are sorted with ${MODELS.find(([m]) => m === id)[1]}`);
      } },
        MODELS.map(([id, name, price]) => h("option", { value: id, selected: id === model || null }, `${name}, ${price}`)))),
      h("button.mm-btn.mmn-pause", { type: "button", onclick: () => save({ paused: !paused }, paused ? "Niche sorting resumed: the server picks it up within 15 minutes" : "Niche sorting paused: no more Claude credit used (within 15 minutes)") },
        paused ? "Resume sorting" : "Pause sorting")),
    h("div.mmn-meter", { role: "img", "aria-label": `${money(spent)} of ${money(cap)} spent` }, h("span", { style: `width:${Math.min(100, Math.max(0, (spent || 0) / cap * 100))}%` })),
    h("p.mm-small.mm-dim", pending ? "Saved. The server picks this up within 10 minutes."
      : [paused ? "No Claude credit is used until you resume." : st?.reason || (files.statusError ? "The server's job hasn't reported yet." : "Loading what the server's job is doing…"),
        model === "mix" ? "Sonnet sorts each released game once, most reviews first, also those Haiku did before." : "The model sorts new games; the ones already sorted stay as they are.",
        left != null ? `Claude credit left, shared with research games: ${money(left)}.` : ""].filter(Boolean).join(" ")));
}

function sortRows(rows, sort) {
  const val = (r) => r[sort.key] ?? -Infinity;
  return [...rows].sort((a, b) => sort.key === "name" ? sort.dir * a.name.localeCompare(b.name) : sort.dir * (val(a) - val(b)) || b.games - a.games);
}

function table(ctx, v, rows, { paint, sortable = false }) {
  const h = ctx.h;
  const cols = [
    { key: "name", label: "Niche" },
    { key: "lift", label: "Hit chance", tip: "Paid games out 2 weeks to 3 years that earned a hit, pulled toward the average", num: true },
    { key: "medRev", label: "Typical paid game", tip: "Median estimated lifetime net revenue of its paid games", num: true },
    { key: "noPlayers", label: "Found no players", tip: "Of its games out 3+ months, the share with not a single review. High: a low-effort game dies here, so the quality bar is high", num: true },
    { key: "games", label: "Games", tip: "Rivals: released in the last three years, with at least one review", num: true },
    { key: "rel90", label: "New in 90 days", tip: "Rivals: released in the last 90 days, with at least one review", num: true },
    { key: "soon", label: "Coming soon", tip: "Dated within 18 months or with a demo out", num: true },
    { key: "growth", label: "Growth", tip: "Its share of new releases in the last year against the two years before", num: true },
  ];
  const onSort = sortable ? (key) => { v.sort = { key, dir: v.sort.key === key ? -v.sort.dir : key === "name" ? 1 : -1 }; paint(); } : null;
  const head = h("tr", ...cols.map((c) => h("th", { title: c.tip || null, class: c.num ? "mm-num" : null },
    onSort ? h("button", { type: "button", onclick: () => onSort(c.key) }, c.label, v.sort.key === c.key ? (v.sort.dir > 0 ? " ↑" : " ↓") : "") : c.label)));
  const body = [];
  for (const r of rows) {
    const key = `i:${r.id}`, open = v.open === key;
    body.push(h("tr.mmn-row", { class: [open ? "is-open" : null, r.paid < 40 ? "is-thin" : null].filter(Boolean).join(" ") || null,
      tabindex: "0", onclick: () => { v.open = open ? null : key; paint(); },
      onkeydown: (e) => { if (e.key === "Enter") { v.open = open ? null : key; paint(); } } },
    h("td", h("span.mmn-name", r.name), r.familyName && r.familyName !== r.name ? h("span.mm-dim", ` · ${r.familyName}`) : null),
    h("td.mm-num", { title: `${r.hits} of ${r.paid} paid games earned a hit (${r.sure})` },
      h("b", pct(r.hitRate)), h("span.mm-dim", ` ${times(r.lift)}`)),
    h("td.mm-num", usd(r.medRev)),
    h("td.mm-num", { title: r.noPlayers == null ? "Too few games out 3+ months to tell" : `${num(r.unfound)} of ${num(r.aged)} games out 3+ months have no review` }, r.noPlayers == null ? "–" : pct(r.noPlayers)),
    h("td.mm-num", num(r.games)),
    h("td.mm-num", num(r.rel90)),
    h("td.mm-num", num(r.soon)),
    h("td.mm-num", r.growth === Infinity ? "new" : times(r.growth))));
    if (open) body.push(h("tr.mmn-detail", h("td", { colspan: String(cols.length) },
      r.about ? h("p.mmn-about", r.about) : null,
      h("p.mm-small", `${num(r.paid)} paid games judged (${r.sure}); ${num(r.hits)} hits overall, ${num(r.rHits)} of ${num(r.rPaid)} in the last year.`),
      r.best.length ? h("div", h("b", "Best earners: "), ...r.best.flatMap((g, i) => [i ? " · " : "",
        h("a.mm-link", { href: storeUrl(g.appid), target: "_blank", rel: "noopener" }, g.name), h("span.mm-dim", ` (earn ${g.earn}, ${num(g.reviews)} reviews)`)])) : null)));
  }
  return h("div.mm-scroll", h("table.mm-table.mmn-table", h("thead", head), h("tbody", ...body)));
}

export const NICHE_CSS = MINE_CSS + GAPS_CSS + `
.mkv-merged .mmn-fold { border-top: 1px solid var(--fb-line); padding: 12px 0; }
.mkv-merged .mmn-fold:first-of-type { margin-top: 28px; }
.mkv-merged .mmn-fold > summary { cursor: pointer; font-weight: 600; color: var(--fb-title); }
.mkv-merged .mmn-fold[open] > summary { margin-bottom: 12px; }
.mkv-merged .mmn-row { cursor: pointer; }
.mkv-merged .mmn-row:hover td { background: var(--fb-hover); }
.mkv-merged .mmn-row.is-open td { background: var(--fb-hover); }
.mkv-merged .mmn-row.is-thin td { color: var(--fb-muted); }
.mkv-merged .mmn-name { font-weight: 600; }
/* Eight columns: let the niche name and the headings wrap, so the table fits without scrolling sideways. */
.mkv-merged .mmn-table td:first-child { white-space: normal; min-width: 170px; }
.mkv-merged .mmn-table th { white-space: normal; }
.mkv-merged .mmn-detail td { background: var(--fb-card-2); padding: 8px 12px 12px; font-size: 0.86rem; line-height: 1.5; }
.mkv-merged .mmn-about { margin: 0 0 4px; }
.mkv-merged .mmn-table th button { appearance: none; border: 0; background: none; padding: 0; font: inherit; color: inherit; cursor: pointer; }
.mkv-merged .mmn-pick { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.mkv-merged .mmn-ctl { background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 12px; padding: 10px 14px; margin: 0 0 14px; }
.mkv-merged .mmn-ctl-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin: 2px 0; }
.mkv-merged .mmn-ctl p { margin: 6px 0 0; }
.mkv-merged .mmn-state { font-weight: 700; font-size: 0.8rem; padding: 2px 9px; border-radius: 999px; border: 1px solid var(--fb-line); white-space: nowrap; }
.mkv-merged .mmn-state.is-ok { color: var(--fb-positive); border-color: var(--fb-positive); }
.mkv-merged .mmn-state.is-warn { color: var(--fb-warning); border-color: var(--fb-warning); }
.mkv-merged .mmn-spent { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.mkv-merged select.mmn-model { width: 220px; min-width: 0; max-width: 100%; }
.mkv-merged .mmn-pause { margin-left: auto; }
.mkv-merged .mmn-meter { height: 6px; border-radius: 3px; background: var(--fb-line); overflow: hidden; margin: 8px 0 0; }
.mkv-merged .mmn-meter span { display: block; height: 100%; background: var(--fb-accent); }
.mkv-merged .mmn-cap { width: 5.5em; }
.mkv-merged .mm-select { font: inherit; font-size: 0.9rem; color: var(--fb-ink); background: var(--fb-card-2); border: 1px solid var(--fb-line); border-radius: 8px; padding: 5px 8px; max-width: 100%; }
`;
