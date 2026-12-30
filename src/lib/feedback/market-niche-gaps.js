// Market section 7's gap finder: where few games of a kind come out and the ones that did sold. Pictures
// first: every niche is a fixed card with its games' store art, hits in colour with a "Hit" mark and the rest
// greyed. Five lists, picked with the buttons on top; the cards stand below each other. A niche's
// numbers never change: a Steam tag or family only picks which niches are listed. Under its games stand similar
// ones Claude filed elsewhere (games.json niches.near, server/steamdata/similar.py); they aren't in the numbers.
//
// gapData() is the pure part (tested in market-niches.test.mjs). A hit is earn index 90+, as in the rest of
// Market. Only small games are judged (Indie in the tags, or $24.99 or less), so a big publisher's sequel
// doesn't make a niche look good, and adult games are left out. New games a year count every rival with a review.

import { nicheMap, MAP_CSS } from "./market-niche-map.js";

const HIT = 90, INDIE = 492, SMALL_PRICE = 2499, MIN_AGE = 14;
// The chance that a new game in a niche becomes a hit: its hit rate pulled toward its family's as if it had PULL more such
// games, then a quarter of the way to the average. Tested on 2026-12-30 by looking back 1 and 2 years at what came out the
// year after: said 13%, got 13% both times; said 17%, got 15 to 17%; said 5%, got 5%. The hit rate alone was far off for
// small niches (50% became 15%), and growing, money spread or a typical game's money added next to nothing.
const PULL = 40, FAMILY_PULL = 20, EASE = 0.75;
// Trust: how far a niche's hit rate was from the year after's, by games judged: [from, level, word, points off].
const TRUST = [[30, 3, "High", 4], [10, 2, "Medium", 8], [5, 1, "Low", 10], [0, 1, "Low", 17]];
export const trustOf = (n) => TRUST.find(([from]) => n >= from);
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
const TUBERS = 4;           // YouTubers on a card
const TAG_SHARE = 0.4;      // a niche belongs under a tag when this share of its games carry it
const ART = "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/";
const SHOTS = "https://shared.akamai.steamstatic.com/store_item_assets/";   // then the path experiments.py keeps
const ADULT_TAGS = ["Sexual Content", "Nudity", "NSFW", "Hentai"];
const ADULT_NAME = /\b(adult|hentai|nsfw|erotic|eroge)\b/i;
const BROAD = new Set([INDIE, 4182]);   // Indie, Singleplayer: on nearly every game, so no kind of game

// The lists, one at a time: [id, name, what it is]. "Best chance" leads because it did best when tested (see PULL); its and
// Growing's figures are from that test.
export const GROUPS = [
  ["chance", "Best chance", "Highest chance that a new game becomes a hit. Looking back, 15% of new games here did, against 9% of all."],
  ["easy", "Easy and pays well", "Four months or less for one developer with AI, nothing hard in it, and a better chance than most. The time is Claude's guess; it didn't see what the games earned."],
  ["fresh", "New hits", "Three or more games from the last year became hits, however many others didn't. The best sellers come first."],
  ["rising", "Growing", "More of them each year, and they still hit. New games here became hits about 1.5 times as often as average."],
  ["few", "Few games, most were hits", "Hardly explored, and it worked. Good for ideas, but few games to go by."],
  ["quiet", "Sold well, hardly made now", `${QUIET} or fewer came out in the last year.`],
  ["rival", "No real rival", "Games that made a million or more, at least 8 times what anyone else in their niche did. The buyers are there; nobody else has won them."],
  ["alone", "One of a kind", "Hits Claude couldn't match with other games."],
  ["crowded", "Crowded", "Many games, few hits: hard to stand out."],
  ["saved", "Saved", "The niches you starred. They stay here whatever the numbers do."],
  ["all", "No filter", "Every niche with a judged game, best hit rate first."],
];
const BEST = "chance";
// "Easy": this few months, no part of the work (code, art, content) above EASY_PART of 5, no online play and no filming.
export const FILMED = /\bfmv\b|live[- ]action/i;   // games filmed with real actors
const EASY_MONTHS = 4, EASY_PART = 3;
// "Small team only": a year or less for one developer, no part of the work at 5 of 5, no online play, no filming. It goes by
// Claude's rating of the niche; a one-of-a-kind game has none, so that goes by its Steam tags.
const SMALL_MONTHS = 12, SMALL_PART = 4;
const BIG_TAGS = new Set(["Massively Multiplayer", "MMORPG", "Open World", "Open World Survival Craft", "Multiplayer", "Online Co-Op", "PvP", "Online PvP", "Realistic", "Photorealistic", "FMV"]);
export function smallTeam(r, tagNames = {}) {
  if (FILMED.test(r.name)) return false;
  if (r.work) return !r.work.online && r.work.months <= SMALL_MONTHS && Math.max(r.work.code, r.work.art, r.work.content) <= SMALL_PART;
  return !r.alone || !(r.games[0].allTags || r.games[0].tags || []).some((t) => BIG_TAGS.has((tagNames[t] || "").trim()));
}
const RIVAL_MADE = 1e6, RIVAL_TIMES = 8;   // "No real rival"
const EASY = 40, HIT_PULL = 8;   // how many "Easy and pays well" lists; see gapData
// The one-click switches: [key (kept in this browser as mkv-niches-<key>), label, tooltip, test(row, tag names)].
export const SWITCHES = [
  ["small", "Small team only", "Hides what's too big for a small team: filmed with actors, online play, more than a year to make, or very heavy code, art or content. Claude's rating of each niche.", smallTeam],
  ["godot", "Godot hits only", "Only niches where a game made with Godot became a hit", (r) => r.games.some((g) => g.godot && g.earn >= HIT)],
  // A one-of-a-kind game has no trust of its own, so it stays in; a "No real rival" game goes by its niche.
  ["trust", "High trust only", "Only niches with 30 or more games behind the numbers", (r) => r.alone && !r.of || trustOf((r.of || r).n)[1] >= 3],
];
// The filters on top of a list: [key, label, [[least or most, text], ...], test(row, value)]. A one-of-a-kind game has no
// "new last year" (null), so that filter leaves it in.
export const FILTERS = [
  ["chance", "Chance of a hit", [[0.12, "12% or more"], [0.15, "15% or more"], [0.18, "18% or more"]], (r, x) => r.chance >= x],
  ["trust", "Trust", [[2, "Medium or high"], [3, "High"]], (r, x) => trustOf(r.n)[1] >= x],
  ["typical", "A typical one made", [[10000, "$10k or more"], [50000, "$50k or more"], [100000, "$100k or more"]], (r, x) => (r.typical || 0) >= x],
  ["made", "New last year", [[5, "5 or fewer"], [20, "20 or fewer"], [60, "60 or fewer"]], (r, x) => r.made == null || r.made <= x],
  ["work", "Time to make", [[3, "3 months or less"], [6, "6 months or less"], [12, "A year or less"]], (r, x) => r.alone || r.work?.months <= x],
  ["ai", "Hits that use AI", [[0.001, "At least one"], [0.5, "Half or more"]], (r, x) => r.hits > 0 && r.aiHits / r.hits >= x],
  ["film", "Filmed with actors", [[1, "Leave them out"]], (r) => !FILMED.test(r.name)],
];
export const SORTS = [
  ["", "Best first"], ["typical", "Most money", (a, b) => (b.typical || 0) - (a.typical || 0)], ["chance", "Highest chance", (a, b) => (b.chance || 0) - (a.chance || 0)], ["trust", "Most trusted", (a, b) => b.n - a.n],
  ["work", "Quickest to make", (a, b) => (a.work?.months ?? 99) - (b.work?.months ?? 99)], ["made", "Fewest new games", (a, b) => (a.made ?? 0) - (b.made ?? 0)],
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
export function gapData(d, today, alone = {}, rising = [], adultTags = new Set(), near = {}, later = null, effort = {}) {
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
      rate: hits.length / list.length, aiHits: hits.filter((g) => g.ai).length, spread: spread(hits),
      ...beside(id, hits), made: made.get(id) || 0, soon: coming.get(id) || 0, next: later ? next.get(id) || [0, 0] : null, typical: median(list.map((g) => g.rev).filter((x) => x != null)) });
  }
  const families = new Map();
  for (const r of rows) { const f = families.get(r.family) || [0, 0]; f[0] += r.n; f[1] += r.hits; families.set(r.family, f); }
  for (const r of rows) {
    const [n, hits] = r.family == null ? [r.n, r.hits] : families.get(r.family);
    const around = (hits - r.hits + FAMILY_PULL * base) / (n - r.n + FAMILY_PULL);   // its family without itself
    r.chance = base + EASE * ((r.hits + PULL * around) / (r.n + PULL) - base);
  }
  // The work (server/steamdata/effort.py) against the money: what a try is worth is its chance of a hit times what a typical
  // hit made. Few hits say little about that, so they count partly as the usual hit (HIT_PULL hits: half and half).
  const usual = median(rows.flatMap((r) => r.games.filter((g) => g.earn >= HIT && g.rev > 0).map((g) => g.rev)));
  for (const r of rows) {
    const won = r.games.filter((g) => g.earn >= HIT && g.rev > 0), k = won.length / (won.length + HIT_PULL), w = effort[r.id];
    r.hitMade = won.length >= 3 ? median(won.map((g) => g.rev)) : null;
    r.newHit = won.find((g) => today - g.day <= NEW) || null;
    r.work = w ? { months: w[0], code: w[1], art: w[2], content: w[3], online: !!w[4], hard: w[5] } : null;
    r.worth = won.length ? r.chance * Math.exp(k * Math.log(median(won.map((g) => g.rev))) + (1 - k) * Math.log(usual)) : null;
  }
  const best = (a, b) => b.chance - a.chance || a.made - b.made;
  const few = rows.filter((r) => r.n <= FEW && r.hits >= 2 && r.rate >= 0.5).sort((a, b) => b.spread - a.spread || best(a, b));   // so one breakout doesn't lead
  const seen = new Set(few.map((r) => r.id));
  const quiet = rows.filter((r) => !seen.has(r.id) && r.n >= 5 && r.hits >= 2 && r.rate >= 2 * base && r.made <= QUIET).sort(best);
  const growing = new Set(rising.map((r) => r.id));
  const groups = {
    chance: rows.filter((r) => r.n >= 5 && r.hits >= 2 && r.chance >= 1.4 * base).sort(best),
    easy: rows.filter((r) => r.work && !r.work.online && !FILMED.test(r.name) && r.work.months <= EASY_MONTHS && Math.max(r.work.code, r.work.art, r.work.content) <= EASY_PART && r.n >= 8 && r.hits >= 5 && r.chance >= base).sort((a, b) => b.worth / b.work.months - a.worth / a.work.months).slice(0, EASY),
    few, quiet,
    // By what the third best sold, so one breakout doesn't carry a niche.
    fresh: rows.map((r) => [r, r.games.filter((g) => g.earn >= HIT && today - g.day <= NEW).map((g) => g.rev || 0).sort((a, b) => b - a)]).filter(([, made]) => made.length >= 3)
      .sort((a, b) => b[1][2] - a[1][2]).map(([r]) => r),
    alone: d.all.filter((g) => alone[g.appid]?.[1] === 1 && g.earn >= HIT && judged(g) && ok(g) && !ADULT_NAME.test(alone[g.appid][0])).sort(madeFirst)
      .map((g) => ({ key: `a${g.appid}`, id: null, name: cap(alone[g.appid][0]), about: "", games: [g], n: 1, hits: 1, rate: 1, chance: null, aiHits: g.ai ? 1 : 0, made: null, soon: null, typical: g.rev, alone: true })),
    rising: rows.filter((r) => growing.has(r.id) && r.hits >= 2 && r.rate >= 1.2 * base).sort(best),
    crowded: rows.filter((r) => r.made >= CROWD && r.rate <= 0.8 * base).sort((a, b) => a.chance - b.chance || b.made - a.made),
  };
  groups.rival = noRival(rows);
  for (const x of groups.rival) x.of.lists = ["rival"];
  for (const [id, list] of Object.entries(groups)) if (id !== "rival") for (const r of list) r.lists = [...(r.lists || []), id];
  groups.all = rows.sort(best);
  return { rows, groups, base };
}

// The games that tower over every niche they're in, the biggest first: a row each, made like a one-of-a-kind game's.
function noRival(rows) {
  const best = new Map();   // appid -> its niches with the runner-up's money
  for (const r of rows) for (const g of r.games) if (g.rev >= RIVAL_MADE) {
    const next = Math.max(0, ...r.games.filter((x) => x !== g).map((x) => x.rev || 0));
    best.set(g.appid, [...(best.get(g.appid) || []), [g, r, next]]);
  }
  return [...best.values()].filter((list) => list[0][0].earn >= HIT && list.every(([g, , next]) => g.rev >= RIVAL_TIMES * next))
    .map((list) => list.sort((a, b) => b[2] - a[2])[0])
    .map(([g, r, next]) => ({ ...r, key: `s${g.appid}`, games: [g], n: 1, hits: 1, rate: 1, aiHits: g.ai ? 1 : 0, typical: g.rev, lists: null, alone: true, of: r, second: next }))
    .sort((a, b) => b.typical - a.typical);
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
  const h = ctx.h, hit = g.earn >= HIT;
  const img = h("img", { src: `${ART}${g.appid}/${u.art[g.appid] || "header.jpg"}`, alt: "", loading: "lazy", decoding: "async" });
  const box = h("a.mng-cover", { class: fresh ? "is-hit is-new" : hit ? "is-hit" : "is-miss", title: `${g.name}: ${usd(g.rev)}${hit ? ", a hit" : ""}`,
    href: storeUrl(g.appid), target: "_blank", rel: "noopener", "aria-label": `${g.name} on Steam` },
  h("span.mng-cover-name", { "aria-hidden": "true" }, g.name), img);
  box.__game = g;
  box.addEventListener("click", (e) => {   // up close, with its tags; the arrows go through the games beside it
    if (e.metaKey || e.ctrlKey || e.shiftKey || !box.closest) return;
    e.preventDefault();
    const row = [...(box.closest(".mng-wall, .mng-near-row, .mng-tiles, .lk-ladder")?.querySelectorAll(".mng-cover") || [box])].map((x) => x.__game);
    openGame(ctx, u, g, row, box.closest(".mkv-merged") || document.body);
  });
  img.addEventListener("load", () => box.classList.add("has-art"));   // the name only shows when there's no art
  img.addEventListener("error", () => { img.remove(); box.classList.add("no-art"); });
  return box;
}

// One game up close: its numbers and every tag, those u.mine (a game of ours) has too marked.
function openGame(ctx, u, g, list, home) {
  home.querySelector("dialog.mng-close-up")?.remove();
  const h = ctx.h, has = new Set(u.mine?.tags || []), all = g.allTags || g.tags || [], same = all.filter((t) => has.has(t)).length, i = list.indexOf(g);
  const to = (k) => openGame(ctx, u, list[(i + k + list.length) % list.length], list, home), many = i >= 0 && list.length > 1;
  const big = h("img", { src: `${ART}${g.appid}/${u.art[g.appid] || "header.jpg"}`, alt: "", onerror: (e) => e.currentTarget.remove() });
  const box = h("dialog.mng.mng-close-up", { "aria-label": g.name, onclick: (e) => { if (e.target === box) box.close(); }, onclose: () => box.remove(), onkeydown: (e) => { const k = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (k && many) { e.preventDefault(); to(k); } } },
    h("div", h("div.mng-cover", h("span.mng-cover-name", g.name), big), h("h3", g.name), h("p.mng-tagline", badge(ctx, u, g), aiTag(ctx, g), godotTag(ctx, g)),
      h("div.mng-stats", stat(h, "Made, about", usd(g.rev)), stat(h, "Price", g.price ? `$${(g.price / 100).toFixed(2)}` : "Free"), stat(h, "Reviews", num(g.reviews)), stat(h, "Released", dayName(g.day))),
      h("h4", u.mine ? `Tags, ${same} the same as ${u.mine.name.split(":")[0]}` : "Tags"), h("p.mng-chips", ...all.map((t) => h("span", { class: has.has(t) ? "is-same" : null }, (u.tagNames[t] || `tag ${t}`).trim()))),
      h("div.mng-steps", many ? h("button.mm-btn", { type: "button", onclick: () => to(-1) }, "← Previous") : null, many ? h("button.mm-btn", { type: "button", onclick: () => to(1) }, "Next →") : null,
        h("a.mm-btn", { href: storeUrl(g.appid), target: "_blank", rel: "noopener" }, "Open on Steam"), h("button.mm-btn", { type: "button", onclick: () => box.close() }, "Close"))));
  home.append(box);
  box.showModal();
}

// A game reads in order when selected and read aloud: its name, then "Hit", then the money. The tag only sits on the picture.
const badge = (ctx, u, g) => { const isNew = u.today - g.day <= NEW; return g.earn >= HIT ? ctx.h("span.mng-hit", isNew ? "New hit" : "Hit") : isNew ? ctx.h("span.mng-hit.is-plain", "New") : null; };
const aiTag = (ctx, g) => g.ai ? ctx.h("span.mng-hit.is-ai", { title: "Its store page says it uses AI-generated content" }, "AI") : null;
const godotTag = (ctx, g) => g.godot ? ctx.h("span.mng-hit.is-godot", { title: "Made with the Godot engine" }, "Godot") : null;
const game = (ctx, u, g, kind = null) => ctx.h("div.mng-game", cover(ctx, u, g, kind != null), ctx.h("b", { title: g.name }, g.name), badge(ctx, u, g), aiTag(ctx, g), godotTag(ctx, g),
  ctx.h("span", `${usd(g.rev)}, ${month(g.day)}`), kind ? ctx.h("span.mng-kind", kind) : null);
const upper = (x) => x.charAt(0).toUpperCase() + x.slice(1);

// One mark per game, filled for a hit; a bar once there are too many to count at a glance.
function tally(ctx, r) {
  const h = ctx.h, label = `${r.hits} of ${r.n} games were hits`;
  if (r.n > 14) return h("span.mng-bar", { role: "img", "aria-label": label }, h("span", { style: `width:${Math.max(2, r.rate * 100)}%` }));
  return h("span.mng-dots", { role: "img", "aria-label": label }, ...Array.from({ length: r.n }, (_, i) => h("i", { class: i < r.hits ? "is-on" : null })));
}

const stat = (h, label, value) => h("div.mng-stat", h("span", label), h("b", value));

// A niche in two lists says so, and the tag goes to it in the other one.
const also = (ctx, u, r, list) => (u.go ? r.lists || [] : []).filter((id) => id !== list).map((id) => ctx.h("button.mng-also", { type: "button", onclick: () => u.go(id, r) }, `${list === "all" ? "In" : "Also in"}: ${GROUPS.find(([g]) => g === id)[1]}`));

// A niche's best known games, so its name needs no explaining.
export const likeGames = (r) => r.games.slice(0, 2).map((g) => g.name).join(" and ");

// Niches by what's typed: every word has to start a word in its name, what you do in it, or one of its games' names.
// [[row, the game that matched or null], ...]
export function searchNiches(rows, q, limit = 8) {
  const parts = (t) => String(t || "").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean), want = parts(q);
  if (!want.length) return [];
  const has = (t) => { const ws = parts(t); return want.every((w) => ws.some((x) => x.startsWith(w))); };
  return rows.map((r) => { const game = r.games.find((g) => has(g.name)) || null; return [r, has(r.name) ? null : game, has(r.name) ? 3 : game ? 2 : has(r.about) ? 1 : 0]; })
    .filter(([, , s]) => s).sort((a, b) => b[2] - a[2] || b[0].hits - a[0].hits).slice(0, limit).map(([r, g]) => [r, g]);
}

// The two scores: the chance for a new game against the average, and how far to trust the niche's numbers.
function scores(ctx, u, r) {
  const h = ctx.h, [, level, word, off] = trustOf(r.n), top = 0.3, at = (x) => `${Math.min(100, x / top * 100)}%`;
  return h("div.mng-scores",
    h("div.mng-score", h("span", "Chance that a new game is a hit"), h("b", percent(r.chance)), h("i.mng-odds", { "aria-hidden": "true" }, h("i", { style: `width:${at(r.chance)}` }), h("u", { style: `left:${at(u.data.base)}` })), h("small", `The average is ${percent(u.data.base)}`)),
    h("div.mng-score", { title: `With this many games, the share of hits was typically ${off} points off a year later.` }, h("span", "Trust in this"), h("b", word), trustDots(h, level), h("small", `${num(r.n)} ${r.n === 1 ? "game" : "games"} to go by`)));
}
const percent = (x) => `${Math.round(x * 100)}%`;
const trustDots = (h, level) => h("i.mng-trust", { "aria-hidden": "true", class: `is-${level}` }, ...[1, 2, 3].map((x) => h("i", { class: x <= level ? "is-on" : null })));

function card(ctx, u, r, place, list) {
  const h = ctx.h, all = u.all.has(r.key), games = u.godot ? [...r.games].sort((a, b) => !!b.godot - !!a.godot) : r.games, shown = all ? games : games.slice(0, GAMES);
  return h("article.mng-card", { id: place ? `mng-${r.key}` : null },
    h("div.mng-text", h("h3", place ? h("span", `${place}. `) : null, r.name), FILMED.test(r.name) ? h("span.mng-hit.is-plain.mng-film", { title: "FMV: you watch real video and choose what happens" }, "Filmed with actors") : null, u.save && r.id != null ? h("button.mng-also.mng-save", { type: "button", "aria-pressed": String(u.saved.has(r.key)), onclick: () => u.save(r) }, u.saved.has(r.key) ? "★ Saved" : "☆ Save") : null, ...also(ctx, u, r, list), r.about ? h("p", upper(r.about)) : null, r.n > 1 ? h("p", `Like ${likeGames(r)}.`) : null,
      h("div.mng-big", h("b", num(r.hits)), h("span", `of ${num(r.n)} games were hits`)), tally(ctx, r), scores(ctx, u, r),
      h("div.mng-stats", stat(h, "A typical one made", usd(r.typical)), stat(h, "A typical hit made", r.hitMade == null ? "Too few hits" : usd(r.hitMade)), stat(h, r.next ? "New that year" : "New last year", num(r.made)),
        r.next ? stat(h, "Hits the year after", r.next[0] ? `${num(r.next[1])} of ${num(r.next[0])}` : "None came out") : stat(h, "Coming soon", num(r.soon)),
        stat(h, "Hits that use AI", `${num(r.aiHits)} of ${num(r.hits)}`), stat(h, "Hits made with Godot", `${num(r.games.filter((g) => g.godot && g.earn >= HIT).length)} of ${num(r.hits)}`))),
    h("div", h("h4", "Games in this niche"), h("div.mng-wall", ...shown.map((g) => game(ctx, u, g))),
      r.games.length > shown.length ? h("button.mm-btn.mng-more", { type: "button", onclick: () => { u.all.add(r.key); u.paint(); } }, `Show all ${num(r.games.length)} games`) : null,
      r.work || r.newHit ? h("div.mng-facts", work(ctx, r), newest(ctx, u, r)) : null),
    r.near.length ? similarGames(ctx, u, r) : null, ...more(ctx, u, r));
}

// How much work it is, by Claude.
const months = (m) => m < 1 ? "Under a month" : m === 1 ? "1 month" : `${+m.toFixed(m < 3 ? 1 : 0)} months`;
function work(ctx, r) {
  const h = ctx.h, w = r.work;
  if (!w) return null;
  return h("div.mng-work", h("h4", { title: "For one full-time developer with AI tools and bought assets. Claude's guess, made without seeing what the games earned." }, "Time to make"), h("p.mng-months", h("b", months(w.months)), " Claude's guess"),
    ...[["Code", w.code], ["Art", w.art], ["Content", w.content]].map(([t, n]) => h("div", h("span", t), h("span.mng-dots", { role: "img", "aria-label": `${n} of 5` }, ...[1, 2, 3, 4, 5].map((k) => h("i", { class: k <= n ? "is-on" : null }))))),
    h("p", `Hardest part: ${w.hard.charAt(0).toLowerCase()}${w.hard.slice(1)}.`, w.online ? " Players expect online play." : ""));
}
const newest = (ctx, u, r) => r.newHit ? ctx.h("div.mng-newest", ctx.h("h4", "Biggest new hit"), ctx.h("div.mng-wall", game(ctx, u, r.newHit)), ctx.h("p", (r.newHit.allTags || []).slice(0, 5).map((t) => (u.tagNames[t] || "").trim()).filter(Boolean).join(", "))) : null;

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
    h("div.mng-near-row", ...r.near.map((g) => game(ctx, u, g, r.fresh[g.appid]))));
}

// What players say in at least two of its games (server/steamdata/voices.py): [games read, reviews, loves, complaints, wishes],
// each point [text, games it came up in, a player's words].
// How far to trust each part: what players say by how many games it's from; a comparison of a few games never more than medium.
const trust = (h, level) => h("span.mng-trusted", trustDots(h, level), `${["", "Low", "Medium", "High"][level]} trust`);
const SAYS = [["\u{1F44D}", "Players love", "is-love"], ["\u{1F44E}", "They complain about", "is-bad"], ["\u{1F4A1}", "They ask for", "is-wish"]];
const dots = (h, n, of) => h("span.mng-dots", { "aria-hidden": "true" }, ...Array.from({ length: of }, (_, i) => h("i", { class: i < n ? "is-on" : null })));
function says(ctx, v) {
  const h = ctx.h, [games, reviews, ...lists] = v;
  return h("div.mng-near", h("h4", "What players often say", trust(h, games >= 5 && reviews >= 60 ? 3 : games >= 3 ? 2 : 1)), h("p", `From ${num(reviews)} reviews of its ${num(games)} best-known games. One square per game that has it.`),
    h("div.mng-says", ...SAYS.map(([icon, title, cls], i) => lists[i]?.length ? h("div", { class: cls }, h("h5", h("span", { "aria-hidden": "true" }, icon), h("b", title)),
      h("ul", ...lists[i].slice(0, POINTS).map(([text, n, quote]) => h("li", { title: quote ? `“${quote}”` : null }, h("span", upper(text)), h("small", `${num(n)} of ${num(games)} games`), dots(h, n, games))))) : null)));
}

// Experiments (server/steamdata/experiments.py): the niche's hits against its other games. look and pitch: [hits, others,
// [[what, hits with it, others with it, examples], ...]], an example being an app id or [app id, screenshot]; updates:
// [hits, others, typical updates: hits, others].
const meter = (h, share, text, cls) => h("div.mng-meter", { class: cls }, h("span", text), h("i", { "aria-hidden": "true" }, h("i", { style: `width:${Math.min(100, share * 100)}%` })));
function versus(ctx, u, r, title, sub, [hits, others, rows]) {
  const h = ctx.h, byId = new Map(r.games.map((g) => [g.appid, g]));
  const picture = (x) => { const [id, shot] = Array.isArray(x) ? x : [x], g = byId.get(id);
    return g || shot ? h("a", { href: storeUrl(id), target: "_blank", rel: "noopener", title: g?.name || null, "aria-label": g ? `${g.name} on Steam` : "On Steam" },
      h("img", { src: shot ? SHOTS + shot : `${ART}${id}/${u.art[id] || "header.jpg"}`, alt: "", loading: "lazy", decoding: "async", onerror: (e) => e.currentTarget.parentNode.remove() })) : null; };
  const side = (label, cls, list) => list.length ? h("div", { class: cls }, h("h5", h("b", label)), h("div.mng-diffs", ...list.map(([what, a, b, examples]) => h("div.mng-diff",
    examples?.length ? h("div.mng-shots", ...examples.map(picture)) : null, h("b", upper(what)),
    meter(h, a / hits, `${num(a)} of ${num(hits)} hits`, "is-hit"), meter(h, b / others, `${num(b)} of ${num(others)} other games`))))) : null;
  const more = ([, a, b]) => a / hits > b / others;
  return h("div.mng-near", h("h4", title, trust(h, hits + others >= 20 ? 2 : 1)), h("p", sub), h("div.mng-sides", side("More common in hits", "is-love", rows.filter(more)), side("More common in the rest", "", rows.filter((x) => !more(x)))));
}
const updates = (ctx, [hits, others, a, b]) => { const h = ctx.h, top = Math.max(a, b, 1), n = (x) => `${num(x)} ${x === 1 ? "update" : "updates"}`;
  return h("div.mng-near", h("h4", "Updates in the first 90 days", trust(h, hits + others >= 20 ? 2 : 1)), h("p", "A hit also gives a reason to keep updating."),
    h("div.mng-updates", meter(h, a / top, `A typical hit: ${n(a)}`, "is-hit"), meter(h, b / top, `A typical other game: ${n(b)}`))); };

// What "More about this niche" opens, in order; each gives null when the niche has none.
const EXTRAS = [
  (ctx, u, r) => u.voices[r.id] && says(ctx, u.voices[r.id]),
  (ctx, u, r) => u.tests.look?.[r.id] && versus(ctx, u, r, "Art style", "Judged from their screenshots", u.tests.look[r.id]),
  (ctx, u, r) => u.tests.pitch?.[r.id] && versus(ctx, u, r, "What the store page promises", "Where hits and the other games differ most", u.tests.pitch[r.id]),
  (ctx, u, r) => u.tests.updates?.[r.id] && updates(ctx, u.tests.updates[r.id]),
  (ctx, u, r) => u.creators[r.id]?.length && tubers(ctx, u.creators[r.id]),
];

// YouTubers with videos of its games, those who covered most of them first: [channel, name, subscribers, games, views,
// their most watched video of them].
const compact = (n) => n == null ? "–" : new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
const tubers = (ctx, list) => { const h = ctx.h, out = { target: "_blank", rel: "noopener" };
  return h("div.mng-near", h("h4", "YouTubers who played these"), h("div.mng-tubers", ...list.slice(0, TUBERS).map(([id, name, subs, games, views, video]) => h("div.mng-tuber",
    video ? h("a.mng-video", { ...out, href: `https://www.youtube.com/watch?v=${video}`, title: "Their most watched video of these games", "aria-label": `${name}: most watched video of these games` },
      h("img", { src: `https://i.ytimg.com/vi/${video}/mqdefault.jpg`, alt: "", loading: "lazy", decoding: "async" }), h("i", { "aria-hidden": "true" })) : null,
    h("a.mng-tuber-name", { ...out, href: `https://www.youtube.com/channel/${id}` }, name),
    subs == null ? null : h("span", `${compact(subs)} subscribers`), h("span", `${compact(views)} views on ${num(games)} ${games === 1 ? "game" : "games"}`))))); };

const tile = (ctx, u, r) => r.of ? ctx.h("article.mng-tile", cover(ctx, u, r.games[0]), ctx.h("h3", r.games[0].name), badge(ctx, u, r.games[0]), aiTag(ctx, r.games[0]),
  ctx.h("span", ctx.h("b", usd(r.typical)), ` made. Next best ${r.second ? usd(r.second) : "nobody"}`), ctx.h("button.mng-also", { type: "button", onclick: () => u.openRow(r.of) }, r.of.name)) : ctx.h("article.mng-tile", cover(ctx, u, r.games[0]), ctx.h("h3", r.name), badge(ctx, u, r.games[0]), aiTag(ctx, r.games[0]), ctx.h("span", `${r.games[0].name}, ${usd(r.typical)}`));

// What card() draws from: the niches and their numbers, the store art, and which parts are open.
function cardState(files, d, today, rising, adult, later = null) {
  const x = files.games?.niches || {};
  return { data: gapData(d, today, x.alone || {}, rising, adult, x.near || {}, later, x.effort || {}), today, tagNames: files.overview?.tags || {}, mine: null, art: files.games?.art || {}, voices: x.voices || {}, creators: x.creators || {}, tests: x.experiments || {}, open: new Set(), all: new Set() };
}
const adultTags = (files) => new Set(Object.entries(files.overview?.tags || {}).filter(([, n]) => ADULT_TAGS.includes(n.trim())).map(([t]) => Number(t)));

// The niches for another page (My game, the summary): row(id) gives a niche's numbers, card(row) its card as here.
export function nicheKit(ctx, files, d, today, rising, paint) {
  const u = { ...cardState(files, d, today, rising, adultTags(files)), ago: 0, paint }, byId = new Map(u.data.rows.map((r) => [r.id, r]));
  return { ...u.data, d, row: (id) => byId.get(Number(id)) || null, card: (r) => ctx.h("div.mng", card(ctx, u, r, null, null)), scores: (r) => ctx.h("div.mng", scores(ctx, u, r)), game: (g, kind) => game(ctx, u, g, kind), cover: (g) => cover(ctx, u, g), mine: (g) => { u.mine = g; }, trust: (n) => trustDots(ctx.h, trustOf(n)[1]) };
}

// v: market-niches.js's kept state; family: the family filter ({ id, name, clear }) from a Discord link, or null.
// past(day): [nicheData, growing niches] as of an earlier day, for looking back.
export function gapsView(ctx, v, d, files, now, rising, family, paint, past) {
  const h = ctx.h, tags = files.overview?.tags || {}, ago = v.ago || 0, today = now - ago * 365;
  if (!v.gaps || v.gaps.ago !== ago) {
    const later = ago ? d.sorted : null, tag = v.gaps?.tag ?? null;
    if (ago) [d, rising] = past(today);
    const adult = adultTags(files);
    const per = new Map();
    for (const g of d.sorted) if (g.reviews >= 1 && today - g.day <= 365) for (const t of g.tags) if (!BROAD.has(t) && !adult.has(t)) per.set(t, (per.get(t) || 0) + 1);
    v.gaps = { ...cardState(files, d, today, rising, adult, later), ago, tag, shown: {},
      tagList: [...per].sort((a, b) => b[1] - a[1]).slice(0, 100).map(([t]) => t) };
  }
  const u = v.gaps;
  u.paint = paint;
  u.today = today;
  const want = v.want;   // a niche another view asked for (market-niches.js openNiche): its list, at its place
  if (want) { v.want = null; v.picked = {}; v.gapSort = ""; u.tag = null; u.dot = null; v.list = want.list; }
  if (!v.saved) { try { v.saved = new Set(JSON.parse(ctx.store.get("mkv-niches-saved") || "[]")); } catch { v.saved = new Set(); } }
  u.saved = v.saved;
  u.save = (r) => { if (!v.saved.delete(r.key)) v.saved.add(r.key); try { ctx.store.set("mkv-niches-saved", JSON.stringify([...v.saved])); } catch {} if (v.list === "saved") u.dot = r.key; paint(); };
  const groups = pickGroups({ ...u.data.groups, saved: u.data.rows.filter((r) => v.saved.has(r.key)) }, { tag: u.tag, family: family?.id ?? null });
  const list = groups[v.list] ? v.list : BEST, tiles = list === "alone" || list === "rival", picked = v.picked ||= {};
  if (!v.switches) { v.switches = {}; for (const [key] of SWITCHES) try { v.switches[key] = ctx.store.get(`mkv-niches-${key}`) === "1"; } catch {} }
  // Saved keeps everything: those were picked by hand.
  const switched = (id) => id === "saved" ? [] : SWITCHES.filter(([key]) => v.switches[key]);
  const fits = (id) => filterRows(groups[id], picked, v.gapSort).filter((r) => switched(id).every(([, , , test]) => test(r, tags)));
  u.godot = !!v.switches.godot;
  const rows = fits(list), unswitched = switched(list).length ? filterRows(groups[list], picked) : rows, hidden = unswitched.length - rows.length, shown = u.shown[list] || (tiles ? TILES : CARDS), step = tiles ? TILES : MORE;
  const dotNow = () => u.dot && !tiles ? u.data.rows.find((r) => r.key === u.dot) : null;   // picked in the chart, outside the list
  if (want) { const at = rows.findIndex((r) => r.key === want.key); if (at >= 0) (u.at ||= {})[list] = at; else u.dot = want.key; }
  const on = [u.tag, ago, v.gapSort, ...Object.values(picked)].filter(Boolean).length;
  const active = u.tag || v.gapSort || Object.values(picked).some(Boolean);
  const select = (label, value, options, onpick) => { const id = `mng-f-${label.replace(/\W+/g, "")}`; return [h("label.mng-flabel", { for: id }, label),
    h("select.mm-select", { id, onchange: (e) => { u.shown = {}; onpick(e.target.value); paint(); } }, ...options.map(([x, text]) => h("option", { value: String(x), selected: String(x) === String(value ?? "") || null }, text)))]; };
  const clear = () => h("button.mm-btn", { type: "button", onclick: () => { v.picked = {}; v.gapSort = ""; u.tag = null; u.shown = {}; paint(); } }, "Clear filters");
  u.go = (id, r) => {
    v.list = id;
    if (r) {   // the filters it passed here may be on: it's in both, so they stay
      const at = fits(id).findIndex((x) => x.key === r.key);
      if (at < 0) u.dot = r.key;   // a switch hides it there: shown by itself
      (u.at ||= {})[id] = Math.max(0, at);
    }
    paint();
    if (r) document.getElementById("mng-pager")?.scrollIntoView({ block: "start" });
  };
  // Any niche by itself, from the search or a tile, whatever the list and filters hold.
  u.openRow = (r) => { v.nicheQ = ""; u.dot = r.key; if (tiles) v.list = "all"; paint(); document.getElementById("mng-pager")?.scrollIntoView({ block: "start" }); };
  const dot = dotNow();
  const found = h("div.mng-found", { role: "status" });
  const look = () => {   // written straight into the page: a repaint would take the cursor out of the box
    const hits = (v.nicheQ || "").trim().length >= 2 ? searchNiches([...u.data.rows, ...u.data.groups.alone], v.nicheQ) : [];
    found.replaceChildren(...(hits.length ? hits.map(([r, g]) => h("button", { type: "button", onclick: () => { if (!r.alone) return u.openRow(r); v.nicheQ = ""; u.dot = null; v.picked = {}; u.tag = null; u.shown.alone = u.data.groups.alone.length; u.go("alone"); } },
      h("span.mng-cover", { "aria-hidden": "true" }, h("img", { src: `${ART}${(g || r.games[0]).appid}/${u.art[(g || r.games[0]).appid] || "header.jpg"}`, alt: "", loading: "lazy", onerror: (e) => e.currentTarget.remove() })),
      h("b", r.name), h("small", r.alone ? `One of a kind: ${r.games[0].name}` : `${percent(r.chance)} chance${g ? `. Has ${g.name}` : ""}`))) : (v.nicheQ || "").trim().length >= 2 ? [h("p", "No niche or game like that.")] : []));
  };
  look();
  return h("div.mng",
    h("div.mng-top",
      h("input.mm-input.mng-search", { type: "search", value: v.nicheQ || "", placeholder: "Find a niche or a game, like blacksmith", "aria-label": "Find a niche or a game", oninput: (e) => { v.nicheQ = e.target.value; look(); } }), found,
      h("div.mng-lists", { role: "group", "aria-label": "Preset" }, ...GROUPS.filter(([id]) => id !== "easy" || u.data.groups.easy.length).filter(([id]) => id !== "saved" || v.saved.size || list === "saved").map(([id, title]) =>
        h("button", { type: "button", "aria-pressed": String(id === list), onclick: () => { u.dot = null; u.go(id); } }, title, id === BEST ? h("em", "Recommended") : null))),
      h("p", GROUPS.find(([id]) => id === list)[2]),
      h("div.mng-switches", ...SWITCHES.map(([key, label, title, test]) => {
        const on = !!v.switches[key], out = on && list !== "saved" ? unswitched.filter((r) => !test(r, tags)).length : 0;
        return h("button.mng-small", { type: "button", role: "switch", "aria-checked": String(on), title,
          onclick: () => { v.switches[key] = !on; u.at = {}; u.shown = {}; u.dot = null; try { ctx.store.set(`mkv-niches-${key}`, on ? "" : "1"); } catch {} paint(); } },
          h("i", { "aria-hidden": "true" }), label, out ? h("small", `${num(out)} hidden`) : null);
      })),
      h("details.mng-fold", { open: v.filtersOpen || null, ontoggle: (e) => { v.filtersOpen = e.target.open; } }, h("summary", on ? `Filters (${on} on)` : "Filters"),
        h("div.mng-filters",
          ...(family ? [h("span.mng-flabel", "Only"), h("div", h("b", family.name), " ", h("button.mm-btn", { type: "button", onclick: family.clear }, "Show every niche"))]
            : select("Steam tag", u.tag, [["", "Any"], ...u.tagList.map((t) => [t, (tags[t] || `tag ${t}`).trim()])], (x) => { u.tag = Number(x) || null; })),
          ...select("As it looked", ago, [[0, "Now"], [1, "1 year ago"], [2, "2 years ago"]], (x) => { v.ago = Number(x); }),
          ...FILTERS.flatMap(([key, label, options]) => select(label, picked[key], [["", "Any"], ...options], (x) => { picked[key] = Number(x) || null; })),
          ...select("Sort", v.gapSort, SORTS, (x) => { v.gapSort = x; }))),
      h("details.mng-fold", { open: v.keyOpen || null, ontoggle: (e) => { v.keyOpen = e.target.open; } }, h("summary", "What the labels mean"),
        h("p.mng-legend", h("span.mng-hit", "Hit"), " earned more than 90% of paid games released around the same time. ", h("span.mng-hit.is-plain", "New"), " came out in the last year. ", h("span.mng-hit.is-ai", "AI"), " says on its store page that it uses AI-generated content. ", h("span.mng-hit.is-godot", "Godot"), " is made with the Godot engine. A green frame: a new similar game that did as well as the niche's own hits."),
        h("p.mng-legend", h("b", "Chance of a hit"), " was tested on the past two years: where it said about 13%, 13% became hits. ", h("b", "Trust"), " is how many games the numbers come from: under 10 is low, 30 or more is high."))),
    ago ? h("p.mng-past", h("b", `The niches on ${dayName(today)}.`), ` Only games out by then, from ${month(now - 3 * 365)} on, with what they have made up to now.`) : null,
    h("section.mng-section",
      !rows.length && !dot ? h("p.mm-note", list === "saved" && !v.saved.size ? "Nothing saved yet: press Save on a niche to keep it here." : hidden ? "The switches above hide everything here. Turn one off to see more." : ["No niche fits these filters. ", clear()])
        : tiles ? [h("p.mng-count", h("b", num(rows.length)), rows.length === 1 ? " game" : " games", active ? clear() : null), h("div.mng-tiles", ...rows.slice(0, shown).map((r) => tile(ctx, u, r)))]
          : dot ? h("div", { id: "mng-pager" }, h("div.mng-steps", h("button.mm-btn", { type: "button", onclick: () => { u.dot = null; paint(); } }, "← Back to the list")), card(ctx, u, dot, null, list))
            : pager(ctx, u, rows, list, active ? clear() : null),
      tiles && rows.length > shown ? h("button.mm-btn.mng-more", { type: "button", onclick: () => { u.shown[list] = shown + step; paint(); } }, `Show ${num(Math.min(step, rows.length - shown))} more (${num(rows.length - shown)} left)`) : null),
    tiles ? null : h("section.mng-section", h("h2", list === "easy" ? "Quick to make against what it pays" : "Every niche on one chart"),
      nicheMap(ctx, { work: list === "easy", rows: u.data.rows.filter((r) => list === "easy" ? r.work && r.n >= 8 && r.hits >= 5 && !FILMED.test(r.name) : r.n >= 5), listed: new Set(rows.map((r) => r.key)), base: u.data.base, picked: dot?.key || rows[u.at?.[list] || 0]?.key, trustOf, usd,
        onpick: (r) => { if (!r) return; const at = rows.findIndex((x) => x.key === r.key); if (at >= 0) { u.dot = null; (u.at ||= {})[list] = at; } else u.dot = r.key; paint(); document.getElementById("mng-pager")?.scrollIntoView({ behavior: "smooth", block: "start" }); } })));
}

// One niche at a time: the list as a row of pictures, and the picked one's card under it.
function pager(ctx, u, rows, list, clear) {
  const h = ctx.h, at = Math.min((u.at ||= {})[list] || 0, rows.length - 1), from = Math.max(0, Math.min(at - 10, rows.length - STRIP));
  const go = (i, focus) => { u.at[list] = (i + rows.length) % rows.length; u.dot = null; u.paint(); if (focus) document.getElementById(focus)?.focus({ preventScroll: true }); };
  const strip = h("div.mng-strip", ...rows.slice(from, from + STRIP).map((r, k) => h("button", { type: "button", "aria-current": from + k === at ? "true" : null, onclick: () => go(from + k) },
    h("span.mng-cover", { "aria-hidden": "true" }, h("img", { src: `${ART}${r.games[0].appid}/${u.art[r.games[0].appid] || "header.jpg"}`, alt: "", loading: "lazy", decoding: "async", onerror: (e) => e.currentTarget.remove() })), h("span", r.name))));
  if (typeof requestAnimationFrame !== "undefined") requestAnimationFrame(() => { const on = strip.querySelector("[aria-current]"); if (on) strip.scrollLeft = on.offsetLeft - strip.offsetLeft - strip.clientWidth / 2 + on.offsetWidth / 2; });
  // Previous and Next say where they go, above the card and again under it.
  const turn = (id, by, word, arrow, up) => { const r = rows[(at + by + rows.length) % rows.length], text = h("span", h("small", word), h("b", r.name)), a = h("i", { "aria-hidden": "true" }, arrow);
    const pic = h("span.mng-cover", { "aria-hidden": "true" }, h("img", { src: `${ART}${r.games[0].appid}/${u.art[r.games[0].appid] || "header.jpg"}`, alt: "", loading: "lazy", onerror: (e) => e.currentTarget.remove() }));
    return h("button", { id, type: "button", class: by > 0 ? "is-next" : null, onclick: () => { go(at + by, id); if (up) document.getElementById("mng-pager")?.scrollIntoView({ block: "start" }); } }, ...(by > 0 ? [text, pic, a] : [a, pic, text])); };
  const steps = (prev, next, up) => rows.length < 2 ? null : h("div.mng-turn", turn(prev, -1, "Previous", "←", up), h("span", h("b", num(at + 1)), ` of ${num(rows.length)}`), turn(next, 1, "Next", "→", up));
  return h("div", { id: "mng-pager", onkeydown: (e) => { const k = { ArrowRight: 1, ArrowLeft: -1 }[e.key]; if (k && !e.target.closest("dialog")) { e.preventDefault(); go(at + k, k > 0 ? "mng-next" : "mng-prev"); } } }, strip,
    steps("mng-prev", "mng-next"), clear, card(ctx, u, rows[at], at + 1, list), steps("mng-prev2", "mng-next2", true));
}
const STRIP = 40;   // pictures in the row at once

export const GAPS_CSS = MAP_CSS + `
.mng-strip { display: flex; align-items: flex-start; gap: 9px; overflow-x: auto; padding: 4px 4px 10px; scrollbar-width: none; }
.mng-strip::-webkit-scrollbar { display: none; }
.mng .mng-strip button { appearance: none; flex: 0 0 118px; padding: 0; border: 0; background: none; color: var(--fb-ink-2); font: inherit; font-size: 0.78rem; line-height: 1.25; text-align: left; }
.mng-strip .mng-cover { margin-bottom: 5px; }
.mng .mng-strip button:hover, .mng .mng-strip [aria-current] { color: var(--fb-title); }
.mng-strip [aria-current] .mng-cover { box-shadow: 0 0 0 3px var(--fb-accent); }
#mng-pager { scroll-margin-top: 16px; }
.mng .mng-search { width: 100%; max-width: 420px; box-sizing: border-box; margin-bottom: 10px; }
.mng-found { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 10px; }
.mng-found:not(:empty) { margin: 0 0 14px; }
.mng .mng-found button { appearance: none; display: flex; flex-direction: column; gap: 3px; padding: 0; border: 0; background: none; color: var(--fb-title); font: inherit; text-align: left; line-height: 1.25; }
.mng-found button:hover b { text-decoration: underline; } .mng-found small { color: var(--fb-ink-2); }
.mng-turn { display: grid; grid-template-columns: 1fr auto 1fr; align-items: stretch; gap: 12px; margin: 8px 0 14px; color: var(--fb-ink-2); }
.mng-turn > span { align-self: center; text-align: center; white-space: nowrap; } .mng-turn > span b { color: var(--fb-title); font-size: 1.15rem; }
.mng .mng-turn button { appearance: none; display: flex; align-items: center; gap: 12px; min-width: 0; padding: 9px 14px; border: 1px solid var(--fb-line); border-radius: 11px; background: var(--fb-hover); color: var(--fb-title); font: inherit; text-align: left; }
.mng .mng-turn button:hover { border-color: var(--fb-accent); }
.mng .mng-turn .is-next { justify-content: flex-end; text-align: right; }
.mng-turn button i { font-style: normal; font-size: 1.7rem; line-height: 1; } .mng-turn .mng-cover { flex: 0 0 84px; width: 84px; }
.mng-turn button > span:not(.mng-cover) { min-width: 0; } .mng-turn small { display: block; color: var(--fb-ink-2); font-size: 0.8rem; } .mng-turn button b { display: block; font-size: 0.92rem; line-height: 1.25; overflow-wrap: anywhere; }
@media (max-width: 720px) { .mng-turn { grid-template-columns: 1fr 1fr; } .mng-turn > span { grid-column: 1 / -1; grid-row: 1; } .mng-turn .mng-cover { display: none; } .mng .mng-turn button { padding: 9px 10px; gap: 8px; } }
.mng-film { margin: 7px 6px 0 0; background: var(--fb-ink-2); color: var(--fb-card); }
.mng-steps { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin: 8px 0 12px; color: var(--fb-ink-2); }
.mng-steps a.mm-btn { text-decoration: none; }
.mng-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 14px; margin-top: 18px; }
.mng-facts > div { background: var(--fb-hover); border-radius: 11px; padding: 14px; }
.mng-work h4, .mng-newest h4 { margin: 0 0 8px; } .mng .mng-work .mng-months { margin: 0 0 9px; } .mng-months b { font-size: 1.5rem; line-height: 1.1; color: var(--fb-title); margin-right: 5px; }
.mng-work > div { display: grid; grid-template-columns: 5em 1fr; align-items: center; color: var(--fb-ink-2); font-size: 0.88rem; margin-top: 3px; }
.mng-work .mng-dots i { width: 20px; height: 9px; } .mng-work .mng-dots i.is-on { background: var(--fb-title); border-color: var(--fb-title); }
.mng-work p, .mng-newest p { color: var(--fb-ink-2); font-size: 0.85rem; margin-top: 7px; }
.mng-newest .mng-wall { grid-template-columns: 1fr; }
.mng-close-up { box-sizing: border-box; width: min(560px, calc(100vw - 24px)); max-height: 92vh; overflow: auto; margin: auto; padding: 0; border: 1px solid var(--fb-line); border-radius: 14px; background: var(--fb-card); color: var(--fb-ink); }
.mng-close-up::backdrop { background: rgba(0, 0, 0, 0.6); }
.mng-close-up > div { padding: 18px 20px 20px; } .mng.mng-close-up h3 { font-size: 1.35rem; line-height: 1.2; color: var(--fb-title); margin: 14px 0 6px; } .mng-close-up h4 { margin: 18px 0 8px; font-size: 1rem; color: var(--fb-title); }
.mng-close-up .mng-steps { margin: 18px 0 0; } .mng-tagline { display: flex; gap: 6px; } .mng.mng-close-up .mng-stats { margin-top: 14px; }
.mng-chips { display: flex; flex-wrap: wrap; gap: 6px; } .mng-chips span { padding: 4px 9px; border-radius: 7px; background: var(--fb-hover); font-size: 0.88rem; }
.mng-chips .is-same { background: none; box-shadow: inset 0 0 0 1.5px var(--mng-hit); color: var(--mng-hit); font-weight: 650; }
.mng { --mng-hit: var(--fb-good-text); }
.mng h2, .mng h3, .mng p { margin: 0; }
.mng button { cursor: pointer; }
.mng button:focus-visible, .mng a:focus-visible { outline: 2px solid var(--fb-accent); outline-offset: 2px; }
.mng .mng-past { border: 1px solid var(--fb-line); border-radius: 9px; padding: 9px 12px; margin: 10px 0 0; color: var(--fb-ink-2); }
.mng-past b { color: var(--fb-title); }
.mng .mng-hit { color: #fff; }
.mng-hit { display: inline-block; background: var(--mng-hit); font-size: 0.72rem; font-weight: 700; line-height: 1; padding: 4px 7px; border-radius: 5px; }
@media (prefers-color-scheme: dark) { .mng .mng-hit { color: #06281a; } }
.mng-cover { position: relative; display: block; width: 100%; aspect-ratio: 460 / 215; overflow: hidden; border-radius: 7px; background: var(--fb-hover); }
.mng-cover img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; display: block; }
.mng-cover.is-miss img { filter: grayscale(1); opacity: 0.45; }
.mng-cover-name { position: absolute; inset: 0; display: grid; place-items: center; text-align: center; padding: 6px; font-size: 0.78rem; line-height: 1.2; color: var(--fb-ink-2); overflow: hidden; }
.mng-cover.has-art .mng-cover-name { visibility: hidden; }
.mng-game, .mng-tile { position: relative; }
.mng-game > .mng-hit, .mng-tile > .mng-hit { position: absolute; left: 7px; top: 7px; pointer-events: none; }
.mng-game > .mng-hit.is-ai, .mng-tile > .mng-hit.is-ai { left: auto; right: 7px; }
.mng-game > .mng-hit.is-godot, .mng-tile > .mng-hit.is-godot { top: 32px; }   /* under "Hit": side by side they touch on a small picture */
.mng .mng-hit.is-godot { background: #2f6d9c; color: #fff; }
.mng .mng-hit.is-ai { background: #6d4fd8; color: #fff; }
.mng .mm-btn, .mng select, .mng-cover-name, .mng h5 > span { user-select: none; -webkit-user-select: none; }
.mng .mng-hit.is-plain { background: var(--fb-ink-2); color: var(--fb-card); }
.mng-cover.is-new { outline: 2px solid var(--mng-hit); outline-offset: 2px; }
.mng .mng-game > .mng-kind { color: var(--mng-hit); line-height: 1.3; }
.mng-dots { display: inline-flex; flex-wrap: wrap; gap: 4px; }
.mng-dots i { width: 10px; height: 10px; border-radius: 3px; border: 1.5px solid var(--fb-muted); box-sizing: border-box; }
.mng-dots i.is-on { background: var(--mng-hit); border-color: var(--mng-hit); }
.mng-bar { display: inline-block; width: 90px; height: 9px; border-radius: 5px; background: var(--fb-line); overflow: hidden; }
.mng-bar span { display: block; height: 100%; background: var(--mng-hit); }
.mng-says, .mng-sides { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 12px; }
.mng-says > div, .mng-sides > div { --c: var(--fb-muted); border-radius: 11px; padding: 14px; background: var(--fb-hover); border-top: 4px solid var(--c); min-width: 0; }
.mng .is-love { --c: var(--mng-hit); }
.mng .is-bad { --c: var(--fb-negative); }
.mng .is-wish { --c: var(--fb-link); }
.mng h5 { display: flex; align-items: center; gap: 8px; margin: 0 0 11px; font-size: 1rem; color: var(--fb-title); }
.mng h5 > span { font-size: 1.35rem; line-height: 1; }
.mng-says ul { list-style: none; margin: 0; padding: 0; display: grid; gap: 13px; }
.mng-says li { display: grid; grid-template-columns: 1fr auto; gap: 4px 10px; align-items: center; line-height: 1.3; }
.mng-says li > span:first-child { grid-column: 1 / -1; color: var(--fb-title); font-weight: 600; }
.mng-says small { color: var(--fb-ink-2); font-size: 0.82rem; }
.mng-says .mng-dots { order: -1; justify-self: start; }
.mng-says li > span:first-child { order: -2; }
.mng-says .mng-dots i.is-on { background: var(--c); border-color: var(--c); }
.mng-diffs { display: grid; gap: 18px; }
.mng-diff > b { display: block; color: var(--fb-title); margin: 0 0 6px; }
.mng-shots { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; margin: 0 0 8px; }
.mng-shots a { display: block; aspect-ratio: 16 / 9; border-radius: 6px; overflow: hidden; background: var(--fb-line); }
.mng-shots img { width: 100%; height: 100%; object-fit: cover; display: block; }
.mng-meter { display: grid; grid-template-columns: 9.5em minmax(0, 1fr); align-items: center; gap: 10px; color: var(--fb-ink-2); font-size: 0.85rem; margin-top: 4px; }
.mng-meter > i { height: 10px; border-radius: 5px; background: var(--fb-line); overflow: hidden; }
.mng-meter > i > i { display: block; height: 100%; border-radius: 5px; background: var(--fb-muted); }
.mng-meter.is-hit > i > i { background: var(--mng-hit); }
.mng-updates .mng-meter { grid-template-columns: 17em minmax(0, 1fr); font-size: 0.95rem; color: var(--fb-title); margin-top: 8px; }
.mng-updates .mng-meter > i { height: 18px; }
.mng-tubers { display: grid; grid-template-columns: repeat(auto-fill, minmax(170px, 1fr)); gap: 14px; }
.mng-tuber { display: flex; flex-direction: column; min-width: 0; font-size: 0.84rem; color: var(--fb-ink-2); }
.mng-video { position: relative; display: block; aspect-ratio: 16 / 9; border-radius: 9px; overflow: hidden; background: var(--fb-line); margin-bottom: 6px; }
.mng-video img { width: 100%; height: 100%; object-fit: cover; display: block; }
.mng-video > i { position: absolute; left: 50%; top: 50%; width: 42px; height: 30px; margin: -15px 0 0 -21px; border-radius: 8px; background: rgba(0, 0, 0, 0.72); }
.mng-video > i::after { content: ""; position: absolute; left: 16px; top: 8px; border-left: 12px solid #fff; border-top: 7px solid transparent; border-bottom: 7px solid transparent; }
.mng-video:hover > i { background: #e11d1d; }
.mng .mng-tuber-name { font-size: 0.95rem; font-weight: 700; color: var(--fb-title); text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mng .mng-tuber-name:hover { text-decoration: underline; }
.mng-scores { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; margin: 14px 0 0; }
.mng-score { display: flex; flex-direction: column; background: var(--fb-hover); border-radius: 10px; padding: 10px 12px; min-width: 0; }
.mng-score > span { color: var(--fb-ink-2); font-size: 0.82rem; line-height: 1.25; flex: 1; }
.mng-score > b { font-size: 1.6rem; line-height: 1.25; color: var(--fb-title); }
.mng-score small { color: var(--fb-ink-2); font-size: 0.8rem; margin-top: 5px; }
.mng-odds { position: relative; display: block; height: 9px; border-radius: 5px; background: var(--fb-line); }
.mng-odds > i { display: block; height: 100%; border-radius: 5px; background: var(--mng-hit); }
.mng-odds > u { position: absolute; top: -3px; width: 2px; height: 15px; background: var(--fb-title); }
.mng-trust { --t: var(--fb-negative); display: inline-grid; grid-template-columns: repeat(3, 1fr); gap: 4px; }
.mng-trust.is-2 { --t: var(--fb-warning); }
.mng-trust.is-3 { --t: var(--mng-hit); }
.mng-trust > i { height: 9px; border-radius: 3px; background: var(--fb-line); }
.mng-trust > i.is-on { background: var(--t); }
.mng-trusted { display: inline-flex; align-items: center; gap: 7px; margin-left: 11px; font-family: inherit; font-size: 0.8rem; font-weight: 500; color: var(--fb-ink-2); }
.mng-trusted .mng-trust { width: 42px; }
.mng-stat { display: flex; flex-direction: column; }
.mng-stat b { font-size: 1.4rem; line-height: 1.2; color: var(--fb-title); }
.mng-stat span { color: var(--fb-ink-2); font-size: 0.85rem; }
.mng .mng-hint { color: var(--fb-ink-2); font-size: 0.85rem; margin: 0 0 10px; }
.mng .mng-legend { color: var(--fb-ink-2); font-size: 0.85rem; margin: 4px 0 12px; }
.mng-filters { display: grid; grid-template-columns: max-content minmax(0, 1fr) max-content minmax(0, 1fr); align-items: center; gap: 10px 14px; padding: 10px 0 4px; }
.mng-top { background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 12px; padding: 14px; margin: 0 0 14px; }
.mng-top > p { color: var(--fb-ink-2); font-size: 0.88rem; margin: 9px 0 6px; }
.mng-fold { display: inline-block; margin-right: 18px; vertical-align: top; } .mng-fold[open] { display: block; margin: 0; }
.mng-fold > summary { cursor: pointer; color: var(--fb-link); font-size: 0.9rem; padding: 5px 0; }
.mng-switches { display: flex; flex-wrap: wrap; gap: 0 26px; }
.mng .mng-small { appearance: none; display: flex; align-items: center; gap: 9px; min-height: 36px; margin: 4px 0; padding: 4px 0; border: 0; background: none; color: var(--fb-title); font: inherit; font-size: 0.95rem; font-weight: 650; cursor: pointer; }
.mng-small > i { position: relative; width: 38px; height: 22px; border-radius: 11px; background: var(--fb-muted); }
.mng-small > i::after { content: ""; position: absolute; left: 3px; top: 3px; width: 16px; height: 16px; border-radius: 50%; background: #fff; }
.mng-small[aria-checked="true"] > i { background: var(--mng-hit); } .mng-small[aria-checked="true"] > i::after { left: 19px; }
.mng-small small { color: var(--fb-ink-2); font-size: 0.85rem; font-weight: 400; }
.mng-section + .mng-section { margin-top: 34px; }
.mng-section > h2 { font-size: 1.25rem; color: var(--fb-title); }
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
.mng-card h3 { font-size: 1.35rem; line-height: 1.2; color: var(--fb-title); }
.mng-card h3 span { color: var(--fb-muted); font-weight: 400; }
.mng-text > p { color: var(--fb-ink-2); margin-top: 5px; }
.mng-big { display: flex; align-items: baseline; gap: 9px; margin: 12px 0 6px; }
.mng-big b { font-size: 2.9rem; line-height: 1; color: var(--mng-hit); }
.mng-stats { display: grid; grid-template-columns: repeat(2, auto); justify-content: start; gap: 12px 26px; margin: 14px 0 0; }
.mng-card .mng-hint { margin: 10px 0 0; }
.mng-wall { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 14px; }
.mng-game { display: flex; flex-direction: column; min-width: 0; }
.mng-game b { font-size: 0.88rem; margin-top: 5px; color: var(--fb-title); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mng-game > span { color: var(--fb-ink-2); font-size: 0.84rem; }
.mng-more { margin-top: 12px; }
.mng-near { grid-column: 1 / -1; border-top: 1px solid var(--fb-line); padding-top: 14px; }
.mng-card h4 { margin: 0 0 8px; font-size: 1rem; color: var(--fb-title); }
.mng-card h4:has(+ p) { margin: 0; }
.mng-near p { color: var(--fb-ink-2); font-size: 0.85rem; margin: 1px 0 10px; }
.mng-about { grid-column: 1 / -1; justify-self: start; }
.mng-near-row { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.mng-tiles { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 18px 14px; }
.mng-tile h3 { font-size: 1rem; line-height: 1.25; margin-top: 7px; color: var(--fb-title); }
.mng-tile > span { color: var(--fb-ink-2); font-size: 0.86rem; }
@media (max-width: 760px) {
  .mng-card { grid-template-columns: 1fr; padding: 14px; }
  .mng-wall, .mng-near-row, .mng-tubers { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .mng-updates .mng-meter, .mng-facts { grid-template-columns: 1fr; gap: 4px; }
  .mng-facts { gap: 12px; }
}
`;
