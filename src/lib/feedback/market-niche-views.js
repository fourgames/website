// Market section 7: other ways to show the same niche numbers (B map, C over time, D in words) and
// E "after a hit": a breakout game, then the similar games that came out after it and how they did.
// The numbers come from market-niches.js (rowsFor); this file only draws, plus followUps() (no DOM).

const HIT = 90;
const GENERIC = new Set([492, 4182, 19, 597, 21]);   // Indie, Singleplayer, Action, Casual, Adventure: say little about the kind
const KEY_TAGS = 8;                                    // a game's kind: its first eight other tags, first counts most
export const FOLLOW = { minReviews: 5000, minEarn: 95, minAge: 90, gap: 14, within: 730, minSim: 0.6, close: 0.85, maxPrice: 2499, quiet: 90 };
const INDIE = 492;

const num = (n) => n == null || !Number.isFinite(n) ? "–" : Math.round(n).toLocaleString("en-US");
const pct = (x, d = 0) => x == null || !Number.isFinite(x) ? "–" : `${(x * 100).toFixed(d)}%`;
const share = (x) => x == null || !Number.isFinite(x) ? "–" : x >= 0.095 ? `${Math.round(x * 100)}%` : x >= 0.0095 ? `${(x * 100).toFixed(1)}%` : `${(x * 100).toFixed(2)}%`;
const times = (x) => x == null || !Number.isFinite(x) ? "–" : `×${x.toFixed(x >= 10 ? 0 : 1)}`;
const usd = (n) => n == null || !Number.isFinite(n) ? "–" : n >= 1e6 ? `$${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${Math.round(n)}`;
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const storeUrl = (appid) => `https://store.steampowered.com/app/${appid}/`;
const oneIn = (x) => !x ? "none" : x >= 0.25 ? `${Math.round(x * 10)} in 10` : `1 in ${Math.max(2, Math.round(1 / x))}`;
const month = (day) => new Date(day * 86400000).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });

// --- E. After a hit (no DOM) ------------------------------------------------------------------

const keyTags = (g) => (g.allTags || g.tags || []).filter((t) => !GENERIC.has(t)).slice(0, KEY_TAGS);

// How alike two games' kinds are, 0–1: their key tags overlap, weighted by rank, both ways averaged.
export function likeness(a, b) {
  const ta = keyTags(a), tb = keyTags(b);
  if (!ta.length || !tb.length) return 0;
  const one = (x, y) => { const ys = new Set(y); let got = 0, all = 0; x.forEach((t, i) => { const w = KEY_TAGS - i; all += w; if (ys.has(t)) got += w; }); return got / all; };
  return (one(ta, tb) + one(tb, ta)) / 2;
}

// Had the hit gone quiet by `day` (no patch or update post in the `quiet` days before)? null: its posts aren't read yet.
// Also how many days since its last update then (null: none before that day).
export function hitStateAt(hit, day, quiet = FOLLOW.quiet) {
  if (!Array.isArray(hit.updDays)) return { quiet: null, since: null };
  let last = null;
  for (const d of hit.updDays) if (d <= day && (last == null || d > last)) last = d;
  return { quiet: last == null || day - last >= quiet, since: last == null ? null : day - last };
}

// Breakout hits (paid indie games: Indie in their tags or $24.99 or less, earn ≥ 95, 5,000+ reviews, out 90+ days) and, for each, the paid games that came
// out 2 weeks to 2 years after it and are the same kind: the same niche, or their key tags 60%+ alike.
// `pickHit` narrows which hits count (a family or a tag picked above).
export function followUps(games, today, pickHit = () => true, o = FOLLOW) {
  const paid = games.filter((g) => !g.free && g.earn != null);
  const byTag = new Map(), byNiche = new Map();
  const add = (m, k, g) => { let l = m.get(k); if (!l) m.set(k, l = []); l.push(g); };
  for (const g of paid) {
    for (const t of keyTags(g).slice(0, 4)) add(byTag, t, g);
    for (const n of g.niche || []) add(byNiche, n, g);
  }
  const indie = (g) => (g.allTags || g.tags || []).includes(INDIE) || (g.price != null && g.price <= o.maxPrice);
  const hits = paid.filter((g) => indie(g) && g.earn >= o.minEarn && g.reviews >= o.minReviews && today - g.day >= o.minAge && pickHit(g))
    .sort((a, b) => b.reviews - a.reviews);
  const out = [];
  for (const hit of hits) {
    const seen = new Set(), followers = [];
    const niches = new Set(hit.niche || []);
    const consider = (g) => {
      if (seen.has(g.appid) || g.appid === hit.appid) return;
      seen.add(g.appid);
      if (g.day < hit.day + o.gap || g.day > hit.day + o.within || g.day > today - 14) return;
      const sameNiche = (g.niche || []).some((n) => niches.has(n));
      const like = likeness(hit, g);
      if (!sameNiche && like < o.minSim) return;
      const then = hitStateAt(hit, g.day, o.quiet);
      followers.push({ ...g, like, sameNiche, of: hit.rev ? (g.rev || 0) / hit.rev : null, after: g.day - hit.day, hitQuiet: then.quiet, hitSince: then.since });
    };
    for (const t of keyTags(hit).slice(0, 2)) for (const g of byTag.get(t) || []) consider(g);
    for (const n of niches) for (const g of byNiche.get(n) || []) consider(g);
    followers.sort((a, b) => (b.rev || 0) - (a.rev || 0) || b.reviews - a.reviews);
    const hitsAfter = followers.filter((g) => g.earn >= HIT).length;
    const closest = followers.filter((g) => g.like >= o.close).sort((a, b) => b.like - a.like || (b.rev || 0) - (a.rev || 0)).slice(0, 3);
    out.push({ hit, followers, closest, n: followers.length, hits: hitsAfter, rate: followers.length ? hitsAfter / followers.length : null,
      best: followers[0] || null, medRev: median(followers.map((g) => g.rev).filter((x) => x != null)),
      medEarn: median(followers.map((g) => g.earn)), split: quietSplit(followers) });
  }
  return out;
}

// The games that came out while the hit was still updating against those after it went quiet: how many, how many hits, median earn.
export function quietSplit(followers) {
  const part = (gs) => ({ n: gs.length, hits: gs.filter((g) => g.earn >= HIT).length, rate: gs.length ? gs.filter((g) => g.earn >= HIT).length / gs.length : null,
    medEarn: median(gs.map((g) => g.earn).filter((x) => x != null)) });
  return { quiet: part(followers.filter((g) => g.hitQuiet === true)), active: part(followers.filter((g) => g.hitQuiet === false)),
    unknown: followers.filter((g) => g.hitQuiet == null).length };
}

// --- The view switch ---------------------------------------------------------------------------

export const VIEWS = [
  ["table", "A", "Table", "Every niche in a sortable table"],
  ["map", "B", "Map", "Crowding against hit chance: one dot per niche"],
  ["time", "C", "Over time", "Releases and hits per half-year, per niche"],
  ["words", "D", "In words", "A few plain sentences per niche"],
  ["after", "E", "After a hit", "A breakout game, then the similar games that came after it"],
];

export function viewSwitch(h, current, pick) {
  return h("div.mmn-views", { role: "tablist", "aria-label": "Ways to show the niches" },
    ...VIEWS.map(([key, letter, name, tip]) => h("button.mmn-view", { type: "button", role: "tab", title: tip,
      "aria-selected": key === current ? "true" : "false", class: key === current ? "is-on" : null, onclick: () => pick(key) },
    h("span.mmn-letter", letter), name)),
    h("span.mm-small.mm-dim", " Same numbers, five ways. Tell Claude which letter is clearest."));
}

// Niches worth showing in B–D: enough paid games to say something, best hit chance first.
const solid = (rows, min = 15) => rows.filter((r) => r.paid >= min);

// --- B. Map ------------------------------------------------------------------------------------

export function mapView(ctx, rows, base, v, paint) {
  const h = ctx.h, svgEl = ctx.svgEl;
  const list = solid(rows, 10);
  if (list.length < 3) return h("p.mm-note", "Too few niches with 10+ paid games to draw a map yet. More will show as more games are sorted.");
  const W = 760, H = 420, M = { top: 16, right: 70, bottom: 50, left: 56 };
  const xs = list.map((r) => Math.max(1, r.last12));
  const lx0 = Math.log10(Math.max(1, Math.min(...xs) * 0.8)), lx1 = Math.log10(Math.max(...xs) * 1.25);
  const ymax = Math.min(1, Math.max(...list.map((r) => r.hitRate), base * 2) * 1.1);
  const x = (n) => M.left + ((Math.log10(Math.max(1, n)) - lx0) / Math.max(0.01, lx1 - lx0)) * (W - M.left - M.right);
  const y = (p) => H - M.bottom - (p / ymax) * (H - M.top - M.bottom);
  const xSplit = median(xs), ySplit = base * 1.5;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "mm-svg", role: "img", "aria-label": "Every niche: games out in the last year against hit chance" });
  const text = (a, s) => { const el = svgEl("text", a); el.textContent = s; svg.append(el); return el; };
  svg.append(svgEl("rect", { x: M.left, y: M.top, width: Math.max(0, x(xSplit) - M.left), height: Math.max(0, y(ySplit) - M.top), rx: 8, class: "mm-gapzone" }));
  for (let k = 0; k <= 4; k++) {
    const p = (ymax / 4) * k;
    svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: y(p), y2: y(p), class: k ? "mm-grid" : "mm-base" }));
    text({ x: M.left - 7, y: y(p) + 4, "text-anchor": "end", class: "mm-axis" }, pct(p));
  }
  for (const n of [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000]) {
    if (Math.log10(n) < lx0 || Math.log10(n) > lx1) continue;
    svg.append(svgEl("line", { x1: x(n), x2: x(n), y1: M.top, y2: H - M.bottom, class: "mm-grid" }));
    text({ x: x(n), y: H - M.bottom + 16, "text-anchor": "middle", class: "mm-axis" }, num(n));
  }
  text({ x: (M.left + W - M.right) / 2, y: H - 8, "text-anchor": "middle", class: "mm-axis mm-axis-title" }, "Games out in the last year with a review (crowding, log scale)");
  text({ x: M.left, y: H - 8, class: "mm-axis mm-axis-end" }, "← fewer rivals");
  text({ x: W - M.right, y: H - 8, "text-anchor": "end", class: "mm-axis mm-axis-end" }, "more rivals →");
  const yt = (M.top + H - M.bottom) / 2;
  text({ x: 14, y: yt, "text-anchor": "middle", transform: `rotate(-90 14 ${yt})`, class: "mm-axis mm-axis-title" }, "Hit chance");
  svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: y(base), y2: y(base), class: "mm-ref" }));
  text({ x: W - M.right + 6, y: y(base) + 4, class: "mm-axis" }, `Steam ${pct(base)}`);
  const rmax = Math.max(...list.map((r) => r.paid));
  const order = [...list].sort((a, b) => b.paid - a.paid);
  const sel = list.find((r) => r.id === v.mapSel) || null;
  for (const r of order) {
    const cx = x(r.last12), cy = y(r.hitRate), R = 3 + 9 * Math.sqrt(r.paid / rmax), on = r === sel;
    const good = r.hitRate >= ySplit, grow = r.growth != null && r.growth >= 1.3;
    const g = svgEl("g", { class: `mm-dot${on ? " is-sel" : ""}`, tabindex: "0", role: "button", style: "cursor:pointer",
      "aria-label": `${r.name}: hit chance ${pct(r.hitRate)}, ${r.last12} games in the last year` });
    const t = svgEl("title"); t.textContent = `${r.name}\nHit chance ${pct(r.hitRate)} (Steam ${pct(base)})\n${num(r.last12)} games out in the last year · ${num(r.paid)} paid judged${grow ? `\nGrowing ${times(r.growth)}` : ""}`;
    g.append(t, svgEl("circle", { cx, cy, r: R, class: "mm-dot-c", fill: on ? "var(--fb-accent)" : good ? "var(--fb-positive)" : "var(--fb-muted)", "fill-opacity": on ? 1 : 0.55, stroke: grow ? "var(--fb-ink)" : "none", "stroke-width": grow ? 1.4 : 0 }));
    const pickIt = () => { v.mapSel = on ? null : r.id; paint(); };
    g.addEventListener("click", pickIt);
    g.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); pickIt(); } });
    svg.append(g);
  }
  // Names on the best few in the good corner, and on the picked one.
  const named = [...list].filter((r) => r.hitRate >= ySplit).sort((a, b) => b.hitRate - a.hitRate).slice(0, 8);
  if (sel && !named.includes(sel)) named.push(sel);
  const boxes = [];
  for (const r of named) {
    const s = r.name.length > 28 ? `${r.name.slice(0, 27)}…` : r.name;
    const bw = s.length * 6.2, bx = x(r.last12) + 10, by = y(r.hitRate) + 4;
    const fx = bx + bw > W - 4 ? x(r.last12) - 10 - bw : bx;
    if (boxes.some((b) => fx < b.x + b.w && fx + bw > b.x && Math.abs(by - b.y) < 16)) continue;
    boxes.push({ x: fx, y: by, w: bw });
    text({ x: fx, y: by, class: "mm-axis mmn-map-label" }, s);
  }
  return h("div",
    h("p.mm-sub", "One dot per niche. Up is more of its paid games earning a hit; left is fewer games coming out. The shaded corner (few rivals, a hit chance 1.5× Steam's or better) is where to look first. Coloured: above that line, grey: below. A dark ring: growing (×1.3+ share of releases). Bigger dot: more games to judge by. Hover for numbers, click for details."),
    h("div.mm-scroll", svg),
    sel ? h("div.mmn-card", h("b", sel.name), sel.familyName && sel.familyName !== sel.name ? h("span.mm-dim", ` · ${sel.familyName}`) : null,
      sel.about ? h("p.mmn-about", sel.about) : null,
      h("p.mm-small", `Hit chance ${pct(sel.hitRate)} (${sel.hits} of ${sel.paid} paid games; Steam ${pct(base)}). ${num(sel.last12)} out in the last year, ${num(sel.soon)} coming soon. Typical paid game ${usd(sel.medRev)}.`),
      bestLine(h, sel)) : null);
}

function bestLine(h, r) {
  if (!r.best?.length) return null;
  return h("div.mm-small", h("b", "Best earners: "), ...[...r.best].sort((a, b) => (b.rev || 0) - (a.rev || 0)).slice(0, 4).flatMap((g, i) => [i ? " · " : "",
    h("a.mm-link", { href: storeUrl(g.appid), target: "_blank", rel: "noopener" }, g.name), h("span.mm-dim", ` (${usd(g.rev)})`)]));
}

// --- C. Over time ------------------------------------------------------------------------------

export function timeView(ctx, rows, base) {
  const h = ctx.h;
  const list = solid(rows, 10).filter((r) => r.halves).sort((a, b) => b.hitRate - a.hitRate).slice(0, 14);
  if (!list.length) return h("p.mm-note", "Too few niches with 10+ paid games yet. More will show as more games are sorted.");
  const labels = ["2½–3 yrs ago", "2–2½", "1½–2", "1–1½", "½–1", "last ½ yr"];
  return h("div",
    h("p.mm-sub", "Each bar is half a year, oldest left, the last six months right. Bar height: games that came out and got at least one review (each row on its own scale, so it's the shape that counts); the coloured part: those that earned a hit (the last six months have had less time, so their hits are still coming). The best hit chances first."),
    h("div.mmn-time",
      ...list.map((r) => h("div.mmn-time-row",
        h("div.mmn-time-name", h("b", r.name), h("div.mm-small.mm-dim", `hit chance ${pct(r.hitRate)} · ${r.growth === Infinity ? "new" : r.growth ? `share ${times(r.growth)}` : ""}`)),
        h("div.mmn-bars", ...r.halves.map((n, i, all, top = Math.max(1, ...all)) => h("div.mmn-bar", { title: `${labels[i]}: ${n} games, ${r.halfHits[i]} hits` },
          h("div.mmn-bar-all", { style: `height:${Math.round((n / top) * 100)}%` },
            h("div.mmn-bar-hit", { style: `height:${n ? Math.round((r.halfHits[i] / n) * 100) : 0}%` }))))),
        h("div.mm-small.mmn-time-n", `${num(r.halves[4] + r.halves[5])} in the last year`))),
      // Which half-year each bar is, under the last row.
      h("div.mmn-time-row.mmn-time-axis", h("div"), h("div.mmn-bars.mmn-bars-axis", ...labels.map((l) => h("div.mmn-bar.mm-small.mm-dim", l))), h("div"))),
    h("p.mm-small.mm-dim", `Steam's hit chance: ${pct(base)}.`));
}

// --- D. In words --------------------------------------------------------------------------------

// "Found no players" in words, against Steam's share `s` (nicheData's base.noPlayers).
export function noPlayersVs(r, s) {
  if (r.noPlayers == null || s == null) return "";
  return r.noPlayers >= s * 1.3 ? `more than Steam's ${pct(s)}: a low-effort game dies here, the bar is high`
    : r.noPlayers <= s * 0.7 ? `fewer than Steam's ${pct(s)}: even modest games find some players` : `about Steam's ${pct(s)}`;
}
export function noPlayersWords(r, s) {
  if (r.noPlayers == null) return "";
  const vs = noPlayersVs(r, s);
  return ` ${pct(r.noPlayers)} of its games out 3+ months found no players${vs ? `, ${vs}` : ""}.`;
}

function sentence(r, base, noBase) {
  const lift = base ? r.hitRate / base : null;
  const out = [`${oneIn(r.hitRate)} of its paid games earned a hit`];
  out.push(lift >= 1.2 ? `: ${lift.toFixed(1)} times as often as on Steam overall (${oneIn(base)}).` : lift <= 0.8 ? `: less often than on Steam overall (${oneIn(base)}).` : `: about as often as on Steam overall (${oneIn(base)}).`);
  const pace = r.growth === Infinity ? " It's new: almost all its games came out this year." : r.growth >= 1.3 ? ` It's growing: its share of new games is ${times(r.growth)} what it was.` : r.growth != null && r.growth <= 0.75 ? " Fewer games of this kind come out than before." : "";
  return `${out.join("")} ${num(r.games)} games with a review in three years, ${num(r.last12)} in the last year, ${num(r.soon)} coming.${pace} A typical paid one makes ${usd(r.medRev)}.${noPlayersWords(r, noBase)}`;
}

export function wordsView(ctx, rows, base, noBase = null) {
  const h = ctx.h;
  const list = solid(rows, 15);
  if (!list.length) return h("p.mm-note", "Too few niches with 15+ paid games yet. More will show as more games are sorted.");
  const best = [...list].sort((a, b) => b.hitRate - a.hitRate).slice(0, 10);
  const hard = [...list].filter((r) => r.paid >= 30 && !best.includes(r)).sort((a, b) => a.hitRate - b.hitRate).slice(0, 5);
  const card = (r) => h("div.mmn-card", h("b", r.name), r.familyName && r.familyName !== r.name ? h("span.mm-dim", ` · ${r.familyName}`) : null,
    r.about ? h("p.mmn-about.mm-dim", r.about) : null, h("p.mmn-words", sentence(r, base, noBase)), bestLine(h, r));
  return h("div",
    h("h3.mmn-h3", "Where games do best"), ...best.map(card),
    hard.length ? h("h3.mmn-h3", "Where it's hardest") : null, ...hard.map(card));
}

// --- E. After a hit -----------------------------------------------------------------------------

const ago = (days) => days < 45 ? `${days} days` : days < 548 ? `${Math.round(days / 30.4)} months` : `${(days / 365).toFixed(1)} years`;

// The hit's updates now, in words: still updating, went quiet (since when), or not read yet.
function updateWords(hit, today) {
  if (hit.upd90 == null) return "its update history isn't read yet";
  if (hit.upd90 > 0) return `still updating: ${hit.upd90} update${hit.upd90 === 1 ? "" : "s"} in the last 90 days`;
  if (hit.updLast == null) return "no update posts on Steam";
  return `went quiet: last update ${month(hit.updLast)}, ${ago(today - hit.updLast)} ago`;
}

function splitWords(s, base) {
  if (!s.quiet.n && !s.active.n) return null;
  const one = (p) => p.n ? `${pct(p.rate)} earned a hit (${num(p.hits)} of ${num(p.n)}, median earn ${Math.round(p.medEarn)})` : "none came out";
  return `After it went quiet (no update in the 90 days before): ${one(s.quiet)}. While it was still updating: ${one(s.active)}.`;
}

export function afterView(ctx, list, base, v, paint, today = null) {
  const h = ctx.h;
  if (!list.length) return h("p.mm-note", "No breakout hit here (a paid indie game with 5,000+ reviews among the top 5% earners of its launch fortnight, out 90+ days).");
  const all = list.flatMap((x) => x.followers);
  const uniq = new Map(all.map((g) => [g.appid, g]));
  const allSplit = quietSplit(all);
  const fRate = uniq.size ? [...uniq.values()].filter((g) => g.earn >= HIT).length / uniq.size : null;
  const shown = v.afterShown || 10;
  const q = (v.afterQuery || "").trim().toLowerCase();
  if (!v.afterInput) {
    v.afterInput = h("input.mm-select", { type: "search", placeholder: "Find a game, e.g. Megabonk", "aria-label": "Find a breakout hit by name" });
    v.afterInput.addEventListener("input", () => { v.afterQuery = v.afterInput.value; v.afterShown = 10; paint(); });
  }
  const found = q ? list.filter((x) => x.hit.name.toLowerCase().includes(q) || x.followers.some((g) => g.name.toLowerCase().includes(q))) : list;
  const rows = found.slice(0, shown).map((x) => {
    const open = v.afterOpen === x.hit.appid, b = x.best;
    const line = h("div.mmn-card.mmn-after", { class: open ? "is-open" : null },
      h("div.mmn-after-head", { tabindex: "0", role: "button", "aria-expanded": open ? "true" : "false",
        onclick: () => { v.afterOpen = open ? null : x.hit.appid; paint(); },
        onkeydown: (e) => { if (e.key === "Enter") { v.afterOpen = open ? null : x.hit.appid; paint(); } } },
      h("div", h("a.mm-link", { href: storeUrl(x.hit.appid), target: "_blank", rel: "noopener", onclick: (e) => e.stopPropagation() }, h("b", x.hit.name)),
        h("span.mm-dim", ` · out ${month(x.hit.day)} · ${num(x.hit.reviews)} reviews · about ${usd(x.hit.rev)}`),
        today != null ? h("div.mm-small", { class: x.hit.upd90 === 0 ? "mmn-quiet" : x.hit.upd90 > 0 ? "mmn-active" : "mm-dim" }, updateWords(x.hit, today)) : null),
      h("p.mmn-words", x.n
        ? `${num(x.n)} similar games came out after it; ${num(x.hits)} earned a hit (${pct(x.rate)}, Steam ${pct(base)}). `
          + (b ? `The best, ${b.name}, made about ${usd(b.rev)}: ${share(b.of)} of it, earn index ${b.earn}. ` : "")
          + (x.medRev != null ? `A typical one made ${usd(x.medRev)} (earn index ${Math.round(x.medEarn)}).` : "")
        : "No similar paid game came out after it yet."),
      x.n && splitWords(x.split, base) ? h("p.mmn-words.mm-small", splitWords(x.split, base)) : null,
      x.closest.length ? h("p.mmn-words", h("b", "Closest to it: "), ...x.closest.flatMap((g, i) => [i ? "; " : "",
        h("a.mm-link", { href: storeUrl(g.appid), target: "_blank", rel: "noopener", onclick: (e) => e.stopPropagation() }, g.name),
        ` (${pct(g.like)} alike, ${month(g.day)}${g.hitQuiet ? `, ${g.hitSince == null ? "the hit had no update yet" : `${ago(g.hitSince)} after the hit's last update`}` : ""}): made ${usd(g.rev)}, ${share(g.of)} of it, earn ${g.earn}${g.earn >= HIT ? ", a hit" : ""}`]), ".") : null,
      x.n ? h("span.mm-small.mm-dim", open ? "Hide the games ▴" : "Show the games ▾") : null),
      open && x.n ? h("div.mm-small", "Sort: ", ...[["made", "most made first"], ["like", "most alike first"]].flatMap(([k, label], i) => [i ? " · " : "",
        (v.afterSort || "made") === k ? h("b", label) : h("button.mmn-linkbtn", { type: "button", onclick: () => { v.afterSort = k; paint(); } }, label)])) : null,
      open && x.n ? h("div.mm-scroll", h("table.mm-table.mmn-table",
        h("thead", h("tr", h("th", "Came after"), h("th.mm-num", "Out"), h("th.mm-num", "Reviews"), h("th.mm-num", { title: "Estimated lifetime net revenue so far" }, "Made"),
          h("th.mm-num", { title: "Its revenue against the breakout hit's" }, "Of the hit"), h("th.mm-num", { title: "Earn index: beat this % of paid games out the same fortnight. 90+ is a hit." }, "Earn"),
          h("th", { title: "Was the breakout hit still updating when this game came out? Quiet: no patch or update post in the 90 days before." }, "Hit then"),
          h("th", { title: "Why it counts as the same kind" }, "Match"))),
        h("tbody", ...(v.afterSort === "like" ? [...x.followers].sort((a, b) => b.like - a.like || (b.rev || 0) - (a.rev || 0)) : x.followers).slice(0, 15).map((g) => h("tr", { class: g.earn >= HIT ? "is-hit" : null },
          h("td", h("a.mm-link", { href: storeUrl(g.appid), target: "_blank", rel: "noopener" }, g.name)),
          h("td.mm-num", `${month(g.day)} (+${Math.round(g.after / 30.4)} mo)`),
          h("td.mm-num", num(g.reviews)), h("td.mm-num", usd(g.rev)), h("td.mm-num", share(g.of)),
          h("td.mm-num", g.earn >= HIT ? h("b", g.earn) : String(g.earn)),
          h("td.mm-small", g.hitQuiet == null ? "–" : g.hitQuiet ? `quiet${g.hitSince != null ? ` ${ago(g.hitSince)}` : ""}` : "updating"),
          h("td.mm-small", g.sameNiche ? "same niche" : `tags ${pct(g.like)} alike`)))))) : null,
      open && x.followers.length > 15 ? h("p.mm-small.mm-dim", `…and ${num(x.followers.length - 15)} more.`) : null);
    return line;
  });
  return h("div",
    h("p.mm-sub", "A breakout game leaves players wanting more of it. These are the biggest indie hits of the last three years, each followed by the paid games of the same kind that came out after it (2 weeks to 2 years later): the same niche, or the same main Steam tags. How well did coming second work?"),
    fRate != null ? h("p.mmn-words", h("b", `Games that came after a breakout hit earned a hit ${pct(fRate)} of the time`), `, against ${pct(base)} for every paid game on Steam (${num(uniq.size)} games).`) : null,
    allSplit.quiet.n + allSplit.active.n ? h("p.mmn-words", h("b", "Did the hit going quiet help? "), splitWords(allSplit, base),
      allSplit.unknown ? h("span.mm-dim", ` (${num(allSplit.unknown)} more not counted: their hit's update history isn't read yet.)`) : null)
      : h("p.mm-small.mm-dim", "Whether each hit kept updating shows here once the collector has read the hits' Steam posts (patch notes and updates)."),
    h("div.mm-filterbar", h("label.mmn-pick", h("b", "Find "), v.afterInput, h("span.mm-small.mm-dim", "a hit, or a game that came after one"))),
    ...rows,
    q && !found.length ? h("p.mm-note", "No breakout hit or game after one matches that name.") : null,
    found.length > shown ? h("button.mm-btn.mm-more", { type: "button", onclick: () => { v.afterShown = shown + 10; paint(); } }, `Show more hits (${num(found.length - shown)} more)`) : null,
    h("p.mm-small.mm-dim", "\"Same kind\" is matched from Steam's player tags and Claude's niche, not from what reviews say: Steam's review feed can't be read from here. Revenue is estimated from reviews and price. A newer game has had less time, so compare the earn index (a percentile among games out the same fortnight), not the money."));
}

export const VIEW_CSS = `
.mkv-merged .mmn-views { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 6px 0 12px; }
.mkv-merged .mmn-view { font: inherit; font-size: 0.88rem; color: var(--fb-ink); background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 999px; padding: 5px 12px 5px 6px; cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.mkv-merged .mmn-view.is-on { border-color: var(--fb-accent); background: var(--fb-card-2); font-weight: 600; }
.mkv-merged .mmn-letter { display: inline-grid; place-items: center; width: 20px; height: 20px; border-radius: 50%; background: var(--fb-card-2); border: 1px solid var(--fb-line); font-size: 0.75rem; font-weight: 700; }
.mkv-merged .mmn-view.is-on .mmn-letter { background: var(--fb-accent); color: var(--fb-bg, #111); border-color: var(--fb-accent); }
.mkv-merged .mmn-card { background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 10px; padding: 10px 14px; margin: 8px 0; }
.mkv-merged .mmn-card p { margin: 4px 0; }
.mkv-merged .mmn-words { line-height: 1.5; }
.mkv-merged .mmn-h3 { font-size: 1rem; margin: 16px 0 4px; }
.mkv-merged .mmn-map-label { fill: var(--fb-ink); font-size: 11px; paint-order: stroke; stroke: var(--fb-bg, #111); stroke-width: 3px; }
.mkv-merged .mmn-time { display: grid; gap: 8px; margin: 8px 0; }
.mkv-merged .mmn-time-row { display: grid; grid-template-columns: minmax(160px, 1.2fr) minmax(180px, 2fr) 110px; gap: 12px; align-items: end; padding: 6px 0; border-bottom: 1px solid var(--fb-line); }
.mkv-merged .mmn-bars { display: flex; gap: 4px; height: 44px; align-items: flex-end; }
.mkv-merged .mmn-bar { flex: 1; height: 100%; display: flex; align-items: flex-end; }
.mkv-merged .mmn-bar-all { width: 100%; background: var(--fb-line); border-radius: 3px 3px 0 0; display: flex; align-items: flex-end; min-height: 1px; }
.mkv-merged .mmn-bar-hit { width: 100%; background: var(--fb-positive); border-radius: 3px 3px 0 0; }
.mkv-merged .mmn-time-n { text-align: right; }
.mkv-merged .mmn-time-axis { border-bottom: 0; padding-top: 0; }
.mkv-merged .mmn-bars-axis { height: auto; }
.mkv-merged .mmn-bars-axis .mmn-bar { justify-content: center; text-align: center; font-size: 0.7rem; line-height: 1.2; }
.mkv-merged .mmn-after-head { cursor: pointer; }
.mkv-merged .mmn-linkbtn { appearance: none; border: 0; background: none; padding: 0; font: inherit; color: var(--fb-accent); cursor: pointer; text-decoration: underline; }
.mkv-merged .mmn-after tr.is-hit td { color: var(--fb-positive); }
.mkv-merged .mmn-quiet { color: var(--fb-warning); }
.mkv-merged .mmn-active { color: var(--fb-positive); }
`;
