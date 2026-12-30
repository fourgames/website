// Market section 7's gap finder: where few games of a kind come out and the ones that did sold. Pictures
// first: every niche is a fixed card with its games' store art, hits in colour with a "Hit" mark and the rest
// greyed. Five lists, picked with the buttons on top; the cards stand below each other. A niche's
// numbers never change: a Steam tag or family only picks which niches are listed. Under its games stand similar
// ones Claude filed elsewhere (games.json niches.near, server/steamdata/similar.py); they aren't in the numbers.
//
// gapData() is the pure part (tested in market-niches.test.mjs). A hit is earn index 90+, as in the rest of
// Market. Only small games are judged (Indie in the tags, or $24.99 or less), so a big publisher's sequel
// doesn't make a niche look good, and adult games are left out. New games a year count every rival with a review.

const HIT = 90, INDIE = 492, SMALL_PRICE = 2499, MIN_AGE = 14;
const PULL = 10;            // the ranking pulls a niche's hit rate toward Steam's, as if it had this many average games more
const FEW = 12;             // "few games": at most this many judged
const QUIET = 5;            // "hardly anyone makes it": at most this many rivals out in the last year
const CROWD = 60;           // "crowded": at least this many
const CARDS = 5, MORE = 10;  // niches in a section at first, and per "Show more"
const TILES = 12;           // one-of-a-kind games at first, and per "Show more"
const GAMES = 6;            // games on a card before "Show all"
const NEAR = 8;             // similar games on a card
const NEW = 365;            // days a game counts as new
const NEW_HITS = 4;         // of them, at most this many new hits, which come first
const POINTS = 3;           // things players say, per list
const TUBERS = 5;           // YouTubers on a card
const TAG_SHARE = 0.4;      // a niche belongs under a tag when this share of its games carry it
const HINT = 5;             // fewer judged games than this: a hint, not proof
const ART = "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/";
const ADULT_TAGS = ["Sexual Content", "Nudity", "NSFW", "Hentai"];
const ADULT_NAME = /\b(adult|hentai|nsfw|erotic|eroge)\b/i;
const BROAD = new Set([INDIE, 4182]);   // Indie, Singleplayer: on nearly every game, so no kind of game

// The lists, one at a time: [id, name, what it is]. Growing leads: of the games that came out the year after, 14% were
// hits (573 of 4,217, looking back 1 and 2 years on 2026-12-30), against 9% in all niches and 6% in crowded ones; "few
// games" had 17%, but of 66 games only, and 25% one year against 9% the other.
export const GROUPS = [
  ["rising", "Growing", "More of them each year, and they still hit. New games here became hits about 1.5 times as often as average."],
  ["few", "Few games, most were hits", "Hardly explored, and it worked. Good for ideas, but few games to go by."],
  ["quiet", "Sold well, hardly made now", `${QUIET} or fewer came out in the last year.`],
  ["alone", "One of a kind", "Hits Claude couldn't match with other games."],
  ["crowded", "Crowded", "Many games, few hits: hard to stand out."],
  ["all", "No filter", "Every niche with a judged game, best hit rate first."],
];
const BEST = "rising";
// The filters on top of a list: [key, label, [[least or most, text], ...], test(row, value)]. A one-of-a-kind game has no
// "new last year" (null), so that filter leaves it in.
export const FILTERS = [
  ["rate", "Hit rate", [[0.2, "20% or more"], [0.33, "33% or more"], [0.5, "50% or more"]], (r, x) => r.rate >= x],
  ["typical", "A typical one made", [[10000, "$10k or more"], [50000, "$50k or more"], [100000, "$100k or more"]], (r, x) => (r.typical || 0) >= x],
  ["made", "New last year", [[5, "5 or fewer"], [20, "20 or fewer"], [60, "60 or fewer"]], (r, x) => r.made == null || r.made <= x],
];
export const SORTS = [
  ["", "Best first"], ["typical", "Most money", (a, b) => (b.typical || 0) - (a.typical || 0)], ["rate", "Highest hit rate", (a, b) => b.rate - a.rate || b.n - a.n],
  ["made", "Fewest new games", (a, b) => (a.made ?? 0) - (b.made ?? 0)], ["n", "Most games", (a, b) => b.n - a.n],
];
export function filterRows(rows, picked = {}, sort = "") {
  const out = rows.filter((r) => FILTERS.every(([key, , , test]) => !picked[key] || test(r, picked[key])));
  const by = SORTS.find(([key]) => key === sort)?.[2];
  return by ? out.sort(by) : out;
}

const num = (n) => n == null || !Number.isFinite(n) ? "–" : Math.round(n).toLocaleString("en-US");
const usd = (n) => n == null || !Number.isFinite(n) ? "–" : n >= 1e6 ? `$${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${Math.round(n)}`;
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const month = (day) => new Date(day * 86400000).toLocaleDateString("en-GB", { month: "short", year: "numeric", timeZone: "UTC" });
const dayName = (day) => new Date(day * 86400000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const storeUrl = (appid) => `https://store.steampowered.com/app/${appid}/`;
const SHORT = /\b(fmv|mmo|mmorpg|rpg|jrpg|crpg|arpg|fps|rts|moba|vr|2d|3d|4x|gm|ai)\b/gi;
const cap = (s) => (s.charAt(0).toUpperCase() + s.slice(1)).replace(SHORT, (w) => w.toUpperCase());

// --- The numbers (no DOM) ------------------------------------------------------------------------

export const isSmall = (g) => (g.allTags || []).includes(INDIE) || (g.price != null && g.price <= SMALL_PRICE);
// How many hits the money really came from: 5 that made the same count as 5, one breakout and four small ones as about 1.
export const spread = (hits) => { const m = hits.map((g) => g.rev || 0), all = m.reduce((a, b) => a + b, 0); return all ? all * all / m.reduce((a, b) => a + b * b, 0) : 0; };
const madeFirst = (a, b) => (b.rev || 0) - (a.rev || 0) || b.reviews - a.reviews;

// Every niche with its judged games (hits first, most made first), and the five groups, best first.
// d: nicheData(); alone, near: games.json niches.alone and .near; adultTags: Set of tag ids.
// later: looking back, the games as known now, for how many came out the year after (r.next: [games, hits]).
export function gapData(d, today, alone = {}, rising = [], adultTags = new Set(), near = {}, later = null) {
  const ok = (g) => isSmall(g) && !(g.allTags || []).some((t) => adultTags.has(t));
  const judged = (g) => g.earn != null && today - g.day >= MIN_AGE;
  const base = d.base.hit;
  const games = new Map(), made = new Map(), coming = new Map();
  const count = (m, id) => m.set(id, (m.get(id) || 0) + 1);
  for (const g of d.sorted) {
    for (const id of g.niche) {
      if (g.reviews >= 1 && today - g.day <= 365) count(made, id);
      if (judged(g) && ok(g)) { if (!games.has(id)) games.set(id, []); games.get(id).push(g); }
    }
  }
  const next = new Map();
  for (const g of later || []) {
    if (g.day <= today || g.day > today + 365 || g.reviews < 1) continue;
    for (const id of g.niche) { const n = next.get(id) || [0, 0]; n[0]++; if (g.earn >= HIT) n[1]++; next.set(id, n); }
  }
  for (const g of d.soon) for (const id of g.niche) count(coming, id);
  const byId = new Map(d.all.map((g) => [g.appid, g]));
  const similar = (id) => (near[id] || []).map((a) => byId.get(a)).filter((g) => g && judged(g) && ok(g) && !ADULT_NAME.test(alone[g.appid]?.[0] || ""));
  // A new hit next to a niche can be the next kind of it (ForgeTax by the blacksmiths): out in the last year, and made as
  // much as the niche's middle hit. Biggest first, with Claude's words for what it is; the others follow, closest first.
  const beside = (id, hits) => {
    const list = similar(id), bar = median(hits.map((g) => g.rev).filter((x) => x != null));
    const fresh = bar == null ? [] : list.filter((g) => g.earn >= HIT && today - g.day <= NEW && g.rev >= bar).sort(madeFirst).slice(0, NEW_HITS);
    const kind = (g) => cap(alone[g.appid]?.[0] || d.listed[g.niche?.[0]]?.[0] || "");
    return { near: [...fresh, ...list.filter((g) => !fresh.includes(g))].slice(0, NEAR), fresh: Object.fromEntries(fresh.map((g) => [g.appid, kind(g)])) };
  };
  const rows = [];
  for (const [id, list] of games) {
    const [name, fam, about] = d.listed[id] || [`niche ${id}`, null, ""];
    if (ADULT_NAME.test(name)) continue;
    const hits = list.filter((g) => g.earn >= HIT).sort(madeFirst), rest = list.filter((g) => g.earn < HIT).sort(madeFirst);
    rows.push({ key: `n${id}`, id, name: cap(name), about: (about || "").replace(/^general:\s*/i, ""), family: fam, games: [...hits, ...rest], n: list.length, hits: hits.length,
      rate: hits.length / list.length, score: (hits.length + PULL * base) / (list.length + PULL), spread: spread(hits),
      ...beside(id, hits), made: made.get(id) || 0, soon: coming.get(id) || 0, next: later ? next.get(id) || [0, 0] : null, typical: median(list.map((g) => g.rev).filter((x) => x != null)) });
  }
  const best = (a, b) => b.score - a.score || a.made - b.made;
  const few = rows.filter((r) => r.n <= FEW && r.hits >= 2 && r.rate >= 0.5).sort((a, b) => b.spread - a.spread || best(a, b));   // so one breakout doesn't lead
  const seen = new Set(few.map((r) => r.id));
  const quiet = rows.filter((r) => !seen.has(r.id) && r.n >= 5 && r.hits >= 2 && r.rate >= 2 * base && r.made <= QUIET).sort(best);
  const growing = new Set(rising.map((r) => r.id));
  const groups = {
    few, quiet,
    alone: d.all.filter((g) => alone[g.appid]?.[1] === 1 && g.earn >= HIT && judged(g) && ok(g) && !ADULT_NAME.test(alone[g.appid][0])).sort(madeFirst)
      .map((g) => ({ key: `a${g.appid}`, id: null, name: cap(alone[g.appid][0]), about: "", games: [g], n: 1, hits: 1, rate: 1, score: 0, made: null, soon: null, typical: g.rev, alone: true })),
    rising: rows.filter((r) => growing.has(r.id) && r.hits >= 2 && r.rate >= 1.2 * base).sort(best),
    crowded: rows.filter((r) => r.made >= CROWD && r.rate <= 0.8 * base).sort((a, b) => a.score - b.score || b.made - a.made),
  };
  for (const [id, list] of Object.entries(groups)) for (const r of list) r.lists = [...(r.lists || []), id];
  groups.all = rows.sort(best);
  return { rows, groups, base };
}

// The niches of one tag (or family): which ones, never other numbers.
export function pickGroups(groups, { tag = null, family = null } = {}) {
  if (!tag && family == null) return groups;
  const fits = (r) => family != null ? String(r.family) === String(family) : r.games.filter((g) => g.tags.includes(tag)).length >= TAG_SHARE * r.n;
  return Object.fromEntries(Object.entries(groups).map(([id, list]) => [id, list.filter(fits)]));
}

// --- The cards -------------------------------------------------------------------------------------

// fresh: a new hit next to the niche (r.fresh), which gets a frame.
function cover(ctx, u, g, fresh = false) {
  const h = ctx.h, hit = g.earn >= HIT, isNew = u.today - g.day <= NEW;
  const img = h("img", { src: `${ART}${g.appid}/${u.art[g.appid] || "header.jpg"}`, alt: "", loading: "lazy", decoding: "async" });
  const box = h("a.mng-cover", { class: fresh ? "is-hit is-new" : hit ? "is-hit" : "is-miss", title: `${g.name}: ${usd(g.rev)}${hit ? ", a hit" : ""}`,
    href: storeUrl(g.appid), target: "_blank", rel: "noopener", "aria-label": `${g.name} on Steam` },
  h("span.mng-cover-name", g.name), img, hit ? h("span.mng-hit", isNew ? "New hit" : "Hit") : isNew ? h("span.mng-hit.is-plain", "New") : null);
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

const stat = (h, value, label) => h("div.mng-stat", h("b", value), h("span", label));

// A niche in two lists says so, and the tag goes to it in the other one.
const also = (ctx, u, r, list) => (r.lists || []).filter((id) => id !== list).map((id) => ctx.h("button.mng-also", { type: "button", onclick: () => u.go(id, r) }, `${list === "all" ? "In" : "Also in"}: ${GROUPS.find(([g]) => g === id)[1]}`));

function card(ctx, u, r, place, list) {
  const h = ctx.h, all = u.all.has(r.key), shown = all ? r.games : r.games.slice(0, GAMES);
  return h("article.mng-card", { id: `mng-${r.key}` },
    h("div.mng-text", h("h3", h("span", `${place}.`), " ", r.name), ...also(ctx, u, r, list), r.about ? h("p", r.about) : null,
      h("div.mng-big", h("b", num(r.hits)), h("span", `of ${num(r.n)} games were hits`)), tally(ctx, r),
      h("div.mng-stats", stat(h, usd(r.typical), "a typical one made"), stat(h, num(r.made), r.next ? "new that year" : "new last year"), r.next ? stat(h, num(r.next[0]), `the year after, ${num(r.next[1])} ${r.next[1] === 1 ? "hit" : "hits"}`) : stat(h, num(r.soon), "coming soon")),
      r.n < HINT ? h("p.mng-hint", `Only ${r.n} games: a hint, not proof.`) : null),
    h("div", h("div.mng-wall", ...shown.map((g) => h("div.mng-game", cover(ctx, u, g), h("b", { title: g.name }, g.name), h("span", `${usd(g.rev)} · ${month(g.day)}`)))),
      r.games.length > shown.length ? h("button.mm-btn.mng-more", { type: "button", onclick: () => { u.all.add(r.key); u.paint(); } }, `Show all ${num(r.games.length)} games`) : null),
    r.near.length ? similarGames(ctx, u, r) : null, ...more(ctx, u, r));
}

// Everything that takes reading stays closed until asked for: a card is its hits and the games like them.
function more(ctx, u, r) {
  const rows = u.ago ? [] : EXTRAS.map((draw) => draw(ctx, u, r)).filter(Boolean), open = u.open.has(r.key);
  if (!rows.length) return [];
  return [ctx.h("button.mm-btn.mng-about", { type: "button", "aria-expanded": String(open), onclick: () => { if (open) u.open.delete(r.key); else u.open.add(r.key); u.paint(); } },
    open ? "Show less" : "More about this niche"), ...(open ? rows : [])];
}

function similarGames(ctx, u, r) {
  const h = ctx.h;
  return h("div.mng-near", h("h4", { title: "Close to this, but not counted in the numbers above" }, "Similar games"),
    h("div.mng-near-row", ...r.near.map((g) => { const kind = r.fresh[g.appid]; return h("div.mng-game", cover(ctx, u, g, kind != null), h("b", { title: g.name }, g.name),
      h("span", `${usd(g.rev)} · ${month(g.day)}`), kind ? h("span.mng-kind", kind) : null); })));
}

// What players say in at least two of its games (server/steamdata/voices.py): [games read, reviews, loves, complaints, wishes],
// each point [text, games it came up in, a player's words].
const SAYS = [["Players love", "is-love"], ["They complain about", "is-bad"], ["They ask for", "is-wish"]];
function says(ctx, v) {
  const h = ctx.h, [games, reviews, ...lists] = v;
  return h("div.mng-near", h("h4", "What players often say"), h("p", `From ${num(reviews)} reviews of its ${num(games)} best-known games`),
    h("div.mng-says", ...SAYS.map(([title, cls], i) => lists[i]?.length ? h("div", { class: cls }, h("h5", title),
      h("ul", ...lists[i].slice(0, POINTS).map(([text, n, quote]) => h("li", { title: quote ? `“${quote}”` : null }, h("span", text.charAt(0).toUpperCase() + text.slice(1)), h("small", `${num(n)} of ${num(games)} games`))))) : null)));
}

// Experiments (server/steamdata/experiments.py): the niche's hits against its other games. look and pitch:
// [hits, others, [[what, hits with it, others with it], ...]]; updates: [hits, others, typical updates: hits, others].
function versus(ctx, title, sub, [hits, others, rows]) {
  const h = ctx.h, bar = (n, of, cls) => h("span.mng-vs", { class: cls }, h("span.mng-vs-bar", h("span", { style: `width:${n / of * 100}%` })), h("small", `${num(n)} of ${num(of)}`));
  return h("div.mng-near", h("h4", title), h("p", sub),
    h("table.mng-vs-table", h("thead", h("tr", h("th", ""), h("th", "Hits"), h("th", "Other games"))),
      h("tbody", ...rows.map(([what, a, b]) => h("tr", h("th", { scope: "row" }, what.charAt(0).toUpperCase() + what.slice(1)), h("td", bar(a, hits, "is-hit")), h("td", bar(b, others)))))));
}
const updates = (ctx, [hits, others, a, b]) => ctx.h("div.mng-near", ctx.h("h4", "Updates after launch"), ctx.h("p", "Typical number in the first 90 days. A hit also gives a reason to keep updating."),
  ctx.h("div.mng-stats", stat(ctx.h, num(a), `the ${num(hits)} hits`), stat(ctx.h, num(b), `the ${num(others)} other games`)));

// What "More about this niche" opens, in order; each gives null when the niche has none.
const EXTRAS = [
  (ctx, u, r) => u.voices[r.id] && says(ctx, u.voices[r.id]),
  (ctx, u, r) => u.tests.look?.[r.id] && versus(ctx, "Art style", "From their screenshots", u.tests.look[r.id]),
  (ctx, u, r) => u.tests.pitch?.[r.id] && versus(ctx, "What the store page promises", "Where hits and the other games differ most", u.tests.pitch[r.id]),
  (ctx, u, r) => u.tests.updates?.[r.id] && updates(ctx, u.tests.updates[r.id]),
  (ctx, u, r) => u.creators[r.id]?.length && tubers(ctx, u.creators[r.id]),
];

// YouTubers with videos of its games, those who covered most of them first: [channel, name, subscribers, games, views].
const compact = (n) => n == null ? "–" : new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
const tubers = (ctx, list) => ctx.h("div.mng-near", ctx.h("h4", "YouTubers who played these"),
  ctx.h("div.mng-tubers", ...list.slice(0, TUBERS).map(([id, name, subs, games, views]) => ctx.h("a", { href: `https://www.youtube.com/channel/${id}`, target: "_blank", rel: "noopener" },
    ctx.h("b", name), ctx.h("span", `${compact(subs)} subscribers`), ctx.h("span", `${num(games)} ${games === 1 ? "game" : "games"}, ${compact(views)} views`)))));

const tile = (ctx, u, r) => ctx.h("article.mng-tile", cover(ctx, u, r.games[0]), ctx.h("h3", r.name), ctx.h("span", `${r.games[0].name} · ${usd(r.typical)}`));

// v: market-niches.js's kept state; family: the family filter ({ id, name, clear }) from a Discord link, or null.
// past(day): [nicheData, growing niches] as of an earlier day, for looking back.
export function gapsView(ctx, v, d, files, now, rising, family, paint, past) {
  const h = ctx.h, tags = files.overview?.tags || {}, ago = v.ago || 0, today = now - ago * 365;
  if (!v.gaps || v.gaps.ago !== ago) {
    const later = ago ? d.sorted : null, tag = v.gaps?.tag ?? null;
    if (ago) [d, rising] = past(today);
    const adult = new Set(Object.entries(tags).filter(([, n]) => ADULT_TAGS.includes(n.trim())).map(([t]) => Number(t)));
    const per = new Map();
    for (const g of d.sorted) if (g.reviews >= 1 && today - g.day <= 365) for (const t of g.tags) if (!BROAD.has(t) && !adult.has(t)) per.set(t, (per.get(t) || 0) + 1);
    v.gaps = { data: gapData(d, today, files.games?.niches?.alone || {}, rising, adult, files.games?.niches?.near || {}, later), ago, art: files.games?.art || {}, voices: files.games?.niches?.voices || {}, creators: files.games?.niches?.creators || {}, tests: files.games?.niches?.experiments || {}, open: new Set(), tag, all: new Set(), shown: {},
      tagList: [...per].sort((a, b) => b[1] - a[1]).slice(0, 100).map(([t]) => t) };
  }
  const u = v.gaps;
  u.paint = paint;
  u.today = today;
  const groups = pickGroups(u.data.groups, { tag: u.tag, family: family?.id ?? null });
  const list = groups[v.list] ? v.list : BEST, tiles = list === "alone", picked = v.picked ||= {};
  const rows = filterRows(groups[list], picked, v.sort), shown = u.shown[list] || (tiles ? TILES : CARDS), step = tiles ? TILES : MORE;
  const active = u.tag || v.sort || Object.values(picked).some(Boolean);
  const select = (label, value, options, onpick) => { const id = `mng-f-${label.replace(/\W+/g, "")}`; return [h("label.mng-flabel", { for: id }, label),
    h("select.mm-select", { id, onchange: (e) => { u.shown = {}; onpick(e.target.value); paint(); } }, ...options.map(([x, text]) => h("option", { value: String(x), selected: String(x) === String(value ?? "") || null }, text)))]; };
  u.go = (id, r) => {
    v.list = id;
    if (r) {   // the filters it passed here may be on: it's in both, so they stay
      const at = filterRows(groups[id], picked, v.sort).findIndex((x) => x.key === r.key);
      u.shown[id] = Math.max(u.shown[id] || CARDS, at + 1);
    }
    paint();
    if (r) document.getElementById(`mng-${r.key}`)?.scrollIntoView({ block: "start" });
  };
  return h("div.mng",
    h("p.mng-legend", h("span.mng-hit", "Hit"), " earned more than 90% of paid games released around the same time. ", h("span.mng-hit.is-plain", "New"), " came out in the last year. A green frame: a new similar game that did as well as the niche's own hits."),
    h("div.mng-filters",
      h("span.mng-flabel", "Preset"),
      h("div.mng-span",
        h("div.mng-lists", { role: "group", "aria-label": "Preset" }, ...GROUPS.map(([id, title]) =>
          h("button", { type: "button", "aria-pressed": String(id === list), onclick: () => u.go(id) }, title, id === BEST ? h("em", "Recommended") : null))),
        h("p", GROUPS.find(([id]) => id === list)[2])),
      ...(family ? [h("span.mng-flabel", "Only"), h("div", h("b", family.name), " ", h("button.mm-btn", { type: "button", onclick: family.clear }, "Show every niche"))]
        : select("Steam tag", u.tag, [["", "Any"], ...u.tagList.map((t) => [t, (tags[t] || `tag ${t}`).trim()])], (x) => { u.tag = Number(x) || null; })),
      ...select("As it looked", ago, [[0, "Now"], [1, "1 year ago"], [2, "2 years ago"]], (x) => { v.ago = Number(x); }),
      ...FILTERS.flatMap(([key, label, options]) => select(label, picked[key], [["", "Any"], ...options], (x) => { picked[key] = Number(x) || null; })),
      ...select("Sort", v.sort, SORTS, (x) => { v.sort = x; })),
    ago ? h("p.mng-past", h("b", `The niches on ${dayName(today)}.`), ` Only games out by then, from ${month(now - 3 * 365)} on, with what they have made up to now.`) : null,
    h("p.mng-count", h("b", num(rows.length)), tiles ? (rows.length === 1 ? " game" : " games") : rows.length === 1 ? " niche" : " niches",
      active ? h("button.mm-btn", { type: "button", onclick: () => { v.picked = {}; v.sort = ""; u.tag = null; u.shown = {}; paint(); } }, "Clear filters") : null),
    h("section.mng-section",
      !rows.length ? h("p.mm-note", "No niche fits these filters.")
        : tiles ? h("div.mng-tiles", ...rows.slice(0, shown).map((r) => tile(ctx, u, r))) : h("div", ...rows.slice(0, shown).map((r, i) => card(ctx, u, r, i + 1, list))),
      rows.length > shown ? h("button.mm-btn.mng-more", { type: "button", onclick: () => { u.shown[list] = shown + step; paint(); } }, `Show ${num(Math.min(step, rows.length - shown))} more (${num(rows.length - shown)} left)`) : null));
}

export const GAPS_CSS = `
.mng { --mng-hit: var(--fb-good-text); }
.mng h2, .mng h3, .mng p { margin: 0; }
.mng button { cursor: pointer; }
.mng button:focus-visible, .mng a:focus-visible { outline: 2px solid var(--fb-accent); outline-offset: 2px; }
.mng .mng-past { border: 1px solid var(--fb-line); border-radius: 9px; padding: 9px 12px; margin: 10px 0 0; color: var(--fb-ink-2); }
.mng-past b { color: var(--fb-title); }
.mng-hit { display: inline-block; background: var(--mng-hit); color: #fff; font-size: 0.72rem; font-weight: 700; line-height: 1; padding: 4px 7px; border-radius: 5px; }
@media (prefers-color-scheme: dark) { .mng-hit { color: #06281a; } }
.mng-cover { position: relative; display: block; width: 100%; aspect-ratio: 460 / 215; overflow: hidden; border-radius: 7px; background: var(--fb-hover); }
.mng-cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
.mng-cover.is-miss img { filter: grayscale(1); opacity: 0.45; }
.mng-cover-name { position: absolute; inset: 0; display: grid; place-items: center; text-align: center; padding: 6px; font-size: 0.78rem; line-height: 1.2; color: var(--fb-ink-2); overflow: hidden; }
.mng-cover.has-art .mng-cover-name { visibility: hidden; }
.mng-cover .mng-hit { position: absolute; left: 7px; top: 7px; }
.mng-hit.is-plain { background: var(--fb-ink-2); color: var(--fb-card); }
.mng-cover.is-new { outline: 2px solid var(--mng-hit); outline-offset: 2px; }
.mng .mng-game > .mng-kind { color: var(--mng-hit); line-height: 1.3; }
.mng-dots { display: inline-flex; flex-wrap: wrap; gap: 4px; }
.mng-dots i { width: 10px; height: 10px; border-radius: 3px; border: 1.5px solid var(--fb-muted); box-sizing: border-box; }
.mng-dots i.is-on { background: var(--mng-hit); border-color: var(--mng-hit); }
.mng-bar { display: inline-block; width: 90px; height: 9px; border-radius: 5px; background: var(--fb-line); overflow: hidden; }
.mng-bar span { display: block; height: 100%; background: var(--mng-hit); }
.mng-says { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 14px 26px; }
.mng-says h5 { margin: 0 0 6px; font-size: 0.92rem; }
.mng-says .is-love h5 { color: var(--fb-good-text); }
.mng-says .is-bad h5 { color: var(--fb-negative); }
.mng-says .is-wish h5 { color: var(--fb-link); }
.mng-says ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 7px; }
.mng-says li { display: flex; flex-direction: column; line-height: 1.3; color: var(--fb-title); }
.mng-says small { color: var(--fb-ink-2); }
.mng-vs-table { width: 100%; border-collapse: collapse; font-size: 0.92rem; }
.mng-vs-table th { text-align: left; font-weight: 400; color: var(--fb-title); padding: 4px 12px 4px 0; }
.mng-vs-table thead th { color: var(--fb-ink-2); font-size: 0.85rem; }
.mng-vs-table td { width: 29%; padding: 4px 12px 4px 0; }
.mng-vs { display: flex; align-items: center; gap: 8px; color: var(--fb-ink-2); white-space: nowrap; }
.mng-vs-bar { flex: 1; min-width: 24px; height: 8px; border-radius: 4px; background: var(--fb-line); overflow: hidden; }
.mng-vs-bar span { display: block; height: 100%; background: var(--fb-muted); }
.mng-vs.is-hit .mng-vs-bar span { background: var(--mng-hit); }
.mng-tubers { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 8px; margin-top: 8px; }
.mng-tubers a { display: flex; flex-direction: column; gap: 1px; padding: 9px 11px; border: 1px solid var(--fb-line); border-radius: 9px; text-decoration: none; color: var(--fb-ink-2); font-size: 0.85rem; min-width: 0; }
.mng-tubers a:hover { background: var(--fb-hover); }
.mng-tubers b { color: var(--fb-title); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mng-stat { display: flex; flex-direction: column; }
.mng-stat b { font-size: 1.4rem; line-height: 1.2; color: var(--fb-title); }
.mng-stat span { color: var(--fb-ink-2); font-size: 0.85rem; }
.mng .mng-hint { color: var(--fb-ink-2); font-size: 0.85rem; margin: 0 0 10px; }
.mng .mng-legend { color: var(--fb-ink-2); font-size: 0.85rem; margin: 4px 0 12px; }
.mng-filters { display: grid; grid-template-columns: max-content minmax(0, 1fr) max-content minmax(0, 1fr); align-items: center; gap: 10px 14px; background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 12px; padding: 14px; }
.mng-flabel { min-width: 5.5rem; font-size: 0.85rem; font-weight: 650; color: var(--fb-ink-2); }
.mng-span { grid-column: 2 / -1; min-width: 0; }
.mng .mng-span p { color: var(--fb-ink-2); font-size: 0.85rem; margin-top: 7px; }
.mng-filters select { width: 100%; max-width: 20em; min-width: 0; }
.mng-lists { display: flex; flex-wrap: wrap; gap: 7px; }
.mng .mng-lists button { appearance: none; display: inline-flex; align-items: center; gap: 7px; min-height: 36px; padding: 6px 12px; border: 1px solid var(--fb-line); border-radius: 9px; background: var(--fb-hover); color: var(--fb-title); font: inherit; font-size: 0.9rem; font-weight: 600; }
.mng .mng-lists button:hover { border-color: var(--fb-ink-2); }
.mng .mng-lists button[aria-pressed="true"] { background: var(--fb-title); border-color: var(--fb-title); color: var(--fb-card); }
.mng .mng-count { display: flex; align-items: center; gap: 5px; min-height: 34px; margin: 12px 0 8px; color: var(--fb-ink-2); }
.mng-count b { color: var(--fb-title); }
.mng-count .mm-btn { margin-left: 8px; }
@media (max-width: 860px) { .mng-filters { grid-template-columns: max-content minmax(0, 1fr); } .mng-span { grid-column: 2; } }
@media (max-width: 560px) { .mng .mng-filters .mng-span { grid-column: 1 / -1; } }
.mng-lists em { background: var(--mng-hit); color: #fff; font-style: normal; font-size: 0.72rem; font-weight: 700; line-height: 1; padding: 4px 7px; border-radius: 5px; }
@media (prefers-color-scheme: dark) { .mng-lists em { color: #06281a; } }
.mng .mng-also { appearance: none; display: inline-block; margin: 7px 6px 0 0; padding: 4px 9px; border: 1px solid var(--mng-hit); border-radius: 999px; background: none; color: var(--mng-hit); font: inherit; font-size: 0.82rem; }
.mng .mng-also:hover { background: var(--fb-hover); }
.mng-card { scroll-margin-top: 16px; }
.mng-section > p { color: var(--fb-ink-2); margin: 2px 0 12px; }
.mng-card { display: grid; grid-template-columns: minmax(230px, 1fr) minmax(0, 1.9fr); gap: 16px 26px; align-items: start; background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 14px; padding: 20px; margin: 0 0 14px; }
.mng-card h3 { font-size: 1.35rem; line-height: 1.2; color: var(--fb-title); text-wrap: balance; }
.mng-card h3 span { color: var(--fb-muted); font-weight: 400; }
.mng-text > p { color: var(--fb-ink-2); margin-top: 5px; }
.mng-big { display: flex; align-items: baseline; gap: 9px; margin: 12px 0 6px; }
.mng-big b { font-size: 2.9rem; line-height: 1; color: var(--mng-hit); }
.mng-stats { display: grid; grid-template-columns: repeat(3, auto); justify-content: start; gap: 6px 18px; margin: 14px 0 0; }
.mng-card .mng-hint { margin: 10px 0 0; }
.mng-wall { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
.mng-game { display: flex; flex-direction: column; min-width: 0; }
.mng-game b { font-size: 0.88rem; margin-top: 5px; color: var(--fb-title); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mng-game > span { color: var(--fb-ink-2); font-size: 0.84rem; }
.mng-more { margin-top: 12px; }
.mng-near { grid-column: 1 / -1; border-top: 1px solid var(--fb-line); padding-top: 14px; }
.mng-near h4 { margin: 0 0 8px; font-size: 1rem; color: var(--fb-title); }
.mng-near h4:has(+ p) { margin: 0; }
.mng-near p { color: var(--fb-ink-2); font-size: 0.85rem; margin: 1px 0 10px; }
.mng-about { grid-column: 1 / -1; justify-self: start; }
.mng-near-row { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.mng-tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 18px 14px; }
.mng-tile h3 { font-size: 1rem; line-height: 1.25; margin-top: 7px; color: var(--fb-title); }
.mng-tile > span { color: var(--fb-ink-2); font-size: 0.86rem; }
@media (max-width: 760px) {
  .mng-card { grid-template-columns: 1fr; padding: 14px; }
  .mng-wall, .mng-near-row { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
`;
