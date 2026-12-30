// Market section 7's gap finder: where few games of a kind come out and the ones that did sold. Pictures
// first: a niche is shown by its games' store art, hits in colour with a "Hit" mark, the rest greyed.
//
// The same groups in four looks (a switch, kept per browser), until one is picked:
//   1 Shelves        a row of niche cards per group
//   2 One at a time  one niche fills the page; step through them
//   3 Picture map    how many are made against how often they hit, drawn with the games' art
//   4 Inside a tag   one Steam tag split into its niches: few made (left) against often a hit (right)
//
// gapData() is the pure part (tested in market-niches.test.mjs). A hit is earn index 90+, as in the rest of
// Market. "Small games" (the default): Indie in the tags or $24.99 or less, so a big publisher's sequel
// doesn't make a niche look good. New games a year count every rival with a review, small or not.

const HIT = 90, INDIE = 492, SMALL_PRICE = 2499, MIN_AGE = 14;
const PULL = 10;            // the ranking pulls a niche's hit rate toward Steam's, as if it had this many average games more
const FEW = 12;             // "few games": at most this many judged
const QUIET = 5;            // "hardly anyone makes it": at most this many rivals out in the last year
const CROWD = 60;           // "crowded": at least this many
const HINT = 5;             // fewer judged games than this: a hint, not proof
const PREFIX = "mkv-niches-";
const ART = "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/";
const ADULT_TAGS = ["Sexual Content", "Nudity", "NSFW", "Hentai"];
const ADULT_NAME = /\b(adult|hentai|nsfw|erotic|eroge)\b/i;
const BROAD = new Set([INDIE, 4182]);   // Indie, Singleplayer: on nearly every game, so no kind of game

export const LOOKS = [["shelves", "Shelves"], ["one", "One at a time"], ["map", "Picture map"], ["tag", "Inside a tag"]];
export const GROUPS = [
  ["few", "Few games, most were hits", "Hardly explored, and it worked"],
  ["quiet", "Sold well, hardly made now", `${QUIET} or fewer came out in the last year`],
  ["alone", "One of a kind", "Hits Claude couldn't match with other games"],
  ["rising", "Growing", "More of them each year, and they still hit"],
  ["crowded", "Crowded", "Many games, few hits: hard to stand out"],
];

const num = (n) => n == null || !Number.isFinite(n) ? "–" : Math.round(n).toLocaleString("en-US");
const usd = (n) => n == null || !Number.isFinite(n) ? "–" : n >= 1e6 ? `$${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${Math.round(n)}`;
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const month = (day) => new Date(day * 86400000).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
const storeUrl = (appid) => `https://store.steampowered.com/app/${appid}/`;
const SHORT = /\b(fmv|mmo|mmorpg|rpg|jrpg|crpg|arpg|fps|rts|moba|vr|2d|3d|4x|gm|ai)\b/gi;
const cap = (s) => (s.charAt(0).toUpperCase() + s.slice(1)).replace(SHORT, (w) => w.toUpperCase());

// --- The numbers (no DOM) ------------------------------------------------------------------------

export const isSmall = (g) => (g.allTags || []).includes(INDIE) || (g.price != null && g.price <= SMALL_PRICE);
const madeFirst = (a, b) => (b.rev || 0) - (a.rev || 0) || b.reviews - a.reviews;

// Every niche with its judged games (hits first, most made first), and the five groups, best first.
// d: nicheData(); alone: games.json niches.alone; opts: { small, adult (show them), adultTags: Set, only(game) }.
export function gapData(d, today, alone = {}, rising = [], { small = true, adult = false, adultTags = new Set(), only = null } = {}) {
  const isAdult = (g) => (g.allTags || []).some((t) => adultTags.has(t));
  const ok = (g) => (!small || isSmall(g)) && (adult || !isAdult(g)) && (!only || only(g));
  const judged = (g) => g.earn != null && today - g.day >= MIN_AGE;
  const base = d.base.hit;
  const games = new Map(), made = new Map(), coming = new Map();
  const count = (m, id) => m.set(id, (m.get(id) || 0) + 1);
  for (const g of d.sorted) {
    if (only && !only(g)) continue;
    for (const id of g.niche) {
      if (g.reviews >= 1 && today - g.day <= 365) count(made, id);
      if (judged(g) && ok(g)) { if (!games.has(id)) games.set(id, []); games.get(id).push(g); }
    }
  }
  for (const g of d.soon) if (!only || only(g)) for (const id of g.niche) count(coming, id);
  const rows = [];
  for (const [id, list] of games) {
    const [name, fam, about] = d.listed[id] || [`niche ${id}`, null, ""];
    if (!adult && ADULT_NAME.test(name)) continue;
    const hits = list.filter((g) => g.earn >= HIT).sort(madeFirst), rest = list.filter((g) => g.earn < HIT).sort(madeFirst);
    rows.push({ key: `n${id}`, id, name: cap(name), about: (about || "").replace(/^general:\s*/i, ""), family: fam, games: [...hits, ...rest], n: list.length, hits: hits.length,
      rate: hits.length / list.length, score: (hits.length + PULL * base) / (list.length + PULL),
      made: made.get(id) || 0, soon: coming.get(id) || 0, typical: median(list.map((g) => g.rev).filter((x) => x != null)) });
  }
  const best = (a, b) => b.score - a.score || a.made - b.made;
  const few = rows.filter((r) => r.n <= FEW && r.hits >= 2 && r.rate >= 0.5).sort(best);
  const seen = new Set(few.map((r) => r.id));
  const quiet = rows.filter((r) => !seen.has(r.id) && r.n >= 5 && r.hits >= 2 && r.rate >= 2 * base && r.made <= QUIET).sort(best);
  const growing = new Set(rising.map((r) => r.id));
  const groups = {
    few, quiet,
    alone: d.all.filter((g) => alone[g.appid]?.[1] === 1 && g.earn >= HIT && judged(g) && ok(g) && (adult || !ADULT_NAME.test(alone[g.appid][0]))).sort(madeFirst)
      .map((g) => ({ key: `a${g.appid}`, id: null, name: cap(alone[g.appid][0]), about: "", games: [g], n: 1, hits: 1, rate: 1, score: 0, made: null, soon: null, typical: g.rev, alone: true })),
    rising: rows.filter((r) => growing.has(r.id) && r.hits >= 2 && r.rate >= 1.2 * base).sort(best),
    crowded: rows.filter((r) => r.made >= CROWD && r.rate <= 0.8 * base).sort((a, b) => a.score - b.score || b.made - a.made),
  };
  return { rows: rows.sort(best), groups, base };
}

// --- Shared pieces ---------------------------------------------------------------------------------

function cover(ctx, u, g, { link = false, mark = true } = {}) {
  const h = ctx.h, hit = g.earn >= HIT;
  const img = h("img", { src: `${ART}${g.appid}/${u.art[g.appid] || "header.jpg"}`, alt: "", loading: "lazy", decoding: "async" });
  const box = h(link ? "a.mng-cover" : "span.mng-cover", { class: hit ? "is-hit" : "is-miss", title: `${g.name}: ${usd(g.rev)}${hit ? ", a hit" : ""}`,
    ...(link ? { href: storeUrl(g.appid), target: "_blank", rel: "noopener", "aria-label": `${g.name} on Steam` } : {}) },
  h("span.mng-cover-name", g.name), img, hit && mark ? h("span.mng-hit", "Hit") : null);
  img.addEventListener("load", () => box.classList.add("has-art"));   // the name only shows when there's no art
  img.addEventListener("error", () => img.remove());
  return box;
}

// One mark per game, filled for a hit; a bar once there are too many to count at a glance.
function tally(ctx, r) {
  const h = ctx.h, label = `${r.hits} of ${r.n} games were hits`;
  if (r.n > 14) return h("span.mng-bar", { role: "img", "aria-label": label }, h("span", { style: `width:${Math.max(2, r.rate * 100)}%` }));
  return h("span.mng-dots", { role: "img", "aria-label": label }, ...Array.from({ length: r.n }, (_, i) => h("i", { class: i < r.hits ? "is-on" : null })));
}

const score = (ctx, r) => ctx.h("span.mng-score", ctx.h("b", num(r.hits)), ` of ${num(r.n)} ${r.n === 1 ? "game" : "games"} hit`);
const supply = (r) => r.alone ? "No similar game matched" : `${num(r.made)} new last year${r.soon ? ` · ${num(r.soon)} coming` : ""}`;

function detail(ctx, u, r) {
  const h = ctx.h, shown = u.all === r.key ? r.games : r.games.slice(0, 12);
  const stat = (value, label) => h("div.mng-stat", h("b", value), h("span", label));
  const el = h("section.mng-detail", { "aria-label": r.name },
    h("div.mng-detail-head", h("div", h("h3", r.name), r.about ? h("p", r.about) : null),
      h("button.mm-btn", { type: "button", onclick: () => { u.open = null; u.paint(); } }, "Close")),
    h("div.mng-stats",
      stat(`${num(r.hits)} of ${num(r.n)}`, r.n === 1 ? "game was a hit" : "games were hits"), stat(usd(r.typical), r.n === 1 ? "made" : "a typical one made"),
      r.alone ? null : stat(num(r.made), "new last year"), r.alone ? null : stat(num(r.soon), "coming soon")),
    r.n < HINT ? h("p.mng-hint", r.n === 1 ? "Only one game: a hint, not proof." : `Only ${r.n} games: a hint, not proof.`) : null,
    h("div.mng-strip", { tabindex: "0", role: "group", "aria-label": `Games in ${r.name}` }, ...shown.map((g) => h("div.mng-game", cover(ctx, u, g, { link: true }),
      h("b", g.name), h("span", `${usd(g.rev)} · ${month(g.day)}`)))),
    r.games.length > shown.length ? h("button.mm-btn", { type: "button", onclick: () => { u.all = r.key; u.paint(); } }, `Show all ${num(r.games.length)} games`) : null);
  return el;
}

const toggleOpen = (u, r) => { u.open = u.open === r.key ? null : r.key; u.paint(); };
const empty = (ctx, text = "Nothing here with these filters.") => ctx.h("p.mm-note", text);

// --- 1. Shelves ------------------------------------------------------------------------------------

function shelves(ctx, u, data) {
  const h = ctx.h;
  const card = (r) => h("button.mng-card", { type: "button", "aria-expanded": String(u.open === r.key), class: u.open === r.key ? "is-open" : null, onclick: () => toggleOpen(u, r) },
    cover(ctx, u, r.games[0]),
    r.n > 1 ? h("span.mng-minis", ...r.games.slice(1, 4).map((g) => cover(ctx, u, g, { mark: false }))) : null,
    h("span.mng-card-name", r.name),
    ...(r.alone ? [h("span.mng-score", h("b", usd(r.typical)), ` ${r.games[0].name}`)] : [score(ctx, r), tally(ctx, r)]),
    h("span.mng-supply", supply(r)));
  const out = GROUPS.map(([id, title, sub]) => {
    const list = data.groups[id];
    if (!list.length) return null;
    const open = list.slice(0, 24).find((r) => r.key === u.open);
    const rail = h("div.mng-rail", { "data-rail": id }, ...list.slice(0, 24).map(card));
    const move = (dir) => rail.scrollBy({ left: dir * rail.clientWidth * 0.85, behavior: "smooth" });
    return h("section.mng-shelf", { class: id === "crowded" ? "is-crowded" : null },
      h("div.mng-shelf-head", h("h2", title), h("span", sub), h("span.mng-arrows",
        h("button.mm-btn", { type: "button", "aria-label": `${title}: back`, onclick: () => move(-1) }, "←"), h("button.mm-btn", { type: "button", "aria-label": `${title}: more`, onclick: () => move(1) }, "→"))),
      rail, open ? detail(ctx, u, open) : null);
  }).filter(Boolean);
  return out.length ? h("div", ...out) : empty(ctx);
}

// --- 2. One at a time --------------------------------------------------------------------------------

function groupTabs(ctx, u, data) {
  const h = ctx.h;
  return h("div.mng-tabs", { role: "group", "aria-label": "Which niches" }, ...GROUPS.filter(([id]) => data.groups[id].length).map(([id, title]) =>
    h("button", { type: "button", "aria-pressed": String(u.group === id), onclick: () => { u.group = id; u.at = 0; u.paint(); } }, title, h("span", num(data.groups[id].length)))));
}

function oneAtATime(ctx, u, data) {
  const h = ctx.h;
  if (!data.groups[u.group]?.length) u.group = GROUPS.find(([id]) => data.groups[id].length)?.[0] || "few";
  const list = data.groups[u.group];
  if (!list.length) return empty(ctx);
  u.at = Math.min(Math.max(0, u.at), list.length - 1);
  const r = list[u.at], go = (to) => { u.at = (to + list.length) % list.length; u.paint(); };
  const first = Math.max(0, Math.min(u.at - 2, list.length - 6));
  const wall = r.games.slice(0, 9);
  return h("div", groupTabs(ctx, u, data),
    h("section.mng-one",
      h("div.mng-one-text", h("h2", r.name), r.about ? h("p", r.about) : null,
        h("div.mng-big", h("b", num(r.hits)), h("span", r.n === 1 ? "game, and it was a hit" : `of ${num(r.n)} games were hits`)), tally(ctx, r),
        h("div.mng-stats", h("div.mng-stat", h("b", usd(r.typical)), h("span", r.n === 1 ? "made" : "a typical one made")),
          r.alone ? null : h("div.mng-stat", h("b", num(r.made)), h("span", "new last year")), r.alone ? null : h("div.mng-stat", h("b", num(r.soon)), h("span", "coming soon"))),
        r.n < HINT && !r.alone ? h("p.mng-hint", `Only ${r.n} games: a hint, not proof.`) : null,
        h("div.mng-step", h("button.mm-btn", { type: "button", onclick: () => go(u.at - 1) }, "← Back"), h("span", `${u.at + 1} of ${num(list.length)}`),
          h("button.mm-btn", { type: "button", onclick: () => go(u.at + 1) }, "Next →"))),
      h("div.mng-wall", { class: `is-${Math.min(3, Math.ceil(Math.sqrt(wall.length)))}` }, ...wall.map((g) => h("div.mng-game", cover(ctx, u, g, { link: true }), h("b", g.name), h("span", usd(g.rev)))))),
    h("div.mng-next", ...list.slice(first, first + 6).map((x, i) => h("button", { type: "button", "aria-current": first + i === u.at ? "true" : null, onclick: () => go(first + i) },
      cover(ctx, u, x.games[0], { mark: false }), h("span", x.name)))));
}

// --- 3. Picture map ----------------------------------------------------------------------------------

const MAP_W = 1000, MAP_H = 700, PIC_W = 112, PIC_H = 94, NUDGE = 75;

// Places the best niches as pictures where they fit without covering each other, nudged sideways a little if
// that makes room (many share "1 new last year"); the others become dots.
export function placeOnMap(rows, base) {
  const list = rows.filter((r) => r.n >= 4);
  if (!list.length) return { pics: [], dots: [], x: () => 0, y: () => 0 };
  const most = Math.max(20, ...list.map((r) => r.made)), top = Math.max(base * 2, ...list.map((r) => r.score)), low = Math.min(base * 0.8, ...list.map((r) => r.score));
  const x = (made) => PIC_W / 2 + 6 + (Math.log10(made + 1) / Math.log10(most + 1)) * (MAP_W - PIC_W - 12);
  const y = (s) => MAP_H - PIC_H / 2 - 6 - ((s - low) / (top - low)) * (MAP_H - PIC_H - 40);
  const pics = [], dots = [];
  const lift = [...list].sort((a, b) => b.score - a.score);
  // The best everywhere on the map, then a few of the most crowded, so the bad corner has faces too.
  const order = [...new Set([...lift.slice(0, 160), ...[...list].sort((a, b) => b.made - a.made).slice(0, 40)])];
  const chosen = new Set();
  const free = (px, py) => px >= PIC_W / 2 && px <= MAP_W - PIC_W / 2 && !pics.some((p) => Math.abs(p.x - px) < PIC_W + 6 && Math.abs(p.y - py) < PIC_H + 4);
  for (const r of order) {
    if (pics.length >= 40) break;
    const py = y(r.score), px = [0, 0.5, -0.5, 1, -1].map((k) => x(r.made) + k * NUDGE).find((v) => free(v, py));
    if (px != null) { pics.push({ r, x: px, y: py }); chosen.add(r); }
  }
  for (const r of list) if (!chosen.has(r)) dots.push({ r, x: x(r.made), y: y(r.score) });
  return { pics, dots, x, y };
}

function pictureMap(ctx, u, data) {
  const h = ctx.h, { pics, dots, x, y } = placeOnMap(data.rows, data.base);
  if (!pics.length) return empty(ctx);
  const at = (p) => `left:${(p.x / MAP_W) * 100}%;top:${(p.y / MAP_H) * 100}%`;
  const open = data.rows.find((r) => r.key === u.open);
  const name = (r) => `${r.name}: ${r.hits} of ${r.n} hit, ${r.made} new last year`;
  return h("div",
    h("div.mng-mapwrap", h("div.mng-map", { role: "group", "aria-label": "Niches by how many are made and how often they hit" },
      h("div.mng-zone", { style: `width:${(x(QUIET + 3) / MAP_W) * 100}%;height:${(y(data.base * 1.5) / MAP_H) * 100}%` }, h("b", "Few made, hits often: look here")),
      h("div.mng-steam", { style: `top:${(y(data.base) / MAP_H) * 100}%` }, h("span", "Steam's average")),
      ...dots.map((p) => h("button.mng-dot", { type: "button", style: at(p), title: name(p.r), "aria-label": name(p.r), tabindex: "-1", onclick: () => toggleOpen(u, p.r) })),
      ...pics.map((p) => h("button.mng-pic", { type: "button", style: at(p), title: name(p.r), "aria-expanded": String(p.r.key === u.open), onclick: () => toggleOpen(u, p.r) },
        cover(ctx, u, p.r.games[0], { mark: false }), h("span", p.r.name))),
      h("span.mng-axis.is-left", "← Few made last year"), h("span.mng-axis.is-right", "Many made last year →"))),
    open ? detail(ctx, u, open) : h("p.mng-tip", "Click a picture to see its games. Dots are more niches."));
}

// --- 4. Inside a tag -----------------------------------------------------------------------------------

function insideTag(ctx, u, d, today, make) {
  const h = ctx.h;
  if (!u.tagList) {
    const per = new Map();
    for (const g of d.sorted) if (g.reviews >= 1 && today - g.day <= 365) for (const t of g.tags) if (!BROAD.has(t) && !u.adultTags.has(t)) per.set(t, (per.get(t) || 0) + 1);
    u.tagList = [...per].sort((a, b) => b[1] - a[1]).slice(0, 80);
  }
  if (!u.tagList.length) return empty(ctx);
  if (u.tag == null || !u.tagList.some(([t]) => t === u.tag)) u.tag = u.tagList[0][0];
  const id = u.tag, total = u.tagList.find(([t]) => t === id)[1];
  const pick = (t) => { u.tag = t; u.open = null; try { ctx.store.set(`${PREFIX}tag`, String(t)); } catch {} u.paint(); };
  const rows = make((g) => g.tags.includes(id)).rows.filter((r) => r.n >= 4 && r.hits >= 2).slice(0, 14);
  const most = Math.max(10, ...rows.map((r) => r.made));
  const open = rows.find((r) => r.key === u.open);
  const chips = u.tagList.slice(0, 16);
  if (!chips.some(([t]) => t === id)) chips.unshift([id, total]);
  return h("div",
    h("div.mng-tabs", { role: "group", "aria-label": "Steam tag" }, ...chips.map(([t]) => h("button", { type: "button", "aria-pressed": String(t === id), onclick: () => pick(t) }, u.tagName(t))),
      h("select.mm-select", { "aria-label": "More tags", onchange: (e) => { if (e.target.value) pick(Number(e.target.value)); } }, h("option", { value: "" }, "More tags…"),
        ...u.tagList.slice(16).map(([t]) => h("option", { value: String(t) }, u.tagName(t))))),
    h("p.mng-tagline", h("b", `${u.tagName(id)}: ${num(total)} new games last year.`), " What's inside it, best first:"),
    rows.length ? h("div.mng-fly", h("div.mng-fly-row.is-head", h("span"), h("span", "New last year"), h("span", "Were hits")),
      ...rows.flatMap((r) => [h("button.mng-fly-row", { type: "button", "aria-expanded": String(r === open), onclick: () => toggleOpen(u, r) },
        h("span.mng-fly-name", h("span.mng-stack", ...r.games.slice(0, 3).map((g) => cover(ctx, u, g, { mark: false }))), h("b", r.name)),
        h("span.mng-fly-made", h("span", num(r.made)), h("i", { style: `width:${Math.max(1, (r.made / most) * 100)}%` })),
        h("span.mng-fly-hit", h("i", { style: `width:${Math.max(1, r.rate * 100)}%` }), h("span", `${num(r.hits)} of ${num(r.n)}`))),
      r === open ? detail(ctx, u, r) : null])) : empty(ctx, "Too few sorted games with this tag."));
}

// --- The view -------------------------------------------------------------------------------------------

// v: market-niches.js's kept state; pickFamily: the family filter ({ label, clear }) from a Discord link, or null.
export function gapsView(ctx, v, d, files, today, rising, family, paint) {
  const h = ctx.h, get = (k) => { try { return ctx.store.get(PREFIX + k); } catch { return null; } };
  const set = (k, val) => { try { ctx.store.set(PREFIX + k, val); } catch {} };
  const tags = files.overview?.tags || {};
  const u = v.gaps ||= { look: LOOKS.some(([k]) => k === get("look")) ? get("look") : "shelves", small: get("small") !== "0", adult: get("adult") === "1",
    tag: Number(get("tag")) || null, group: "few", at: 0, open: null, all: null, cache: new Map(), art: files.games?.art || {},
    tagName: (t) => (tags[t] || `tag ${t}`).trim(), adultTags: new Set(Object.entries(tags).filter(([, n]) => ADULT_TAGS.includes(n.trim())).map(([t]) => Number(t))) };
  // A repaint rebuilds the page: keep each shelf where it was scrolled to.
  u.paint = () => {
    const at = new Map([...document.querySelectorAll(".mng-rail")].map((el) => [el.dataset.rail, el.scrollLeft]));
    paint();
    for (const el of document.querySelectorAll(".mng-rail")) el.scrollLeft = at.get(el.dataset.rail) || 0;
  };
  const make = (key, only) => {
    const k = `${u.small}:${u.adult}:${key}`;
    if (!u.cache.has(k)) u.cache.set(k, gapData(d, today, files.games?.niches?.alone || {}, rising, { small: u.small, adult: u.adult, adultTags: u.adultTags, only }));
    return u.cache.get(k);
  };
  const data = () => make(family ? `f${family.id}` : "all", family ? (g) => (g.niche || []).some((n) => String(d.listed[n]?.[1]) === String(family.id)) : null);
  const check = (key, label) => h("label.mng-check", h("input", { type: "checkbox", checked: u[key] || null, onchange: (e) => { u[key] = e.target.checked; set(key, u[key] ? "1" : "0"); u.open = null; u.at = 0; u.paint(); } }), label);
  const body = u.look === "one" ? oneAtATime(ctx, u, data()) : u.look === "map" ? pictureMap(ctx, u, data())
    : u.look === "tag" ? insideTag(ctx, u, d, today, (only) => make(`t${u.tag}`, only)) : shelves(ctx, u, data());
  return h("div.mng",
    h("div.mng-top", h("div.mng-looks", { role: "group", "aria-label": "Look" }, h("span", "Look"), ...LOOKS.map(([k, label], i) =>
      h("button", { type: "button", "aria-pressed": String(u.look === k), onclick: () => { u.look = k; set("look", k); u.open = null; u.paint(); } }, `${i + 1}. ${label}`))),
    h("div.mng-checks", check("small", "Small games only"), check("adult", "Show adult games"))),
    family && u.look !== "tag" ? h("p.mng-tagline", "Only ", h("b", family.name), " ", h("button.mm-btn", { type: "button", onclick: family.clear }, "Show every niche")) : null,
    h("p.mng-legend", h("span.mng-hit", "Hit"), " earned more than 90% of paid games released around the same time"),
    body);
}

export const GAPS_CSS = `
.mng { --mng-hit: var(--fb-good-text); }
.mng h2, .mng h3, .mng p { margin: 0; }
.mng button { cursor: pointer; }
.mng button:focus-visible, .mng a:focus-visible, .mng-strip:focus-visible { outline: 2px solid var(--fb-accent); outline-offset: 2px; }
.mng-top { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px 20px; margin: 4px 0 8px; }
.mng-looks { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; }
.mng-looks > span { color: var(--fb-muted); margin-right: 6px; }
.mng-looks button, .mng-tabs button { appearance: none; border: 1px solid var(--fb-line); background: var(--fb-card); color: var(--fb-ink); border-radius: 9px; padding: 6px 12px; font: inherit; }
.mng-looks button:hover, .mng-tabs button:hover { background: var(--fb-hover); }
.mng-looks button[aria-pressed="true"], .mng-tabs button[aria-pressed="true"] { border-color: var(--fb-accent); box-shadow: inset 0 0 0 1px var(--fb-accent); color: var(--fb-title); font-weight: 600; }
.mng-checks { display: flex; flex-wrap: wrap; gap: 6px 16px; }
.mng-check { display: inline-flex; align-items: center; gap: 6px; color: var(--fb-ink-2); cursor: pointer; }
.mng .mng-legend { color: var(--fb-ink-2); font-size: 0.82rem; margin: 0 0 16px; }
.mng-hit { display: inline-block; background: var(--mng-hit); color: #fff; font-size: 0.72rem; font-weight: 700; line-height: 1; padding: 4px 7px; border-radius: 5px; }
@media (prefers-color-scheme: dark) { .mng-hit { color: #06281a; } }
.mng-cover { position: relative; display: block; width: 100%; aspect-ratio: 460 / 215; overflow: hidden; border-radius: 7px; background: var(--fb-hover); }
.mng-cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
.mng-cover.is-miss img { filter: grayscale(1); opacity: 0.45; }
.mng-cover-name { position: absolute; inset: 0; display: grid; place-items: center; text-align: center; padding: 6px; font-size: 0.78rem; line-height: 1.2; color: var(--fb-ink-2); overflow: hidden; }
.mng-cover.has-art .mng-cover-name { visibility: hidden; }
.mng-cover .mng-hit { position: absolute; left: 7px; top: 7px; }
.mng-dots { display: inline-flex; flex-wrap: wrap; gap: 4px; }
.mng-dots i { width: 10px; height: 10px; border-radius: 3px; border: 1.5px solid var(--fb-muted); box-sizing: border-box; }
.mng-dots i.is-on { background: var(--mng-hit); border-color: var(--mng-hit); }
.mng-bar { display: inline-block; width: 90px; height: 9px; border-radius: 5px; background: var(--fb-line); overflow: hidden; }
.mng-bar span { display: block; height: 100%; background: var(--mng-hit); }
.mng-score b { color: var(--fb-title); font-size: 1.25em; }
.mng-shelf { margin: 0 0 30px; }
.mng-shelf-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 2px 12px; margin: 0 0 10px; }
.mng-shelf-head h2 { font-size: 1.2rem; color: var(--fb-title); }
.mng-shelf-head > span { color: var(--fb-ink-2); }
.mng-arrows { margin-left: auto; display: inline-flex; gap: 4px; }
.mng-rail { display: flex; gap: 14px; overflow-x: auto; scroll-snap-type: x proximity; padding: 3px 3px 12px; scrollbar-width: thin; }
.mng button.mng-card { flex: 0 0 272px; scroll-snap-align: start; display: flex; flex-direction: column; gap: 6px; text-align: left; font: inherit; color: var(--fb-ink); background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 12px; padding: 9px 9px 12px; }
.mng button.mng-card:hover { background: var(--fb-hover); }
.mng button.mng-card.is-open { border-color: var(--fb-accent); box-shadow: 0 0 0 1px var(--fb-accent); }
.mng-minis { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; }
.mng-minis .mng-cover { border-radius: 5px; }
.mng-minis .mng-cover-name { font-size: 0.6rem; }
.mng-card-name { font-size: 1.05rem; font-weight: 700; line-height: 1.25; color: var(--fb-title); margin-top: 3px; }
.mng-supply { color: var(--fb-ink-2); font-size: 0.85rem; margin-top: auto; }
.mng-detail { background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 12px; padding: 16px; margin: 6px 0 12px; }
.mng-detail-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; }
.mng-detail h3 { font-size: 1.3rem; color: var(--fb-title); }
.mng-detail-head p { color: var(--fb-ink-2); max-width: 65ch; }
.mng-stats { display: flex; flex-wrap: wrap; gap: 10px 30px; margin: 12px 0; }
.mng-stat { display: flex; flex-direction: column; }
.mng-stat b { font-size: 1.4rem; line-height: 1.2; color: var(--fb-title); }
.mng-stat span { color: var(--fb-ink-2); font-size: 0.85rem; }
.mng .mng-hint { color: var(--fb-ink-2); font-size: 0.85rem; margin: 0 0 10px; }
.mng-strip { display: flex; gap: 12px; overflow-x: auto; padding: 2px 2px 10px; scrollbar-width: thin; }
.mng-strip .mng-game { flex: 0 0 210px; }
.mng-game { display: flex; flex-direction: column; min-width: 0; }
.mng-game b { font-size: 0.88rem; margin-top: 5px; color: var(--fb-title); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mng-game > span:last-child { color: var(--fb-ink-2); font-size: 0.84rem; }
.mng-tabs { display: flex; flex-wrap: wrap; gap: 6px; margin: 0 0 16px; }
.mng-tabs button span { color: var(--fb-muted); margin-left: 7px; font-weight: 400; }
.mng-one { display: grid; grid-template-columns: minmax(250px, 1fr) minmax(0, 1.9fr); gap: 28px; align-items: start; background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 14px; padding: 22px; min-height: 380px; }
.mng-one h2 { font-size: 1.8rem; line-height: 1.15; color: var(--fb-title); text-wrap: balance; }
.mng-one-text > p { color: var(--fb-ink-2); margin-top: 6px; }
.mng-big { display: flex; align-items: baseline; gap: 10px; margin: 18px 0 6px; font-size: 1.05rem; }
.mng-big b { font-size: 3.6rem; line-height: 1; color: var(--mng-hit); }
.mng-one .mng-dots i { width: 16px; height: 16px; border-radius: 4px; }
.mng-step { display: flex; align-items: center; gap: 12px; margin-top: 18px; }
.mng-wall { display: grid; gap: 14px; }
.mng-wall.is-1 { grid-template-columns: 1fr; }
.mng-wall.is-2 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
.mng-wall.is-3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.mng-one .mng-stats { gap: 10px 20px; }
.mng-next { display: grid; align-items: start; grid-template-columns: repeat(6, minmax(0, 1fr)); gap: 10px; margin-top: 12px; }
.mng-next button { appearance: none; border: 1px solid transparent; background: none; color: var(--fb-ink-2); padding: 5px; border-radius: 9px; text-align: left; font: inherit; font-size: 0.8rem; line-height: 1.25; }
.mng-next button > span:last-child { display: block; margin-top: 5px; }
.mng-next button[aria-current] { border-color: var(--fb-accent); color: var(--fb-title); }
.mng-mapwrap { overflow-x: auto; }
.mng-map { position: relative; min-width: 900px; aspect-ratio: ${MAP_W} / ${MAP_H}; background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 14px; margin-bottom: 34px; }
.mng-zone { position: absolute; left: 0; top: 0; background: color-mix(in srgb, var(--mng-hit) 13%, transparent); border-radius: 14px 0 14px 0; }
.mng-zone b { position: absolute; left: 12px; top: 6px; color: var(--mng-hit); font-size: 0.85rem; }
.mng-steam { position: absolute; left: 0; right: 0; border-top: 1px dashed var(--fb-muted); }
.mng-steam span { position: absolute; left: 10px; top: 3px; z-index: 2; color: var(--fb-ink-2); font-size: 0.78rem; }
.mng button.mng-pic { position: absolute; transform: translate(-50%, -50%); width: ${(PIC_W / MAP_W) * 100}%; appearance: none; border: 0; background: none; padding: 0; color: var(--fb-title); font: inherit; font-size: 0.72rem; line-height: 1.15; z-index: 1; }
.mng-pic .mng-cover { border-radius: 5px; box-shadow: 0 1px 5px rgb(0 0 0 / 0.35); }
.mng-pic > span:last-child { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; margin-top: 3px; font-weight: 600; }
.mng button.mng-pic:hover, .mng button.mng-pic:focus-visible, .mng button.mng-pic[aria-expanded="true"] { z-index: 2; }
.mng-pic:hover .mng-cover, .mng-pic[aria-expanded="true"] .mng-cover { box-shadow: 0 0 0 2px var(--fb-accent); }
.mng button.mng-dot { position: absolute; transform: translate(-50%, -50%); width: 8px; height: 8px; border-radius: 50%; border: 0; padding: 0; background: var(--fb-muted); opacity: 0.22; }
.mng button.mng-dot:hover { opacity: 1; background: var(--fb-accent); }
.mng-axis { position: absolute; font-size: 0.85rem; color: var(--fb-ink-2); }
.mng-axis.is-left { left: 0; bottom: -28px; }
.mng-axis.is-right { right: 0; bottom: -28px; }
.mng .mng-tip, .mng .mng-tagline { color: var(--fb-ink-2); margin: 0 0 12px; }
.mng-tagline b { color: var(--fb-title); font-size: 1.1rem; }
.mng-fly { display: grid; gap: 4px; }
.mng .mng-fly-row { display: grid; grid-template-columns: minmax(240px, 2.1fr) 1fr 1fr; gap: 12px; align-items: center; appearance: none; border: 0; background: none; color: var(--fb-ink); font: inherit; text-align: left; padding: 6px 8px; border-radius: 9px; }
.mng button.mng-fly-row:hover, .mng button.mng-fly-row[aria-expanded="true"] { background: var(--fb-hover); }
.mng .mng-fly-row.is-head { color: var(--fb-ink-2); font-size: 0.85rem; padding-bottom: 0; }
.mng-fly-row.is-head > :nth-child(2) { text-align: right; }
.mng-fly-name { display: flex; align-items: center; gap: 12px; min-width: 0; }
.mng-fly-name b { color: var(--fb-title); line-height: 1.25; }
.mng-stack { flex: 0 0 auto; display: grid; grid-template-columns: repeat(3, 76px); gap: 4px; }
.mng-stack .mng-cover { border-radius: 4px; }
.mng-stack .mng-cover-name { font-size: 0.55rem; padding: 2px; }
.mng-fly-made, .mng-fly-hit { display: flex; align-items: center; gap: 8px; font-variant-numeric: tabular-nums; }
.mng-fly-made { justify-content: flex-end; }
.mng-fly-made i, .mng-fly-hit i { display: block; height: 18px; flex: 0 1 auto; }
.mng-fly-made i { background: var(--fb-muted); border-radius: 4px 0 0 4px; }
.mng-fly-hit i { background: var(--mng-hit); border-radius: 0 4px 4px 0; }
.mng-fly-made > span, .mng-fly-hit > span { flex: 0 0 auto; }
@media (max-width: 760px) {
  .mng-one { grid-template-columns: 1fr; padding: 14px; }
  .mng-wall.is-3 { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .mng-next { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .mng .mng-fly-row { grid-template-columns: 1fr 1fr; }
  .mng-fly-name { grid-column: 1 / -1; }
  .mng .mng-fly-row.is-head > :first-child { display: none; }
}
`;
