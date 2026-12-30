// Versions of one single Market page, to choose from: ?look=a, b, c or d on the dashboard's address. Everything hangs on
// one picked niche (Claude's, market-niches.js), so price, tags and release month are read from the games really like yours:
//   a  One page       right now, the chart, the picked niche with price and tags, when to release, what helps
//   b  My game        start from a game of ours, an idea or a niche; the page answers for that one
//   c  Picture wall   rows of niches as pictures; a click opens the niche in the row
//   d  List           every niche to the left, the picked one to the right
// They share the parts below; the numbers are in market-look-numbers.js.
//
// looksView(ctx, files, look, redraw, ideas) returns one element. files.months: [{ name, share, base }] or null.

import { nicheMarket } from "./market-niches.js";
import { nicheMap } from "./market-niche-map.js";
import { trustOf } from "./market-niche-gaps.js";
import { ownGames, unpackPool, lookalikes } from "./market-tags.js";
import { HIT, ENOUGH, FULL, company, findNiches, nichePrices, nicheTags } from "./market-look-numbers.js";

export const LOOKS = { a: "One page", b: "My game first", c: "Picture wall", d: "List and details" };
const BROAD = ["Indie", "Singleplayer", "Casual", "Free to Play", "Early Access"];
const usd = (n) => n == null ? "–" : n >= 1e6 ? `$${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${Math.round(n)}`;
const money = (cents) => cents == null ? "–" : `$${(cents / 100).toFixed(2)}`;
const pct = (x) => x == null ? "–" : `${Math.round(x * 100)}%`;
const num = (n) => Math.round(n).toLocaleString("en-US");

// --- The shared parts ----------------------------------------------------------------------------

const S = { id: null, own: null, q: "", sort: "chance", shown: 40, rows: {}, open: {} };

const block = (h, title, answer, ...kids) => h("section.lk-block", h("h3", title), answer ? h("p.lk-answer", answer) : null, ...kids);

// One column per price band, its games stacked as pictures, hits first and framed.
function prices(x, r) {
  const { h, m } = x, set = x.company(r), borrowed = set.length - r.games.length, p = nichePrices(set), mine = x.own?.price > 0 ? x.own.price : null;
  if (p.n < 3) return block(h, "What to charge", "Too few games with a price here to say.");
  const best = p.bands.filter((b) => b.games.length >= 4).sort((a, b) => b.hits / b.games.length - a.hits / a.games.length)[0];
  return block(h, "What to charge", null,
    h("div.lk-tiles", h("div.lk-tile.is-good", h("span", "Hits charge"), h("b", p.hit == null ? "Too few hits" : money(p.hit))), h("div.lk-tile", h("span", "The others charge"), h("b", money(p.other))),
      mine ? h("div.lk-tile.is-mine", h("span", "You charge"), h("b", money(mine))) : null,
      h("div.lk-tile", h("span", "Trust in this"), h("b", ["Low", "Medium", "High"][p.level - 1]), m.trust([0, 10, 30][p.level - 1]), h("small", `${num(p.hits)} ${p.hits === 1 ? "hit" : "hits"} in ${num(p.n)} games`))),
    h("div.lk-ladder", ...p.bands.map((b) => { const own = mine != null && mine >= b.from && mine < b.to;
      return h("div.lk-band", { class: `${b === best && b.hits ? "is-best" : ""}${own ? " is-mine" : ""}` }, h("h4", b.name), own ? h("em", "Your price") : null,
        h("p", b.games.length ? [h("b", num(b.hits)), ` of ${num(b.games.length)} were hits`] : "No games"),
        h("i.lk-bar", { "aria-hidden": "true" }, h("i", { style: `width:${b.games.length ? b.hits / b.games.length * 100 : 0}%` })),
        h("div.lk-stack", ...b.games.slice(0, 4).map((g) => m.cover(g)))); })),
    h("p.lk-small", `${borrowed ? `This niche has only ${num(r.games.length)}, so ${num(borrowed)} similar games are counted too. ` : ""}Bigger games charge more and sell more, so a higher price alone won't make a hit.`));
}

// The hits' tags in the order to put them; with a game of ours, which ones it has.
function tags(x, r) {
  const { h } = x, every = nicheTags(x.company(r), x.broad), list = every.slice(0, 12), mine = x.own ? new Set(x.own.tags) : null;
  if (list.length < 3) return null;
  const name = (t) => (x.tagNames[t] || `tag ${t}`).trim(), missing = mine ? list.slice(0, 8).filter((t) => !mine.has(t.tag)) : [];
  const odd = mine ? x.own.tags.filter((t) => !x.broad.has(t) && !every.some((y) => y.tag === t)) : [];
  return block(h, "Which tags to use", null,
    h("div.lk-tags", ...list.map((t, i) => h("div.lk-tag", { class: mine ? mine.has(t.tag) ? "is-have" : "is-miss" : null },
      h("span.lk-n", String(i + 1)), h("b", name(t.tag)), h("i.lk-bar", { "aria-hidden": "true" }, h("i", { style: `width:${t.hits / t.of * 100}%` })), h("small", `${num(t.hits)} of ${num(t.of)} ${t.fromHits ? "hits" : "games"}`),
      mine ? h("em", mine.has(t.tag) ? "You have it" : "Add if true") : null))),
    mine ? h("p.lk-small", missing.length ? `${num(missing.length)} of the top 8 are missing on ${x.own.name}.` : `${x.own.name} has all of the top 8.`, odd.length ? ` Tags no hit here uses: ${odd.slice(0, 5).map(name).join(", ")}.` : "")
      : h("p.lk-small", "In the order the hits have them. The first five matter most to Steam."));
}

// The year as twelve bars.
function year(x) {
  const { h } = x, ms = x.files.months;
  if (!ms) return null;
  const top = Math.max(...ms.map((m) => m.share || 0)), base = ms[0].base, kind = (m) => m.share == null ? "" : m.share >= base + 0.025 ? "is-good" : m.share <= base - 0.025 ? "is-bad" : "";
  const good = ms.filter((m) => kind(m) === "is-good").map((m) => m.name), bad = ms.filter((m) => kind(m) === "is-bad").map((m) => m.name), now = new Date().getMonth();
  return block(h, "When to release", null,
    h("div.lk-tiles", h("div.lk-tile.is-good", h("span", "Best months"), h("b", good.join(", ") || "None stands out")), h("div.lk-tile.is-bad", h("span", "Avoid"), h("b", bad.join(", ") || "None")), h("div.lk-tile", h("span", "How much it matters"), h("b", "A little"), h("small", "The same studio earns about the same in any month"))),
    h("div.lk-year", ...ms.map((m, i) => h("div.lk-month", { class: kind(m), title: `${m.name}: ${pct(m.share)} became top earners` }, h("b", pct(m.share)), h("i", { style: `height:${Math.round((m.share || 0) / top * 110)}px` }), h("span", m.name), i === now ? h("small", "now") : null))),
    h("p.lk-small", `Share of paid games out that month that ended in the top 20% of their year. All of Steam, not only this niche.`));
}

// The first choice that goes with clearly more: "6–12 months" gives "6 months".
const enough = (list) => { const b = list.find((r) => r.same >= 1.1); return b ? b.key.replace(/[–-]\d+/, "").replace(/ (before|or more).*$/, "") : null; };
const bands = (list) => (list || []).filter((r) => r.same != null && r.n >= 100);

// What goes with doing better, from the same studio's own games (growth.insights): the picture is one bar per choice.
function helps(x) {
  const { h } = x, d = x.files.growth?.insights;
  if (!d) return null;
  const chart = (title, answer, rows) => { const top = Math.max(...rows.map((r) => r.same)); return h("div.lk-help", h("h4", title), h("p.lk-answer", answer),
    ...rows.map((r) => h("div.lk-hrow", { class: r.same >= 1.1 ? "is-good" : r.same <= 0.95 ? "is-bad" : null }, h("span", r.key), h("i.lk-bar", { "aria-hidden": "true" }, h("i", { style: `width:${r.same / top * 100}%` })), h("b", `×${r.same.toFixed(1)}`)))); };
  const lead = bands(d.leadTime?.bands), demo = bands(d.demos?.bands);
  return block(h, "What helps before release", null, h("div.lk-helps",
    lead.length ? chart("Set the game up on Steam early", enough(lead) ? `At least ${enough(lead)} before release` : "No clear difference", lead) : null,
    demo.length ? chart("Have a demo", enough(demo) ? `At least ${enough(demo)} before release` : "No clear difference", demo) : null),
  h("p.lk-small", "Each bar: what a studio's game made against that same studio's usual, so ×1.3 is 30% more. All of Steam."));
}

// A niche as four pictures and its chance. on: it's the picked one.
function poster(x, r, note = null) {
  const { h, m } = x, seen = [...r.games, ...r.near].slice(0, 4), up = r.chance >= m.base * 1.4;
  return h("button.lk-poster", { type: "button", "aria-pressed": String(S.id === r.id), onclick: () => x.pick(r) },
    h("span.lk-collage", { class: seen.length < 4 ? "is-one" : null, "aria-hidden": "true" }, ...(seen.length < 4 ? seen.slice(0, 1) : seen).map((g) => art(x, g))),
    h("b", r.name), h("span.lk-chance", { class: up ? "is-good" : r.chance < m.base ? "is-bad" : null }, `${pct(r.chance)} chance`), h("small", note || `${num(r.hits)} of ${num(r.n)} were hits`));
}
const art = (x, g) => x.h("img", { src: `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${g.appid}/${x.files.games?.art?.[g.appid] || "header.jpg"}`, alt: "", loading: "lazy", decoding: "async", onerror: (e) => e.currentTarget.remove() });

// The summary: one picture, one name, one number each.
function now(x) {
  const { h, m } = x, sure = m.groups.chance.find((r) => trustOf(r.n)[1] >= 2) || m.groups.chance[0], used = new Set([sure?.id]);
  const next = (list) => { const r = list.find((y) => !used.has(y.id)); if (r) used.add(r.id); return r; };
  const rising = next(m.groups.rising), quiet = next(m.groups.quiet), crowd = next(m.groups.crowded);
  const fresh = m.rows.flatMap((r) => r.games.filter((g) => g.earn >= HIT && x.today - g.day <= 60).map((g) => [g, r])).sort((a, b) => (b[0].rev || 0) - (a[0].rev || 0))[0];
  const tile = (label, cls, r, pics, name, big, note) => r ? h("button.lk-now", { type: "button", class: cls, onclick: () => x.pick(r, true) }, h("span.lk-pic", { "aria-hidden": "true" }, ...pics.map((g) => art(x, g))), h("em", label), h("b", name), h("strong", big), h("small", note)) : null;
  const niche = (label, cls, r, big, note) => r ? tile(label, cls, r, r.games.slice(0, 1), r.name, big, note) : null;
  return h("div.lk-nows",
    sure ? niche("Best bet", "is-good", sure, `${pct(sure.chance)} chance`, `the average is ${pct(m.base)}`) : null,
    rising ? niche("Growing", "is-good", rising, `${pct(rising.chance)} chance`, `${num(rising.made)} new games last year`) : null,
    quiet ? niche("Hardly anyone makes it", "is-good", quiet, `${num(quiet.hits)} of ${num(quiet.n)} hits`, `${num(quiet.made)} new last year`) : null,
    fresh ? tile("Biggest new hit", "", fresh[1], [fresh[0]], fresh[0].name, usd(fresh[0].rev), fresh[1].name) : null,
    crowd ? niche("Stay away", "is-bad", crowd, `${pct(crowd.chance)} chance`, `${num(crowd.made)} new games last year`) : null);
}

// Everything about the picked niche: its games, price, tags.
const plan = (x, r) => r ? h2(x, r, x.m.card(r), prices(x, r), tags(x, r)) : null;
const h2 = (x, r, ...kids) => x.h("div.lk-plan", { id: "lk-plan" }, ...kids);

function search(x, placeholder) {
  const { h } = x, found = S.q.trim().length >= 3 ? findNiches(x.m.rows, S.q) : [];
  const input = h("input.lk-search", { type: "search", "data-key": "lk-q", value: S.q, placeholder, "aria-label": placeholder, oninput: (e) => { S.q = e.target.value; x.keep(e.target); } });
  return h("div", input, S.q.trim().length >= 3 ? found.length ? h("div.lk-posters", ...found.map((r) => poster(x, r))) : h("p.lk-small", "Nothing like that yet. Try other words.") : null);
}

// Our games as pictures.
function mine(x) {
  const { h } = x;
  return h("div.lk-owns", ...x.owns.map((g) => h("button.lk-own", { type: "button", "aria-pressed": String(S.own === g.appid), onclick: () => x.pickOwn(g) }, h("span.lk-pic", { "aria-hidden": "true" }, h("i", g.name), x.ctx.capsule?.(g.appid) ? h("img", { src: x.ctx.capsule(g.appid), alt: "" }) : art(x, g)), h("b", g.name), h("small", x.nicheOf(g)?.name || "No niche yet"))));
}

// --- The versions --------------------------------------------------------------------------------

const head = (h, id, title, sub) => h("header.lk-head", { id }, h("h2", title), sub ? h("p", sub) : null);

function onePage(x) {
  const { h, m, r } = x, go = (id) => () => document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" });
  const listed = new Set(m.groups.chance.map((y) => y.key));
  return [h("nav.lk-jump", { "aria-label": "Jump to" }, ...[["lk-now", "Right now"], ["lk-map", "Every niche"], ["lk-pick", "The niche"], ["lk-when", "When to release"], ["lk-ideas", "My ideas"]].map(([id, t]) => h("button.mm-btn", { type: "button", onclick: go(id) }, t))),
    head(h, "lk-now", "Right now"), now(x),
    head(h, "lk-map", "Every niche", "Click a dot, or search."),
    nicheMap(x.ctx, { rows: m.rows.filter((y) => y.n >= 5), listed, base: m.base, picked: r?.key, trustOf, usd, onpick: (y) => y && x.pick(y, true) }),
    search(x, "Search a niche, or describe a game"),
    head(h, "lk-pick", "The niche you picked"), plan(x, r),
    head(h, "lk-when", "Before you release"), year(x), helps(x),
    head(h, "lk-ideas", "My ideas"), x.ideas()];
}

function myGame(x) {
  const { h, m, r, own } = x, p = r ? nichePrices(x.company(r)) : null, ms = x.files.months, bad = ms ? ms.filter((y) => y.share != null && y.share <= y.base - 0.025).map((y) => y.name) : [];
  const lead = enough(bands(x.files.growth?.insights?.leadTime?.bands)) || "–";
  const step = (n, label, big, note, cls = null) => h("div.lk-step", { class: cls }, h("span", label), h("b", big), h("small", note));
  return [head(h, "lk-top", "What are you making?"), mine(x), h("p.lk-or", "or something new"), search(x, "Describe your idea: a cozy shop where you repair old radios"),
    !r ? [head(h, "lk-pick", "Need an idea?", "The niches with the best chance right now"), h("div.lk-posters", ...m.groups.chance.slice(0, 8).map((y) => poster(x, y)))]
      : [head(h, "lk-pick", own ? own.name : r.name, own ? `Compared with: ${r.name}` : null),
        h("div.lk-steps", step(1, "Chance of a hit", pct(r.chance), `average ${pct(m.base)}`, r.chance >= m.base * 1.4 ? "is-good" : r.chance < m.base ? "is-bad" : null), step(2, "Trust in this", trustOf(r.n)[2], `${num(r.n)} ${r.n === 1 ? "game" : "games"} to go by`),
          step(3, "Charge", money(p.hit ?? p.other), p.hit == null ? "what most here charge, few hits" : "what hits here charge"), step(4, "Release", bad.length ? `Not ${bad.join(" or ")}` : "Any month", "it matters a little"), step(5, "On Steam", lead, "or more before release")),
        prices(x, r), tags(x, r), h("section.lk-block", h("h3", "Who you're up against"), m.card(r)), year(x), helps(x)],
    head(h, "lk-ideas", "My saved ideas"), x.ideas()].flat();
}

const WALL = [["chance", "Best chance of a hit"], ["rising", "Growing right now"], ["quiet", "Hardly anyone makes these"], ["few", "Small, but hit after hit"], ["crowded", "Stay away: crowded, few hits"]];
function wall(x) {
  const { h, m, r } = x;
  const row = ([id, title]) => { const list = m.groups[id], shown = S.rows[id] || 4, open = r && S.at === id && list.slice(0, shown).some((y) => y.id === r.id);
    return list.length ? h("section.lk-row", h("h2", title), h("div.lk-posters", ...list.slice(0, shown).map((y) => poster({ ...x, pick: (z) => { S.at = id; S.id = S.id === z.id && open ? null : z.id; S.own = null; x.draw(); } }, y))),
      list.length > shown ? h("button.mm-btn", { type: "button", onclick: () => { S.rows[id] = shown + 8; x.draw(); } }, `Show ${num(Math.min(8, list.length - shown))} more`) : null,
      open ? plan(x, r) : null) : null; };
  const lone = m.groups.alone.slice(0, S.rows.alone || 8);
  return [search(x, "Search a niche, or describe a game"), S.q && r && S.at === "q" ? plan(x, r) : null,
    ...WALL.slice(0, 4).map(row),
    h("section.lk-row", h("h2", "Hits with nothing else like them"), h("div.lk-games", ...lone.map((y) => m.game(y.games[0], y.name)))),
    row(WALL[4]), year(x), helps(x), head(h, "lk-ideas", "My ideas"), x.ideas()];
}

const SORTS = [["chance", "Best chance", (a, b) => b.chance - a.chance], ["typical", "Makes most money", (a, b) => (b.typical || 0) - (a.typical || 0)], ["made", "Fewest new games", (a, b) => a.made - b.made || b.chance - a.chance], ["trust", "Most trust", (a, b) => trustOf(b.n)[1] - trustOf(a.n)[1] || b.chance - a.chance]];
function split(x) {
  const { h, m, r } = x, all = S.q.trim().length >= 3 ? findNiches(m.rows, S.q, 60) : m.rows.filter((y) => y.n >= 5).sort(SORTS.find(([id]) => id === S.sort)[2]);
  const top = Math.max(...m.rows.map((y) => y.chance));
  return [h("div.lk-split",
    h("aside.lk-list", h("input.lk-search", { type: "search", "data-key": "lk-q", value: S.q, placeholder: "Search, or describe a game", "aria-label": "Search, or describe a game", oninput: (e) => { S.q = e.target.value; x.keep(e.target); } }),
      h("div.lk-sorts", { role: "group", "aria-label": "Sort" }, ...SORTS.map(([id, t]) => h("button.mm-btn", { type: "button", "aria-pressed": String(S.sort === id), onclick: () => { S.sort = id; S.q = ""; x.draw(); } }, t))),
      h("div.lk-items", { onscroll: (e) => { S.top = e.currentTarget.scrollTop; } }, ...all.slice(0, S.shown).map((y) => h("button.lk-item", { type: "button", "aria-pressed": String(r?.id === y.id), onclick: () => x.pick(y) }, h("span.lk-pic", { "aria-hidden": "true" }, art(x, y.games[0])),
        h("span.lk-it", h("b", y.name), h("i.lk-bar", { "aria-hidden": "true" }, h("i", { style: `width:${y.chance / top * 100}%` })), h("small", { title: `${trustOf(y.n)[2]} trust` }, `${pct(y.chance)} chance`, m.trust(y.n))))),
        all.length > S.shown ? h("button.mm-btn", { type: "button", onclick: () => { S.shown += 40; x.draw(); } }, "Show more") : null)),
    h("div.lk-detail", x.owns.length ? h("div.lk-mini", h("span", "My games"), ...x.owns.map((g) => h("button.mm-btn", { type: "button", "aria-pressed": String(S.own === g.appid), onclick: () => x.pickOwn(g) }, g.name.length > 26 ? `${g.name.slice(0, 24).trimEnd()}…` : g.name))) : null, plan(x, r), year(x), helps(x))),
    head(h, "lk-ideas", "My ideas"), x.ideas()];
}

// --- Putting it together -------------------------------------------------------------------------

let pools = null;
export function looksView(ctx, files, look, redraw, ideasTab) {
  const h = ctx.h, m = nicheMarket(ctx, files, redraw), tagNames = files.overview?.tags || {};
  css();
  if (!pools || pools.games !== files.games) {
    const pool = unpackPool(files), ids = new Set((ctx.ownGames ? ctx.ownGames() : []).map((g) => Number(g.appId)));
    const own = ownGames(pool); for (const id of ids) { const g = pool.get(id); if (g && !own.includes(g)) own.push(g); }
    pools = { games: files.games, pool, by: new Map(m.d.all.map((g) => [g.appid, g])), kin: new Map(), own, niche: new Map([...m.d.all, ...m.d.soon].filter((g) => g.niche?.length).map((g) => [g.appid, g.niche])),
      broad: new Set(Object.entries(tagNames).filter(([, n]) => BROAD.includes(n.trim())).map(([t]) => Number(t))) };
  }
  // The dashboard's own draw keeps the scroll; the list on the left keeps its own, and a box being typed in its cursor.
  const draw = () => { redraw(); const el = document.querySelector(".lk-items"); if (el && S.top) el.scrollTop = S.top; };
  let timer = S.timer;
  const today = files.overview?.today ?? Math.floor(Date.now() / 86400000);
  const x = { ctx, h, m, files, tagNames, draw, today, owns: pools.own, broad: pools.broad,
    nicheOf: (g) => (pools.niche.get(g.appid) || []).map((id) => m.row(id)).find(Boolean) || findNiches(m.rows, `${g.name} ${g.tags.slice(0, 5).map((t) => tagNames[t] || "").join(" ")}`, 1)[0] || null,
    keep: (el) => { clearTimeout(timer); timer = S.timer = setTimeout(() => { const at = el.selectionStart; draw(); const to = document.querySelector("[data-key=lk-q]"); if (to) { to.focus({ preventScroll: true }); try { to.setSelectionRange(at, at); } catch {} } }, 250); },
    pick: (r, jump = false) => { S.id = r.id; S.own = null; S.at = "q"; draw(); if (jump) document.getElementById("lk-pick")?.scrollIntoView({ behavior: "smooth", block: "start" }); },
    pickOwn: (g) => { S.own = g.appid; S.id = x.nicheOf(g)?.id ?? null; draw(); },
    company: (r) => { const own = x.own, key = `${r.id}:${own?.appid || ""}`;
      if (!pools.kin.has(key)) pools.kin.set(key, company(r, r.games.length + r.near.length < FULL && r.games.length < ENOUGH ? lookalikes(own?.tags || r.games[0].allTags, pools.pool, { today: today - 14, exclude: own?.appid, skip: pools.broad, k: FULL }).map((g) => pools.by.get(g.appid)).filter((g) => g?.earn != null) : []));
      return pools.kin.get(key); },
    ideas: () => h("details.lk-fold", { open: S.open.ideas || null, ontoggle: (e) => { if (e.target.open !== !!S.open.ideas) { S.open.ideas = e.target.open; draw(); } } }, h("summary", "Score an idea with Claude, and see the saved ones"), S.open.ideas ? ideasTab() : null) };
  if (S.id == null && (look === "a" || look === "d")) S.id = m.groups.chance[0]?.id ?? null;
  x.own = x.owns.find((g) => g.appid === S.own) || null;
  x.r = S.id == null ? null : m.row(S.id);
  const url = (id) => { const u = new URL(location.href); u.searchParams.set("look", id); u.hash = "app=market"; return u.href; };
  return h("div.lk", { class: `is-${look}` },
    h("nav.lk-versions", { "aria-label": "Version" }, ...Object.entries(LOOKS).map(([id, name]) => h("a", { href: url(id), "aria-current": id === look ? "page" : null }, h("b", id.toUpperCase()), name))),
    ...{ a: onePage, b: myGame, c: wall, d: split }[look](x));
}

const CSS = `
.lk { --mng-hit: #0b8a5c; color: var(--fb-ink); }
@media (prefers-color-scheme: dark) { .lk { --mng-hit: #5cc894; } }
.lk h2, .lk h3, .lk h4, .lk p { margin: 0; }
.lk-versions { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 22px; }
.lk .lk-versions a { display: flex; align-items: center; gap: 8px; padding: 8px 13px; border: 1px solid var(--fb-line); border-radius: 9px; color: var(--fb-ink-2); text-decoration: none; font-size: 0.88rem; }
.lk .lk-versions a[aria-current] { background: var(--fb-title); color: var(--fb-card); border-color: var(--fb-title); }
.lk-head { margin: 38px 0 14px; scroll-margin-top: 64px; }
.lk-versions + .lk-head { margin-top: 0; }
.lk-head h2, .lk-row h2 { font-size: 1.6rem; line-height: 1.2; color: var(--fb-title); }
.lk-head p { color: var(--fb-ink-2); margin-top: 4px; }
.lk-jump { position: sticky; top: 0; z-index: 5; display: flex; flex-wrap: wrap; gap: 6px; padding: 9px; border-radius: 11px; background: var(--fb-card); border: 1px solid var(--fb-line); }
.lk-small { color: var(--fb-ink-2); font-size: 0.85rem; }
.lk .lk-small { margin-top: 12px; }
.lk-answer { color: var(--fb-ink); font-weight: 600; }
.lk-block, .lk-plan .mng-card { scroll-margin-top: 64px; }
.lk-item small { display: flex; justify-content: space-between; align-items: center; gap: 8px; } .lk-item .mng-trust { width: 40px; }
.lk-block { background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 14px; padding: 20px; margin: 0 0 14px; min-width: 0; }
.lk-block > h3 { font-size: 1.25rem; color: var(--fb-title); margin: 0 0 14px; }
.lk-block > .mng > .mng-card { border: 0; padding: 0; margin: 0; }
.lk-pic { position: relative; display: block; aspect-ratio: 460 / 215; border-radius: 8px; overflow: hidden; background: var(--fb-line); }
.lk-pic img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
.lk-pic i { position: absolute; inset: 0; display: grid; place-items: center; padding: 8px; font-style: normal; font-size: 0.8rem; text-align: center; color: var(--fb-ink-2); }
.lk-bar { display: block; height: 8px; border-radius: 4px; background: var(--fb-line); overflow: hidden; }
.lk-bar > i { display: block; height: 100%; border-radius: 4px; background: var(--mng-hit); }
.lk-nows { display: grid; grid-template-columns: repeat(auto-fit, minmax(165px, 1fr)); gap: 12px; }
.lk button.lk-now, .lk button.lk-poster, .lk button.lk-own, .lk button.lk-item { appearance: none; font: inherit; color: inherit; text-align: left; background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 12px; padding: 10px; display: flex; flex-direction: column; min-width: 0; cursor: pointer; }
.lk button.lk-now:hover, .lk button.lk-poster:hover, .lk button.lk-own:hover, .lk button.lk-item:hover { border-color: var(--fb-ink-2); }
.lk-now em { font-style: normal; font-size: 0.82rem; font-weight: 700; color: var(--fb-ink-2); margin-top: 10px; }
.lk-now.is-good em, .lk-now.is-good strong { color: var(--mng-hit); }
.lk-now.is-bad em, .lk-now.is-bad strong { color: var(--fb-negative); }
.lk-now > b { color: var(--fb-title); line-height: 1.25; margin: 2px 0 8px; flex: 1; overflow-wrap: anywhere; }
.lk-now strong { font-size: 1.35rem; line-height: 1.2; color: var(--fb-title); }
.lk-now small, .lk-poster small, .lk-own small, .lk-item small { color: var(--fb-ink-2); font-size: 0.82rem; }
.lk-posters { display: grid; grid-template-columns: repeat(auto-fill, minmax(205px, 1fr)); gap: 12px; margin: 12px 0; }
.lk-collage { display: grid; grid-template-columns: 1fr 1fr; gap: 3px; border-radius: 8px; overflow: hidden; aspect-ratio: 460 / 215; background: var(--fb-line); }
.lk-collage.is-one { grid-template-columns: 1fr; }
.lk-collage img { width: 100%; height: 100%; min-height: 0; object-fit: cover; display: block; }
.lk-poster > b { margin: 9px 0 3px; line-height: 1.25; color: var(--fb-title); flex: 1; }
.lk-chance { font-size: 1.2rem; font-weight: 700; color: var(--fb-title); }
.lk-chance.is-good { color: var(--mng-hit); } .lk-chance.is-bad { color: var(--fb-negative); }
.lk button[aria-pressed="true"].lk-poster, .lk button[aria-pressed="true"].lk-own, .lk button[aria-pressed="true"].lk-item { border-color: var(--fb-accent); box-shadow: 0 0 0 2px var(--fb-accent); }
.lk-tiles, .lk-steps { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px; margin: 0 0 16px; }
.lk-tile, .lk-step { display: flex; flex-direction: column; background: var(--fb-hover); border-radius: 10px; padding: 12px 14px; min-width: 0; }
.lk-tile span:first-child, .lk-step span, .lk-tile small, .lk-step small { color: var(--fb-ink-2); font-size: 0.84rem; }
.lk-tile > b { font-size: 1.5rem; line-height: 1.3; color: var(--fb-title); }
.lk-step { background: var(--fb-card); border: 1px solid var(--fb-line); }
.lk-step > b { font-size: 1.6rem; line-height: 1.25; margin: 2px 0; color: var(--fb-title); }
.lk-tile.is-good > b, .lk-step.is-good > b { color: var(--mng-hit); } .lk-tile.is-bad > b, .lk-step.is-bad > b { color: var(--fb-negative); } .lk-tile.is-mine > b { color: var(--fb-accent); }
.lk-ladder { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
.lk-band { border: 1px solid var(--fb-line); border-radius: 10px; padding: 12px; min-width: 0; }
.lk-band.is-best { border-color: var(--mng-hit); } .lk-band.is-mine { box-shadow: 0 0 0 2px var(--fb-accent); }
.lk-band h4 { color: var(--fb-title); font-size: 1rem; } .lk-band p { color: var(--fb-ink-2); font-size: 0.86rem; margin: 3px 0 7px; } .lk-band p b { color: var(--mng-hit); font-size: 1.1rem; }
.lk-band em, .lk-tag em { font-style: normal; font-size: 0.8rem; font-weight: 650; color: var(--fb-accent); }
.lk-stack { display: grid; gap: 7px; margin-top: 10px; }
.lk-tags { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 9px 26px; }
.lk-tag { display: grid; grid-template-columns: 1.7em minmax(0, 9.5em) minmax(40px, 1fr) max-content; align-items: center; gap: 9px; font-size: 0.92rem; }
.lk-tags:has(em) { grid-template-columns: 1fr; } .lk-tags:has(em) .lk-tag { grid-template-columns: 1.7em minmax(0, 11em) minmax(40px, 1fr) max-content 6.5em; }
.lk-n { color: var(--fb-muted); text-align: right; font-variant-numeric: tabular-nums; }
.lk-tag b { color: var(--fb-title); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; } .lk-tag small { color: var(--fb-ink-2); }
.lk-tag.is-have em { color: var(--mng-hit); } .lk-tag.is-miss em { color: var(--fb-warning); }
.lk-year { display: grid; grid-template-columns: repeat(12, minmax(0, 1fr)); gap: 6px; align-items: end; }
.lk-month { display: flex; flex-direction: column; align-items: center; justify-content: flex-end; font-size: 0.82rem; min-height: 175px; color: var(--fb-ink-2); }
.lk-month i { display: block; width: 100%; border-radius: 6px 6px 0 0; background: var(--fb-muted); opacity: .55; margin: 4px 0; }
.lk-month.is-good i { background: var(--mng-hit); opacity: 1; } .lk-month.is-bad i { background: var(--fb-negative); opacity: 1; }
.lk-month small { height: 0; overflow: visible; color: var(--fb-accent); font-weight: 700; }
.lk-year + .lk-small { margin-top: 26px; }
.lk-helps { display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 24px; }
.lk-help h4 { color: var(--fb-title); font-size: 1rem; } .lk-help .lk-answer { color: var(--mng-hit); margin: 2px 0 10px; }
.lk-hrow { display: grid; grid-template-columns: 10.5em minmax(0, 1fr) 2.8em; gap: 10px; align-items: center; font-size: 0.87rem; margin: 7px 0; } .lk-hrow .lk-bar > i { background: var(--fb-muted); }
.lk-hrow .lk-bar { height: 13px; } .lk-hrow.is-good .lk-bar > i { background: var(--mng-hit); } .lk-hrow.is-bad .lk-bar > i { background: var(--fb-negative); }
.lk-search { box-sizing: border-box; width: 100%; font: inherit; font-size: 1.05rem; padding: 13px 15px; border: 1px solid var(--fb-line); border-radius: 11px; background: var(--fb-card); color: var(--fb-ink); }
.lk-search:focus { outline: 2px solid var(--fb-accent); }
.lk-owns { display: grid; grid-template-columns: repeat(auto-fill, minmax(165px, 1fr)); gap: 12px; }
.lk-own > b { margin-top: 8px; color: var(--fb-title); line-height: 1.25; flex: 1; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.lk .lk-or { margin: 18px 0 8px; color: var(--fb-ink-2); }
.lk-row { margin: 32px 0 0; }
.lk-games { display: grid; grid-template-columns: repeat(auto-fill, minmax(205px, 1fr)); gap: 16px 12px; margin: 12px 0 32px; }
.lk-plan { margin-top: 12px; } .lk-plan .mng-card { margin-bottom: 14px; }
.lk-split { display: grid; grid-template-columns: 270px minmax(0, 1fr); gap: 18px; align-items: start; }
.lk-list { position: sticky; top: 10px; min-width: 0; }
.lk-sorts { display: flex; flex-wrap: wrap; gap: 5px; margin: 9px 0; } .lk-sorts .mm-btn, .lk-mini .mm-btn { font-size: 0.82rem; }
.lk .mm-btn[aria-pressed="true"] { background: var(--fb-title); color: var(--fb-card); }
.lk-items { display: grid; gap: 7px; max-height: calc(100vh - 170px); overflow: auto; padding: 3px; }
.lk button.lk-item { flex-direction: row; gap: 10px; align-items: center; padding: 7px; }
.lk-item .lk-pic { flex: 0 0 84px; } .lk-it { flex: 1; min-width: 0; display: grid; gap: 4px; } .lk-it b { font-size: 0.86rem; line-height: 1.2; color: var(--fb-title); }
.lk-mini { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0 0 12px; font-size: 0.86rem; color: var(--fb-ink-2); }
.lk-detail { min-width: 0; } .lk-detail .mng-card { grid-template-columns: 1fr; }
.lk-fold { margin: 8px 0; } .lk-fold > summary { cursor: pointer; font-weight: 650; color: var(--fb-title); padding: 8px 0; }
@media (max-width: 760px) {
  .lk-ladder { grid-template-columns: repeat(2, minmax(0, 1fr)); } .lk-tags { grid-template-columns: 1fr; } .lk-tags:has(em) .lk-tag { grid-template-columns: 1.7em minmax(0, 1fr) max-content; } .lk-tags:has(em) .lk-tag .lk-bar, .lk-tags:has(em) .lk-tag small { display: none; }
  .lk-split { grid-template-columns: 1fr; } .lk-list { position: static; } .lk-items { max-height: 320px; } .lk-block { padding: 14px; } .lk-year { gap: 3px; } .lk-month { font-size: 0.68rem; } .lk-hrow { grid-template-columns: 8.5em minmax(0, 1fr) 2.6em; }
  .lk-posters, .lk-games, .lk-owns { grid-template-columns: repeat(2, minmax(0, 1fr)); } .lk-jump { position: static; }
}
`;
function css() {
  if (document.getElementById("lk-style")) return;
  const el = document.createElement("style"); el.id = "lk-style"; el.textContent = CSS; document.head.append(el);
}
