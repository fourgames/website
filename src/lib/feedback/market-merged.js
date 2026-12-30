// The dashboard's Market section, a summary in pictures ("Right now": the niches worth
// knowing, the games breaking out, the ones to sign; the same in words folded under it), then four question tabs:
//   1. What should I make next?  two views. AI niches (market-niches.js, market-niche-gaps.js, market-niche-map.js):
//      Claude's niches from each game's store text, by the chance of a hit or by how easy they are to make against what they
//      earn, one at a time with Previous and Next, then all on one chart. Steam tags: one small-team filter; "Rising now" (tags players
//      want more of: reviews per new game and share of new reviews and players climbing, with
//      sparklines, a stage and an action); the top 25 by score
//      as bars; every tag as a dot (rivals vs hit chance, sized by reviews, brightness by review pace); a niche table whose
//      rows open a line in plain words; and the gap finder from market-gaps.js.
//   2. How is Steam doing?       its answers as tiles, when to release (day, hour, calendar), games released vs Steam's peak players (this year as a dashed pace),
//      how many new games disclose AI on their store page (by month), what new games cost (by month and price band), what's doing well right now (releases by hit index), and all of today's alerts, folded.
//   3. My game                   market-mygame.js: one of our games or an idea, with its chance, price, tags, release months and
//      rivals. From there: market-ideas.js scores an idea against the market; market-tags.js holds a
//      game's tags against the games most like it (ctx.openTags({ tags, about }) opens it on an idea's tags);
//      market-price.js shows which prices went with doing well among games like it.
//   4. Who should I sign?        market-sign.js (its own state and CSS).
// Same contract as market.js: marketTop(ctx) fills the header, marketView(ctx) returns one root that
// redraws itself. The data files come from server/steamdata/market.py.

import { signView, reach, demoTraction, trackRecord, momentum } from "./market-sign.js";
import { gapView, topPairsWith } from "./market-gaps.js";
import { ideasView } from "./market-ideas.js";
import { tagsView, openWith as openTagsWith } from "./market-tags.js";
import { priceView, priceTrends } from "./market-price.js";
import { insightsSection, saleEarly } from "./market-insights.js";
import { nicheView, nicheMarket, openNiche, NICHE_CSS } from "./market-niches.js";
import { FILMED } from "./market-niche-gaps.js";
import { VIEW_CSS } from "./market-niche-views.js";
import { myGameView } from "./market-mygame.js";

const DAY = 86400;
const PREFIX = "mkv-merged-";
const INDIE = 492;
const PRIOR = 30;          // shrinkage: as if each niche also had 30 games at the base rate
const MIN_SINGLE = 20;     // a niche needs this many games to be listed at all
const HUGE = ["Massively Multiplayer", "MMORPG", "Open World", "Open World Survival Craft", "Realistic", "Photorealistic"];
const BIG = ["Multiplayer", "Online Co-Op", "PvP", "Online PvP", "Co-op", "Third-Person Shooter", "Souls-like", "Sandbox", "Story Rich", "3D", "First-Person"];
const ADULT = ["Nudity", "Sexual Content", "NSFW", "Hentai", "Mature"];
// Tags that say how a game is sold or how players feel about it, not what it is.
const META = ["Indie", "Free to Play", "Early Access", "Replay Value", "Great Soundtrack", "Masterpiece", "Addictive", "Classic", "Beautiful", "Singleplayer", "Casual"];
// Joke and crude games (e.g. "Penis Bird") stay out of the Today box and sink to the end of the alerts.
const CRUDE = /\b(penis|dick|cock|boobs?|tits|butt|fart|poop|hentai|waifu|sex|sexy|nsfw|porn|nude|horny|manhole|wiener|weiner)\b/i;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
// The pages: [name, what it's for, its views: [id, name]]. st.tab is a view's id. "more": opened from the first view, so its
// button only shows while it's open.
const PAGES = [
  ["What should I make next?", "Niches with the best chance of a hit", [["niches", "AI niches"], ["make", "Steam tags"]]],
  ["How is Steam doing?", "When to release, what's working now", [["steam", ""]]],
  ["My game", "Its price, tags, rivals and release", [["plan", "My game"], ["ideas", "Score my idea"], ["tags", "Find my tags", "more"], ["price", "Set my price", "more"]]],
  ["Who should I sign?", "Self-published games worth a message", [["sign", ""]]],
];
const SEEN_DAYS = 30;      // the Today box forgets a seen item after this long
const F = { linux: 1, mac: 2, deckOk: 4, godot: 64, demo: 128, self: 256, ai: 512 };
const REVIEW_STEPS = [10, 50, 100];

// Plain words for jargon tags, keyed by the tag's lowercase name. Shown on a niche's card and as a
// hover title on chart labels and table rows.
const GLOSSARY = {
  "fmv": "Full-motion video: games built from filmed live-action footage.",
  "roguelite": "Runs that end on death, but some progress (unlocks, upgrades) carries over to the next run.",
  "roguelike": "Each run is new (random levels) and death sends you back to the start.",
  "action roguelike": "Fast real-time combat in short, randomly built runs that end on death.",
  "traditional roguelike": "Turn-based dungeon crawling on a grid with permanent death, like the original Rogue.",
  "roguelike deckbuilder": "Build a card deck during a run, fight with it, start over on death (like Slay the Spire).",
  "metroidvania": "A big connected map that opens up as you gain abilities (like Metroid or Castlevania).",
  "souls-like": "Hard, deliberate combat with stamina, checkpoints and losing your currency on death (like Dark Souls).",
  "immersive sim": "Systems-driven worlds where problems have many solutions (like Deus Ex or Prey).",
  "bullet heaven": "You auto-attack while hordes swarm you and you pick upgrades (like Vampire Survivors).",
  "extraction shooter": "Drop into a map, grab loot and get out alive; die and you lose what you carried (like Tarkov).",
  "cozy": "Low-stress, comforting games: no fail states, soft art, gentle goals.",
  "wholesome": "Kind, feel-good themes with nothing dark or violent.",
  "wuxia": "Chinese martial-arts heroes and chivalry in a historical setting.",
  "xianxia": "Chinese fantasy of cultivating immortal powers, with Taoist magic and sects.",
  "hobby sim": "Simulates a hobby (gardening, model building, fishing) for relaxed play.",
  "job simulator": "You do a job's tasks for fun (store clerk, mechanic, cleaner).",
  "boomer shooter": "Fast first-person shooters in the style of 90s games like Doom and Quake.",
  "collectathon": "3D platformers about collecting lots of items across levels (like Banjo-Kazooie).",
  "idler": "Progress keeps going while you wait or are away; mostly about upgrades.",
  "incremental": "Numbers go up: repeat actions to unlock bigger multipliers and new layers.",
  "clicker": "You click to earn, then buy upgrades that earn for you.",
  "4x": "Strategy about explore, expand, exploit, exterminate (like Civilization).",
  "grand strategy": "Run a whole nation over decades: economy, diplomacy and war (like Europa Universalis).",
  "visual novel": "Story told through text and character art, with choices.",
  "otome": "A story game aimed at women, about a heroine romancing male characters.",
  "dating sim": "Build relationships and romance characters.",
  "bullet hell": "Shooters where the screen fills with dense patterns of enemy bullets to dodge.",
  "shoot 'em up": "Scrolling shooters: fly and shoot waves of enemies (shmups).",
  "precision platformer": "Hard platformers that demand exact jumps and timing (like Celeste).",
  "deckbuilding": "You build a deck of cards during play and win with it.",
  "card battler": "Battles fought by playing cards.",
  "auto battler": "Set up a team, then fights play out on their own.",
  "colony sim": "Manage a group of settlers' needs, jobs and building (like RimWorld).",
  "city builder": "Plan and grow a city: zones, roads, services.",
  "base building": "Build and defend your own base.",
  "automation": "Build machines and production lines that run themselves (like Factorio).",
  "walking simulator": "Explore and take in a story with little or no challenge.",
  "lovecraftian": "Cosmic horror in the style of H.P. Lovecraft: unknowable gods and madness.",
  "solarpunk": "Hopeful futures with green technology and community.",
  "cyberpunk": "High-tech, low-life futures: megacorps, hackers and neon cities.",
  "gacha": "Pay or grind for random draws of characters or items.",
  "mahjong": "The Chinese tile-matching game, or solitaire versions of it.",
  "sokoban": "Box-pushing puzzles on a grid.",
  "match 3": "Swap tiles to line up three of a kind (like Candy Crush).",
  "hidden object": "Find listed items hidden in busy pictures.",
  "point & click": "Adventure games played by clicking on things to explore and solve puzzles.",
  "interactive fiction": "Text-driven stories you steer with choices or typed commands.",
  "crpg": "Classic computer RPGs: party, stats, dialogue, often isometric (like Baldur's Gate).",
  "jrpg": "Japanese-style RPGs: story-led, party-based, often turn-based combat.",
  "tactical rpg": "RPG battles on a grid where positioning matters (like Fire Emblem).",
  "mystery dungeon": "Turn-based, grid-based dungeon runs (like Pokémon Mystery Dungeon).",
  "musou": "One hero mowing down huge crowds of enemies (like Dynasty Warriors).",
  "spectacle fighter": "Stylish combo-driven action combat (like Devil May Cry).",
  "character action game": "Stylish combo-driven action combat (like Devil May Cry).",
  "hack and slash": "Melee combat against many enemies.",
  "beat 'em up": "Walk forward and punch your way through waves of enemies.",
  "twin stick shooter": "Move with one stick, aim with the other.",
  "tower defense": "Place towers along a path to stop waves of enemies.",
  "creature collector": "Catch, raise and battle creatures (like Pokémon).",
  "life sim": "Live a day-to-day life: work, friends, home (like The Sims or Stardew Valley).",
  "farming sim": "Grow crops and raise animals on your own farm.",
  "shop keeper": "Run a shop: stock, price and sell.",
  "time management": "Juggle tasks under time pressure (like Diner Dash).",
  "social deduction": "Find the traitor among the players (like Among Us).",
  "asymmetric vr": "One player in VR, the others on a screen, with different roles.",
  "6dof": "Six degrees of freedom: move and turn freely in every direction (like Descent).",
  "outbreak sim": "Spread or stop a disease across the world (like Plague Inc.).",
  "god game": "You play a god shaping a world and its people.",
  "real-time with pause": "Real-time combat you can pause to give orders.",
  "litrpg": "Stories where life works like an RPG: levels, stats and skills.",
  "trading card game": "Collect cards and build decks to play against others.",
  "tabletop": "Board or tabletop games played on screen.",
  "on-rails shooter": "The game moves you along a set path while you aim and shoot.",
  "rail shooter": "The game moves you along a set path while you aim and shoot.",
  "score attack": "Play for the highest score.",
  "perma death": "When a character dies, they're gone for good.",
  "voxel": "Worlds built out of small cubes (like Minecraft).",
  "intentionally awkward controls": "Clumsy controls on purpose, for comedy (like Octodad).",
  "desktop companion": "Sits on your desktop while you do other things.",
  "falling blocks": "Pieces fall and you fit them together (like Tetris).",
  "organizing": "Calm games about sorting and tidying things into place (like Unpacking).",
  "boss rush": "A run of boss fights with little in between.",
  "arena shooter": "Fast multiplayer shooters in small arenas (like Quake III).",
  "hero shooter": "Team shooters with characters who each have special powers (like Overwatch).",
  "looter shooter": "Shoot enemies to collect ever-better guns and gear (like Borderlands).",
  "dungeon crawler": "Explore dungeons, fight monsters, collect loot.",
  "cleaning": "Calm games about washing and tidying (like PowerWash Simulator).",
  "rhythm": "Press buttons in time with music.",
};
export const glossary = (name) => GLOSSARY[String(name || "").trim().toLowerCase()] || null;

// ---------------------------------------------------------------------------
// Plain helpers (no DOM): also used by the smoke test
// ---------------------------------------------------------------------------

const num = (n) => n == null || !Number.isFinite(n) ? "–" : Math.round(n).toLocaleString("en-US");
const short = (n) => n == null ? "–" : n >= 1e6 ? `${+(n / 1e6).toFixed(1)} million` : num(n);
const fmtK = (n) => n == null || !Number.isFinite(n) ? "–" : Math.abs(n) < 1000 ? String(Math.round(n)) : Math.abs(n) < 1e6 ? `${+(n / 1000).toFixed(Math.abs(n) < 1e4 ? 1 : 0)}k` : `${+(n / 1e6).toFixed(1)}M`;
const pct = (x, d = 0) => x == null || !Number.isFinite(x) ? "–" : `${(x * 100).toFixed(d)}%`;
const times = (x) => x == null || !Number.isFinite(x) ? "–" : `×${x.toFixed(x >= 10 ? 0 : 1)}`;
const usd = (n) => n >= 1e6 ? `$${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}k` : `$${Math.round(n)}`;
const money = (c) => c == null ? "–" : c === 0 ? "Free" : `$${(c / 100).toFixed(c % 100 ? 2 : 0)}`;
const plural = (n, w, ws = w + "s") => `${num(n)} ${n === 1 ? w : ws}`;
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const dayDate = (d) => { const t = new Date(d * DAY * 1000); return `${MONTHS[t.getUTCMonth()]} ${t.getUTCDate()}, ${t.getUTCFullYear()}`; };
const dayShort = (d) => { const t = new Date(d * DAY * 1000); return `${MONTHS[t.getUTCMonth()]} ${t.getUTCDate()}`; };
export const isJoke = (name) => CRUDE.test(name || "");

// "1 in 4": a share said the way people say it.
export function oneIn(p) {
  if (p == null) return "–";
  if (p >= 0.5) return p >= 0.7 ? "most" : "more than half";
  if (p <= 0) return "none";
  return `1 in ${Math.max(2, Math.round(1 / p))}`;
}
// How sure: by how many games the number stands on.
export function confidence(n) { return n >= 100 ? "solid" : n >= 40 ? "likely" : "thin data"; }
// A rough 90% range for a shrunk rate (as a fraction; ×100 for percentage points).
export const spread = (p, n) => 1.64 * Math.sqrt(Math.max(p * (1 - p), 0.0001) / (n + PRIOR));
// "likely · ±7 pts": the word and the range together.
export const sureLabel = (p, n) => `${confidence(n)} · ±${Math.max(1, Math.round(spread(p, n) * 100))} pts`;
// A tag's releases as a share of Steam's, against a year ago.
function growthWords(supply) {
  if (supply == null) return "no year-ago count";
  if (supply >= 2) return "releases growing much faster than Steam's: many more rivals";
  if (supply >= 1.15) return "releases growing faster than Steam's: more rivals";
  if (supply >= 0.87) return "releases growing with Steam's";
  if (supply >= 0.6) return "releases growing slower than Steam's: fewer rivals";
  return "releases falling behind Steam's: fewer rivals";
}
const growthDir = (supply) => supply == null ? 0 : supply >= 1.1 ? 1 : supply <= 0.9 ? -1 : 0;
// An upcoming game's release date from its day number, as precise as the store's kind of date says.
// `kind` (release_display) is "date_full", "date_month", "date_quarter" or "date_year": never shown as is.
function releaseText(day, kind) {
  if (day == null) return kind && !String(kind).startsWith("date_") ? String(kind).toLowerCase() : "no date yet";
  const t = new Date(day * DAY * 1000), y = t.getUTCFullYear();
  if (kind === "date_year") return `sometime in ${y}`;
  if (kind === "date_quarter") return `Q${Math.floor(t.getUTCMonth() / 3) + 1} ${y}`;
  if (kind === "date_month") return `${MONTHS[t.getUTCMonth()]} ${y}`;
  return dayDate(day);
}

const tagSets = (tagNames) => {
  const byName = new Map(Object.entries(tagNames || {}).map(([id, n]) => [n.trim().toLowerCase(), Number(id)]));
  const ids = (list) => new Set(list.map((n) => byName.get(n.toLowerCase())).filter((x) => x != null));
  return { big: ids([...HUGE, ...BIG]), adult: ids(ADULT), meta: ids(META), byName };
};

// --- 1. Niches from trends.json -------------------------------------------------

// Every tag with a hit rate, best first. trends.hitRate (server files with hitBasis "revenue"): the
// share of its paid games in the top 10% of their release fortnight by estimated revenue (free games
// left out), already pulled toward Steam's rate (as if the tag also had `priorGames` average games),
// so a tag with a handful of games can't top the list. The opportunity score: each signal as a
// percentile among the listed tags (0 = worst, 1 = best), mixed by these weights, then cut by up to
// 30% for a tag that stands on fewer than 100 games. growth is demand growth (trends.demand: the tag's
// share of new reviews and of players against the weeks before), never releases: more rivals can only
// lower a score (quiet).
export const SCORE_WEIGHTS = { hit: 0.4, typical: 0.25, quiet: 0.2, growth: 0.15 };
export const SCORE_TEXT = "Score 0–100: how a tag ranks against the others on hit chance (40%), what a typical paid game earns (25%), how few new games it gets (20%) and rising demand (15%: its share of new reviews and players), cut by up to 30% when it rests on fewer than 100 games.";
const SIGNAL_WORDS = { hit: "hit chance", typical: "earnings per game", quiet: "few rivals", growth: "rising demand" };
const SIGNAL_WEAK = { hit: "a low hit chance", typical: "low earnings per game", quiet: "crowding", growth: "falling demand" };
// A tag's typical and top-10% game: estimated lifetime revenue (dollars), or reviews in older files.
const typicalOf = (r) => r.medianRevenue ?? r.medianReviews;
const topOf = (r) => r.topRevenue ?? r.topReviews;
const isMoney = (r) => r.medianRevenue != null;
const typFmt = (r, v) => v == null ? "–" : isMoney(r) ? usd(v) : `${fmtK(v)} reviews`;
// Demand growth in words (trends.demand: share of new reviews and players, now against the weeks before).
function demandWords(d) {
  if (d == null) return "demand not known yet (needs two weeks of daily data)";
  if (d >= 1.5) return `players want much more of it (${times(d)} its share of new reviews and players)`;
  if (d >= 1.1) return `players want more of it (${times(d)} its share of new reviews and players)`;
  if (d > 0.9) return "demand steady";
  return `players want less of it (${times(d)} its share of new reviews and players)`;
}
const demandDir = (d) => d == null ? 0 : d >= 1.1 ? 1 : d <= 0.9 ? -1 : 0;

function percentiler(values) {
  const s = values.filter((v) => v != null && Number.isFinite(v)).sort((a, b) => a - b);
  return (v) => {
    if (v == null || !Number.isFinite(v) || !s.length) return 0.5;
    let lo = 0, hi = 0;
    for (const x of s) { if (x < v) lo++; else if (x === v) hi++; }
    return s.length === 1 ? 0.5 : (lo + (hi - 1) / 2) / (s.length - 1);
  };
}

export function opportunityScores(rows) {
  const pHit = percentiler(rows.map((r) => r.hitRate)), pTyp = percentiler(rows.map(typicalOf));
  const pCrowd = percentiler(rows.map((r) => r.releases)), pGrow = percentiler(rows.map((r) => r.demand));
  return rows.map((r) => {
    const parts = { hit: pHit(r.hitRate), typical: pTyp(typicalOf(r)), quiet: 1 - pCrowd(r.releases), growth: pGrow(r.demand) };
    const sure = 0.7 + 0.3 * clamp(r.hitGames / 100);
    const raw = Object.entries(SCORE_WEIGHTS).reduce((s, [k, w]) => s + w * parts[k], 0);
    const strong = Object.keys(parts).filter((k) => parts[k] >= 0.75).sort((a, b) => parts[b] - parts[a]);
    const weak = Object.keys(parts).filter((k) => parts[k] <= 0.25).sort((a, b) => parts[a] - parts[b]);
    const list = (ks, words) => ks.map((k) => words[k]).join(ks.length > 2 ? ", " : " and ").replace(/, ([^,]*)$/, " and $1");
    const why = strong.length
      ? `Strong on ${list(strong.slice(0, 3), SIGNAL_WORDS)}${weak.length ? `; held back by ${list(weak.slice(0, 2), SIGNAL_WEAK)}` : ""}${sure < 0.85 ? "; few games to judge by" : ""}.`
      : weak.length ? `Middling; held back by ${list(weak.slice(0, 2), SIGNAL_WEAK)}.` : "Middling on every count.";
    return { ...r, parts, score: Math.round(100 * raw * sure), why };
  });
}

export function rankNiches(trends, tagNames, { small = true, sort = "best" } = {}) {
  const s = tagSets(tagNames);
  const rows = opportunityScores((trends.tags || []).filter((r) => r.hitRate != null && r.hitGames >= MIN_SINGLE && !s.meta.has(r.tag) && !s.adult.has(r.tag) && (!small || !s.big.has(r.tag)))
    .map((r) => ({ ...r, conf: confidence(r.hitGames), sure: sureLabel(r.hitRate, r.hitGames), range: spread(r.hitRate, r.hitGames), lift: r.hitLift ?? r.hitRate / trends.baseHitRate, dir: growthDir(r.supply), ddir: demandDir(r.demand) })));
  const thinLast = (a, b) => (a.conf === "thin data") - (b.conf === "thin data");
  const by = {
    best: (a, b) => b.score - a.score || b.hitRate - a.hitRate,
    // Quiet only among niches that beat Steam's hit rate by half: a quiet tag nobody plays isn't news.
    quiet: (a, b) => (b.lift >= 1.5) - (a.lift >= 1.5) || thinLast(a, b) || a.releases - b.releases,
  }[sort] || ((a, b) => b.score - a.score);
  return rows.sort(by);
}

// --- 1b. The gap finder, from games.json ------------------------------------------

export function unpackGames(file) {
  const col = Object.fromEntries(file.columns.map((c, i) => [c, i]));
  const top = file.topTags || 5;
  return file.rows.map((r) => {
    const tags = r[col.tags] || [];
    return {
      appid: r[col.appid], name: r[col.name], day: r[col.day], price: r[col.price] || 0, reviews: r[col.reviews] || 0,
      pos: r[col.pos], top: tags.slice(0, top), indie: tags.includes(INDIE), flags: r[col.flags] || 0, hit: r[col.hit],
      earn: col.earn != null ? r[col.earn] ?? null : null, rev: col.rev != null ? r[col.rev] ?? null : null,
      langs: r[col.langs] || 0, demo: !!((r[col.flags] || 0) & 128), deck: !!((r[col.flags] || 0) & 4),
    };
  });
}

// How fast each tag's newest games are collecting reviews: for games out 2 weeks to 3 months,
// reviews per month since release; the tag's "typical pace" is the geometric-style mean of
// (1 + reviews a month), minus 1, so one viral game can't carry it. `ratio`: against all of Steam's
// new games the same way. Needs PACE_MIN games. (trends.demand, the share of new reviews against the
// window before, needs a few days of daily history; it shows in the tooltip once it exists.)
export const PACE_MIN = 8;
export function tagReviewPace(list, today, { from = 14, to = 90 } = {}) {
  const acc = new Map();
  let all = 0, allN = 0;
  for (const g of list) {
    const age = today - g.day;
    if (age < from || age > to) continue;
    const v = Math.log1p((g.reviews / age) * 30.4);
    all += v; allN++;
    for (const t of g.top) { const e = acc.get(t); if (e) { e.s += v; e.n++; } else acc.set(t, { s: v, n: 1 }); }
  }
  const base = allN ? Math.expm1(all / allN) : 0;
  const out = new Map();
  for (const [t, e] of acc) if (e.n >= PACE_MIN) { const rate = Math.expm1(e.s / e.n); out.set(t, { rate, n: e.n, ratio: base > 0 ? rate / base : null }); }
  return { base, tags: out };
}
// A dot's pace level: 0 (slower than Steam's typical new game) up to 3 (2.5× or faster).
export const paceLevel = (ratio) => ratio == null ? 0 : ratio >= 2.5 ? 3 : ratio >= 1.5 ? 2 : ratio >= 0.9 ? 1 : 0;
// How solid a dot is by pace level: slow tags fade back, the fastest are fully lit. No outline, so a
// crowded corner stays readable (the earlier yellow rings turned it into one blob).
export const PACE_OPACITY = [0.2, 0.45, 0.75, 1];
const PACE_WORDS = [
  "Faint: reviews come in slower than for a typical new Steam game",
  "Light: about as fast as a typical new Steam game",
  "Strong: 1.5 to 2.5 times as fast",
  "Solid: 2.5 times as fast or faster",
];

// --- 1c. Rising now: what players want more of, from growth.json's monthly counts -------------

// Tags whose new games are wanted more and more: `perGame`, reviews per new release against Steam's
// (the last 3 full months against the 12 before; both sides pulled toward Steam's average as if they
// had K more average games, so one big game can't make ×30), and, once the server has two weeks of
// daily data, `demand` (trends.demand: the tag's share of new reviews and of players against the
// weeks before). `rise` is their geometric mean; a tag needs ×RISE_RULES.minRise to be listed, its new
// games must still get RISE_RULES.minRev × the reviews of an average new game, and its paid games must
// earn a hit at least as often as Steam's (trends.hitRate). More releases never help: they only lower
// reviews per release, and they decide the stage (how crowded it is).
// `top2`: the share of those reviews that its two biggest new games hold (from games.json, when
// given): at 70%+ one or two big releases make the tag look good, and it's left out.
// Stage, so "Early" means a small, young rush a small team can still join:
//   early:   under 0.5% of releases, the release rise only started lately (under ×2.5 against the
//            12 months before that), and not a big build (the HUGE/BIG lists);
//   late:    1.5%+ of all releases: the rush has arrived;
//   crowded: everything between.
export const RISE_MIN_GAMES = 12;
export const RISE_RULES = { earlyShare: 0.005, earlyStarted: 2.5, lateShare: 0.015, fewBig: 0.7, minRise: 1.2, minRev: 0.8 };
export function risingNow(growth, trends, tagNames, { small = true, limit = 8, games = null } = {}) {
  if (!growth?.tags || !growth.total?.m || !trends?.tags) return [];
  const T = growth.total.m, TR = growth.total.mr || [], n = T.length;
  const full = growth.monthDone > 0 && growth.monthDone < 1 ? n - 1 : n; // months before `full` are complete
  const sum = (a, i, j) => { let s = 0; for (let k = Math.max(0, i); k < j; k++) s += a[k] || 0; return s; };
  const now = [full - 3, full], before = [full - 15, full - 3], prior = [full - 27, full - 15];
  const tNow = sum(T, ...now), tBefore = sum(T, ...before), tPrior = sum(T, ...prior);
  if (!tNow || !tBefore) return [];
  const revAll = sum(TR, ...now) / tNow, revAllBefore = sum(TR, ...before) / tBefore;
  const s = tagSets(tagNames), base = trends.baseHitRate, tm = new Map(trends.tags.map((r) => [r.tag, r]));
  const K = 4;
  const months = (growth.months || []).slice(Math.max(0, full - 24), full);
  const conc = games ? newGameReviews(games, growth, full) : null;
  const out = [];
  for (const [id, g] of Object.entries(growth.tags)) {
    const tag = Number(id), tr = tm.get(tag), big = s.big.has(tag);
    if (!tr || tr.hitRate == null || tr.hitRate < base || tag === INDIE || s.meta.has(tag) || s.adult.has(tag) || (small && big)) continue;
    const m = g.m || [], mr = g.mr || [];
    const cNow = sum(m, ...now), cBefore = sum(m, ...before), cPrior = sum(m, ...prior);
    if (cNow < RISE_MIN_GAMES || !revAll || !revAllBefore) continue;
    const shareNow = cNow / tNow, shareBefore = cBefore / tBefore, sharePrior = tPrior ? cPrior / tPrior : 0;
    const mult = (cNow + K) / (shareBefore * tNow + K);
    const started = (cBefore + K) / (sharePrior * tBefore + K);
    // Reviews per release against Steam's, now and the year before (the same age gap on both sides, so it cancels).
    const revRatio = ((sum(mr, ...now) + K * revAll) / (cNow + K)) / revAll;
    const revBefore = ((sum(mr, ...before) + K * revAllBefore) / (cBefore + K)) / revAllBefore;
    const perGame = revRatio / revBefore;
    const parts = [perGame, tr.demand].filter((x) => x != null && Number.isFinite(x) && x > 0);
    const rise = Math.exp(parts.reduce((a, x) => a + Math.log(x), 0) / parts.length);
    if (rise < RISE_RULES.minRise || revRatio < RISE_RULES.minRev) continue;
    const c = conc?.get(tag);
    const top2 = c && c.total >= 50 ? (c.top[0].reviews + (c.top[1]?.reviews || 0)) / c.total : null;
    // Carried by one or two big releases (e.g. a famous studio's game): a big-release story, not a
    // niche to join, so it stays off the list.
    if (top2 != null && top2 >= RISE_RULES.fewBig) continue;
    const stage = shareNow >= RISE_RULES.lateShare ? "late"
      : shareNow < RISE_RULES.earlyShare && started < RISE_RULES.earlyStarted && !big ? "early" : "crowded";
    // The line: reviews per new game against Steam's, month by month (pulled toward Steam's by K games).
    const spark = [];
    for (let i = Math.max(0, full - 24); i < full; i++) {
      const avg = T[i] ? (TR[i] || 0) / T[i] : 0;
      spark.push(avg > 0 ? (((mr[i] || 0) + K * avg) / ((m[i] || 0) + K)) / avg : 1);
    }
    const x = mult >= 10 ? String(Math.round(mult)) : mult.toFixed(1).replace(/\.0$/, "");
    const words = `New games here get ${times(revRatio)} the reviews of an average new game, ${times(perGame)} the year before`
      + (tr.demand != null ? `; its share of new reviews and players is ${times(tr.demand)} the weeks before` : "")
      + `. ${oneIn(tr.hitRate)} paid games earn a hit. ${pct(shareNow, 1)} of new releases (${x}× its share a year before).`;
    out.push({ tag, name: tr.name || g.name, cNow, cBefore, shareNow, shareBefore, mult, started, revRatio, perGame, demand: tr.demand ?? null, rise, top2, big, stage, hitRate: tr.hitRate, lift: tr.hitRate / base, releases: tr.releases, hitGames: tr.hitGames, spark, months, words });
  }
  // Best chances first: Early, then Getting crowded, then Late, each by how fast demand rises. `limit`
  // caps the Early + crowded rows and, separately, the Late ones (shown folded away).
  out.sort((a, b) => STAGE_ORDER[a.stage] - STAGE_ORDER[b.stage] || b.rise - a.rise || b.hitRate - a.hitRate);
  return [...out.filter((r) => r.stage !== "late").slice(0, limit), ...out.filter((r) => r.stage === "late").slice(0, limit)];
}
export const STAGE_ORDER = { early: 0, crowded: 1, late: 2 };

// Per tag: the reviews of games released in the 3 full months risingNow looks at, and its biggest two.
function newGameReviews(games, growth, full) {
  const dayOf = (ym) => { const [y, m] = String(ym).split("-").map(Number); return Date.UTC(y, m - 1, 1) / 1000 / DAY; };
  const ms = growth.months || [];
  if (!ms[full - 3]) return null;
  const a = dayOf(ms[full - 3]), b = ms[full] ? dayOf(ms[full]) : Infinity;
  const out = new Map();
  for (const g of games) {
    if (g.day < a || g.day >= b) continue;
    for (const t of g.top) {
      let e = out.get(t);
      if (!e) out.set(t, e = { total: 0, top: [] });
      e.total += g.reviews;
      if (e.top.length < 2 || g.reviews > e.top[1].reviews) { e.top.push({ name: g.name, reviews: g.reviews }); e.top.sort((x, y) => y.reviews - x.reviews); e.top.length = Math.min(2, e.top.length); }
    }
  }
  return out;
}

// What to do about a rising tag, in one short line. `pair`: the best tag pair containing it, from the
// gap finder (topPairsWith in market-gaps.js), for the "find an angle" hint.
export function riseAction(row, pair) {
  if (row.stage === "early") return { lead: "Get in now:", rest: "players want more, and few are making it yet." };
  if (row.stage === "late") return { lead: "Only with a clear twist:", rest: "the rush has arrived." };
  return pair
    ? { lead: "Move fast or find an angle:", rest: `${row.name} + ${pair.other}`, pair }
    : { lead: "Move fast or find an angle:", rest: "no tag pair clearly beats it yet, so the twist is yours to find." };
}

// --- Leads for the Today box (the full "who to sign" view lives in market-sign.js) ----------

export function unpackUpcoming(file) {
  const col = Object.fromEntries(file.columns.map((c, i) => [c, i]));
  return file.rows.map((r) => ({
    appid: r[col.appid], name: r[col.name], day: r[col.day], display: r[col.display], price: r[col.price],
    tags: r[col.tags] || [], flags: r[col.flags] || 0, langs: r[col.langs], devs: r[col.devs] || [], pubs: r[col.pubs] || [],
    devGames: r[col.devGames] || 0, devBest: r[col.devBest] || 0, devReviews: r[col.devReviews] || 0, pubGames: r[col.pubGames] || 0,
    // Newer files: the best other game's estimated revenue, the languages, and the demo's traction.
    devBestRev: col.devBestRev != null ? r[col.devBestRev] ?? null : null, langList: col.langList != null ? r[col.langList] ?? null : null,
    demoPlayers: col.demoPlayers != null ? r[col.demoPlayers] ?? null : null, demoPeak: col.demoPeak != null ? r[col.demoPeak] ?? null : null,
    demoReviews: col.demoReviews != null ? r[col.demoReviews] ?? null : null, demoPos: col.demoPos != null ? r[col.demoPos] ?? null : null,
  }));
}

function hotTag(tags, hot) {
  let best = null;
  for (const t of tags.slice(0, 5)) { const r = hot.get(t); if (r && r.lift >= 1.4 && (!best || r.lift > best.lift)) best = r; }
  return best;
}
const hotMap = (trends) => new Map((trends?.tags || []).filter((r) => r.hitRate != null && r.tag !== INDIE).map((r) => [r.tag, { tag: r.tag, name: r.name, lift: r.hitLift, rate: r.hitRate }]));

// Upcoming games, the ones worth a message first. "self": no outside publisher; "label": a small one
// (1–2 games); "published": a real publisher (3+ games). Joke games are left out.
export function upcomingLeads(list, trends, today, { godotOnly = true, tagNames = {} } = {}) {
  const hot = hotMap(trends), adult = tagSets(tagNames).adult;
  return list.filter((g) => (!godotOnly || g.flags & F.godot) && !isJoke(g.name) && !g.tags.some((t) => adult.has(t))).map((g) => {
    const deal = g.flags & F.self || !g.pubGames ? "self" : g.pubGames <= 2 ? "label" : "published";
    const until = g.day == null ? null : g.day - today;
    const exact = g.display === "date_full" || g.display === "date_month";
    const tag = hotTag(g.tags, hot);
    const demo = !!(g.flags & F.demo);
    const traction = demoTraction({ ...g, demo });
    let score = { self: 30, label: 14, published: 0 }[deal] + (g.flags & F.godot ? 20 : 0);
    score += until == null ? 1 : until < -30 ? 0 : !exact ? 4 : until <= 30 ? 15 : until <= 120 ? 12 : until <= 270 ? 8 : 4;
    if (tag) score += Math.min(15, (tag.lift - 1) * 10);
    // The studio's best other game (by what it earned when the files say), and how many play the demo.
    score += g.devGames ? 15 * trackRecord(g) : 0;
    score += 15 * traction.t;
    const who = `${deal === "self" ? "Self-published" : deal === "label" ? "Small-label" : "Published"}${g.flags & F.godot ? " Godot" : ""} game`;
    const when = until == null ? (demo ? "no date yet, but a demo is out" : "no date yet")
      : until < 0 ? `its date (${dayShort(g.day)}) just passed: still coming`
      : !exact ? `planned for ${releaseText(g.day, g.display)}`
      : until === 0 ? "out today" : until <= 60 ? `out in ${plural(until, "day")} (${dayShort(g.day)})` : `out ${releaseText(g.day, g.display)}`;
    const parts = [`${who}, ${when}`];
    if (tag) parts.push(`in ${tag.name}, where ${oneIn(tag.rate)} recent paid games earned a hit`);
    if (g.devBest >= 50) parts.push(`the studio's best game ${g.devBestRev != null ? `earned about ${usd(g.devBestRev)} (estimate)` : `has ${num(g.devBest)} reviews`}`);
    else if (!g.devGames) parts.push("the studio's first game");
    if (traction.words && (until != null || traction.t !== 0.35)) parts.push(traction.words);
    return { ...g, deal, until, tag, demo, score: Math.round(score), reason: parts.join("; ") + "." };
  }).sort((a, b) => (a.deal === "published") - (b.deal === "published") || b.score - a.score);
}

// Released self-published (or small-label) Godot games: well liked, still selling, but not reaching
// many players yet. The room to grow is the share of Steam's players it can't reach yet (reach() in
// market-sign.js: languages, Mac, Linux, Deck), the momentum its reviews and players in the last 28 days.
export function releasedLeads(godot, today, tagNames = {}) {
  const adult = tagSets(tagNames).adult;
  return godot.filter((g) => !g.comingSoon && g.day != null && today - g.day <= 730 && g.reviews >= 10 && g.pos != null && g.pos >= 75
    && (g.selfPublished || g.publisherGames <= 2) && !isJoke(g.name) && !(g.tags || []).some((t) => adult.has(t))).map((g) => {
    const trust = clamp(Math.log10(g.reviews + 1) / 2);
    const r = reach(g), gaps = r.items.map((x) => x.label);
    const age = today - g.day, move = momentum(g);
    let score = 25 * clamp((g.pos - 75) / 20) * trust;
    score += 10 * clamp(1 - Math.log10(Math.max(g.reviews, 10)) / Math.log10(5000));
    score += 25 * clamp(r.share / 0.4) * trust;
    score += 20 * move;
    score += age <= 180 ? 10 : age <= 365 ? 5 : 0;
    score += g.selfPublished ? 10 : 4;
    const lately = g.gain28 ? `, +${num(g.gain28)} reviews in the last 28 days` : g.gain28 === 0 ? ", no new reviews in 28 days" : "";
    const reason = `${g.selfPublished ? "Self-published" : "On a small label"}, ${g.pos}% positive from ${num(g.reviews)} reviews${lately}, out for ${age < 60 ? plural(age, "day") : `${Math.round(age / 30.4)} months`}`
      + (gaps.length ? `, but ${gaps.join(", ")}: room to reach more players.` : ": well liked, still a small audience.");
    return { ...g, score: Math.round(score), reason };
  }).sort((a, b) => b.score - a.score);
}

// --- 3. Steam's growth, releases and alerts ------------------------------------------

export function steamGrowth(g, minReviews = 10) {
  if (!g?.users?.y) return null;
  const first = Math.max(g.years.indexOf(2018), g.users.y.findIndex((v) => v != null));
  if (first < 0) return null;
  const last = g.years.length - 1;
  const partial = g.yearDone > 0 && g.yearDone < 1;
  const paced = (xs) => xs.map((n, i) => n == null ? null : i === last && partial ? n / g.yearDone : n).slice(first);
  const rel = paced(g.total.y);
  // Games that reached `minReviews` reviews (growth.json total.q; missing in older files).
  const qRaw = g.total.q?.[String(minReviews)];
  const q = Array.isArray(qRaw) && qRaw.length === g.years.length && qRaw[first] ? paced(qRaw) : null;
  const users = g.users.y.slice(first);
  const years = g.years.slice(first);
  const idx = (xs) => xs.map((v) => v == null ? null : (v / xs[0]) * 100);
  const lastUsers = users.filter((v) => v != null).at(-1);
  const gr = rel.at(-1) / rel[0], ur = lastUsers / users[0], per = ur / gr;
  // One short line; the chart under it shows the rest.
  const sentence = per < 0.95 ? `Since ${years[0]}, games grew ${times(gr)} and players ${times(ur)}: about ${pct(1 - per)} fewer players per new game.`
    : per > 1.05 ? `Since ${years[0]}, players grew ${times(ur)} and games ${times(gr)}: about ${pct(per - 1)} more players per new game.`
    : `Since ${years[0]}, players and games grew about as fast as each other.`;
  return { years, rel, users, relIdx: idx(rel), usersIdx: idx(users), gr, ur, per, sentence, partial, sofar: g.total.y.at(-1),
    q, qIdx: q ? idx(q) : null, qMin: minReviews, qSofar: q ? qRaw.at(-1) : null };
}

// The share of each month's new games whose store page has an AI Generated Content Disclosure
// (growth.json ai). Months with fewer than AI_MIN_READ games read are left out (null): the collector
// reads store pages slowly, newest first, and a handful of games makes a noisy share.
const AI_MIN_READ = 30;
export function aiShare(g, from = "2024-01") {
  const a = g?.ai;
  if (!a?.mRead || !g.months) return null;
  const start = Math.max(0, g.months.indexOf(from));
  // The current month is still going: its few games so far would make a jumpy last point.
  const end = g.monthDone > 0 && g.monthDone < 0.5 ? g.months.length - 1 : g.months.length;
  const share = (k, read) => (i) => a[read][i] >= AI_MIN_READ ? a[k][i] / a[read][i] : null;
  const idx = [...Array(end - start).keys()].map((i) => i + start);
  const all = idx.map(share("m", "mRead")), top = idx.map(share("mq", "mqRead"));
  if (!all.some((v) => v != null)) return null;
  const sum = (k) => idx.reduce((t, i) => t + (a[k][i] || 0), 0);
  const released = idx.reduce((t, i) => t + (g.total?.m?.[i] || 0), 0);
  const first = all.findIndex((v) => v != null), last = all.findLastIndex((v) => v != null);
  const label = (m) => { const [y, mo] = m.split("-"); return `${MONTHS[Number(mo) - 1]} ${y}`; };
  const lastTop = top.findLastIndex((v) => v != null);
  const sentence = `${pct(all[last])} of the games released in ${label(g.months[idx[last]])} say on their store page that they use AI`
    + (first < last ? `, against ${pct(all[first])} in ${label(g.months[idx[first]])}` : "") + "."
    + (lastTop >= 0 ? ` Among the games that reached ${a.minReviews || 10}+ reviews (the ones players found) it's ${pct(top[lastTop])}.` : "");
  return {
    labels: idx.map((i) => label(g.months[i])), all, top, sentence, minReviews: a.minReviews || 10,
    disclosed: idx.map((i) => a.m[i]), read: idx.map((i) => a.mRead[i]),
    topDisclosed: idx.map((i) => a.mq[i]), topRead: idx.map((i) => a.mqRead[i]),
    readTotal: sum("mRead"), released, from: label(g.months[start]),
  };
}

// Per week of the year (growth.json launchWeeks): releases per year, and the share of paid games
// launched that week that became a top earner of their release year (the top 20% by estimated revenue).
// If the week didn't matter, every week would sit at 20%. Weeks with under LAUNCH_MIN_PAID paid games
// are left out. Labels are each week's Thursday in the newest year counted.
const LAUNCH_MIN_PAID = 100;
export function launchWeeks(g) {
  const lw = g?.launchWeeks;
  if (!lw?.paid || lw.paid.reduce((a, b) => a + b, 0) < 52 * LAUNCH_MIN_PAID) return null;
  const year = lw.years.at(-1);
  // Each week's Thursday: it always falls in the week's own month and year (week 1's Monday can be in December).
  const jan4 = Date.UTC(year, 0, 4), thursday = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7 - 3) * DAY * 1000;
  const labels = lw.paid.map((_, w) => { const t = new Date(thursday + w * 7 * DAY * 1000); return `${MONTHS[t.getUTCMonth()]} ${t.getUTCDate()}`; });
  const share = lw.paid.map((p, w) => p >= LAUNCH_MIN_PAID ? lw.top[w] / p : null);
  // Three weeks together (wrapping around the year), for the shape under the week-to-week noise.
  const smooth = share.map((_, w) => {
    const ks = [w - 1, w, w + 1].map((k) => (k + 52) % 52);
    const p = ks.reduce((t, k) => t + lw.paid[k], 0);
    return p >= LAUNCH_MIN_PAID ? ks.reduce((t, k) => t + lw.top[k], 0) / p : null;
  });
  const perYear = lw.n.map((n, w) => lw.seenYears[w] ? n / lw.seenYears[w] : null);
  const range = labels.map((_, w) => {
    const mon = new Date(thursday + (w * 7 - 3) * DAY * 1000), sun = new Date(thursday + (w * 7 + 3) * DAY * 1000);
    const m1 = MONTHS[mon.getUTCMonth()], m2 = MONTHS[sun.getUTCMonth()];
    return m1 === m2 ? `${m1} ${mon.getUTCDate()}–${sun.getUTCDate()}` : `${m1} ${mon.getUTCDate()} – ${m2} ${sun.getUTCDate()}`;
  });
  const base = lw.topShare || 0.2;
  const ranked = share.map((v, w) => [v, w]).filter(([v]) => v != null).sort((a, b) => a[0] - b[0]);
  const worst = ranked.slice(0, 3);
  // Best weeks by the three weeks together, so a lone lucky week doesn't win and a week's slip either way
  // still lands somewhere good. A week next to one already picked is skipped: it's the same stretch.
  const best = [];
  smooth.map((v, w) => [v, w]).filter(([v, w]) => v != null && share[w] != null).sort((a, b) => b[0] - a[0] || share[b[1]] - share[a[1]])
    .forEach(([, w]) => { if (best.length < 3 && !best.some(([, b]) => Math.min((w - b + 52) % 52, (b - w + 52) % 52) <= 1)) best.push([share[w], w]); });
  const wk = ([v, w]) => `${range[w]} (${pct(v)})`;
  const item = ([v, w]) => ({ week: w + 1, range: range[w], share: v, around: smooth[w], top: lw.top[w], paid: lw.paid[w], perYear: perYear[w] });
  const busy = perYear.map((v, w) => [v, w]).filter(([v]) => v != null).sort((a, b) => a[0] - b[0]);
  const sentence = `Paid games launched ${wk(worst[0])} became top earners least often, against ${pct(base)} if the week made no difference; then ${wk(worst[1])} and ${wk(worst[2])}. `
    + `The best weeks are only a little above normal (${best.map(([, w]) => `${range[w]} ${pct(smooth[w])}`).join(", ")}), which is close to chance: any normal week away from holidays does about as well.`;
  const busySentence = `The busiest week is ${labels[busy.at(-1)[1]]} (${num(busy.at(-1)[0])} new games a year), the quietest ${labels[busy[0][1]]} (${num(busy[0][0])}).`;
  // Per calendar month of the release date (older files have no months: null).
  const mo = lw.months ? MONTHS.map((_, m) => ({
    share: lw.months.paid[m] >= LAUNCH_MIN_PAID ? lw.months.top[m] / lw.months.paid[m] : null,
    median: lw.months.median[m], paid: lw.months.paid[m], top: lw.months.top[m], perYear: lw.months.n[m] / lw.years.length,
  })) : null;
  // Per day of the week, Monday first (older files have none: null).
  const wd = lw.weekdays, wdTotal = wd ? wd.n.reduce((a, b) => a + b, 0) : 0;
  const days = wd ? wd.paid.map((p, d) => ({ share: p >= LAUNCH_MIN_PAID ? wd.top[d] / p : null, median: wd.median[d], paid: p, top: wd.top[d], ofAll: wd.n[d] / wdTotal })) : null;
  return { labels, range, share, smooth, perYear, months: mo, days, cells: lw.cells || null, allMedian: lw.allMedian ?? null,
    hours: lw.hours?.paid ? lw.hours.paid.map((p, i) => ({ share: p >= LAUNCH_MIN_PAID ? lw.hours.top[i] / p : null, median: lw.hours.median[i], paid: p, top: lw.hours.top[i] })) : null, monthYears: lw.monthYears || null, same: lw.same || null, median: lw.median, bestList: best.map(item), worstList: worst.map(item), paid: lw.paid, top: lw.top, n: lw.n, base, sentence, busySentence,
    years: lw.years, cut: lw.cut, minAge: lw.minAge || 365, paidTotal: lw.paid.reduce((a, b) => a + b, 0) };
}

// Steam's sales and Next Fests as Valve announced them (store and Steamworks event calendars; dates are
// first and last day). Add each new year's when Valve publishes them: a counted year with none here
// gets a note under the launch-week chart instead of empty lanes.
const STEAM_EVENTS = [
  ["sale", "Winter", "2022-12-22", "2023-01-05"], ["sale", "Spring", "2023-03-16", "2023-03-23"], ["sale", "Summer", "2023-06-29", "2023-07-13"],
  ["sale", "Autumn", "2023-11-21", "2023-11-28"], ["sale", "Winter", "2023-12-21", "2024-01-04"],
  ["sale", "Spring", "2024-03-14", "2024-03-21"], ["sale", "Summer", "2024-06-27", "2024-07-11"], ["sale", "Autumn", "2024-11-27", "2024-12-04"],
  ["sale", "Winter", "2024-12-19", "2025-01-02"],
  ["sale", "Spring", "2025-03-13", "2025-03-20"], ["sale", "Summer", "2025-06-26", "2025-07-10"], ["sale", "Autumn", "2025-09-29", "2025-10-06"],
  ["sale", "Winter", "2025-12-18", "2026-01-05"],
  ["sale", "Spring", "2026-03-19", "2026-03-26"], ["sale", "Summer", "2026-06-25", "2026-07-09"], ["sale", "Autumn", "2026-10-01", "2026-10-08"],
  ["sale", "Black Friday", "2026-11-26", "2026-11-30"], ["sale", "Winter", "2026-12-17", "2027-01-04"],
  ["sale", "Spring", "2027-03-18", "2027-03-25"], ["sale", "Summer", "2027-06-24", "2027-07-08"],
  ["fest", "Feb", "2023-02-06", "2023-02-13"], ["fest", "June", "2023-06-19", "2023-06-26"], ["fest", "Oct", "2023-10-09", "2023-10-16"],
  ["fest", "Feb", "2024-02-05", "2024-02-12"], ["fest", "June", "2024-06-10", "2024-06-17"], ["fest", "Oct", "2024-10-14", "2024-10-21"],
  ["fest", "Feb", "2025-02-24", "2025-03-03"], ["fest", "June", "2025-06-09", "2025-06-16"], ["fest", "Oct", "2025-10-13", "2025-10-20"],
  ["fest", "Feb", "2026-02-23", "2026-03-02"], ["fest", "June", "2026-06-15", "2026-06-22"], ["fest", "Oct", "2026-10-19", "2026-10-26"],
  // February 2027 was cancelled (Steamworks, Nov 30 2026): no Next Fest that month.
  ["fest", "June", "2027-06-14", "2027-06-21"],
];
const LUNAR_NEW_YEAR = { 2022: "02-01", 2023: "01-22", 2024: "02-10", 2025: "01-29", 2026: "02-17", 2027: "02-06", 2028: "01-26", 2029: "02-13", 2030: "02-03" };
const LANES = [["sale", "Steam sale", "var(--fb-negative)"], ["fest", "Next Fest", "var(--sw-4)"], ["holiday", "Holidays", "var(--sw-5)"]];
const isoWeek = (t) => { // [ISO year, week 1-53] of a UTC time: the week's Thursday decides the year
  const d = new Date(t), th = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3);
  const y = new Date(th).getUTCFullYear(), firstThu = Date.UTC(y, 0, 1 + ((4 - new Date(Date.UTC(y, 0, 1)).getUTCDay() + 7) % 7));
  return [y, 1 + Math.round((th - firstThu) / (7 * DAY * 1000))];
};
function easter(y) { // Gregorian Easter Sunday (anonymous algorithm), as [month 1-12, day]
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h2 = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h2 - k) % 7, m = Math.floor((a + 11 * h2 + 22 * l) / 451);
  return [Math.floor((h2 + l - 7 * m + 114) / 31), ((h2 + l - 7 * m + 114) % 31) + 1];
}
function holidays(y) { // [name, first day, last day] as UTC times, the ones that keep players away or busy
  const D = (yy, m, d) => Date.UTC(yy, m - 1, d), out = [];
  out.push(["Christmas–New Year", D(y, 12, 24), D(y + 1, 1, 1)]);
  if (LUNAR_NEW_YEAR[y]) { const [m, d] = LUNAR_NEW_YEAR[y].split("-").map(Number); out.push(["Lunar New Year", D(y, m, d) - 1 * DAY * 1000, D(y, m, d) + 6 * DAY * 1000]); }
  const [em, ed] = easter(y); out.push(["Easter", D(y, em, ed) - 2 * DAY * 1000, D(y, em, ed) + 1 * DAY * 1000]);
  out.push(["China's Golden Week", D(y, 10, 1), D(y, 10, 7)]);
  const nov1 = new Date(D(y, 11, 1)).getUTCDay(), thanks = 1 + ((4 - nov1 + 7) % 7) + 21; out.push(["US Thanksgiving", D(y, 11, thanks), D(y, 11, thanks + 3)]);
  return out;
}
const SHORT = { "Christmas–New Year": "Xmas", "Lunar New Year": "Lunar NY", "Easter": "Easter", "China's Golden Week": "Golden Wk", "US Thanksgiving": "Thanksg." };
// For each lane, per week (0-51): the events that touched that week in the counted years, with the years.
export function launchEvents(years) {
  const lanes = Object.fromEntries(LANES.map(([k]) => [k, Array.from({ length: 52 }, () => new Map())]));
  const add = (lane, name, from, to) => {
    for (let t = from; t <= to; t += DAY * 1000) {
      const [y, w] = isoWeek(t);
      if (!years.includes(y)) continue;
      const cell = lanes[lane][Math.min(w, 52) - 1];
      if (!cell.has(name)) cell.set(name, new Set());
      cell.get(name).add(y);
    }
  };
  const day = (s) => Date.parse(`${s}T00:00:00Z`);
  for (const [lane, name, a, b] of STEAM_EVENTS) add(lane, lane === "sale" ? `${name} Sale` : `${name} Next Fest`, day(a), day(b));
  for (let y = years[0] - 1; y <= years.at(-1); y++) for (const [name, a, b] of holidays(y)) add("holiday", name, a, b);
  const known = new Set(STEAM_EVENTS.map(([, , a]) => Number(a.slice(0, 4))));
  return { lanes, missing: years.filter((y) => !known.has(y)) };
}

// Recent releases ranked by the hit index (review-count percentile among games out within ±7 days).
export function releasesList(list, today, { days = 30, indie = true, self = false, godot = false, adult = false } = {}, adultIds = new Set()) {
  return list.filter((g) => today - g.day <= days && today - g.day >= 0 && g.hit != null && (!indie || g.indie) && (!self || g.flags & F.self) && (!godot || g.flags & F.godot)
    && (adult || (!g.top.some((t) => adultIds.has(t)) && !isJoke(g.name))))
    .sort((a, b) => b.hit - a.hit || b.reviews - a.reviews);
}

// The alerts, ranked for a publisher: rising niches first (what to make), then self-published Godot
// games (who to sign), then breakouts (worth a look), then Godot games that already have a publisher.
export function rankAlerts(trends, godotGames) {
  const gd = new Map((godotGames || []).map((g) => [g.appid, g]));
  const tm = new Map((trends.tags || []).map((t) => [t.tag, t]));
  const out = [];
  for (const a of trends.alerts || []) {
    if (a.kind === "tag") {
      const t = tm.get(a.tag);
      out.push({ ...a, group: 0, label: "Rising niche", head: t?.name || a.title,
        plain: t ? `${demandWords(t.demand).replace(/^./, (c) => c.toUpperCase())}, and its paid games earn a hit ${times(t.hitLift)} as often as Steam's (${t.hitRate != null ? sureLabel(t.hitRate, t.hitGames) : "no hit rate yet"}). ${num(t.releases)} games out in the last 90 days (${times(t.supply)} its share of releases a year ago).` : a.detail });
    } else if (a.kind === "godot") {
      const g = gd.get(a.appid);
      const self = g?.selfPublished;
      out.push({ ...a, group: self ? 1 : 3, label: self ? "Self-published Godot" : "Godot, has a publisher", head: a.title.replace(/^Godot game taking off:\s*/, ""),
        plain: g ? `${num(g.reviews)} reviews (${g.pos ?? "?"}% positive), more than ${g.hit}% of the games out the same fortnight. ${self ? `Self-published by ${g.developers.join(", ")}: no publisher yet.` : `Published by ${g.publishers.join(", ")}: probably taken.`}` : a.detail });
    } else {
      out.push({ ...a, group: 2, label: "Breakout", head: a.title.replace(/^Breakout:\s*/, ""), plain: `${a.detail.replace(/;?\s*hit index \d+\.?/, "")}: ahead of 99% of its launch fortnight. Likely out of reach; worth studying.` });
    }
  }
  return out.map((a) => ({ ...a, joke: a.kind !== "tag" && isJoke(a.head) }))
    .sort((a, b) => a.joke - b.joke || a.group - b.group || (b.score ?? 0) - (a.score ?? 0));
}

// --- Today: the few things worth knowing ------------------------------------------

// Each item has `keys`: stable ids (tag id, appid) the page uses to tell what the owner has seen.
export function todayItems({ trends, tagNames, upcoming, godot, growth, games = null }) {
  const out = [];
  if (trends) {
    const n = rankNiches(trends, tagNames, { small: true }).find((r) => r.conf !== "thin data");
    if (n) out.push({ kind: "Niche", text: `Best niche right now: ${n.name} (score ${n.score}). ${num(n.hits)} of its ${num(n.hitGames)} recent paid games earned a hit (top 10% of their fortnight), about ${oneIn(n.hitRate)} even after allowing for chance (Steam average: ${oneIn(trends.baseHitRate)}; ${n.sure}). A typical one earns ${typFmt(n, typicalOf(n))}. ${demandWords(n.demand).replace(/^./, (c) => c.toUpperCase())}.`, tab: "make", tag: n.tag, keys: [`niche:${n.tag}`] });
  }
  if (trends && growth) {
    // The fastest riser that isn't already the best niche above.
    const r = risingNow(growth, trends, tagNames, { small: true, limit: 3, games }).find((x) => x.tag !== out[0]?.tag);
    if (r) out.push({ kind: "Rising", text: `Players want more: ${r.name} (${STAGE[r.stage].toLowerCase()}). ${r.words}`, tab: "make", tag: r.tag, keys: [`rising:${r.tag}`] });
  }
  if (upcoming) {
    const l = upcoming.find((g) => g.deal !== "published");
    if (l) out.push({ kind: "Lead", text: `Best upcoming lead: ${l.name} by ${l.devs.join(", ") || "an unknown studio"}. ${l.reason}`, appid: l.appid, tab: "sign", keys: [`lead:${l.appid}`] });
  }
  if (godot) {
    const r = godot[0];
    if (r) out.push({ kind: "Lead", text: `Released and worth a look: ${r.name} by ${r.developers.join(", ") || "?"}. ${r.reason}`, appid: r.appid, tab: "sign", keys: [`lead:${r.appid}`] });
  }
  const breakouts = (trends?.alerts || []).filter((a) => a.kind === "breakout" && !isJoke(a.title)).slice(0, 5)
    .map((a) => ({ appid: a.appid, name: a.title.replace(/^Breakout:\s*/, ""), text: a.detail.replace(/;?\s*hit index \d+\.?/, "").replace(/\.$/, "") }));
  if (breakouts.length) out.push({ kind: "Breakout", text: `${plural(breakouts.length, "game")} breaking out right now`, note: "Top 1% of their launch fortnight: worth studying, rarely signable.", list: breakouts, keys: breakouts.map((b) => `breakout:${b.appid}`) });
  return out;
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

let C;
const st = {
  files: {}, loading: {}, errors: {}, root: null, cache: {}, open: {}, seen: {},
  tab: "niches", small: true, sort: "best", shown: 15, q: "", sel: null, qMin: 10,
  rel: { days: 30, indie: true, self: false, godot: false, adult: false }, relShown: 25,
};
const NEEDS = { plan: ["trends", "games", "upcoming", "growth", "godot"], make: ["trends", "games", "growth"], sign: ["trends", "upcoming", "godot"], steam: ["growth", "trends", "games", "godot"], ideas: ["trends", "games", "growth", "upcoming"], tags: ["trends", "games", "upcoming", "godot"], price: ["trends", "games", "upcoming", "godot"], niches: ["games", "upcoming", "niches-status"] };
const today = () => st.files.overview?.today ?? Math.floor(Date.now() / 1000 / DAY);
const tagNames = () => st.files.overview?.tags || {};
const storeUrl = (appid) => `https://store.steampowered.com/app/${appid}/`;

const save = (k, v) => { try { C.store.set(PREFIX + k, typeof v === "string" ? v : JSON.stringify(v)); } catch {} };
function restore() {
  const get = (k) => { try { const v = C.store.get(PREFIX + k); return v == null ? null : v; } catch { return null; } };
  const tab = get("view"); if (tab in NEEDS) st.tab = tab;
  const small = get("small"); if (small === "true" || small === "false") st.small = small === "true";
  const sort = get("sort"); if (["best", "quiet"].includes(sort)) st.sort = sort;
  const qMin = Number(get("qMin")); if (REVIEW_STEPS.includes(qMin)) st.qMin = qMin;
  try { const r = JSON.parse(get("rel") || "null"); if (r && typeof r === "object") Object.assign(st.rel, r); } catch {}
  if (![7, 30, 90].includes(st.rel.days)) st.rel.days = 30;
  // Seen Today items: { key: unix seconds when seen }, forgotten after SEEN_DAYS.
  try {
    const s = JSON.parse(get("seen") || "null"), cut = Date.now() / 1000 - SEEN_DAYS * DAY;
    st.seen = s && typeof s === "object" ? Object.fromEntries(Object.entries(s).filter(([, t]) => Number.isFinite(t) && t >= cut)) : {};
    save("seen", st.seen);
  } catch { st.seen = {}; }
  // A link into one tab (the weekly niche post on Discord, server/steamdata/weekly.py):
  // #app=market&m=niches&v=<view>&g=<all|family:id|tag:id>. Kept like a click, then taken off the address.
  const hash = new URLSearchParams(location.hash.slice(1));
  const m = hash.get("m");
  if (m in NEEDS) {
    st.tab = m; save("view", m);
    const v = hash.get("v"), g = hash.get("g");
    if (m === "niches" && v) { try { C.store.set("mkv-niches-view", v); } catch {} }
    if (m === "niches" && g) {
      const [kind, id] = g === "all" ? ["all", null] : g.split(":");
      if (["all", "family", "tag"].includes(kind)) { try { C.store.set("mkv-niches-group", JSON.stringify({ kind, id })); } catch {} }
    }
    for (const k of ["m", "v", "g"]) hash.delete(k);
    const rest = hash.toString();
    history.replaceState(history.state, "", `${location.pathname}${location.search}${rest ? "#" + rest : ""}`);
  }
}
const isNew = (it) => (it.keys || []).some((k) => !(k in st.seen));
function markSeen(it) {
  if (!isNew(it)) return;
  const t = Math.floor(Date.now() / 1000);
  for (const k of it.keys || []) st.seen[k] = t;
  save("seen", st.seen);
}
function goTab(id) { st.tab = id; save("view", id); load(NEEDS[id]); draw(); }

// Cached by inputs: the heavy work runs once per setting, not on every redraw.
function memo(key, fn) { if (!(key in st.cache)) st.cache[key] = fn(); return st.cache[key]; }
const gamesList = () => memo("games", () => unpackGames(st.files.games));
const upcomingList = () => memo("upcoming", () => unpackUpcoming(st.files.upcoming));
const upLeads = () => memo("up", () => upcomingLeads(upcomingList(), st.files.trends, today(), { godotOnly: true, tagNames: tagNames() }));
const relLeads = () => memo("rel", () => releasedLeads(st.files.godot.games, today(), tagNames()));
const growthNow = () => memo(`growth:${st.qMin}`, () => steamGrowth(st.files.growth, st.qMin));
const risingRows = () => memo(`rising:${st.small}:${!!st.files.games}`, () => risingNow(st.files.growth, st.files.trends, tagNames(), { small: st.small, games: st.files.games ? gamesList() : null }));
// The best tag pair containing a rising tag, for its "find an angle" line (from the gap finder).
const anglePair = (tag) => memo(`angle:${st.small}:${tag}`, () => { try { return topPairsWith({ overview: st.files.overview, games: st.files.games, own: C.ownSales || null }, tag, { small: st.small, minGames: 25 })[0] || null; } catch (e) { console.error(e); return null; } });
const reviewPace = () => memo("pace", () => tagReviewPace(gamesList(), today()));
const nichesNow = () => memo(`niches:${st.small}:${st.sort}`, () => rankNiches(st.files.trends, tagNames(), { small: st.small, sort: st.sort }));
const adultIds = () => memo("adult", () => tagSets(tagNames()).adult);

export function marketTop(ctx) {
  C = ctx;
  const o = st.files.overview;
  const set = (id, ...kids) => { const el = document.getElementById(id); if (el) el.replaceChildren(...kids); };
  const cap = document.getElementById("fb-capsule"); if (cap) cap.hidden = true;
  set("fb-title", "Market");
  set("fb-updated", o ? `All of Steam: ${num(o.games)} games, ${num(o.comingSoon)} still to come out. Updated ${C.fmtDateTime(o.builtAt)}.` : "All of Steam, from the server's collector");
  for (const id of ["fb-links", "fb-stats", "fb-expand"]) set(id);
}

export function marketView(ctx) {
  C = ctx;
  // For the other tabs: open "Tag my game" on a list of tag ids (and a description), e.g. a game idea's.
  C.openTags = (req) => { openTagsWith(req); goTab("tags"); };
  injectStyle();
  restore();
  st.root = C.h("div.mk.mkv-merged");
  draw();
  load(["overview", "trends", "upcoming", "godot", "growth", "games", ...NEEDS[st.tab]]);
  return st.root;
}

async function load(names) {
  const wanted = [...new Set(names)].filter((n) => !st.files[n] && !st.loading[n]);
  if (!wanted.length) return;
  for (const n of wanted) { st.loading[n] = true; delete st.errors[n]; }
  await Promise.all(wanted.map(async (n) => {
    try {
      if (C.dataOverride) {
        const res = await fetch(`${C.dataOverride}/market/${n}.json`, { cache: "no-store", signal: AbortSignal.timeout(30000) });
        if (!res.ok) throw new Error(`${n}: HTTP ${res.status}`);
        st.files[n] = await res.json();
      } else {
        // Through the browser's saved copies (saved.js): the last file shows at once, the new one
        // replaces it when it's in.
        const fetchIt = async () => (await C.adminGet(`market/${n}`, 180000)).text();
        st.files[n] = C.saved ? await C.saved(`admin:market/${n}`, fetchIt, { onFresh: (v) => { st.files[n] = v; st.cache = {}; if (n === "overview") marketTop(C); draw(); } }) : JSON.parse(await fetchIt());
      }
      st.cache = {};
    } catch (e) {
      if (!e.signedOut) st.errors[n] = e.name === "TimeoutError" ? "The server didn't answer; try again." : /not_built|404/.test(e.message) ? "The market files aren't built yet: the server makes them once a day." : e.message;
    }
    st.loading[n] = false;
    if (n === "overview") marketTop(C);
    draw();
  }));
}

// The best weekday and hour to release, and the months the calendar marks: { day, time, good, avoid }, or null.
function releaseWhen() {
  const l = memo("launchWeeks", () => launchWeeks(st.files.growth));
  if (!l) return null;
  const hour = hoursNow(l), days = (l.days || []).map((d, i) => [d.share, i]).filter(([v]) => v != null).sort((a, b) => b[0] - a[0]);
  const kinds = monthKinds(l)?.kinds, names = (keys) => (kinds || []).map((k, i) => keys.includes(k?.key) ? MONTHS[i] : null).filter(Boolean);
  return { day: days.length ? ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"][days[0][1]] : null, time: hour ? `${hour.two((hour.best.from + 1) % 24)}:00` : null,
    good: names(["stable", "good"]), avoid: names(["avoid", "weak"]) };
}

// My game's plan lives in market-mygame.js; same guard as the other views.
function planTab() {
  try { return myGameView(C, { overview: st.files.overview, trends: st.files.trends, games: st.files.games, upcoming: st.files.upcoming, growth: st.files.growth, godot: st.files.godot, when: releaseWhen(), calendar: () => { goTab("steam"); jumpTo("launch"); }, open: goTab }, draw); }
  catch (e) { console.error(e); return C.h("p.mm-note", `The my game view couldn't draw: ${e.message}. The rest of the page still works.`); }
}

function draw() {
  if (!st.root) return;
  const y = window.scrollY, h = C.h;
  const has = (views) => views.some(([id]) => id === st.tab);
  const tabs = h("div.mm-tabs", { role: "tablist" }, ...PAGES.map(([q, sub, views], i) => h("button.mm-tab", {
    type: "button", role: "tab", "aria-selected": String(has(views)), onclick: () => { if (!has(views)) goTab(st.last?.[i] || views[0][0]); },
  }, h("span.mm-tab-n", String(i + 1)), h("span.mm-tab-q", q), h("span.mm-tab-sub", sub))));
  const page = PAGES.findIndex(([, , views]) => has(views)), views = PAGES[page][2];
  (st.last ||= {})[page] = st.tab;   // coming back to a page opens the view it was left on
  const pick = views.length > 1 ? h("div.mm-views", { role: "group", "aria-label": "View" }, ...views.filter(([id, , more]) => !more || id === st.tab).map(([id, name]) => h("button", { type: "button", "aria-pressed": String(id === st.tab), onclick: () => goTab(id) }, name))) : null;
  const sign = ["overview", "trends", "upcoming", "godot", "games"];
  const body = {
    make: () => waitFor(["overview", "trends"], "Loading the niches…", makeView),
    sign: () => waitFor(sign, "Loading the games still to come out…", signTab),
    steam: () => waitFor(["overview", "growth"], "Loading Steam's history…", steamView),
    plan: () => waitFor(["overview", ...NEEDS.plan], "Loading the games like yours…", planTab),
    ideas: () => waitFor(["overview", ...NEEDS.ideas], "Loading the market data to score your ideas…", ideasTab),
    tags: () => waitFor(["overview", ...NEEDS.tags], "Loading every game's tags…", tagsTab),
    price: () => waitFor(["overview", ...NEEDS.price], "Loading every game's price…", priceTab),
    niches: () => waitFor(["overview", "games", "upcoming"], "Loading every game's niche…", nichesTab),
  }[st.tab]();
  st.root.replaceChildren(
    waitFor(["overview", "trends"], "Loading today's briefing…", todayView),
    tabs, h("div.mm-body", { role: "tabpanel" }, pick, body), detectionNote());
  window.scrollTo(0, y);
}

// Who should I sign? lives in market-sign.js; a bug there shouldn't blank the whole page.
function signTab() {
  try { return signView(C, { overview: st.files.overview, trends: st.files.trends, upcoming: st.files.upcoming, godot: st.files.godot, art: st.files.games?.art }, draw); }
  catch (e) { console.error(e); return C.h("p.mm-note", `This view couldn't draw: ${e.message}`); }
}

// Score my idea lives in market-ideas.js; same guard.
function ideasTab() {
  try { return ideasView(C, { overview: st.files.overview, trends: st.files.trends, games: st.files.games, growth: st.files.growth, upcoming: st.files.upcoming }, draw); }
  catch (e) { console.error(e); return C.h("p.mm-note", `The ideas view couldn't draw: ${e.message}. The rest of the page still works.`); }
}

// Find my tags lives in market-tags.js; same guard.
function tagsTab() {
  try { return tagsView(C, { overview: st.files.overview, trends: st.files.trends, games: st.files.games, upcoming: st.files.upcoming, godot: st.files.godot }, draw); }
  catch (e) { console.error(e); return C.h("p.mm-note", `The tag view couldn't draw: ${e.message}. The rest of the page still works.`); }
}

// Set my price lives in market-price.js; same guard.
function priceTab() {
  try { return priceView(C, { overview: st.files.overview, trends: st.files.trends, games: st.files.games, upcoming: st.files.upcoming, godot: st.files.godot }, draw); }
  catch (e) { console.error(e); return C.h("p.mm-note", `The price view couldn't draw: ${e.message}. The rest of the page still works.`); }
}

// AI niches live in market-niches.js; same guard.
function nichesTab() {
  try { return nicheView(C, { overview: st.files.overview, games: st.files.games, upcoming: st.files.upcoming, status: st.files["niches-status"] || null, statusError: st.errors["niches-status"] || null }, draw); }
  catch (e) { console.error(e); return C.h("p.mm-note", `The niche view couldn't draw: ${e.message}. The rest of the page still works.`); }
}

function waitFor(names, text, fn) {
  const h = C.h;
  const err = names.map((n) => st.errors[n]).find(Boolean);
  if (err) return h("p.mm-note", err, " ", btn("Try again", () => load(names)));
  if (names.some((n) => !st.files[n])) return h("p.mm-note", text);
  return fn();
}

function redrawKeeping(e) {
  const key = e?.target?.dataset?.key, pos = e?.target?.selectionStart;
  draw();
  if (!key) return;
  const el = st.root.querySelector(`[data-key="${key}"]`);
  if (el) { el.focus(); try { el.setSelectionRange(pos, pos); } catch {} }
}

// Jump to a niche's table row (from the Today box, a rising trend or an alert), pick it and open its line.
function pickTag(tag, { toggle = true } = {}) {
  if (toggle && st.sel === tag && st.tab === "make") { st.sel = null; draw(); return; }
  st.sel = tag;
  let rows = nichesNow();
  if (!rows.some((r) => r.tag === tag) && st.small) { st.small = false; save("small", false); rows = nichesNow(); }
  const q = st.q.trim().toLowerCase();
  if (q && !rows.some((r) => r.tag === tag && r.name.toLowerCase().includes(q))) st.q = "";
  const i = rows.findIndex((r) => r.tag === tag);
  if (i >= st.shown) st.shown = Math.ceil((i + 1) / 15) * 15;
  if (st.tab !== "make") goTab("make"); else draw();
  requestAnimationFrame(() => st.root?.querySelector(`.mm-nrow[data-tag="${tag}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" }));
}

// --- small UI pieces -----------------------------------------------------------------

const h0 = (...a) => C.h(...a);
const btn = (label, onclick, extra = {}) => C.h("button.mm-btn", { type: "button", onclick, ...extra }, label);
const link = (href, label) => C.h("a.mm-link", { href, target: "_blank", rel: "noopener" }, label);
function seg(options, value, onChange, label) {
  return C.h("div.mm-seg", { role: "group", "aria-label": label }, ...options.map(([v, text]) => C.h("button", {
    type: "button", "aria-pressed": String(v === value), onclick: () => { onChange(v); draw(); },
  }, text)));
}
const toggle = (label, on, flip) => C.h("button.mm-toggle", { type: "button", "aria-pressed": String(on), onclick: () => { flip(); draw(); } }, h0("span.mm-check", on ? "✓" : ""), label);
const SURE_TIP = { solid: "Based on 100+ games", likely: "Based on 40 to 99 games", "thin data": "Based on fewer than 40 games: could be luck" };
const confPill = (conf, label) => C.h("span.mm-conf", { class: conf === "solid" ? "is-solid" : conf === "likely" ? "is-likely" : "is-thin", title: `${SURE_TIP[conf]}. The ± is a rough 90% range for the rate, in percentage points.` }, label);
const more = (shown, total, bump) => total > shown ? btn(`Show more (${num(total - shown)} more)`, () => { bump(); draw(); }, { class: "mm-more" }) : null;
const section = (title, sub, ...kids) => C.h("section.mm-section", C.h("h2", title), sub ? C.h("p.mm-sub", sub) : null, ...kids);
const badge = (text, kind) => C.h("span.mm-badge", { class: kind ? `mm-b-${kind}` : null }, text);
// A <details> that stays open across redraws.
function fold(key, summary, ...kids) {
  return C.h("details.mm-details", { open: st.open[key] || null, ontoggle: (e) => { st.open[key] = e.target.open; } }, C.h("summary", summary), ...kids);
}
// A bar inside a table cell: value 0..1 of the column's max, the number beside it.
const barCell = (frac, text, color = "var(--sw-1)") => C.h("td.mm-num", C.h("div.mm-barcell", C.h("span.mm-cbar", C.h("i", { style: `width:${clamp(frac) * 100}%;background:${color}` })), C.h("span", text)));
// A table with sortable headers. cols: [{key, label, tip, num}].
function sortTable(cols, rows, sort, onSort, cls = null) {
  const h = C.h;
  return h("div.mm-scroll", h("table.mm-table", { class: cls },
    h("thead", h("tr", ...cols.map((c) => h("th", { title: c.tip || null, class: c.num ? "mm-num" : null, "aria-sort": sort && c.key === sort.key ? (sort.dir > 0 ? "ascending" : "descending") : null },
      c.key && onSort ? h("button", { type: "button", onclick: () => onSort(c.key) }, c.label, sort?.key === c.key ? (sort.dir > 0 ? " ↑" : " ↓") : "") : c.label)))),
    h("tbody", ...rows)));
}

// A tooltip living inside a positioned box.
function tipFor(box) {
  let tip = box.querySelector(":scope > .mm-tip");
  if (!tip) { tip = C.h("div.mm-tip", { role: "status" }); box.append(tip); }
  return {
    show(nodes, ev) {
      tip.replaceChildren(...nodes.filter(Boolean));
      tip.style.display = "block";
      const b = box.getBoundingClientRect();
      let left = ev.clientX - b.left + 14, top = ev.clientY - b.top + 14;
      if (left + tip.offsetWidth > b.width - 6) left = ev.clientX - b.left - tip.offsetWidth - 14;
      if (top + tip.offsetHeight > b.height - 6) top = ev.clientY - b.top - tip.offsetHeight - 14;
      tip.style.left = `${Math.max(4, left)}px`; tip.style.top = `${Math.max(4, top)}px`;
    },
    hide() { tip.style.display = "none"; },
  };
}

function todayView() {
  const h = C.h;
  const items = memo(`today:${!!st.files.upcoming}:${!!st.files.godot}:${!!st.files.growth}:${!!st.files.games}`, () => todayItems({
    trends: st.files.trends, tagNames: tagNames(),
    upcoming: st.files.upcoming ? upLeads() : null,
    godot: st.files.godot ? relLeads() : null,
    growth: st.files.growth, games: st.files.games ? gamesList() : null,
  }));
  // Seen = shown and then clicked or expanded: the badge goes at once (no redraw), the item stays.
  const seen = (it, li) => { if (!isNew(it)) return; markSeen(it); li.querySelector(".mm-new")?.remove(); };
  const fresh = items.filter(isNew).length;
  return h("section.mm-today",
    h("div.mm-today-head", h("h2", "Right now"), h("span.mm-sub", st.files.overview ? dayDate(today()) : ""),
      fresh ? h("span.mm-sub", { title: `Marked New until you click or open it. Seen items are forgotten after ${SEEN_DAYS} days.` }, `${fresh} new since you last looked`) : null),
    nowTiles(items, seen),
    fold("today", "The same in words, with why", h("ul.mm-today-list", ...items.map((it) => {
      const badge = isNew(it) ? h("span.mm-new", { title: "You haven't opened this one yet." }, "New") : null;
      const li = h("li", {
        onpointerdown: () => seen(it, li),
        onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") seen(it, li); },
      },
      h("span.mm-kind", { class: `k-${it.kind.toLowerCase()}` }, it.list ? `${it.kind}s` : it.kind),
      it.list
        ? h("div.mm-today-text", h("details.mm-today-fold", { open: st.open.breakouts || null, ontoggle: (e) => { st.open.breakouts = e.target.open; if (e.target.open) seen(it, li); } },
            h("summary", badge, it.text),
            h("p.mm-small.mm-tight", it.note),
            h("ol.mm-today-sub", ...it.list.map((b) => h("li", link(storeUrl(b.appid), b.name), h("span.mm-dim", ` · ${b.text}`))))))
        : h("div.mm-today-text", badge, it.text, " ",
          it.appid ? link(storeUrl(it.appid), "Store page ↗") : null,
          it.tag != null ? btn("Show", () => pickTag(it.tag, { toggle: false }), { class: "mm-inline" })
            : it.tab && it.tab !== st.tab ? btn("More", () => goTab(it.tab), { class: "mm-inline" }) : null));
      return li;
    }))));
}

const ART = "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/";
const artOf = (appid) => C.h("span.mm-now-art", { "aria-hidden": "true" }, C.h("img", { src: `${ART}${appid}/${st.files.games?.art?.[appid] || "header.jpg"}`, alt: "", loading: "lazy", decoding: "async", onerror: (e) => e.currentTarget.remove() }));
const jumpTo = (id) => requestAnimationFrame(() => document.getElementById(`mm-s-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" }));

// The summary in pictures: the niches worth knowing, one number each, then the games breaking out and the ones to sign.
function nowTiles(items, seen) {
  const h = C.h;
  if (!st.files.games || !st.files.upcoming) return h("p.mm-small", "Loading the niches…");
  let m;
  try { m = nicheMarket(C, { overview: st.files.overview, games: st.files.games, upcoming: st.files.upcoming }, draw); } catch (e) { console.error(e); return null; }
  if (!m?.rows.length) return null;
  const used = new Set(), next = (list, ok = () => true) => { const r = (m.groups[list] || []).find((x) => !used.has(x.key) && ok(x)); if (r) used.add(r.key); return r; };
  const open = (r, list) => { openNiche(r.key, list); goTab("niches"); requestAnimationFrame(() => document.getElementById("mng-pager")?.scrollIntoView({ behavior: "smooth", block: "start" })); };
  const tile = (label, cls, list, r, appid, name, big, note) => r ? h("button.mm-now", { type: "button", class: cls, onclick: () => open(r, list) }, artOf(appid), h("em", label), h("b", name), h("strong", big), h("small", note)) : null;
  const niche = (label, cls, list, r, big, note) => r ? tile(label, cls, list, r, r.games[0].appid, r.name, big(r), note(r)) : null;
  const chance = (r) => `${pct(r.chance)} chance`;
  const newest = m.rows.flatMap((r) => r.games.filter((g) => g.earn >= 90 && today() - g.day <= 60).map((g) => [g, r])).sort((a, b) => (b[0].rev || 0) - (a[0].rev || 0))[0];
  const lead = (it) => { const g = it.appid; return h("a.mm-now.is-small", { href: storeUrl(g), target: "_blank", rel: "noopener", title: it.text, onclick: (e) => seen(it, e.currentTarget) }, artOf(g), h("em", /^Best upcoming/.test(it.text) ? "Sign: coming soon" : "Sign: already out"), h("b", it.text.replace(/^[^:]*: /, "").split(" by ")[0])); };
  const hits = items.find((it) => it.list);
  return h("div",
    h("div.mm-nows",
      niche("Best chance", "is-good", "chance", next("chance", (r) => r.n >= 10 && !FILMED.test(r.name)), chance, (r) => `like ${r.games[0].name}; the average is ${pct(m.base)}`),
      niche("Easy and pays well", "is-good", "easy", next("easy"), (r) => `${+r.work.months.toFixed(1)} ${r.work.months === 1 ? "month" : "months"}`, (r) => `like ${r.games[0].name}; a typical hit made ${usd(r.hitMade)}`),
      niche("Growing", "is-good", "rising", next("rising", (r) => !FILMED.test(r.name)), chance, (r) => `${num(r.made)} new games last year`),
      newest ? tile("Biggest new hit", "", "all", newest[1], newest[0].appid, newest[0].name, usd(newest[0].rev), newest[1].name) : null,
      niche("Stay away", "is-bad", "crowded", next("crowded"), chance, (r) => `${num(r.made)} new games last year`)),
    h("div.mm-nows.is-small", ...(hits ? hits.list.map((b) => h("a.mm-now.is-small", { href: storeUrl(b.appid), target: "_blank", rel: "noopener", title: b.text, onclick: (e) => seen(hits, e.currentTarget) }, artOf(b.appid), h("em", "Breaking out"), h("b", b.name))) : []),
      ...items.filter((it) => it.kind === "Lead").map(lead)));
}

function detectionNote() {
  const o = st.files.overview;
  if (!o) return null;
  return C.h("p.mm-foot", `Godot detection: ${num(o.withMetadata)} of ${num(o.games)} games checked so far (${pct(o.withMetadata / o.games)}); the rest are checked over the coming days, so more Godot games will appear. ${num(o.historyDays)} ${o.historyDays === 1 ? "day" : "days"} of daily history so far.`);
}

// --- 1. What should I make next? ------------------------------------------------------

function makeView() {
  const h = C.h, t = st.files.trends;
  // Files built by an older market.py lack hitGames, topReviews and the rest the niches need.
  if (t && t.priorGames == null) return h("div", h("p.mm-note.mm-stale",
    h("b", "The server's market files are from an older version."), " They're rebuilt every night at 04:00 Swedish time with the current code; to see this tab now, rebuild them on the server: ",
    h("code", "sudo systemctl start steamdata-market")));
  const all = nichesNow();
  const byRev = t.hitBasis === "revenue";
  return h("div",
    byRev ? null : h("p.mm-note.mm-stale", h("b", "These market files are from before the revenue estimate."), " Hits are counted by reviews until the server rebuilds them tonight (or now: ", h("code", "sudo systemctl start steamdata-market"), ")."),
    filterBar(),
    risingSection(),
    section("The 25 best niches right now",
      byRev ? `Ranked by the opportunity score (0–100). A hit is a paid game that earned more than 90% of the paid games released the same fortnight (estimated revenue; free games left out). On Steam, ${oneIn(t.baseHitRate)}.`
        : `Ranked by the opportunity score (0–100). A hit is a game in the top 10% by reviews among the games released the same fortnight (on Steam, ${oneIn(t.baseHitRate)}).`,
      scoreBars(all)),
    section("Every niche: rivals against hit chance", "Up and to the left is where you want to be: few new games to compete with, and many of them earn a hit. Click a dot to pick a tag.",
      scatterCard(all, t.baseHitRate)),
    nicheTable(all, t),
    gapBlock());
}

// One switch for the whole tab, saying what it changes.
function filterBar() {
  const h = C.h;
  return h("div.mm-filterbar",
    toggle("Small-team niches only", st.small, () => { st.small = !st.small; save("small", st.small); }),
    h("span.mm-filterbar-t",
      st.small ? h("span", { title: [...HUGE, ...BIG].join(", ") }, "Leaves out big-build tags (MMO, open world, multiplayer, 3D…). ") : "Every tag, big builds included. ",
      h("b", "Applies to everything on this tab:"), " rising trends, the score bars, the chart, the niche table and the gap finder."));
}

// Select a tag everywhere on the tab (dot, bar and table row) without scrolling away.
function selectTag(tag) { st.sel = st.sel === tag ? null : tag; draw(); }

// Green is good for you: fewer rivals coming. Orange: more new games joining every month.
const DIR_COLOR = (r) => r.dir < 0 ? "var(--sw-3)" : r.dir > 0 ? "var(--sw-2)" : "var(--fb-muted)";
const DIR_WORDS = [
  ["var(--sw-3)", "Fewer rivals coming: its share of new Steam games is down 10% or more on a year ago"],
  ["var(--fb-muted)", "Same crowding as a year ago: its share of new Steam games is within 10% of a year ago"],
  ["var(--sw-2)", "More rivals coming: its share of new Steam games is up 10% or more on a year ago"],
];
const DIR_TIP = "Its share of all Steam releases in the last 90 days, against the same 90 days a year ago.";
// Demand: green when players want more (its share of new reviews and players up 10%+ on the weeks before).
const DEMAND_COLOR = (r) => r.ddir > 0 ? "var(--sw-3)" : r.ddir < 0 ? "var(--sw-2)" : "var(--fb-muted)";
const DEMAND_WORDS = [
  ["var(--sw-3)", "Rising: its share of new reviews and players is up 10% or more on the weeks before"],
  ["var(--fb-muted)", "Steady, or not known yet"],
  ["var(--sw-2)", "Falling: down 10% or more"],
];
const DEMAND_TIP = "Its share of all new Steam reviews and of all players, the latest weeks against the weeks before. New releases don't count, so more games can't make it look wanted.";
const dirLegend = (what) => [C.h("b", `${what} color:`), ...DIR_WORDS.map(([c, w]) => C.h("span", { title: DIR_TIP }, C.h("i.mm-key", { style: `background:${c}` }), w))];

// "New games collect about 3.1 reviews a month (×1.8 Steam's pace)", for the tooltip.
function paceLine(r) {
  if (!st.files.games) return null;
  const p = reviewPace().tags.get(r.tag);
  const demand = r.demand != null ? ` · share of new reviews ${times(r.demand)} the window before` : "";
  return p ? C.h("div", `New games collect ${p.rate < 10 ? p.rate.toFixed(1) : fmtK(p.rate)} reviews a month (${times(p.ratio)} Steam's pace)${demand}`) : demand ? C.h("div", demand.slice(3)) : null;
}

// " (52 opportunity + 9 demand)": the score's two bar parts in points.
function scoreSplit(r) {
  if (!r.parts) return [];
  const g = SCORE_WEIGHTS.growth * r.parts.growth, all = Object.keys(SCORE_WEIGHTS).reduce((a, k) => a + SCORE_WEIGHTS[k] * r.parts[k], 0) || 1;
  const gp = Math.round((g / all) * r.score);
  return [` (${r.score - gp} opportunity + ${gp} demand)`];
}
function tagTip(r) {
  const h = C.h, gl = glossary(r.name);
  return [h("div.mm-tip-t", r.name), gl ? h("div.mm-tip-raw", gl) : null, h("div", "Opportunity score ", h("b", String(r.score)), "/100", ...scoreSplit(r)),
    h("div", h("b", pct(r.hitRate)), ` earn a hit (${times(r.lift)} Steam's)`),
    h("div", `${fmtK(r.releases)} new games in 90 days · ${growthWords(r.supply)}`),
    h("div", `Demand: ${demandWords(r.demand)}`),
    h("div", `Typical paid game ${typFmt(r, typicalOf(r))}, top 10% ${typFmt(r, topOf(r))}`),
    paceLine(r),
    h("div.mm-tip-raw", `How sure: ${r.sure} (${num(r.hitGames)} games)`)];
}

// --- Rising now ---

const STAGE = { early: "Early", crowded: "Getting crowded", late: "Late" };
const STAGE_TIP = {
  early: `Under ${pct(RISE_RULES.earlyShare, 1)} of new releases and the rise only started lately: few rivals yet.`,
  crowded: "A sizable share of releases already, or it was rising the year before too: others got there first.",
  late: `${pct(RISE_RULES.lateShare, 1)} or more of all new releases: the rush has arrived.`,
};

function sparkline(vals, label) {
  const svgEl = C.svgEl, W = 120, H = 30, n = vals.length, max = Math.max(...vals, 1e-9);
  const x = (i) => 1.5 + (i * (W - 5)) / Math.max(1, n - 1), y = (v) => H - 2 - (v / max) * (H - 6);
  const d = vals.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "mm-spark", role: "img", "aria-label": label });
  svg.append(svgEl("rect", { x: x(n - 3) - 2, y: 0, width: x(n - 1) - x(n - 3) + 4, height: H, class: "mm-spark-now" }),
    svgEl("path", { d: `${d}L${x(n - 1).toFixed(1)},${H - 1}L${x(0).toFixed(1)},${H - 1}Z`, class: "mm-spark-area" }),
    svgEl("path", { d, class: "mm-spark-line" }),
    svgEl("circle", { cx: x(n - 1), cy: y(vals[n - 1]), r: 2.6, class: "mm-spark-dot" }));
  const tt = svgEl("title"); tt.textContent = label; svg.append(tt);
  return svg;
}

function risingSection() {
  const h = C.h, title = "Rising now: jump in early";
  if (st.errors.growth) return section(title, null, h("p.mm-note", st.errors.growth, " ", btn("Try again", () => load(["growth"]))));
  if (!st.files.growth) return section(title, null, h("p.mm-note", "Loading the monthly release counts…"));
  const rows = risingRows();
  const g = st.files.growth;
  const sub = h("p.mm-sub", h("b", "What players want more of. "), "A tag is listed when its new games get more and more reviews against an average new game (the last 3 full months against the 12 before)",
    " and, once the server has two weeks of daily data, a growing share of all new reviews and players. More releases never count as rising. ",
    h("b", "Early"), " ones come first, then ", h("b", "Getting crowded"), ", and ", h("b", "Late"), " ones are folded away at the end; within each, the fastest rise first.",
    " Only tags whose paid games earn a hit at least as often as Steam's are listed; a rise carried by one or two big releases is left out.",
    st.small ? "" : " Big-build tags (MMO, open world, multiplayer…) are in, marked \u201cbig build\u201d.");
  if (!rows.length) return h("section.mm-section", h("h2", title), sub, h("p.mm-note", "Nothing is rising fast right now with these settings."));
  const [from, to] = [rows[0].months[0], rows[0].months.at(-1)];
  const active = rows.filter((r) => r.stage !== "late"), late = rows.filter((r) => r.stage === "late");
  const row = (r, i) => {
    const act = riseAction(r, r.stage === "crowded" && st.files.games ? anglePair(r.tag) : null);
    return h("li.mm-rise-row", { class: r.tag === st.sel ? "is-sel" : null },
      h("div.mm-rise-side", h("span.mm-rise-n", `${i + 1}`),
        h("span.mm-stage", { class: `is-${r.stage}`, title: STAGE_TIP[r.stage] }, STAGE[r.stage]),
        r.big ? h("span.mm-stage.is-big", { title: "A big-build tag (in the MMO / open world / multiplayer / 3D lists): hard for a small team, whatever its stage." }, "big build") : null),
      h("div.mm-rise-main",
        h("button.mm-linkbtn", { type: "button", title: glossary(r.name) ? `${r.name}: ${glossary(r.name)}` : "Show it in the niche table", onclick: () => pickTag(r.tag, { toggle: false }) }, r.name),
        glossary(r.name) ? h("span.mm-dim", { title: glossary(r.name) }, " ⓘ") : null,
        h("p.mm-rise-words", r.words),
        h("p.mm-rise-act", { class: `is-${r.stage}` }, h("b", act.lead), " ", act.rest,
          act.pair ? h("span.mm-dim", ` (${pct(act.pair.hit)} hit chance, ${plural(act.pair.n, "game")}, ${act.pair.recent} new in 90 days)`) : null)),
      sparkline(r.spark, `${r.name}: new games got ${times(r.spark[0])} the reviews of an average new game in ${monthName(from)}, ${times(r.spark.at(-1))} in ${monthName(to)}`));
  };
  return h("section.mm-section", h("h2", title), sub,
    active.length ? h("ol.mm-rise", ...active.map(row)) : h("p.mm-note", "No early or getting-crowded rise right now: only late ones."),
    late.length ? fold("rise-late", h("span", h("b", `Already late (${late.length})`), h("span.mm-late-arrow", " ▸"), h("span.mm-dim", ` the rush has arrived: ${pct(RISE_RULES.lateShare, 1)}+ of all new releases`)),
      h("ol.mm-rise", ...late.map((r, i) => row(r, active.length + i)))) : null,
    h("p.mm-small", `Lines: reviews per new game against an average new Steam game, per release month, ${monthName(from)} to ${monthName(to)} (its own scale; the shaded end is the last 3 months). ${g.monthDone > 0 && g.monthDone < 1 ? "This month is still going, so it's left out. " : ""}Stages (by how many are making it): `,
      ...Object.keys(STAGE).flatMap((k, i) => [i ? "; " : "", h("b", STAGE[k]), ` ${STAGE_TIP[k].charAt(0).toLowerCase()}${STAGE_TIP[k].slice(1, -1)}`]),
      ". The angle is the best-scoring tag pair with it in the gap finder below."));
}
const monthName = (ym) => { const [y, m] = String(ym).split("-"); return `${MONTHS[Number(m) - 1]} ${y}`; };

// --- Score bars (top 25) ---

// A bar in two parts, bottom to top: demand growth, colored by where demand is heading, then
// opportunity (hit chance, earnings per game and few rivals together) in blue. The exact split is in
// the tooltip.
const BAR_PARTS = [["growth", ["growth"]], ["opp", ["hit", "typical", "quiet"]]];

function scoreBars(rows) {
  const h = C.h, svgEl = C.svgEl;
  // Every tag, best first. The first 25 fill the card as before; the rest scroll in from the right,
  // down to the worst. So the scroll can't be mistaken for picks, every tag below the median is
  // checkered (named in the legend).
  const list = [...rows].sort((a, b) => b.score - a.score);
  if (!list.length) return h("p.mm-note", "No niche to show.");
  const VIS = 25, W0 = 760, H = 300, M = { top: 8, right: 52, bottom: 104, left: 30 };
  const bw = (W0 - M.left - M.right) / VIS, W = M.left + list.length * bw + M.right;
  const base = H - M.bottom, ymax = 100, mid = median(rows.map((r) => r.score));
  const firstLow = mid == null ? -1 : list.findIndex((r) => r.score < mid);
  const y = (v) => base - (v / ymax) * (base - M.top);
  const xAt = (i) => M.left + i * bw;
  const scale = W / W0;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "mm-svg mm-bars-svg", role: "img", style: `width:${scale * 100}%;min-width:${Math.round(620 * scale)}px`,
    "aria-label": `Every niche by opportunity score, best first: the top ${Math.min(VIS, list.length)} first, the rest to the right` });
  const pat = svgEl("pattern", { id: "mm-low-hatch", width: 8, height: 8, patternUnits: "userSpaceOnUse" });
  pat.append(svgEl("rect", { x: 0, y: 0, width: 4, height: 4, class: "mm-low-sq" }), svgEl("rect", { x: 4, y: 4, width: 4, height: 4, class: "mm-low-sq" }));
  const defs = svgEl("defs"); defs.append(pat); svg.append(defs);
  const text = (attrs, s, parent = svg) => { const el = svgEl("text", attrs); el.textContent = s; parent.append(el); return el; };
  for (const v of [0, 25, 50, 75, 100]) {
    if (v) svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: y(v), y2: y(v), class: "mm-grid" }));
    // A tick label that would touch the median's own label on the axis gives way.
    if (mid == null || Math.abs(v - mid) >= 7) text({ x: M.left - 5, y: y(v) + 4, "text-anchor": "end", class: "mm-axis" }, String(v));
  }
  list.forEach((r, i) => {
    const on = r.tag === st.sel, low = firstLow >= 0 && i >= firstLow, cx = xAt(i) + bw / 2, w = bw * 0.74, top_ = y(r.score);
    const g = svgEl("g", { class: `mm-barg${on ? " is-sel" : ""}${low ? " is-low" : ""}`, "data-tag": r.tag, tabindex: "0", role: "button", "aria-label": `#${i + 1} ${r.name}: score ${r.score}${low ? ", below the median" : ""}. Pick it.` });
    // The bar as a stack of its score parts, scaled so they add up to the score; the growth part at
    // the bottom, colored by where the niche is heading.
    const pts = BAR_PARTS.map(([, ks]) => ks.reduce((a, k) => a + SCORE_WEIGHTS[k] * (r.parts?.[k] ?? 0), 0));
    const sum = pts.reduce((a, b) => a + b, 0) || 1;
    const clip = `mm-bc-${i}`;
    const cp = svgEl("clipPath", { id: clip });
    cp.append(svgEl("rect", { x: cx - w / 2, y: top_, width: w, height: base - top_, rx: 3 }));
    g.append(cp);
    const stack = svgEl("g", { "clip-path": `url(#${clip})` });
    // The growth strip is never thinner than GROWTH_MIN px, so a shrinking niche (few growth points)
    // still shows its green; the blue part above gives up those pixels and the bar keeps its height.
    const GROWTH_MIN = 9, full = base - top_;
    const gh = Math.min(full, Math.max(GROWTH_MIN, base - y((pts[0] / sum) * r.score)));
    let at = base;
    BAR_PARTS.forEach(([k], j) => {
      const hgt = j === 0 ? gh : full - gh;
      if (hgt <= 0) return;
      stack.append(svgEl("rect", { x: cx - w / 2, y: at - hgt, width: w, height: hgt, fill: k === "growth" ? DEMAND_COLOR(r) : "var(--sw-1)", class: "mm-bar-seg" }));
      at -= hgt;
    });
    // Below the median: the same colors under a checkerboard.
    if (low) stack.append(svgEl("rect", { x: cx - w / 2, y: top_, width: w, height: full, fill: "url(#mm-low-hatch)", "pointer-events": "none" }));
    g.append(stack);
    if (on) g.append(svgEl("rect", { x: cx - w / 2 - 2, y: top_ - 2, width: w + 4, height: base - top_ + 2, rx: 4, class: "mm-bar-selbox" }));
    text({ x: cx, y: top_ - 5, "text-anchor": "middle", class: "mm-barval-out" }, String(r.score), g);
    const name = r.name.length > 17 ? `${r.name.slice(0, 16)}…` : r.name;
    text({ x: cx + 4, y: base + 10, "text-anchor": "end", transform: `rotate(-55 ${cx + 4} ${base + 10})`, class: `mm-barname${on ? " is-sel" : ""}` }, name, g);
    g.append(svgEl("rect", { x: cx - bw / 2, y: M.top, width: bw, height: H - M.top, fill: "transparent" }));
    g.__row = r;
    svg.append(g);
  });
  // The median line across everything; its value sits on the y-axis, "median" at the far end.
  if (mid != null) {
    svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: y(mid), y2: y(mid), class: "mm-ref mm-ref-bars" }));
    text({ x: M.left - 5, y: y(mid) + 4, "text-anchor": "end", class: "mm-axis mm-med-tick" }, String(Math.round(mid)));
    text({ x: W - M.right + 6, y: y(mid) + 4, class: "mm-axis mm-med-tick" }, "median");
  }
  const box = h("div.mm-chart",
    h("div.mm-legend", h("span", h("i.mm-key", { style: "background:var(--sw-1)" }), h("b", "Opportunity"), ": hit chance, earnings per game and few rivals"),
      h("span", h("b", "Demand"), " at the bottom, colored by where it's heading:")),
    h("div.mm-legend", ...DEMAND_WORDS.map(([c, w]) => C.h("span", { title: DEMAND_TIP }, C.h("i.mm-key", { style: `background:${c}` }), w)),
      h("span", h("i.mm-key.mm-key-low"), "Below the median (scroll right): not picks"),
      h("span", h("i.mm-key.mm-key-selbox"), "The tag you picked (click a bar, dot or row to pick one)")),
    h("div.mm-hscroll", svg),
    h("p.mm-small.mm-tight", h("b", "Opportunity score. "), SCORE_TEXT, ` The dashed line is the median score of all ${rows.length} listed tags. Scroll the chart sideways for every tag after the top ${VIS}, down to the worst. Hover a bar for the full breakdown. Click a bar to pick that tag.`));
  wireChart(svg, box, ".mm-barg");
  return box;
}

// Hover tooltips and click-to-pick for the bars and the dots.
function wireChart(svg, box, sel) {
  const tip = tipFor(box);
  const find = (ev) => ev.target.closest?.(sel)?.__row || ev.target.closest?.(".mm-dl")?.__row;
  svg.addEventListener("pointermove", (ev) => { const r = find(ev); if (!r) return tip.hide(); tip.show(tagTip(r), ev); });
  svg.addEventListener("pointerleave", () => tip.hide());
  svg.addEventListener("click", (ev) => { const r = find(ev); if (r) selectTag(r.tag); });
  svg.addEventListener("keydown", (ev) => { if (ev.key === "Enter" || ev.key === " ") { const r = find(ev); if (r) { ev.preventDefault(); selectTag(r.tag); } } });
}

// --- The scatter: every tag as a dot sized by a typical game's reviews, brightness by review pace ---

// Dot radius: area grows with a typical game's reviews (sqrt scale), with a floor so 0 still shows.
const R_MIN = 3, R_MAX = 13;
const dotR = (v, vmax) => Math.sqrt(R_MIN ** 2 + (R_MAX ** 2 - R_MIN ** 2) * clamp((v || 0) / Math.max(1, vmax)));

function scatterCard(rows, base) {
  const h = C.h, svgEl = C.svgEl, sel = rows.find((r) => r.tag === st.sel) || null;
  if (!rows.length) return null;
  const pace = st.files.games ? reviewPace() : null;
  const W = 760, H = 440, M = { top: 16, right: 64, bottom: 52, left: 58 };
  const xs = rows.map((r) => Math.max(1, r.releases));
  const lx0 = Math.log10(Math.max(1, Math.min(...xs) * 0.8)), lx1 = Math.log10(Math.max(...xs) * 1.2);
  const ymax = niceMax(Math.max(...rows.map((r) => r.hitRate), base * 2) * 1.06);
  const vmax = Math.max(...rows.map((r) => typicalOf(r) || 0), 1);
  const x = (v) => M.left + ((Math.log10(Math.max(1, v)) - lx0) / (lx1 - lx0)) * (W - M.left - M.right);
  const y = (v) => H - M.bottom - (v / ymax) * (H - M.top - M.bottom);
  const xSplit = median(xs), ySplit = base * 1.5;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "mm-svg", role: "img", "aria-label": "Every tag: new games in 90 days against hit chance; dot size is what a typical paid game earns, how solid a dot is shows how fast new games collect reviews" });
  const text = (attrs, s) => { const el = svgEl("text", attrs); el.textContent = s; svg.append(el); return el; };
  // The most attractive corner: few rivals, high hit chance. Named in the legend, never written on.
  svg.append(svgEl("rect", { x: M.left, y: M.top, width: x(xSplit) - M.left, height: y(ySplit) - M.top, rx: 8, class: "mm-gapzone" }));
  const yStep = ymax / 5;
  for (let k = 0; k <= 5; k++) {
    const v = yStep * k;
    svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: y(v), y2: y(v), class: k ? "mm-grid" : "mm-base" }));
    text({ x: M.left - 7, y: y(v) + 4, "text-anchor": "end", class: "mm-axis" }, pct(v));
  }
  for (const v of [10, 20, 50, 100, 200, 500, 1000, 2000, 5000]) {
    if (Math.log10(v) < lx0 || Math.log10(v) > lx1) continue;
    svg.append(svgEl("line", { x1: x(v), x2: x(v), y1: M.top, y2: H - M.bottom, class: "mm-grid" }));
    text({ x: x(v), y: H - M.bottom + 16, "text-anchor": "middle", class: "mm-axis" }, fmtK(v));
  }
  text({ x: (M.left + W - M.right) / 2, y: H - 8, "text-anchor": "middle", class: "mm-axis mm-axis-title" }, "New games with the tag in the last 90 days (log scale)");
  text({ x: M.left, y: H - 8, class: "mm-axis mm-axis-end" }, "← fewer rivals");
  text({ x: W - M.right, y: H - 8, "text-anchor": "end", class: "mm-axis mm-axis-end" }, "more rivals →");
  const yt = (M.top + H - M.bottom) / 2;
  text({ x: 14, y: yt, "text-anchor": "middle", transform: `rotate(-90 14 ${yt})`, class: "mm-axis mm-axis-title" }, "Hit chance (share of paid games that earn a hit)");
  svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: y(base), y2: y(base), class: "mm-ref" }));
  text({ x: W - M.right + 6, y: y(base) - 2, class: "mm-axis" }, "All Steam");
  text({ x: W - M.right + 6, y: y(base) + 11, class: "mm-axis" }, pct(base));
  // Dots: big ones first so small ones stay on top and clickable; the picked one last.
  const geo = new Map(rows.map((r) => [r, { cx: x(r.releases), cy: y(r.hitRate), r: dotR(typicalOf(r), vmax), lv: pace ? paceLevel(pace.tags.get(r.tag)?.ratio) : null }]));
  const dots = svgEl("g");
  const order0 = [...rows].sort((a, b) => geo.get(b).r - geo.get(a).r);
  for (const r of [...order0.filter((r) => r !== sel), ...(sel ? [sel] : [])]) {
    const { cx, cy, r: R, lv } = geo.get(r), on = r === sel;
    const g = svgEl("g", { class: `mm-dot${on ? " is-sel" : ""}`, "data-tag": r.tag, tabindex: "0", role: "button", "aria-label": `${r.name}: hit chance ${pct(r.hitRate)}, ${r.releases} new games in 90 days, typical game ${typFmt(r, typicalOf(r))}. Pick it.` });
    if (on) g.append(svgEl("circle", { cx, cy, r: R + 7, class: "mm-sel-ring" }));
    g.append(svgEl("circle", { cx, cy, r: R, fill: on ? "var(--fb-accent)" : DIR_COLOR(r), class: "mm-dot-c", style: lv == null || on ? null : `--op:${PACE_OPACITY[lv]}` }));
    g.append(svgEl("circle", { cx, cy, r: Math.max(R + 3, 9), fill: "transparent" }));
    g.__row = r;
    dots.append(g);
  }
  svg.append(dots);
  // Labels: as many as fit, beside, above or below the dot, skipped where they'd cover another label
  // or a dot. Dots that sit almost on top of each other share one label ("FMV + Psychological Horror").
  // Order: the picked tag, then the most attractive corner (shared labels first; these may cover small
  // dots, on a halo), then the rest by score.
  const CH = 5.9, LH = 11;
  const inZone = (r) => r.releases <= xSplit && r.hitRate >= ySplit;
  const lead = new Map(), members = new Map();
  for (const r of order0) {
    const a = geo.get(r);
    const host = [...members.keys()].find((l) => { const b = geo.get(l); return Math.hypot(a.cx - b.cx, a.cy - b.cy) < 0.6 * Math.max(a.r, b.r); });
    if (host) { members.get(host).push(r); lead.set(r, host); } else { members.set(r, [r]); lead.set(r, r); }
  }
  // The label's wordings, longest first: a shared label falls back to "FMV + 1 more" where the full one won't fit.
  // Each wording is a list of [text, tag or null]; a tag's name is drawn in its dot's color.
  const labelTexts = (r) => {
    const g = members.get(r) || [r];
    if (g.length === 1) return [[[r.name, r]]];
    const rest = g.filter((m) => m !== r);
    return [rest.length === 1 ? [[r.name, r], [" + ", null], [rest[0].name, rest[0]]] : [[r.name, r], [" + ", null], [rest[0].name, rest[0]], [` + ${rest.length - 1} more`, null]],
      [[r.name, r], [` + ${rest.length} more`, null]]];
  };
  const dotBoxes = rows.map((r) => { const { cx, cy, r: R } = geo.get(r); const e = R + 3; return [cx - e, cy - e, cx + e, cy + e, r]; });
  const bigBoxes = dotBoxes.filter((p) => geo.get(p[4]).r > 5);
  const hits = (b, boxes, own) => boxes.some((p) => !(own && own.includes(p[4])) && b[0] < p[2] && b[2] > p[0] && b[1] < p[3] && b[3] > p[1]);
  const placed = [];
  const leaders = rows.filter((r) => lead.get(r) === r);
  const selLead = sel ? lead.get(sel) : null;
  const order = [...(selLead ? [selLead] : []),
    ...leaders.filter((r) => r !== selLead && inZone(r)).sort((a, b) => members.get(b).length - members.get(a).length || b.score - a.score),
    ...leaders.filter((r) => r !== selLead && !inZone(r)).sort((a, b) => b.score - a.score)];
  for (const r of order) {
    const { cx, cy, r: R } = geo.get(r), on = r === selLead, zone = inZone(r), own = members.get(r);
    // Tries each wording in each spot, first keeping clear of dots; in the corner, then over any dot
    // (the halo keeps it readable), never over another label.
    let box = null, name = null;
    for (const avoid of zone ? [bigBoxes, []] : [dotBoxes]) {
      for (const t of labelTexts(r)) {
        const w = t.map(([x]) => x).join("").length * (on ? CH * 1.15 : CH) + 2;
        const spots = [[cx + R + 4, cy - LH / 2 - 1], [cx - R - 4 - w, cy - LH / 2 - 1], [cx - w / 2, cy - R - 3 - LH], [cx - w / 2, cy + R + 3]];
        for (const [left, top_] of spots) {
          const b = [left, top_, left + w, top_ + LH + 1, r];
          if (b[0] < M.left + 1 || b[2] > W - M.right - 1 || b[1] < M.top || b[3] > H - M.bottom) continue;
          if (!on && (hits(b, avoid, own) || hits(b, placed, null))) continue;
          box = b; break;
        }
        if (box) { name = t; break; }
      }
      if (box) break;
    }
    if (!box) continue;
    placed.push(box);
    const label = text({ x: box[0], y: box[1] + LH - 1.6, class: `mm-dl${on ? " mm-dl-sel" : ""}${zone ? " mm-dl-zone" : ""}` }, "");
    for (const [part, m] of name) {
      const ts = svgEl("tspan", m && !on ? { style: `fill:${m === sel ? "var(--fb-accent)" : m.dir ? DIR_COLOR(m) : "var(--fb-ink-2)"}` } : {});
      ts.textContent = part;
      label.append(ts);
    }
    label.__row = r;
    const tt = svgEl("title");
    tt.textContent = own.map((m) => { const gl = glossary(m.name); return gl ? `${m.name}: ${gl}` : m.name; }).join("\n");
    label.append(tt);
  }
  // Keys: three example sizes, and the pace brightness at its levels, drawn with the same functions as the chart.
  const keySvg = (items) => {
    const k = svgEl("svg", { class: "mm-keysvg", viewBox: `0 0 ${items.length * 34} 34`, width: items.length * 34, height: 34, "aria-hidden": "true" });
    items.forEach((draw, i) => draw(k, 17 + i * 34, 17));
    return k;
  };
  const money = rows.some(isMoney);
  const sizes = money ? [...new Set([vmax / 16, vmax / 4, vmax].map((v) => Math.max(1, Math.round(v / 1000) * 1000)))]
    : [...new Set([5, 20, Math.max(40, Math.round(vmax / 10) * 10)].filter((v) => v <= vmax * 1.2))];
  const sizeKey = h("span.mm-keygroup", h("span", h("b", "Dot size"), money ? ": what a typical (median) paid game in the tag earns (estimate)" : ": reviews a typical (median) game in the tag gets"),
    ...sizes.map((v) => h("span.mm-keyitem", keySvg([(k, cx, cy) => k.append(svgEl("circle", { cx, cy, r: dotR(v, vmax), class: "mm-key-dot" }))]), money ? usd(v) : fmtK(v))));
  const ringKey = pace ? h("span.mm-keygroup", h("span", h("b", "Brightness"), `: how fast the tag's newest games (out 2 weeks to 3 months) are collecting reviews, against a typical new Steam game (${pace.base.toFixed(1)} reviews a month). More solid dot = reviews coming in faster.`),
    ...[0, 1, 2, 3].map((lv) => h("span.mm-keyitem", keySvg([(k, cx, cy) => {
      k.append(svgEl("circle", { cx, cy, r: 7, class: "mm-key-dot mm-key-pace", style: `--op:${PACE_OPACITY[lv]}` }));
    }]), PACE_WORDS[lv])))
    : h("span.mm-keygroup.mm-dim", "Brightness (review pace) appears once the release list has loaded.");
  const box = h("div.mm-chart",
    h("div.mm-legend",
      h("span", h("i.mm-key.mm-key-zone"), h("b", "Most attractive corner"), `: fewer new games than half the tags, and ${times(1.5)} Steam's hit chance or better`)),
    h("div.mm-legend",
      ...dirLegend("Dot"),
      h("span", h("i.mm-key.mm-key-sel"), "The tag you picked (click a dot, bar or row to pick one)")),
    h("div.mm-legend.mm-legend-keys", sizeKey, ringKey),
    h("div.mm-hscroll", svg),
    h("p.mm-small.mm-tight", `Each dot is a tag (${rows.length} shown). Labels show where they fit; hover any dot for its numbers.`),
    sel ? h("div.mm-picked", h("span", "Picked: ", h("b", sel.name), ` · score ${sel.score} · ${pct(sel.hitRate)} earn a hit · ${fmtK(sel.releases)} new in 90 days`),
      btn("Show in the table ↓", () => pickTag(sel.tag, { toggle: false })), btn("Clear", () => selectTag(sel.tag)))
      : h("p.mm-small.mm-tight", "Nothing picked: click a dot, a bar or a table row."));
  wireChart(svg, box, ".mm-dot");
  return box;
}

// --- The ranked niche table (a row click opens a line in plain words) ---

function nicheTable(all, t) {
  const h = C.h, win = t.supplyWindow || 90;
  const q = st.q.trim().toLowerCase();
  const rows = q ? all.filter((r) => r.name.toLowerCase().includes(q)) : all;
  const shown = rows.slice(0, q ? Math.max(40, st.shown) : st.shown);
  const maxHit = Math.max(t.baseHitRate * 2, ...all.slice(0, 200).map((r) => r.hitRate));
  const best = st.files.games ? bestRecent() : null;
  const arrow = (r) => r.dir > 0 ? h("span.mm-up", " ↑") : r.dir < 0 ? h("span.mm-down", " ↓") : h("span.mm-dim", " →");
  const COLS = 8;
  const body = [];
  for (const r of shown) {
    const on = r.tag === st.sel, gl = glossary(r.name);
    body.push(h("tr.mm-nrow", { "data-tag": String(r.tag), class: on ? "is-sel" : null, tabindex: "0", "aria-expanded": String(on),
      onclick: () => selectTag(r.tag), onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); selectTag(r.tag); } } },
      h("td.mm-num.mm-dim", String(all.indexOf(r) + 1)),
      h("td", { title: gl ? `${r.name}: ${gl}` : null }, h("b", r.name), gl ? h("span.mm-dim", " ⓘ") : null),
      h("td.mm-num", { title: SCORE_TEXT }, h("div.mm-barcell", h("span.mm-cbar.mm-cbar-w", h("i", { style: `width:${clamp(r.score / 100) * 100}%;background:var(--sw-1)` })), h("b", String(r.score)))),
      h("td.mm-num", { title: `${num(r.hits)} of ${num(r.hitGames)} recent paid games earned a hit; pulled toward Steam's rate for fairness.${r.freeGames ? ` ${num(r.freeGames)} free games left out.` : ""}` },
        h("div.mm-barcell", h("span.mm-cbar.mm-vs", h("i", { style: `width:${clamp(r.hitRate / maxHit) * 100}%;background:${r.lift >= 1.5 ? "var(--sw-3)" : "var(--sw-1)"}` }), h("b", { style: `left:${clamp(t.baseHitRate / maxHit) * 100}%` })),
          h("span", h("b", pct(r.hitRate)), h("span.mm-dim", ` ${times(r.lift)}`)))),
      h("td.mm-num", isMoney(r) ? usd(typicalOf(r)) : fmtK(typicalOf(r))),
      h("td.mm-num", isMoney(r) ? usd(topOf(r)) : fmtK(topOf(r))),
      h("td.mm-num", { title: `${fmtK(r.releasesYearAgo)} in the same ${win} days a year ago: ${growthWords(r.supply)}.` }, fmtK(r.releases), arrow(r)),
      h("td", confPill(r.conf, r.sure))));
    if (on) {
      const games = best?.get(r.tag) || [];
      body.push(h("tr.mm-ndetail", h("td", { colspan: COLS },
        gl ? h("p.mm-gloss", gl) : null,
        h("p", `${num(r.hits)} of its ${num(r.hitGames)} recent paid games earned a hit: about ${oneIn(r.hitRate)}, against ${oneIn(t.baseHitRate)} on Steam${r.freeGames ? ` (${num(r.freeGames)} free games left out)` : ""}. A typical one earns ${typFmt(r, typicalOf(r))}; one in its best 10% ${typFmt(r, topOf(r))}. ${demandWords(r.demand).replace(/^./, (c) => c.toUpperCase())}. ${num(r.releases)} came out in the last ${win} days (${num(r.releasesYearAgo)} a year ago): ${growthWords(r.supply)}. ${r.why}`),
        games.length ? h("p.mm-line", "Best recent games: ", ...games.flatMap((g, i) => [i ? ", " : "", link(storeUrl(g.appid), g.name), h("span.mm-dim", ` (${fmtK(g.reviews)} reviews, ${dayShort(g.day)} ${new Date(g.day * DAY * 1000).getUTCFullYear()})`)]), ".")
          : st.files.games ? null : h("p.mm-small.mm-tight", "Loading its best recent games…"),
        h("div.mm-controls", btn("Unpick", () => selectTag(r.tag))))));
    }
  }
  const cols = [
    { label: "#" }, { label: "Niche", tip: "Hover a name with ⓘ for what it means." },
    { label: "Score", num: true, tip: SCORE_TEXT },
    { label: "Hit chance", num: true, tip: `Share of its recent paid games in the top 10% of their release fortnight by estimated revenue, against Steam's ${pct(t.baseHitRate)} (the black tick). ×: how many times Steam's.` },
    { label: "Typical game", num: true, tip: "What an ordinary (median) recent paid game in it will earn over its lifetime, after Steam's cut (estimate)." },
    { label: "Top 10%", num: true, tip: "What a paid game in its best 10% will earn (estimate)." },
    { label: `New in ${win} days`, num: true, tip: `Games released with the tag in the last ${win} days. Arrow: more (↑) or fewer (↓) than a year ago, as a share of Steam's releases.` },
    { label: "How sure", tip: "By how many games the hit chance stands on: solid 100+, likely 40+, thin data fewer. ± is a rough 90% range." },
  ];
  return section("Every niche, ranked",
    "Click a row for what its numbers mean and its best recent games.",
    h("div.mm-controls",
      seg([["best", "Best overall"], ["quiet", "Least crowded"]], st.sort, (v) => { st.sort = v; st.shown = 15; save("sort", v); }, "Sort niches"),
      h("input.mm-input", { type: "search", "data-key": "niche-q", value: st.q, placeholder: "Find a tag", "aria-label": "Find a tag", oninput: (e) => { st.q = e.target.value; redrawKeeping(e); } }),
      h("span.mm-small.mm-inline-note", st.sort === "quiet" ? `Fewest new games first, among tags with at least ${times(1.5)} Steam's hit chance.` : "Highest opportunity score first.")),
    rows.length ? sortTable(cols, body, null, null, "mm-ntable") : h("p.mm-note", "No tag matches."),
    q ? null : more(st.shown, rows.length, () => { st.shown += 15; }));
}

// The best recent games per tag (released in the last year, by reviews), for the table's detail lines.
function bestRecent() {
  return memo("bestRecent", () => {
    const d = today(), adult = adultIds(), out = new Map();
    for (const g of gamesList()) {
      if (d - g.day > 365 || d - g.day < 0 || isJoke(g.name) || g.top.some((t) => adult.has(t))) continue;
      for (const t of g.top) {
        let l = out.get(t);
        if (!l) out.set(t, l = []);
        if (l.length < 3 || g.reviews > l[2].reviews) { l.push(g); l.sort((a, b) => b.reviews - a.reviews); if (l.length > 3) l.pop(); }
      }
    }
    return out;
  });
}

// --- The gap finder lives in market-gaps.js ---

function gapBlock() {
  const h = C.h, title = "Tag pairs: the gap finder";
  if (st.errors.games) return section(title, null, h("p.mm-note", st.errors.games, " ", btn("Try again", () => load(["games"]))));
  if (!st.files.games) return section(title, null, h("p.mm-note", "Loading three years of releases (a few MB, once)…"));
  try { return gapView(C, { overview: st.files.overview, trends: st.files.trends, games: st.files.games }, { small: st.small }, draw); }
  catch (e) { console.error(e); return section(title, null, h("p.mm-note", `The gap finder couldn't draw: ${e.message}`)); }
}

// --- 3. How is Steam doing? ------------------------------------------------------------

function steamView() {
  const h = C.h;
  const g = st.files.growth;
  // Numbers with only weeks of data (launch discounts, the sale lift) go last, under one warning.
  const early = section("Too early to trust", "Weeks of daily data, not years: a first look that fills in by itself. Check again in spring 2027.",
    launchDiscounts(g?.launchDiscounts), saleEarly(C, g?.insights, { section, pct, num }));
  const part = (id, el) => { if (el) el.id = `mm-s-${id}`; return el; };
  return h("div", steamSummary(), part("launch", launchSection()), part("before", insightsSection(C, g?.insights, { section, pct, num })), part("crowd", crowdSection()), part("price", priceSection()), part("now", releasesSection()), early, alertsFold());
}

// The page's answers, one number each. A click goes to where it comes from.
function steamSummary() {
  const h = C.h, g = st.files.growth, w = releaseWhen(), s = growthNow(), a = memo("aiShare", () => aiShare(g)), ai = a ? aiRecent(a, 0).all : null;
  const lead = (g?.insights?.leadTime?.bands || []).find((b) => b.same >= 1.1 && b.n >= 100);
  const box = (id, label, big, note, cls = null) => h("button.mm-tile.mm-sum", { type: "button", class: cls, onclick: () => jumpTo(id) }, h("span.mm-tile-l", label), h("span.mm-tile-v", big), note ? h("span.mm-tile-s", note) : null);
  return h("div.mm-sums",
    w?.day ? box("launch", "Best time to release", `${w.day}${w.time ? ` ${w.time}` : ""}`, "your time", "is-good") : null,
    w?.good.length ? box("launch", "Good months", w.good.join(", "), null, "is-good") : null,
    w?.avoid.length ? box("launch", "Weak months", w.avoid.join(", "), null, "is-bad") : null,
    lead ? box("before", "Store page up", lead.key, "before release does best against alike games") : null,
    s ? box("crowd", "New games a year", num(s.rel.at(-1)), `${times(s.gr)} since ${s.years[0]}, players only ${times(s.ur)}`) : null,
    ai != null ? box("crowd", "New games that say they use AI", pct(ai), null) : null);
}

// A big number with a label over it and a line under it.
const tile = (label, value, sub, cls = null) => C.h("div.mm-tile", { class: cls }, C.h("div.mm-tile-l", label), C.h("div.mm-tile-v", value), sub ? C.h("div.mm-tile-s", sub) : null);

// The AI share over the three months up to `back` months before the newest one, pooled so one
// thin month doesn't swing it. { all, top, label } (null when too few games were read).
function aiRecent(a, back) {
  const last = a.all.findLastIndex((v) => v != null) - back;
  if (last < 2) return { all: null, top: null, label: "" };
  const ix = [last - 2, last - 1, last];
  const sum = (k) => ix.reduce((t, i) => t + (a[k][i] || 0), 0);
  const read = sum("read"), topRead = sum("topRead");
  return { all: read >= AI_MIN_READ ? sum("disclosed") / read : null, top: topRead >= AI_MIN_READ ? sum("topDisclosed") / topRead : null,
    label: `${a.labels[ix[0]]} – ${a.labels[last]}`, read, topRead };
}

// Steam's growth (games against players) and the AI share, as a row of plain numbers; the charts fold away.
function crowdSection() {
  const h = C.h, g = st.files.growth, s = growthNow(), title = "Is Steam getting more crowded?";
  const a = memo("aiShare", () => aiShare(g));
  if (!s && !a) return section(title, null, h("p.mm-note", "No numbers yet."));
  const tiles = [], folds = [], shown = [];
  if (s) {
    const lastUsers = s.users.filter((v) => v != null).at(-1);
    tiles.push(tile("New games a year", num(s.rel.at(-1)), `${times(s.gr)} since ${s.years[0]}${s.partial ? ", at this year's pace" : ""}`));
    tiles.push(tile("Steam's peak players", short(lastUsers), `${times(s.ur)} since ${s.years[0]}`));
    if (s.q) tiles.push(tile(`New games a year with ${s.qMin}+ reviews`, num(s.q.at(-1)), `${times(s.q.at(-1) / s.q[0])} since ${s.years[0]}: the games players found`));
    const chart = lineChart({
      labels: s.years.map(String), yLabel: `${s.years[0]} = 100`, fmt: (v) => v == null ? "–" : String(Math.round(v)),
      series: [
        { name: "Games released", color: "var(--sw-1)", values: s.relIdx, raw: s.rel, rawFmt: (v) => `${num(v)} games`, pace: s.partial },
        { name: "Steam's peak players", color: "var(--sw-3)", values: s.usersIdx, raw: s.users, rawFmt: (v) => `${short(v)} players` },
        s.q ? { name: `Games with ${s.qMin}+ reviews`, color: "var(--sw-2)", values: s.qIdx, raw: s.q, rawFmt: (v) => `${num(v)} games`, pace: s.partial } : null,
      ].filter(Boolean),
      note: [
        s.partial ? `${s.years.at(-1)} is still going: its games lines are dashed, this year's pace for a whole year (${num(s.sofar)} out so far${s.q ? `, ${num(s.qSofar)} with ${s.qMin}+ reviews` : ""}).` : null,
        s.q ? `Recent games have had less time to collect reviews, so the last year or two undercount the third line.` : null,
      ].filter(Boolean).join(" ") || null,
    });
    // Two tower charts with the real numbers, side by side: games a year and Steam's peak players.
    // Each games tower is coloured by how many players there were per new game that year, against
    // the first year: green more, grey about the same, orange fewer (more crowded). Legend under it.
    const per = s.rel.map((r, i) => r && s.users[i] ? s.users[i] / r : null), per0 = per[0];
    const tip = (i) => per[i] == null ? "" : ` · about ${num(Math.round(per[i]))} players per new game`;
    const compact = (n) => n == null ? "–" : n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : num(n);
    // AI games per year: the share that disclose AI among the games read that year, times the year's
    // games (paced like them); the same for games with 10+ reviews. Only years the AI reading covers.
    const ai = g.ai, aiYear = s.years.map(() => null), aiTop = s.years.map(() => null);
    if (ai?.mRead && g.months) s.years.forEach((yr, i) => {
      const ms = g.months.map((m, k) => (m.startsWith(`${yr}-`) ? k : -1)).filter((k) => k >= 0);
      const add = (key) => ms.reduce((t, k) => t + (ai[key][k] || 0), 0);
      if (add("mRead") >= 200) aiYear[i] = s.rel[i] * add("m") / add("mRead");
      if (add("mqRead") >= 100 && s.q) aiTop[i] = s.q[i] * add("mq") / add("mqRead");
    });
    shown.push(crowdBars(s.years, s.rel, s.users, compact, s.partial, tip, s.q, aiYear, aiTop));
    shown.push(h("div.mm-legend",
      h("span", h("i.mm-key", { style: "background:var(--sw-3)" }), "Line: Steam's peak players (growth since " + s.years[0] + ")"),
      h("span", h("i.mm-key", { style: "background:var(--sw-2)" }), "Dashed line: games that say they use AI"),
      h("span", h("i.mm-key", { style: "background:var(--sw-1)" }), "Pillar: new games a year"),
      s.q ? h("span", h("i.mm-key", { style: "background:var(--sw-1)" }), `Solid: reached ${s.qMin}+ reviews (% on top) · faded: didn't`) : null,
      null));
    if (s.partial) shown.push(h("p.mm-small", `${s.years.at(-1)} is still going: its pillar is this year's pace for a whole year (${num(s.sofar)} out so far). Where a pillar rises over the players line, games grew faster than players. Point at a pillar for its numbers.`));
    folds.push(fold("crowd-chart", "Growth chart and sources",
      s.q || g?.total?.q ? h("div.mm-controls", h("span.mm-small.mm-inline-note", "Third line: games with at least"),
        seg(REVIEW_STEPS.map((v) => [v, `${v} reviews`]), st.qMin, (v) => { st.qMin = v; save("qMin", String(v)); }, "Reviews needed")) : null,
      chartCard(chart),
      h("p.mm-small", "Each line starts at 100, so they show how fast each grew, not how big they are."),
      h("p.mm-line", "Player numbers: Steam's all-time record of users online at once as of each year's end, as Valve reported it at the time. From November 2026 the server keeps each day's peak from Steam's own stats feed."),
      h("ul.mm-sources", ...(g.users.records || []).map((r) => h("li", `${r.date}: ${short(r.users)} `, link(r.source, "source"))))));
  }
  if (a) {
    const now = aiRecent(a, 0), before = aiRecent(a, 12);
    const was = (v) => v != null ? `, ${pct(v)} a year before` : "";
    if (now.all != null) tiles.push(tile("New games that say they use AI", pct(now.all), `${now.label}${was(before.all)}`, "is-ai"));
    if (now.top != null) tiles.push(tile(`AI among new games with ${a.minReviews}+ reviews`, pct(now.top), `the games players found${was(before.top)}`, "is-ai"));
    const fmt = (v) => v == null ? "–" : `${Math.round(v * 100)}%`;
    const top = a.top.some((v) => v != null);
    const chart = lineChart({
      labels: a.labels, yLabel: "Share that disclose AI", fmt, indexed: false,
      max: [0.04, 0.08, 0.12, 0.2, 0.24, 0.4, 0.6, 0.8, 1].find((m) => m >= Math.max(...a.all, ...a.top, 0.02) * 1.1) || 1,
      series: [
        { name: "All new games", color: "var(--sw-1)", values: a.all, raw: a.read.map((r, i) => [a.disclosed[i], r]), rawFmt: ([d, r]) => `${num(d)} of ${num(r)}` },
        top ? { name: `Games with ${a.minReviews}+ reviews`, color: "var(--sw-2)", values: a.top, raw: a.topRead.map((r, i) => [a.topDisclosed[i], r]), rawFmt: ([d, r]) => `${num(d)} of ${num(r)}` } : null,
      ].filter(Boolean),
      note: [
        a.readTotal < a.released * 0.9 ? `Still reading: ${num(a.readTotal)} of the ${num(a.released)} games released since ${a.from} so far, newest first.` : null,
        `Months with fewer than ${AI_MIN_READ} games read are left out.`,
        top ? `Recent games have had less time to reach ${a.minReviews} reviews, so the last months of the second line are thin.` : null,
      ].filter(Boolean).join(" "),
    });
    folds.push(fold("ai-chart", "Chart: AI month by month", chartCard(chart),
      h("p.mm-line", "Since January 2024 Steam asks developers to say if their game uses AI-generated content, and shows it on the store page. The server reads the store page of each game released since 2023, newest first, and again every 60 days. Games that use AI but don't say so aren't counted, so this is the least it could be. The AI numbers above pool three months so one thin month doesn't swing them.")));
  }
  return section(title, null, s ? h("p.mm-big", s.sentence) : null, h("div.mm-tiles", ...tiles), ...shown, ...folds);
}

function launchSection() {
  const h = C.h, title = "Is there a best week to launch?";
  const l = memo("launchWeeks", () => launchWeeks(st.files.growth));
  const about = fold("launch-about", "How this is worked out",
    h("p.mm-line", "Every paid game released in " + (l ? `${l.years[0]}–${l.years.at(-1)}` : "the last three full years") + " that has been out at least a year, by the week of the year it came out (ISO weeks, Monday to Sunday; the dates are from " + (l ? l.years.at(-1) : "the newest year") + " and move a few days from year to year). A top earner is in the top 20% of its own release year by the estimated lifetime revenue (built from reviews and price, see the revenue model), so Steam growing from one year to the next favours no week. "
      + (l ? `That meant about ${Object.values(l.cut).map(usd).join(", ")} or more for ${l.years.join(", ")}. ` : "")
      + "Steam's sales (Summer, Autumn, Winter) and Next Fest move by a week or so each year, which blurs them a little. It shows when games did well, not why: bigger studios avoid the bad weeks too."));
  if (!l) return section(title, null, h("p.mm-note", "No launch-week numbers yet: they come with the next daily market build."), about);
  return section(title, null,
    h("p.mm-big", "Skip the worst weeks. Any normal week does about as well as the best."),
    fold("launch-why", "Why", h("p.mm-line", (() => { const q = l.worstList[0].share / l.base; const part = q < 0.4 ? "about a third of" : q < 0.6 ? "about half" : `${pct(q)} of`;
      return `Games launched in the worst week had ${part} the normal chance of becoming a top earner (${pct(l.worstList[0].share)} against ${pct(l.base)}). The best weeks are barely above normal (${pct(l.bestList[0].around)}), close to chance: any normal week does about as well. But when the same developer launched in a bad week and a normal one, both earned about the same: the bad weeks are mostly where rushed and first-time games land, not a penalty in themselves. Skip them anyway, since it costs nothing.`; })())),
    launchDays(l), launchHours(l), l.cells ? launchHeat(l) : launchCalendar(l),
    sameNote("months", MONTHS.map((m, i) => [m, l.same?.months?.[i]])),
    l.cells ? fold("launch-weeks", "Week by week, with Steam's events", launchCalendar(l)) : null, fold("launch-chart", "Week by week as a chart", chartCard(launchChart(l))), about);
}

// The same-developer check under a launch chart: what one developer's games made in each slot against
// that developer's own usual (1.0× = no difference), so who launches when is taken out.
const sameX = (v) => v == null || v.x == null ? null : `×${v.x.toFixed(2)}`;
function sameNote(what, items) {
  const h = C.h, ok = items.filter(([, v]) => v && v.x != null);
  if (!ok.length) return null;
  const real = ok.filter(([, v]) => Math.abs(v.x - 1) > v.pm);
  const pm = Math.round(Math.max(...ok.map(([, v]) => v.pm)) * 100);
  return fold(`same-${what}`, "Does it matter, for the same developer? Hardly", h("p.mm-small.mm-same", h("b", "Same-developer check: "),
    `when one developer launched on different ${what}, their games earned ${ok.map(([k, v]) => `${k} ${sameX(v)}`).join(" · ")} of their own usual. `
    + (real.length ? `Only ${real.map(([k]) => k).join(" and ")} edge${real.length === 1 ? "s" : ""} just past the noise; the rest are within it (up to ±${pm}%). `
      : `None stands out beyond the noise (up to ±${pm}%). `)
    + "So most of the gap above is who launches when, not the slot itself: a free tiebreaker, not a big lever."));
}

// The year as twelve month boxes, like a wall calendar: a row per week (in the month of its Thursday)
// with its dates and how often paid games launched then became top earners. Weeks clearly below the
// baseline say Avoid, clearly above it Good; the rest stay plain so the two stand out. Under each
// week, the Steam sales, Next Fests and holidays that fell in it.
// Months by the median game, year by year: each counted year, a month's median against that year's
// typical month (the middle of its twelve month medians), so a month is judged on whether it holds up
// every year, not on one strong or weak year. Years with under MONTH_MIN_PAID paid games in the month
// (the newest December, not a year old yet) are left out. Weak: under MONTH_WEAK of typical; strong:
// MONTH_STRONG or more.
const MONTH_WEAK = 0.9, MONTH_STRONG = 1.1, MONTH_MIN_PAID = 200;
const MONTH_KINDS = {
  avoid: ["avoid", "⚠ Avoid", "Weak every year"],
  weak: ["avoid", "⚠ Often weak", "Weak most years"],
  stable: ["good", "✓ Stable good", "At or above a typical month every year"],
  good: ["good", "★ Often good", "Strong most years"],
};
function monthKinds(l) {
  const my = l.monthYears;
  if (!my?.median?.length) return null;
  const rows = my.median.map((meds, yi) => {
    const sorted = meds.filter((v) => v != null).sort((a, b) => a - b);
    const ref = sorted.length ? (sorted[(sorted.length - 1) >> 1] + sorted[sorted.length >> 1]) / 2 : null;
    return meds.map((v, m) => v != null && ref && my.paid[yi][m] >= MONTH_MIN_PAID ? v / ref : null);
  });
  const kinds = MONTHS.map((_, m) => {
    const rs = rows.map((r, yi) => [l.years[yi], r[m]]).filter(([, v]) => v != null);
    if (rs.length < 2) return null;
    const weak = rs.filter(([, v]) => v < MONTH_WEAK).length, strong = rs.filter(([, v]) => v >= MONTH_STRONG).length;
    const most = (k) => k * 2 > rs.length;
    const key = weak === rs.length ? "avoid" : most(weak) ? "weak" : rs.every(([, v]) => v >= 1) ? "stable" : most(strong) ? "good" : null;
    const years = rs.map(([y, v]) => `${y}: ${Math.round(v * 100)}%`).join(", ");
    return key ? { key, cls: MONTH_KINDS[key][0], label: MONTH_KINDS[key][1], tip: `${MONTH_KINDS[key][2]}. The median game against a typical month that year: ${years}.` }
      : { key: "", cls: "", label: "", tip: `${rs.every(([, v]) => v >= MONTH_WEAK && v < MONTH_STRONG) ? "Close to a typical month every year" : "Up and down"}. The median game against a typical month that year: ${years}.` };
  });
  return { kinds };
}
const monthTag = (k) => k?.label ? C.h("span.mm-cal-tag.is-top", { class: `is-${k.cls}`, title: k.tip }, k.label) : null;
const GOOD_BY = 3, AVOID_BY = 3;  // whole points from the baseline, on the rounded % shown: Good 23%+, Avoid 17% and under
function launchCalendar(l) {
  const h = C.h, evs = launchEvents(l.years), yrs = l.years.length;
  const rank = new Map([...l.bestList.map((it, i) => [it.week - 1, ["best", i + 1]]), ...l.worstList.map((it, i) => [it.week - 1, ["worst", i + 1]])]);
  const base = Math.round(l.base * 100);
  const kind = (v) => v == null ? "" : Math.round(v * 100) >= base + GOOD_BY ? "good" : Math.round(v * 100) <= base - AVOID_BY ? "avoid" : "";
  const money = (v) => v == null ? "–" : "$" + num(v);
  const events = (w) => LANES.flatMap(([key, , color]) => [...evs.lanes[key][w]].map(([nm, ys]) => h("span.mm-cal-ev", {
    title: `${nm}: ${[...ys].sort().join(", ")}`,
  }, h("i", { style: `background:${color}` }), nm, ys.size < yrs ? h("span.mm-cal-yrs", ` (${[...ys].sort().map((y) => `’${String(y).slice(2)}`).join(", ")})`) : null)));
  const months = MONTHS.map(() => []);
  l.labels.forEach((lab, w) => months[MONTHS.indexOf(lab.split(" ")[0])].push(w));
  const full = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return h("div",
    h("p.mm-line.mm-cal-how", "Each row is a week. The % is how often a paid game launched that week became a top earner (top 20% of its year). ",
      h("b", `Normal is ${pct(l.base)}.`), " ★ Best marks the middle of the strongest three-week stretches."),
    h("div.mm-cal-legend",
      h("span.mm-cal-tag.is-good", `Good · ${base + GOOD_BY}% or more`),
      h("span.mm-cal-tag.is-avoid", `Avoid · ${base - AVOID_BY}% or less`),
      h("span.mm-cal-tag.is-good.is-top", "★ Best 3"),
      h("span.mm-cal-tag.is-avoid.is-top", "⚠ Worst 3"),
      ...LANES.map(([, name, color]) => h("span.mm-cal-ev", h("i", { style: `background:${color}` }), name))),
    h("div.mm-cal", ...months.map((weeks, mi) => {
      const mo = l.months?.[mi];
      const mk = monthKinds(l)?.kinds[mi];
      return h("div.mm-cal-month", { class: mk?.cls ? `is-${mk.cls}` : null, title: mk?.tip || null },
        h("div.mm-cal-name", full[mi], monthTag(mk)),
        mo ? h("div.mm-cal-sum", { title: `Games released in ${full[mi]}: ${num(mo.top)} of ${num(mo.paid)} paid games became top earners; ${num(mo.perYear)} new games a year. Median: the middle paid game's estimated lifetime earnings.` },
          h("span", "Top earners ", h("b", { class: `is-${kind(mo.share) || "plain"}` }, pct(mo.share))),
          h("span", "Median game ", h("b", money(mo.median)))) : null,
        ...weeks.map((w) => {
          const k = kind(l.share[w]), r = rank.get(w), ev = events(w);
          const tag = r ? h("span.mm-cal-tag.is-top", { class: r[0] === "best" ? "is-good" : "is-avoid" }, r[0] === "best" ? `★ Best #${r[1]}` : `⚠ Worst #${r[1]}`)
            : k ? h("span.mm-cal-tag", { class: `is-${k}` }, k === "good" ? "Good" : "Avoid") : null;
          return h("div.mm-cal-week", { class: k ? `is-${k}` : null,
            title: `${l.range[w]} (week ${w + 1}): ${l.share[w] == null ? "too few games" : `${pct(l.share[w])} became top earners, ${num(l.top[w])} of ${num(l.paid[w])} paid games`}. Median game ${money(l.median?.[w])}. ${num(l.perYear[w])} new games a year.` },
            h("span.mm-cal-when", l.range[w]),
            h("span.mm-cal-pct", l.share[w] == null ? "–" : pct(l.share[w])),
            h("span.mm-cal-right", tag),
            ev.length ? h("div.mm-cal-evs", ...ev) : null);
        }));
    })),
    evs.missing.length ? h("p.mm-small", `Steam's sale dates for ${evs.missing.join(", ")} aren't in the list yet.`) : null);
}

// The hour of the day a game went live, in the viewer's own time (Steam stores it; the server counts it
// in Pacific time, Steam's clock). One cell per hour, coloured like the calendar days.
function pacificToLocal() { // hours to add to a Pacific hour for the viewer's clock, today
  const now = new Date(), la = new Date(now.toLocaleString("en-US", { timeZone: "America/Los_Angeles" }));
  return Math.round((now - la) / 3600000);
}
// The hours in the viewer's clock and the best run of three: { byLocal, ok, best, local }, or null.
function hoursNow(l) {
  if (!l?.hours) return null;
  const shift = pacificToLocal(), local = (ph) => (ph + shift + 24) % 24, two = (n) => String(n).padStart(2, "0");
  const byLocal = Array.from({ length: 24 }, (_, lh) => { const ph = (lh - shift + 48) % 24; return { ...l.hours[ph], ph, lh }; });
  const ok = byLocal.filter((x) => x.share != null);
  if (ok.length < 12) return null;
  // The best run of three hours in a row, and Steam's default (10:00 Pacific).
  let best = null;
  for (let i = 0; i < 24; i++) {
    const run = [0, 1, 2].map((k) => byLocal[(i + k) % 24]);
    if (run.some((x) => x.share == null)) continue;
    const p = run.reduce((t, x) => t + x.paid, 0), t = run.reduce((t2, x) => t2 + x.top, 0);
    if (!best || t / p > best.v) best = { v: t / p, from: run[0].lh, to: run[2].lh, pf: run[0].ph };
  }
  return best && { byLocal, ok, best, local, two };
}
function launchHours(l) {
  const h = C.h, now = hoursNow(l);
  if (!now) return null;
  const { byLocal, ok, best, local, two } = now;
  const def = l.hours[10], worst = ok.reduce((a, b) => (b.share < a.share ? b : a));
  return h("div.mm-hrs-wrap",
    h("h3.mm-lw-h", "What time of day?"),
    h("p.mm-line", h("b", `★ Safest pick: ${two((best.from + 1) % 24)}:00 your time`), ", the middle of the best three hours, so launching an hour early or late still lands well. "),
    fold("hours-why", "The numbers behind it", h("p.mm-line", `Games that went live ${two(best.from)}:00–${two(best.to)}:59 your time (${two(best.pf)}:00 Pacific onwards) became top earners most often (${pct(best.v)}). `
      + `Steam's usual time, 10:00 Pacific, is ${two(local(10))}:00 your time (${pct(def.share)}). The worst hour was ${two(worst.lh)}:00 (${pct(worst.share)}). `
      + "Big studios and publishers launch at Steam's standard morning time, so part of this is who launches when.")),
    hoursChart(l, byLocal, best, local(10)),
    sameNote("hours", (l.same?.hours || []).map((b) => [`${two(local(b.from))}–${two((local(b.to) + 1) % 24)}`, b])),
    h("p.mm-small", `Hours in your own time zone (${Intl.DateTimeFormat().resolvedOptions().timeZone}); Steam's clock is Pacific time, so when the US and your country change to summer time on different dates, these move by an hour for a few weeks.`));
}

// The day as one chart in the viewer's clock: a column per hour as tall as its share of top earners,
// coloured like the calendar, with the 20% "no difference" line, the best three-hour window shaded and
// Steam's usual time marked. Night hours sit on a darker band. Hover a column for its numbers.
function hoursChart(l, hours, best, steamHour) {
  const h = C.h, svgEl = C.svgEl, two = (n) => String(n).padStart(2, "0");
  // How busy each big player region is through its day, as rows under the columns in the viewer's clock:
  // a typical gaming day (quiet before dawn, rising through the afternoon, peaking 20:00-22:00 local),
  // the usual shape of Steam's daily player curve. A rough guide to who's around, not measured per region.
  const REGIONS = [["US west", "America/Los_Angeles"], ["US east", "America/New_York"], ["Europe", "Europe/Berlin"], ["China", "Asia/Shanghai"]];
  const now = new Date(), shiftOf = (tz) => Math.round((now - new Date(now.toLocaleString("en-US", { timeZone: tz }))) / 3600000);
  const LANE = 17, LANES_TOP = 76;
  const ACTIVE = [0.55, 0.4, 0.28, 0.2, 0.15, 0.15, 0.2, 0.28, 0.35, 0.42, 0.48, 0.52, 0.56, 0.58, 0.6, 0.63, 0.67, 0.72, 0.8, 0.9, 1, 1, 0.9, 0.72];
  const busy = (v) => v >= 0.85 ? "peak gaming time" : v >= 0.6 ? "busy" : v >= 0.35 ? "awake, some playing" : "mostly asleep";
  const W = 760, H = 260 + LANES_TOP - 40 + REGIONS.length * LANE + 6, M = { top: 34, right: 12, bottom: LANES_TOP + REGIONS.length * LANE + 6, left: 70 };
  const step = (W - M.left - M.right) / 24, x = (i) => M.left + i * step;
  const max = Math.max(0.3, ...hours.map((v) => v.share || 0)) * 1.08;
  const y = (v) => H - M.bottom - (v / max) * (H - M.top - M.bottom);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "mm-svg", role: "img", "aria-label": "Share of paid games that became top earners, by the hour they went live" });
  const text = (attrs, str) => { const t = svgEl("text", attrs); t.textContent = str; svg.append(t); return t; };
  // Night (22:00-06:00 your time) on a darker band, so the day reads at a glance.
  for (const [a, b] of [[0, 6], [22, 24]]) svg.append(svgEl("rect", { x: x(a), y: M.top - 18, width: (b - a) * step, height: H - M.bottom - M.top + 18, fill: "var(--fb-ink)", opacity: 0.05 }));
  // The best window.
  const bw = ((best.to - best.from + 24) % 24) + 1;
  svg.append(svgEl("rect", { x: x(best.from), y: M.top - 18, width: bw * step, height: H - M.bottom - M.top + 18, rx: 6, fill: "var(--fb-good-text)", opacity: 0.12 }));
  text({ x: x(best.from) + (bw * step) / 2, y: M.top - 6, "text-anchor": "middle", class: "mm-hrs-lbl is-good" }, `Best ${two(best.from)}–${two((best.to + 1) % 24)}`);
  for (const v of [0, 0.1, 0.2, 0.3].filter((v) => v <= max)) {
    svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: y(v), y2: y(v), class: v ? "mm-grid" : "mm-base" }));
    text({ x: M.left - 6, y: y(v) + 4, "text-anchor": "end", class: "mm-axis" }, pct(v));
  }
  svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: y(l.base), y2: y(l.base), stroke: "var(--fb-ink)", "stroke-width": 1.2, "stroke-dasharray": "5 4", opacity: 0.55 }));
  text({ x: W - M.right, y: y(l.base) - 5, "text-anchor": "end", class: "mm-axis" }, `${pct(l.base)}: normal`);
  const idle = "Point at an hour to see its numbers.", tip = h("p.mm-hrs-read", { role: "status" }, idle);
  hours.forEach((v, i) => {
    const top = v.share == null ? H - M.bottom : y(v.share);
    const bar = svgEl("rect", { x: x(i) + step * 0.12, width: step * 0.76, y: top, height: H - M.bottom - top, rx: 3,
      // Close to normal, the calendar colour is nearly the card's: a plain grey keeps the column visible.
      fill: v.share == null ? "var(--fb-line)" : Math.abs(v.share - l.base) < HEAT_SPAN * 0.3 ? "color-mix(in srgb, var(--fb-muted) 55%, var(--fb-card))" : heatColor(v.share, l.base), stroke: i === steamHour ? "var(--fb-ink)" : "none", "stroke-width": 1.5 });
    bar.addEventListener("pointerenter", () => {
      tip.textContent = `${two(v.lh)}:00 your time (${two(v.ph)}:00 Pacific): ` + (v.share == null ? "too few games." : `${pct(v.share)} became top earners (${num(v.top)} of ${num(v.paid)} paid games). Median game $${num(v.median)}.`);
    });
    bar.addEventListener("pointerleave", () => { tip.textContent = idle; });
    svg.append(bar);
    if (v.share != null) text({ x: x(i) + step / 2, y: top - 4, "text-anchor": "middle", class: "mm-hrs-pct" }, String(Math.round(v.share * 100)));
    // The safest hour: the middle of the best three, a good hour on each side, so a slip either way still lands well.
    if (i === (best.from + 1) % 24) {
      svg.append(svgEl("rect", { x: x(i) + step * 0.12 - 2, y: top - 2, width: step * 0.76 + 4, height: H - M.bottom - top + 2, rx: 4, fill: "none", stroke: "var(--fb-good-text)", "stroke-width": 2.5 }));
      // A small star in the column's top-right corner, as the calendar marked its days.
      text({ x: x(i) + step * 0.88 - 2, y: top + 10, "text-anchor": "end", class: "mm-hrs-safe" }, "★");
    }
    if (i % 3 === 0) text({ x: x(i) + step / 2, y: H - M.bottom + 16, "text-anchor": "middle", class: "mm-axis" }, `${two(v.lh)}:00`);
  });
  text({ x: x(steamHour) + step / 2, y: H - M.bottom + 32, "text-anchor": "middle", class: "mm-hrs-lbl" }, "▲ Steam's usual time");
  // The median game per hour, as a row of its own: the typical game, next to the top-earner share above.
  const meds = hours.map((v) => v.median).filter((v) => v != null).sort((a, b) => a - b);
  const top3 = new Set(meds.slice(-3)), mid = meds.length ? meds[meds.length >> 1] : null;
  const kfmt = (v) => v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : String(Math.round(v));
  const my = H - M.bottom + 52;
  text({ x: M.left - 6, y: my, "text-anchor": "end", class: "mm-axis" }, "Median $");
  hours.forEach((v, i) => {
    if (v.median == null || v.paid < LAUNCH_MIN_PAID) return;
    text({ x: x(i) + step / 2, y: my, "text-anchor": "middle", class: `mm-hrs-med${top3.has(v.median) ? " is-top" : mid != null && v.median < mid * 0.75 ? " is-low" : ""}` }, kfmt(v.median));
  });
  REGIONS.forEach(([name, tz], r) => {
    const sh = shiftOf(tz), yy = H - M.bottom + LANES_TOP - 8 + r * LANE;
    text({ x: M.left - 6, y: yy + 11, "text-anchor": "end", class: "mm-axis" }, name);
    for (let i = 0; i < 24; i++) {
      const zh = (i - sh + 48) % 24;
      const v = ACTIVE[zh];
      const rect = svgEl("rect", { x: x(i) + 1, y: yy, width: step - 2, height: LANE - 4, rx: 2, fill: "var(--sw-1)", opacity: (0.06 + 0.9 * v * v).toFixed(2) });
      const t = svgEl("title"); t.textContent = `${name}: ${two(zh)}:00 there, ${busy(v)}`; rect.append(t);
      svg.append(rect);
    }
  });
  return h("div.mm-chart", svg, tip, h("p.mm-small.mm-tight", "Each column is an hour of your day; the number on top is the % of paid games launched then that became top earners, and the “Median $” row is what the typical game launched that hour earned (the three best in green). Darker band: night where you are. The rows underneath show how busy each big player region is at that hour: the stronger the blue, the more people playing (a typical gaming day, peaking 20:00–22:00 their time)."));
}

// The seven days of the week, Monday first: how often paid games launched that day became top earners,
// the median game, and the day's share of all releases. Good and Avoid as in the calendar.
function launchDays(l) {
  const h = C.h;
  if (!l.days) return null;
  const names = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const base = Math.round(l.base * 100);
  const kind = (v) => v == null ? "" : Math.round(v * 100) >= base + GOOD_BY ? "good" : Math.round(v * 100) <= base - AVOID_BY ? "avoid" : "";
  const ok = l.days.map((d, i) => [d.share, i]).filter(([v]) => v != null).sort((a, b) => b[0] - a[0]);
  const best = ok[0], worst = ok.at(-1);
  return h("div.mm-days-wrap",
    h("h3.mm-lw-h", "Which day of the week?"),
    fold("days-why", "What the numbers are", h("p.mm-line", `Each day's big number is how many of its paid games became top earners. Paid games launched on a ${names[best[1]]} became top earners most often (${pct(best[0])}), on a ${names[worst[1]]} least often (${pct(worst[0])}). `
      + "Part of it is who launches when: bigger studios pick the same days, so it shows when games did well, not only why.")),
    h("div.mm-days", ...l.days.map((d, i) => {
      const k = kind(d.share), top = i === best[1] ? "best" : i === worst[1] ? "worst" : "";
      return h("div.mm-day", { class: k ? `is-${k}` : null, title: `${names[i]}: ${num(d.top)} of ${num(d.paid)} paid games became top earners. ${pct(d.ofAll)} of all releases.` },
        h("div.mm-day-name", names[i]),
        h("div.mm-day-pct", d.share == null ? "–" : pct(d.share)),
        top ? h("span.mm-cal-tag.is-top", { class: top === "best" ? "is-good" : "is-avoid" }, top === "best" ? "★ Best day" : "⚠ Worst day")
          : k ? h("span.mm-cal-tag", { class: `is-${k}` }, k === "good" ? "Good" : "Avoid") : h("span.mm-small", "normal"),
        h("div.mm-small", `Median game $${num(d.median)}`),
        h("div.mm-small", `${pct(d.ofAll)} of releases`),
        sameX(l.same?.weekdays?.[i]) ? h("div.mm-small", `Same developer ${sameX(l.same.weekdays[i])}`) : null);
    })),
    sameNote("weekdays", names.map((n, i) => [n.slice(0, 3), l.same?.weekdays?.[i]])));
}

// Launch discounts: the discount on launch day against reviews in the first week. Only games launched
// since the daily price history began (Nov 2026), so for now a first look, said loudly.
function launchDiscounts(d) {
  const h = C.h;
  if (!d || !d.games) return null;
  const since = new Date(d.since * DAY * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
  const weeks = Math.max(1, Math.round((today() - d.since) / 7));
  const ok = d.bands.filter((b) => b.n >= 150 && b.took != null);  // only groups big enough to crown
  const best = ok.length ? ok.reduce((a, b) => (b.took > a.took ? b : a)) : null;
  // Bands within 3 points of the best are a tie: with this little data, a point or two is chance.
  const near = best ? ok.filter((b) => best.took - b.took < 0.03) : [];
  const off = (b) => (b.label === "No discount" ? "full price" : b.label + " off");
  // Money: the median game's first-week gross at what buyers paid. The lowest discount within 10% of the
  // best earner is the one to pick: more off past it gives money away without more reach.
  const okm = d.bands.filter((b) => b.n >= 150 && b.medianGross != null);
  const rich = okm.length ? okm.reduce((a, b) => (b.medianGross > a.medianGross ? b : a)) : null;
  const lowest = rich ? okm.find((b) => b.label !== "No discount" && b.medianGross >= rich.medianGross * 0.9) : null;
  // Best at both: the money pick is also among the best at reaching the review mark. Said only when true.
  const both = lowest && near.includes(lowest) ? lowest : null;
  return h("div.mm-days-wrap",
    h("h3.mm-lw-h", "Which launch discount?"),
    h("p.mm-weak", h("b", "⚠ Too early to trust. "),
      `Only ${num(d.games)} games, launched in the ${weeks} weeks since ${since}, with just their first ${d.days} days of reviews each. `
      + "Games that pick a discount differ in other ways too (price, size, marketing), so this shows what happened, not what a discount does. "
      + "It fills in by itself: check again in spring 2027."),
    both ? h("p.mm-line", h("b", `★ Best at both: ${both.label}. `),
      `It reached ${d.hit} reviews about as often as any discount (${pct(both.took)}), and its median game earned ${both === rich ? "the most" : "about the most"} ($${num(both.medianGross)}). Bigger discounts didn't earn more, they gave money away.`) : null,
    best ? h("p.mm-line", near.length > 1
      ? `So far, ${near.map(off).join(", ").replace(/, ([^,]*)$/, " and $1")} did about the same: ${pct(Math.min(...near.map((b) => b.took)))}–${pct(best.took)} reached ${d.hit} reviews in their first week.`
      : `So far, games launched at ${off(best)} most often reached ${d.hit} reviews in their first week (${pct(best.took)}).`) : null,
    lowest && !both ? h("p.mm-line", h("b", `★ Lowest discount that earns about the most: ${lowest.label}. `),
      `The median game made $${num(lowest.medianGross)} in its first week (best: $${num(rich.medianGross)} at ${off(rich)}). Bigger discounts didn't earn more, they gave money away.`) : null,
    h("div.mm-days", ...d.bands.map((b) => h("div.mm-day", { class: near.includes(b) ? "is-good" : best && b.took != null && b.took <= best.took * 0.6 ? "is-avoid" : null,
      title: `${b.label}: ${num(b.n)} games (${pct(b.share)} of launches). Median list price $${b.medianPrice ?? "–"}. Average estimated first-week gross $${num(b.meanGross)}.` },
      h("div.mm-day-name", (b === lowest ? "★ " : "") + b.label),
      h("div.mm-day-pct", b.medianGross == null ? "–" : `$${num(b.medianGross)}`),
      h("span.mm-small", "median first week"),
      h("div.mm-small", `${b.took == null ? "–" : pct(b.took)} reached ${d.hit} reviews`),
      h("div.mm-small", `Median ${num(b.medianCopies ?? 0)} copies`),
      h("div.mm-small", `${num(b.n)} games${b.n < 50 ? ", too few" : ""}`)))),
    h("p.mm-small", `Each card: games launched at that discount, how many reached ${d.hit} reviews within ${d.days} days, and the typical game's review count by then. Point at a card for its price and first-week sales.`),
    d.byPrice ? discountByPrice(d) : null,
    d.length ? discountLength(d.length) : null);
}

// How long the launch discount ran (a week or two), against reviews by day 14, overall and per full price.
function discountLength(L) {
  const h = C.h;
  const ok = L.bands.filter((b) => b.n >= 150 && b.took != null);
  const best = ok.length ? ok.reduce((a, b) => (b.took > a.took ? b : a)) : null;
  const week = L.bands.find((b) => b.label === "About a week");
  return h("div.mm-disc-price",
    h("h4.mm-disc-h", "How long should the launch discount run?"),
    best && week?.took != null && best !== week
      ? h("p.mm-line", `So far, of games whose launch discount ran ${best.label.toLowerCase()}, ${pct(best.took)} reached ${L.hit} reviews by day ${L.days}, against ${pct(week.took)} when it ran about a week (${(best.took / week.took).toFixed(1)}×). It held at every price.`)
      : null,
    h("div.mm-days", ...L.bands.map((b) => h("div.mm-day", { class: rateClass(b.took, best?.took) },
      h("div.mm-day-name", (b === best ? "★ " : "") + b.label),
      h("div.mm-day-pct", b.took == null ? "–" : pct(b.took)),
      h("span.mm-small", `reached ${L.hit} reviews by day ${L.days}`),
      h("div.mm-small", `Median ${b.medianReviews ?? "–"} reviews`),
      h("div.mm-small", `${num(b.n)} games`)))),
    h("table.mm-disc-t",
      h("thead", h("tr", h("th", "Full price"), ...L.bands.map((b) => h("th", b.label)))),
      h("tbody", ...L.byPrice.map((row) => {
        const okr = row.bands.filter((b) => b.n >= DISC_CELL_MIN && b.took != null);
        // the yardstick: the best of the cells with REF_MIN+ games, so one small lucky cell doesn't paint the rest red
        const ref = okr.filter((b) => b.n >= REF_MIN), top = (ref.length ? ref : okr).length ? Math.max(...(ref.length ? ref : okr).map((b) => b.took)) : null;
        return h("tr", h("th", row.label), ...row.bands.map((b) => {
          const few = b.n < DISC_CELL_MIN || b.took == null;
          return h("td", { class: few ? null : rateClass(b.took, top), title: `${num(b.n)} games` },
            few ? h("span.mm-small", b.n ? `few (${b.n})` : "–") : (b.took === top && b.n >= REF_MIN ? "★ " : "") + pct(b.took));
        }));
      }))),
    h("p.mm-small", `Days the launch discount ran unchanged from launch, and the share of games with ${L.hit}+ reviews by day ${L.days} (when even a two-week discount is over). Same warning as above: weeks of data, not years.`));
}

// The same, within full-price groups: a game held against games priced like it. Fewer than
// DISC_CELL_MIN games in a cell says "few" instead of a share; the best in a row (and any within 3 points
// of it) is green.
const DISC_CELL_MIN = 30;
const REF_MIN = 100;   // fewest games for a cell to set its row's yardstick
// Like the calendar: green near the best (within 3 points, ★ on the best), red far below it (under 60%
// of the best), grey between, so a table reads at a glance.
const rateClass = (v, top) => v == null || top == null ? null : top - v < 0.03 ? "is-good" : v <= top * 0.6 ? "is-avoid" : null;
function discountByPrice(d) {
  const h = C.h;
  return h("div.mm-disc-price",
    h("h4.mm-disc-h", "By full price: games priced like yours"),
    h("table.mm-disc-t",
      h("thead", h("tr", h("th", "Full price"), ...d.bands.map((b) => h("th", b.label)))),
      h("tbody", ...d.byPrice.map((row) => {
        const ok = row.bands.filter((b) => b.n >= DISC_CELL_MIN && b.took != null);
        // the yardstick: the best of the cells with REF_MIN+ games, so one small lucky cell doesn't paint the rest red
        const ref = ok.filter((b) => b.n >= REF_MIN), top = (ref.length ? ref : ok).length ? Math.max(...(ref.length ? ref : ok).map((b) => b.took)) : null;
        return h("tr", { class: row.exact ? "is-exact" : null }, h("th", row.label), ...row.bands.map((b) => {
          const few = b.n < DISC_CELL_MIN || b.took == null;
          return h("td", { class: few ? null : rateClass(b.took, top), title: `${num(b.n)} games` },
            few ? h("span.mm-small", b.n ? `few (${b.n})` : "–") : (b.took === top && b.n >= REF_MIN ? "★ " : "") + pct(b.took));
        }));
      }))),
    h("p.mm-small", `Share that reached ${d.hit} reviews in ${d.days} days. Green: the best in its row, or within 3 points of it.`));
}

// The coming year day by day, like a wall calendar. Each day is coloured by how often paid games
// launched on that weekday, within a week either side of that date, became top earners in the counted
// years (the same weekday across three weeks: about 300 games a day, so the colours aren't noise).
// Steam's sales, Next Fests and holidays of that year sit as dots under the day.
const HEAT_MIN = 60, HEAT_SPAN = 0.1;
const EVENT_NOTE = {
  sale: "Steam sale: players shop discounts, so new full-price games get less attention",
  fest: "Next Fest: the store is full of free demos, and players are trying those",
  holiday: "holiday: many players are away, busy or spending elsewhere",
};  // fewest games for a colour; how far from normal is full colour
function heatYear() { const t = new Date(today() * DAY * 1000); return t.getUTCFullYear() + (t.getUTCMonth() >= 8 ? 1 : 0); }
function heatColor(v, base) {
  if (v == null) return "var(--fb-line)";
  const k = clamp(Math.abs(v - base) / HEAT_SPAN);
  return `color-mix(in srgb, ${v >= base ? "var(--fb-good-text)" : "var(--fb-negative)"} ${Math.round(8 + k * 80)}%, var(--fb-card))`;
}
function launchHeat(l) {
  const h = C.h, Y = st.heatY || heatYear(), base = l.base, c = l.cells;
  const cell = (w, d) => {
    let p = 0, t = 0;
    for (const k of [w - 1, w, w + 1]) { const i = ((k + 52) % 52) * 7 + d; p += c.paid[i]; t += c.top[i]; }
    return { v: p >= HEAT_MIN ? t / p : null, p, t };
  };
  // A safe day: good (Good's threshold, as the calendar), and the same weekday a week before and after good
  // too, so a launch that slips a week either way still lands well. Not on a Steam sale or Next Fest day.
  const goodAt = (w, d) => { const v = cell((w + 52) % 52, d).v; return v != null && Math.round(v * 100) >= Math.round(base * 100) + GOOD_BY; };
  // The three best and three worst weeks, shown as a bar under every day of that week.
  let wkRows = new Map();
  const wkMark = new Map([...l.bestList.map((it) => [it.week - 1, "best"]), ...l.worstList.map((it) => [it.week - 1, "worst"])]);
  const safeDay = (w, d, ev) => goodAt(w - 1, d) && goodAt(w, d) && goodAt(w + 1, d) && !ev.some((e) => e[2] === "sale" || e[2] === "fest");
  // The year's events by day: [colour, name] lists keyed by "m-d".
  const evs = new Map(), at = (lane) => LANES.find(([k]) => k === lane)[2];
  const mark = (lane, name, from, to) => { for (let t = Math.max(from, Date.UTC(Y, 0, 1)); t <= Math.min(to, Date.UTC(Y, 11, 31)); t += DAY * 1000) {
    const d = new Date(t), k = `${d.getUTCMonth()}-${d.getUTCDate()}`; if (!evs.has(k)) evs.set(k, []); evs.get(k).push([at(lane), name, lane]); } };
  const day = (x) => Date.parse(`${x}T00:00:00Z`);
  for (const [lane, name, a, b] of STEAM_EVENTS) mark(lane, lane === "sale" ? `${name} Sale` : `${name} Next Fest`, day(a), day(b));
  for (const yy of [Y - 1, Y]) for (const [name, a, b] of holidays(yy)) mark("holiday", name, a, b);
  const known = STEAM_EVENTS.filter(([lane, , a]) => lane === "sale" && a.startsWith(String(Y))).map(([, n]) => n);
  const full = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  const wdName = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
  const steps = [-0.1, -0.05, 0, 0.05, 0.1], mks = monthKinds(l);
  const fullWd = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  // One card for the day under the pointer (or the last one tapped): shown at once, no browser tooltip delay.
  const card = h("div.mm-hm-card", { hidden: true, role: "status" });
  let pinned = null;
  const verdict = (v) => {
    if (v == null) return ["", "Too few games to say"];
    const r = Math.round(v * 100), b = Math.round(base * 100);
    return r >= b + GOOD_BY ? ["good", "Good day to launch"] : r <= b - AVOID_BY ? ["avoid", "Avoid"] : ["", "Normal"];
  };
  // This day against another share, in points: "+4 points" in green, "−3 points" in red.
  const gap = (a, b) => { const p2 = Math.round((a - b) * 100);
    return h("b", { class: p2 > 0 ? "is-up" : p2 < 0 ? "is-down" : null }, p2 === 0 ? "the same" : `${p2 > 0 ? "+" : "−"}${Math.abs(p2)} point${Math.abs(p2) === 1 ? "" : "s"}`); };
  const dayValues = [];
  for (let w2 = 0; w2 < 52; w2++) for (let d2 = 0; d2 < 7; d2++) { const v = cell(w2, d2).v; if (v != null) dayValues.push(v); }
  const showDay = (el, info) => {
    const { m, d, wd, w, x, ev } = info, [k, say] = verdict(x.v), mk = mks?.kinds[m], wk = l.days?.[wd];
    const uniq = [...new Map(ev.map((e) => [e[1], e])).values()];
    card.replaceChildren(
      h("div.mm-hm-card-date", `${fullWd[wd]} ${full[m]} ${d}, ${Y}`),
      h("div.mm-hm-card-top", h("span.mm-hm-card-pct", { class: k ? `is-${k}` : null }, x.v == null ? "–" : pct(x.v)),
        h("span.mm-cal-tag", { class: k ? `is-${k}` : null }, say)),
      h("p.mm-hm-card-p", x.v == null ? "Too few games launched around this date to say."
        : `${num(x.t)} of ${num(x.p)} paid games launched on a ${fullWd[wd]} within a week of this date became top earners (${l.years[0]}–${l.years.at(-1)}). Normal is ${pct(base)}.`),
      // Money first: what the median game launched then earned, against the median game of any day.
      (() => { const med = l.cells?.median?.[w * 7 + wd];
        if (med == null) return null;
        const vs = l.allMedian ? Math.round((med / l.allMedian - 1) * 100) : null;
        return h("div.mm-hm-card-money", h("div", "Median game launched then: ", h("b.mm-hm-card-usd", "$" + num(med))),
          vs == null ? null : h("div", `Normal is $${num(l.allMedian)}: `, h("b", { class: vs > 0 ? "is-up" : vs < 0 ? "is-down" : null }, vs === 0 ? "the same" : `${vs > 0 ? "+" : "−"}${Math.abs(vs)}%`)));
      })(),
      x.v == null ? null : h("div.mm-hm-card-facts",
        h("div", `Against normal (${pct(base)}): `, gap(x.v, base)),
        wk?.share != null ? h("div", `Against a typical ${fullWd[wd]} (${pct(wk.share)}): `, gap(x.v, wk.share)) : null,
        l.share[w] != null ? h("div", `Against its week, any day (${pct(l.share[w])}): `, gap(x.v, l.share[w])) : null,
        h("div", "Better than ", h("b", pct(dayValues.filter((v) => v < x.v).length / dayValues.length)), ` of the year's days`),
        info.safe ? h("div", h("b", "★ Safe day"), ": the same weekday a week before and after is good too") : null),
      uniq.length ? h("div.mm-hm-card-evs", ...uniq.map(([col, name, lane]) => h("div", h("i", { style: `background:${col}` }), h("b", name), h("span.mm-small", ` · ${EVENT_NOTE[lane]}`))))
        : h("div.mm-small", "No Steam sale, Next Fest or holiday this day."));
    card.hidden = false;
    // Below the day, kept inside the calendar's width.
    const wrap = card.parentElement.getBoundingClientRect(), r = el.getBoundingClientRect();
    const left = Math.max(0, Math.min(r.left - wrap.left + r.width / 2 - card.offsetWidth / 2, wrap.width - card.offsetWidth));
    card.style.left = `${left}px`;
    card.style.top = `${r.bottom - wrap.top + 6}px`;
  };
  const hideDay = () => { if (!pinned) card.hidden = true; };
  // Monday to Sunday of the week this day is in, in the year shown.
  const weekOf = (m, d) => {
    const t = Date.UTC(Y, m, d), mon = new Date(t - ((new Date(t).getUTCDay() + 6) % 7) * DAY * 1000), sun = new Date(mon.getTime() + 6 * DAY * 1000);
    return mon.getUTCMonth() === sun.getUTCMonth() ? `${MONTHS[mon.getUTCMonth()]} ${mon.getUTCDate()}–${sun.getUTCDate()}` : `${MONTHS[mon.getUTCMonth()]} ${mon.getUTCDate()} – ${MONTHS[sun.getUTCMonth()]} ${sun.getUTCDate()}`;
  };
  return h("div.mm-hm-wrap",
    // Step through years: the launch data stays the same (pooled years), only the dates, weekdays and
    // Steam's events for that year change.
    h("div.mm-hm-yearnav",
      h("button.mm-hm-yb", { type: "button", "aria-label": "Previous year", disabled: Y <= new Date(today() * DAY * 1000).getUTCFullYear() || null, onclick: () => { st.heatY = Y - 1; draw(); } }, "◀"),
      h("h3.mm-lw-h", `${Y}, day by day`),
      h("button.mm-hm-yb", { type: "button", "aria-label": "Next year", disabled: Y >= heatYear() + 1 || null, onclick: () => { st.heatY = Y + 1; draw(); } }, "▶"),
      Y !== heatYear() ? h("button.mm-hm-yb.is-reset", { type: "button", onclick: () => { st.heatY = null; draw(); } }, `Back to ${heatYear()}`) : null,
      h("span.mm-small", "Same launch data for every year; the dates, weekdays and Steam's events move.")),
    h("p.mm-line", `Each day is coloured by how paid games launched on that weekday around that date did in ${l.years[0]}–${l.years.at(-1)}. `,
      h("b", "Green: more top earners than normal. Red: fewer. "), "Point at a day (or tap it) to see its numbers and what's on that day."),
    mks ? h("p.mm-line", `Months go by what the typical (median) game launched in them earned, checked year by year (${l.years.join(", ")}): `,
      h("b", "⚠ Avoid"), ` = more than ${Math.round((1 - MONTH_WEAK) * 100)}% below a typical month every year, `,
      h("b", "⚠ Often weak"), " = most years, ",
      h("b", "✓ Stable good"), " = at or above a typical month every year, ",
      h("b", "★ Often good"), ` = ${Math.round((MONTH_STRONG - 1) * 100)}%+ above in most years. Point at a month's tag for each year.`) : null,
    h("div.mm-cal-legend",
      h("span.mm-hm-scale", ...steps.map((st2) => h("span.mm-hm-sw", { style: `background:${heatColor(base + st2, base)}` }, pct(base + st2)))),
      ...LANES.map(([, name, color]) => h("span.mm-cal-ev", h("i", { style: `background:${color}` }), name)),
      h("span.mm-cal-tag.is-good.is-top", { title: "Good, and the same weekday a week before and after is good too, with no Steam sale or Next Fest that day: a launch that slips a week still lands well. Each day already pools three weeks of launches, so the neighbours overlap: read it as a steady stretch, not three separate proofs." }, "★ Safe day"),
      h("span.mm-cal-wk.is-worst", { title: "The three weeks where the fewest games became top earners. A big, steady gap: avoid them." }, "Worst weeks"),
      h("span.mm-cal-wk.is-best", { title: "The three weeks with the most top earners, with the week before and after counted in. Only a few points above normal, close to chance." }, "Best weeks")),
    h("div.mm-hm", ...full.map((mname, m) => {
      const mo = l.months?.[m], days = new Date(Date.UTC(Y, m + 1, 0)).getUTCDate(), lead = (new Date(Date.UTC(Y, m, 1)).getUTCDay() + 6) % 7;
      const mk = mks?.kinds[m];
      return h("div.mm-hm-month", { class: mk?.cls ? `is-${mk.cls}` : null },
        h("div.mm-cal-name", mname, monthTag(mk)),
        mo ? h("div.mm-cal-sum", h("span", "Top earners ", h("b", pct(mo.share))), h("span", "Median game ", h("b", "$" + num(mo.median)))) : null,
        h("div.mm-hm-grid", (wkRows = new Map(), null),
          ...wdName.map((n) => h("span.mm-hm-wd", n.slice(0, 2))),
          ...Array.from({ length: lead }, () => h("span")),
          ...Array.from({ length: days }, (_, i) => {
            const t = Date.UTC(Y, m, i + 1), dd = new Date(t), wd = (dd.getUTCDay() + 6) % 7;
            const [iy, iw] = isoWeek(t);
            const w = iw === 53 ? (m === 0 ? 0 : 51) : iy > Y ? 0 : iw - 1;
            const x = cell(Math.min(w, 51), wd), ev = evs.get(`${m}-${i + 1}`) || [];
            const info = { m, d: i + 1, wd, w: Math.min(w, 51), x, ev };
            const label = `${fullWd[wd]} ${full[m]} ${i + 1}: ${x.v == null ? "too few games" : pct(x.v)}${ev.length ? `, ${[...new Set(ev.map((e) => e[1]))].join(", ")}` : ""}`;
            const safe = safeDay(Math.min(w, 51), wd, ev);
            info.safe = safe;
            const R = Math.floor((lead + i) / 7) + 2, mk2 = wkMark.get(Math.min(w, 51));
            if (mk2) { const o = wkRows.get(R); if (o) o.to = wd + 2; else wkRows.set(R, { kind: mk2, from: wd + 1, to: wd + 2 }); }
            return h("span.mm-hm-d", { style: `background:${heatColor(x.v, base)};grid-column:${wd + 1};grid-row:${R}`, "aria-label": label + (safe ? ", safe day" : ""), tabindex: "0",
              class: [Math.abs((x.v ?? base) - base) >= HEAT_SPAN * 0.7 ? "is-strong" : "", safe ? "is-safe" : ""].filter(Boolean).join(" ") || null,
              onpointerenter: (e) => { if (!pinned) showDay(e.currentTarget, info); },
              onpointerleave: hideDay,
              onfocus: (e) => showDay(e.currentTarget, info),
              onblur: () => { pinned = null; card.hidden = true; },
              onclick: (e) => { pinned = pinned === e.currentTarget ? null : e.currentTarget; showDay(e.currentTarget, info); } },
              String(i + 1), safe ? h("span.mm-hm-star", "★") : null, ev.length ? h("span.mm-hm-dots", ...[...new Map(ev.map(([col]) => [col, col])).keys()].map((col) => h("i", { style: `background:${col}` }))) : null);
          }),
          // A frame around each best or worst week, drawn over its row of days.
          ...[...wkRows].map(([R, o]) => h("span.mm-hm-wk", { class: `is-${o.kind}`, "aria-hidden": "true", style: `grid-row:${R};grid-column:${o.from}/${o.to}` }))));
    })),
    card,
    h("p.mm-small", `Steam's ${Y} events shown: ${known.length ? known.map((n) => `${n} Sale`).join(", ") : "none announced yet"}${STEAM_EVENTS.some(([lane, , a]) => lane === "fest" && a.startsWith(String(Y))) ? " and the Next Fests announced so far" : ""}. Sales Valve hasn't announced yet still show in the colours, since past years had them.`));
}

// Columns: new games a year that week (right axis). Line: the share that became top earners (left
// axis), with the 20% "no difference" line and the best and worst three weeks marked.
function launchChart(l) {
  const h = C.h, svgEl = C.svgEl;
  const evs = launchEvents(l.years), LANE = 17, LANES_TOP = 30;
  const W = 760, H = 300 + LANES.length * LANE + 8, M = { top: 22, right: 64, bottom: 30 + LANES.length * LANE + 8, left: 44 };
  const n = l.labels.length, step = (W - M.left - M.right) / n;
  const x = (i) => M.left + (i + 0.5) * step;
  const sMax = 0.4, rMax = niceMax(Math.max(...l.perYear.filter((v) => v != null)) * 1.05);
  const ys = (v) => H - M.bottom - (v / sMax) * (H - M.top - M.bottom);
  const yr = (v) => H - M.bottom - (v / rMax) * (H - M.top - M.bottom);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "mm-svg", role: "img", "aria-label": "Share of paid games that became top earners, and new games a year, by launch week" });
  const text = (attrs, t) => { const e = svgEl("text", attrs); e.textContent = t; svg.append(e); return e; };
  for (let k = 0; k <= 4; k++) {
    svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: ys((sMax / 4) * k), y2: ys((sMax / 4) * k), class: k ? "mm-grid" : "mm-base" }));
    text({ x: M.left - 8, y: ys((sMax / 4) * k) + 4, "text-anchor": "end", class: "mm-axis" }, `${Math.round((sMax / 4) * k * 100)}%`);
    text({ x: W - M.right + 8, y: yr((rMax / 4) * k) + 4, class: "mm-axis" }, num((rMax / 4) * k));
  }
  text({ x: M.left, y: 12, class: "mm-axis mm-axis-title" }, "Became top earners");
  text({ x: W - M.right + 8, y: 12, "text-anchor": "end", class: "mm-axis mm-axis-title" }, "New games a year");
  // Steam sales shade the plot too, darker where they fell in more of the years counted.
  const yrs = l.years.length, plotB = H - M.bottom;
  evs.lanes.sale.forEach((cell, i) => {
    const k = new Set([...cell.values()].flatMap((v) => [...v])).size;
    if (k) svg.append(svgEl("rect", { x: x(i) - step / 2, width: step, y: M.top, height: plotB - M.top, fill: "var(--fb-negative)", opacity: 0.09 * k / yrs }));
  });
  // One lane per kind of event under the month names: a cell per week, stronger when the event
  // touched that week in more of the years, labeled once per stretch of weeks.
  LANES.forEach(([key, name, color], r) => {
    const y0 = plotB + LANES_TOP + r * LANE, cells = evs.lanes[key];
    text({ x: W - M.right + 8, y: y0 + 10, class: "mm-axis" }, name);
    cells.forEach((cell, i) => {
      const k = new Set([...cell.values()].flatMap((v) => [...v])).size;
      if (k) svg.append(svgEl("rect", { x: x(i) - step / 2 + 0.5, width: step - 1, y: y0, height: LANE - 4, rx: 2, fill: color, opacity: 0.4 + 0.6 * k / yrs }));
    });
    for (let i = 0; i < 52;) {
      if (!cells[i].size) { i++; continue; }
      let j = i; const names = new Map();
      while (j < 52 && cells[j].size) { for (const [nm, ys] of cells[j]) names.set(nm, (names.get(nm) || 0) + ys.size); j++; }
      const top = [...names].sort((a, b) => b[1] - a[1])[0][0];
      const label = SHORT[top] || top.replace(" Sale", "").replace(" Next Fest", "").replace("Black Friday", "Black Fri");
      text({ x: (x(i) + x(j - 1)) / 2, y: y0 + 10, "text-anchor": "middle", class: "mm-lw-lane" }, label);
      i = j;
    }
  });
  l.perYear.forEach((v, i) => { if (v != null) svg.append(svgEl("rect", { x: x(i) - step * 0.36, width: step * 0.72, y: yr(v), height: H - M.bottom - yr(v), rx: 1.5, fill: "var(--fb-muted)", opacity: 0.2 })); });
  // A month name under the first week whose Thursday is in that month.
  let prev = "";
  l.labels.forEach((lab, i) => { const m = lab.split(" ")[0]; if (m !== prev) { prev = m; text({ x: x(i), y: H - M.bottom + 18, "text-anchor": "middle", class: "mm-axis" }, m); } });
  svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: ys(l.base), y2: ys(l.base), stroke: "var(--fb-ink)", "stroke-width": 1.2, "stroke-dasharray": "5 4", opacity: 0.55 }));
  let d = "";
  l.share.forEach((v, i) => { if (v != null) d += `${d ? "L" : "M"}${x(i).toFixed(1)},${ys(v).toFixed(1)}`; });
  svg.append(svgEl("path", { d, fill: "none", stroke: "var(--sw-1)", "stroke-width": 2.5, "stroke-linejoin": "round", "stroke-linecap": "round" }));
  const mark = (it, i, color, above) => {
    const cx = x(it.week - 1), cy = ys(it.share);
    svg.append(svgEl("circle", { cx, cy, r: 9, fill: color, stroke: "var(--fb-card)", "stroke-width": 2 }));
    text({ x: cx, y: cy + 4, "text-anchor": "middle", class: "mm-lw-dot" }, String(i + 1));
  };
  l.bestList.forEach((it, i) => mark(it, i, "var(--fb-good-text)"));
  l.worstList.forEach((it, i) => mark(it, i, "var(--fb-negative)"));
  const cross = svgEl("line", { y1: M.top, y2: H - M.bottom, class: "mm-cross", visibility: "hidden" });
  svg.append(cross);
  const tip = h("div.mm-tip", { role: "status" });
  const legend = h("div.mm-legend",
    h("span", h("i.mm-line-key", { style: "background:var(--sw-1)" }), "Share of paid games that became top earners"),
    h("span", h("i.mm-key", { style: "background:var(--fb-muted);opacity:.45;border-radius:2px" }), "New games a year that week"),
    h("span", h("i.mm-line-key", { style: "background:none;border-top:2px dashed var(--fb-ink);opacity:.55;height:0" }), `${pct(l.base)}: no difference`),
    h("span", h("i.mm-key", { style: "background:var(--fb-good-text)" }), "Best 3"),
    h("span", h("i.mm-key", { style: "background:var(--fb-negative)" }), "Worst 3"));
  const table = fold("table:launchWeeks", "Data table", h("div.mm-scroll", h("table.mm-table",
    h("thead", h("tr", h("th", "Week"), h("th", "Became top earners"), h("th", "New games a year"))),
    h("tbody", ...l.labels.map((_, i) => h("tr", h("td", `${l.range[i]} (week ${i + 1})`),
      h("td", l.share[i] == null ? "–" : `${pct(l.share[i])} (${num(l.top[i])} of ${num(l.paid[i])})`), h("td", num(l.perYear[i]))))))));
  return {
    svg, tip, legend, table,
    note: `Each week has about ${num(l.paidTotal / 52)} paid games, so a week moves about ±3 points by chance alone: trust the deep dips more than small bumps. The lanes underneath show Steam's sales, Next Fest and big holidays in ${l.years.join(", ")}: stronger where they hit that week in more of the years, and the red shading marks the sales in the chart too.`
      + (evs.missing.length ? ` Steam's dates for ${evs.missing.join(", ")} aren't in the list yet, so those years show only holidays.` : ""),
    attach(card) {
      const move = (ev) => {
        const box = svg.getBoundingClientRect();
        const px = ((ev.clientX - box.left) / box.width) * W;
        const i = Math.max(0, Math.min(n - 1, Math.floor((px - M.left) / step)));
        cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
        tip.replaceChildren(h("div.mm-tip-t", `${l.range[i]} (week ${i + 1})`),
          h("div", h("b", l.share[i] == null ? "–" : pct(l.share[i])), " became top earners", h("span.mm-tip-raw", ` · ${num(l.top[i])} of ${num(l.paid[i])}`)),
          h("div", h("b", num(l.perYear[i])), " new games a year"),
          ...LANES.flatMap(([key]) => [...evs.lanes[key][i]].map(([nm, ys]) => h("div.mm-tip-raw", `${nm} (${[...ys].sort().join(", ")})`))));
        tip.style.display = "block";
        const cbox = card.getBoundingClientRect();
        let left = box.left - cbox.left + (x(i) / W) * box.width + 14;
        if (left + tip.offsetWidth > cbox.width - 8) left -= tip.offsetWidth + 28;
        tip.style.left = `${Math.max(4, left)}px`;
        tip.style.top = `${box.top - cbox.top + 10}px`;
      };
      const hide = () => { tip.style.display = "none"; cross.setAttribute("visibility", "hidden"); };
      svg.addEventListener("pointermove", move);
      svg.addEventListener("pointerdown", move);
      svg.addEventListener("pointerleave", hide);
    },
  };
}

function priceSection() {
  const h = C.h, title = "What do games cost?";
  if (st.errors.games) return section(title, null, h("p.mm-note", st.errors.games, " ", btn("Try again", () => load(["games"]))));
  if (!st.files.games) return section(title, null, h("p.mm-note", "Loading three years of releases (a few MB, once)…"));
  const p = memo("prices", () => priceTrends(gamesList(), today()));
  const fmt = (v) => v == null ? "–" : `$${+(v / 100).toFixed(2)}`;
  const chart = lineChart({
    labels: p.labels, yLabel: "Typical full price (median)", fmt, indexed: false,
    series: [
      { name: "New paid games", color: "var(--sw-1)", values: p.all, raw: p.nAll, rawFmt: (n) => `${num(n)} games` },
      { name: "Hits among them", color: "var(--sw-3)", values: p.hits, raw: p.nHits, rawFmt: (n) => `${num(n)} hits` },
    ],
    note: "By release month, at today's full price (before any sale). A hit is a game in the top 10% of its launch week by reviews; the newest months have too few hits yet. Months with under 30 paid games (or 10 hits) are left out.",
  });
  const shown = p.bands.filter((b) => b.n >= 30);
  const bestRev = Math.max(...shown.map((b) => b.medRev || 0)), maxShare = Math.max(...shown.map((b) => b.share), 0.01);
  const most = shown.reduce((a, b) => (b.share > (a?.share ?? -1) ? b : a), null);
  const sentence = `Most new paid games cost about ${money(p.medPaid)}${most ? ` (${most.label} is the most common: ${pct(most.share)} of them)` : ""}. `
    + `The ones that became hits typically cost ${money(p.medHit)}.` + (p.freeShare != null ? ` ${pct(p.freeShare)} of new games are free.` : "");
  const cards = shown.map((b) => h("div.mm-pc", { class: b.medRev === bestRev ? "is-best" : null },
    h("div.mm-pc-label", b.label),
    h("div.mm-pc-bar", h("i", { style: `width:${(b.share / maxShare) * 100}%` })),
    h("div.mm-small", `${pct(b.share)} of new paid games`),
    h("div.mm-pc-v", b.medRev == null ? "–" : b.medRev < 1e4 ? "$" + num(Math.round(b.medRev / 10) * 10) : usd(b.medRev)),
    h("div.mm-small", "the typical game earns"),
    h("div.mm-pc-odds", b.earnRate != null ? `${oneIn(b.earnRate)} became a hit` : "–"),
    b.medRev === bestRev ? h("span.mm-cal-tag.is-good.is-top", "★ Earns most") : null));
  const rows = p.bands.map((b) => h("tr", h("td", b.label), h("td.mm-num", pct(b.share)),
    h("td.mm-num", b.n >= 30 && b.medRev != null ? usd(b.medRev) : "–"), h("td.mm-num", b.n >= 30 ? oneIn(b.earnRate) : "–"),
    h("td.mm-num", b.n >= 30 ? oneIn(b.revRate) : "–"), h("td.mm-num", b.hiN >= 30 ? oneIn(b.hiRevRate) : "–"), h("td.mm-num", num(b.n))));
  if (p.free) rows.push(h("tr", h("td", "Free"), h("td.mm-num.mm-dim", "–"), h("td.mm-num.mm-dim", "–"), h("td.mm-num.mm-dim", "–"), h("td.mm-num", oneIn(p.freeRevRate)), h("td.mm-num.mm-dim", "–"), h("td.mm-num", num(p.free))));
  const cols = [
    { label: "Full price" }, { label: "Share of paid games", num: true },
    { label: "Typical game earns", num: true, tip: "Median estimated lifetime net revenue (after Steam's cut, VAT and refunds)." },
    { label: "Hit by earnings", num: true, tip: "Top 10% of paid games out the same fortnight by estimated revenue." },
    { label: "Hit by reviews", num: true, tip: "Top 10% of the games out the same week by reviews: players reached, no revenue estimate in it." },
    { label: "Hit by reviews, high effort only", num: true, tip: "The same, only games with 6+ languages, a demo and a Steam Deck rating of playable or verified: closer to comparing like with like." },
    { label: "Games", num: true },
  ];
  return section(title, null,
    h("p.mm-big", sentence),
    h("p.mm-line", "Paid games released in the last year, by their full price. Each card: how common that price is, what the middle game at that price earns, and how often one became a hit (top 10% of the games out the same two weeks by earnings). Games under two weeks old are left out: too new to tell."),
    h("div.mm-pcs", ...cards),
    h("p.mm-small", "Pricier games are often bigger and more polished, so a price doing well doesn't mean the price did it. To price one game against the games most like it, use ", btn("Price my game", () => goTab("price"), { class: "mm-inline" }), "."),
    fold("price-chart", "Chart: typical price month by month", chartCard(chart)),
    fold("price-table", "All the numbers", sortTable(cols, rows, null, null)));
}

function releasesSection() {
  const h = C.h, f = st.rel, title = "What's doing well right now";
  if (st.errors.games) return section(title, null, h("p.mm-note", st.errors.games, " ", btn("Try again", () => load(["games"]))));
  if (!st.files.games) return section(title, null, h("p.mm-note", "Loading the recent releases (a few MB, once)…"));
  const d = today();
  const list = memo(`releases:${JSON.stringify(f)}`, () => releasesList(gamesList(), d, f, adultIds()));
  const names = tagNames();
  const set = (k, v) => { f[k] = v; st.relShown = 25; save("rel", f); };
  const rows = list.slice(0, st.relShown).map((g) => h("tr",
    h("td", link(storeUrl(g.appid), g.name), g.flags & F.godot ? badge("Godot", "godot") : null, g.flags & F.ai ? badge("AI", "ai") : null),
    barCell(g.hit / 100, String(g.hit), g.hit >= 99 ? "var(--sw-3)" : "var(--sw-1)"),
    h("td.mm-num", fmtK(g.reviews)), h("td.mm-num", g.pos ? `${g.pos}%` : "–"),
    h("td", dayDate(g.day), h("span.mm-dim", ` · ${d - g.day} d`)), h("td.mm-num", money(g.price)),
    h("td", g.flags & F.self ? badge("Self", "self") : h("span.mm-dim", "publisher")),
    h("td.mm-dim", g.top.filter((t) => t !== INDIE).slice(0, 3).map((t) => names[t]).filter(Boolean).join(", "))));
  const cols = [
    { label: "Game", tip: "The release, with a Godot mark when detected, and AI when its store page says it uses AI-generated content." },
    { label: "Hit index", num: true, tip: "Its review count as a percentile among games released within a week of it: 99 = more reviews than 99% of them. 90+ counts as a hit." },
    { label: "Reviews", num: true }, { label: "Positive", num: true }, { label: "Released" }, { label: "Price", num: true },
    { label: "Publisher", tip: "Self = self-published." }, { label: "Tags" },
  ];
  const hits = list.filter((g) => g.hit >= 90).length, breaks = list.filter((g) => g.hit >= 99).length;
  return section(title,
    "New releases ranked by the hit index: how many reviews they got against the games that came out the same week (99 = more than 99% of them; 90+ is a hit). Good for seeing what's working; released hits are rarely signable.",
    h("div.mm-controls",
      seg([[7, "7 days"], [30, "30 days"], [90, "90 days"]], f.days, (v) => set("days", v), "Released within"),
      toggle("Indie", f.indie, () => set("indie", !f.indie)),
      toggle("Self-published", f.self, () => set("self", !f.self)),
      toggle("Godot", f.godot, () => set("godot", !f.godot)),
      toggle("Adult and joke games", f.adult, () => set("adult", !f.adult))),
    h("p.mm-small", `${num(list.length)} released in the last ${f.days} days with these filters; ${num(hits)} hits (top 10% of their week), ${num(breaks)} breakouts (top 1%).`),
    list.length ? sortTable(cols, rows, null, null) : h("p.mm-note", "Nothing with these filters."),
    more(st.relShown, list.length, () => { st.relShown += 25; }));
}

function alertsFold() {
  const h = C.h, t = st.files.trends;
  if (!t) return null;
  const alerts = memo("alerts", () => rankAlerts(t, st.files.godot?.games));
  return fold("alerts", `All of today's alerts (${alerts.length})`,
    h("p.mm-small.mm-tight", "Ranked for a publisher: rising niches first (what to make), then self-published Godot games taking off (who to talk to), then breakouts (what to study), then Godot games that already have a publisher."),
    alerts.length ? h("ol.mm-alerts", ...alerts.map((a) => h("li.mm-alert", { class: `mm-g${a.group}` },
      h("span.mm-kind", a.label),
      h("div", h("b", a.kind === "tag" ? h("button.mm-linkbtn", { type: "button", onclick: () => pickTag(a.tag, { toggle: false }) }, a.head) : link(storeUrl(a.appid), a.head)),
        h("p", a.plain))))) : h("p.mm-note", "No alerts today."));
}

// --- Charts ----------------------------------------------------------------------------

// Towers: one bar per year with its value on top; a paced (unfinished) year is drawn lighter.
// One pillar per year (new games, as × its first year): solid at the bottom for the games that reached 10+
// reviews, faded for the rest. Two lines on the same "× first year" scale: Steam's peak players and games
// that say they use AI.
function crowdBars(years, games, players, fmt, paced, tip = () => "", found = null, ai = [], aiFound = []) {
  const svgEl = C.svgEl, W = 760, H = 260, M = { top: 26, right: 74, bottom: 22, left: 40 };
  const g0 = games[0], p0 = players[0];
  const gx = games.map((v) => v == null ? null : v / g0), px = players.map((v) => v == null ? null : v / p0);
  const max = Math.ceil(Math.max(...gx, ...px.filter((v) => v != null)));
  const n = years.length, step = (W - M.left - M.right) / n, bw = step * 0.62;
  const y = (v) => H - M.bottom - (v / max) * (H - M.top - M.bottom);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "mm-svg", role: "img", "aria-label": "New games a year as one pillar per year, AI games and games with 10+ reviews inside it, and Steam's peak players as a line" });
  const text = (attrs, t) => { const e = svgEl("text", attrs); e.textContent = t; svg.append(e); return e; };
  for (let k = 0; k <= max; k++) {
    svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: y(k), y2: y(k), class: k ? "mm-grid" : "mm-base" }));
    text({ x: M.left - 6, y: y(k) + 4, "text-anchor": "end", class: "mm-axis" }, k ? `×${k}` : "0");
  }
  text({ x: M.left, y: 12, class: "mm-axis mm-axis-title" }, `Growth since ${years[0]}`);
  const seg = (x, lo, hi, fill, op) => { if (hi > lo) svg.append(svgEl("rect", { x, width: bw, y: y(hi), height: y(lo) - y(hi), fill, opacity: op, "pointer-events": "none" })); };
  years.forEach((yr, i) => {
    if (gx[i] == null) return;
    const cx = M.left + (i + 0.5) * step, x = cx - bw / 2, last = paced && i === n - 1, fade = last ? 0.55 : 1;
    const total = gx[i];
    const f = found?.[i] != null ? found[i] / g0 : 0;                                   // games with 10+ reviews
    let lo = 0;
    seg(x, lo, lo + f, "var(--sw-1)", 0.9 * fade); lo += f;                          // reached 10+ reviews
    seg(x, lo, total, "var(--sw-1)", 0.3 * fade);                                  // the rest
    // One hover target over the whole pillar with every number.
    const hit = svgEl("rect", { x, width: bw, y: y(total), height: H - M.bottom - y(total), rx: 2, fill: "transparent", stroke: "var(--fb-border, rgba(255,255,255,.15))" });
    const t = svgEl("title");
    t.textContent = `${yr}: ${fmt(games[i])} new games${last ? " (this year's pace)" : ""}`
      + (found?.[i] != null ? `, ${fmt(found[i])} reached 10+ reviews (${Math.round(found[i] / games[i] * 100)}%)` : "")
      + (ai[i] != null ? ` · about ${fmt(Math.round(ai[i]))} say they use AI (${Math.round(ai[i] / games[i] * 100)}%)` + (aiFound[i] != null ? `, ${fmt(Math.round(aiFound[i]))} of them reached 10+ reviews` : "") : "")
      + (players[i] != null ? ` · ${fmt(players[i])} peak players` : "") + tip(i);
    hit.append(t); svg.append(hit);
    text({ x: cx, y: H - 6, "text-anchor": "middle", class: "mm-axis" }, i === 0 || i === n - 1 ? String(yr) : `'${String(yr).slice(2)}`);
    // How many games came out that year, above the pillar.
    text({ x: cx, y: y(total) - 5, "text-anchor": "middle", class: "mm-axis" }, fmt(games[i]));
    // The share that reached 10+ reviews, on top of the solid part.
    if (found?.[i] != null) text({ x: cx, y: y(f) - 4, "text-anchor": "middle", class: "mm-axis" }, `${Math.round(found[i] / games[i] * 100)}%`);
  });
  // The AI line: games that say they use AI, on the same scale as the pillars (× the first year's games).
  const apts = ai.map((v, i) => v == null ? null : [M.left + (i + 0.5) * step, y(v / g0)]).filter(Boolean);
  if (apts.length > 1) {
    svg.append(svgEl("polyline", { points: apts.map((q) => q.join(",")).join(" "), fill: "none", stroke: "var(--sw-2)", "stroke-width": 2.5, "stroke-dasharray": "6 4", "stroke-linejoin": "round" }));
    apts.forEach(([cx, cy]) => svg.append(svgEl("circle", { cx, cy, r: 3, fill: "var(--sw-2)" })));
    const la = ai.length - 1;
    if (ai[la] != null) text({ x: M.left + (la + 0.5) * step + bw / 2 + 6, y: y(ai[la] / g0) + 4, class: "mm-axis" }, `AI ${Math.round(ai[la] / games[la] * 100)}%`);
  }
  // The players line: through the middle of each pillar, so it bends year to year.
  const pts = px.map((v, i) => v == null ? null : `${M.left + (i + 0.5) * step},${y(v)}`).filter(Boolean);
  svg.append(svgEl("polyline", { points: pts.join(" "), fill: "none", stroke: "var(--sw-3)", "stroke-width": 2.5, "stroke-linejoin": "round" }));
  px.forEach((v, i) => { if (v != null) svg.append(svgEl("circle", { cx: M.left + (i + 0.5) * step, cy: y(v), r: 3, fill: "var(--sw-3)" })); });
  const li = n - 1, lx = M.left + (li + 0.5) * step + bw / 2 + 6;
  text({ x: lx, y: y(gx[li]) + 4, class: "mm-axis" }, `×${gx[li].toFixed(1)} games`);
  if (px[li] != null) text({ x: lx, y: y(px[li]) + 4, class: "mm-axis" }, `×${px[li].toFixed(1)} players`);
  return C.h("div.mm-chart", svg);
}

function yearBars(title, years, values, fmt, color, paced, tip = () => "") {
  const svgEl = C.svgEl, W = 360, H = 210, M = { top: 30, right: 6, bottom: 22, left: 6 };
  const n = years.length, step = (W - M.left - M.right) / n, max = Math.max(...values.filter((v) => v != null)) * 1.12;
  const y = (v) => H - M.bottom - (v / max) * (H - M.top - M.bottom);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "mm-svg", role: "img", "aria-label": `${title} by year` });
  const text = (attrs, t) => { const e = svgEl("text", attrs); e.textContent = t; svg.append(e); return e; };
  text({ x: M.left, y: 14, class: "mm-axis mm-axis-title" }, title);
  svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: H - M.bottom, y2: H - M.bottom, class: "mm-base" }));
  values.forEach((v, i) => {
    const cx = M.left + (i + 0.5) * step, last = paced && i === n - 1;
    if (v != null) {
      const r = svgEl("rect", { x: cx - step * 0.34, width: step * 0.68, y: y(v), height: H - M.bottom - y(v), rx: 2, fill: Array.isArray(color) ? color[i] : color, opacity: last ? 0.45 : 0.85 });
      const t = svgEl("title"); t.textContent = `${years[i]}: ${fmt(v)}${last ? " (this year's pace)" : ""}${tip(i)}`; r.append(t); svg.append(r);
      text({ x: cx, y: y(v) - 4, "text-anchor": "middle", class: "mm-axis" }, fmt(v));
    }
    text({ x: cx, y: H - 6, "text-anchor": "middle", class: "mm-axis" }, i === 0 || i === n - 1 ? String(years[i]) : `'${String(years[i]).slice(2)}`);
  });
  return C.h("div.mm-chart", svg);
}

function chartCard(chart) {
  const card = C.h("div.mm-chart", chart.legend, chart.svg, chart.tip, chart.note ? C.h("p.mm-small.mm-tight", chart.note) : null, chart.table);
  chart.attach(card);
  return card;
}

// Lines over evenly spaced labels, labeled at their ends, with a crosshair readout and a data table.
// A series with `pace` draws its last step dashed (this year, extrapolated to a whole year).
function lineChart({ labels, series, fmt, yLabel, note, indexed = true, max: fixedMax }) {
  const h = C.h, svgEl = C.svgEl;
  const W = 760, H = 280, M = { top: 18, right: 200, bottom: 30, left: 50 };
  const vals = series.flatMap((s) => s.values).filter((v) => v != null);
  const max = fixedMax || niceMax(Math.max(...vals, 0) * 1.05 || 1);
  const n = labels.length;
  const x = (i) => M.left + (n === 1 ? 0 : (i / (n - 1)) * (W - M.left - M.right));
  const y = (v) => H - M.bottom - (v / max) * (H - M.top - M.bottom);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "mm-svg", role: "img", "aria-label": series.map((s) => s.name).join(" and ") });
  const text = (attrs, s) => { const t = svgEl("text", attrs); t.textContent = s; svg.append(t); return t; };
  for (let k = 0; k <= 4; k++) {
    const v = (max / 4) * k;
    svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: y(v), y2: y(v), class: k ? "mm-grid" : "mm-base" }));
    text({ x: M.left - 8, y: y(v) + 4, "text-anchor": "end", class: "mm-axis" }, fmt(v));
  }
  text({ x: M.left, y: 12, class: "mm-axis mm-axis-title" }, yLabel || "");
  const every = Math.max(1, Math.ceil(n / 9));
  // The last label always shows; a regular one too close to it is left out.
  labels.forEach((l, i) => { if ((i % every === 0 && n - 1 - i > every / 2) || i === n - 1) text({ x: x(i), y: H - 8, "text-anchor": "middle", class: "mm-axis" }, l); });
  const isPace = (s, i) => s.pace && i === n - 1;
  // End labels, pushed apart when they'd overlap.
  const ends = series.map((s) => { const i = s.values.findLastIndex((v) => v != null); return { s, i, y: y(s.values[i]) }; }).sort((a, b) => a.y - b.y);
  for (let k = 1; k < ends.length; k++) if (ends[k].y - ends[k - 1].y < 36) ends[k].y = ends[k - 1].y + 36;
  for (const s of series) {
    const solidTo = s.pace ? n - 2 : n - 1;
    let d = "";
    s.values.forEach((v, i) => { if (v != null && i <= solidTo) d += `${d ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`; });
    svg.append(svgEl("path", { d, fill: "none", stroke: s.color, "stroke-width": 2.5, "stroke-linejoin": "round", "stroke-linecap": "round" }));
    if (s.pace && n > 1 && s.values[n - 2] != null && s.values[n - 1] != null)
      svg.append(svgEl("path", { d: `M${x(n - 2).toFixed(1)},${y(s.values[n - 2]).toFixed(1)}L${x(n - 1).toFixed(1)},${y(s.values[n - 1]).toFixed(1)}`, fill: "none", stroke: s.color, "stroke-width": 2.5, "stroke-dasharray": "5 4", "stroke-linecap": "round" }));
  }
  for (const e of ends) {
    const paced = isPace(e.s, e.i);
    svg.append(svgEl("circle", { cx: x(e.i), cy: y(e.s.values[e.i]), r: 4, fill: paced ? "var(--fb-card)" : e.s.color, stroke: paced ? e.s.color : "var(--fb-card)", "stroke-width": 2 }));
    // An index alone reads like a count ("256" games?): say it as times-2018 with the real number next to it.
    const v = e.s.values[e.i];
    text({ x: x(e.i) + 10, y: e.y + 4, class: "mm-endlabel" }, e.s.raw && v != null
      ? (indexed ? `×${(v / 100).toFixed(1)} · ${e.s.rawFmt(e.s.raw[e.i])}` : `${fmt(v)} · ${e.s.rawFmt(e.s.raw[e.i])}`) : `${fmt(v)}`);
    text({ x: x(e.i) + 10, y: e.y + 18, class: "mm-endname" }, paced ? `${e.s.name} (pace)` : e.s.name);
  }
  const cross = svgEl("line", { y1: M.top, y2: H - M.bottom, class: "mm-cross", visibility: "hidden" });
  const dots = series.map((s) => svgEl("circle", { r: 5, fill: s.color, stroke: "var(--fb-card)", "stroke-width": 2, visibility: "hidden" }));
  svg.append(cross, ...dots);
  const tip = h("div.mm-tip", { role: "status" });
  const legend = h("div.mm-legend", ...series.map((s) => h("span", h("i.mm-line-key", { style: `background:${s.color}` }), s.name)),
    series.some((s) => s.pace) ? h("span", h("i.mm-line-key.mm-dash-key"), "this year's pace") : null);
  const rawText = (s, i) => s.raw ? `${s.rawFmt(s.raw[i])}${isPace(s, i) ? " (pace)" : ""}` : "";
  const table = fold(`table:${yLabel}`, "Data table", h("div.mm-scroll", h("table.mm-table",
    h("thead", h("tr", h("th", ""), ...series.map((s) => h("th", s.name)))),
    h("tbody", ...labels.map((l, i) => h("tr", h("td", l), ...series.map((s) => h("td", fmt(s.values[i]), s.raw ? ` (${rawText(s, i)})` : "")))).reverse()))));
  return {
    svg, tip, legend, table, note,
    attach(card) {
      const move = (ev) => {
        const box = svg.getBoundingClientRect();
        const px = ((ev.clientX - box.left) / box.width) * W;
        const i = Math.max(0, Math.min(n - 1, Math.round(((px - M.left) / (W - M.left - M.right)) * (n - 1))));
        cross.setAttribute("x1", x(i)); cross.setAttribute("x2", x(i)); cross.setAttribute("visibility", "visible");
        series.forEach((s, k) => { const v = s.values[i]; dots[k].setAttribute("visibility", v == null ? "hidden" : "visible"); if (v != null) { dots[k].setAttribute("cx", x(i)); dots[k].setAttribute("cy", y(v)); } });
        tip.replaceChildren(h("div.mm-tip-t", labels[i]), ...series.map((s) => h("div", h("i.mm-line-key", { style: `background:${s.color}` }), h("b", fmt(s.values[i])), ` ${s.name}`, s.raw ? h("span.mm-tip-raw", ` · ${rawText(s, i)}`) : null)));
        tip.style.display = "block";
        const cbox = card.getBoundingClientRect();
        let left = box.left - cbox.left + (x(i) / W) * box.width + 14;
        if (left + tip.offsetWidth > cbox.width - 8) left -= tip.offsetWidth + 28;
        tip.style.left = `${Math.max(4, left)}px`;
        tip.style.top = `${box.top - cbox.top + 10}px`;
      };
      const hide = () => { tip.style.display = "none"; cross.setAttribute("visibility", "hidden"); dots.forEach((d) => d.setAttribute("visibility", "hidden")); };
      svg.addEventListener("pointermove", move);
      svg.addEventListener("pointerdown", move);
      svg.addEventListener("pointerleave", hide);
    },
  };
}

function niceMax(v) {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((m) => m * p).find((m) => m >= v - 1e-12);
}

// --- Style -----------------------------------------------------------------------------

const CSS = `
.mkv-merged { color: var(--fb-ink); font-size: 15px; line-height: 1.5; max-width: 980px; margin: 0 auto; padding-bottom: 20px; }
.mkv-merged *, .mkv-merged *::before, .mkv-merged *::after { box-sizing: border-box; }
.mkv-merged h2 { font-size: 1.25rem; line-height: 1.3; margin: 0 0 4px; color: var(--fb-title); font-weight: 700; }
.mkv-merged h3 { font-size: 1.04rem; line-height: 1.3; margin: 0; color: var(--fb-title); font-weight: 650; overflow-wrap: anywhere; }
.mkv-merged h3.mm-h3 { margin: 18px 0 6px; }
.mkv-merged p { margin: 0; }
.mkv-merged a.mm-link { color: var(--fb-link); text-decoration: none; }
.mkv-merged a.mm-link:hover { text-decoration: underline; }
.mkv-merged .mm-sub { color: var(--fb-ink-2); font-size: 0.93rem; max-width: 80ch; margin-bottom: 8px; }
.mkv-merged .mm-small { color: var(--fb-muted); font-size: 0.86rem; margin: 6px 0 8px; max-width: 80ch; }
.mkv-merged .mm-tight { margin: 4px 0 0; }
.mkv-merged .mm-inline-note { margin: 0; }
.mkv-merged .mm-hm-card-facts .is-up, .mkv-merged .mm-hm-card-money .is-up { color: var(--fb-good-text); }
.mkv-merged .mm-hm-card-money { margin: 6px 0; font-size: 0.9rem; }
.mkv-merged .mm-hm-card-usd { font-size: 1.15rem; }
.mkv-merged .mm-hm-card-money .is-down { color: var(--fb-negative); }
.mkv-merged .mm-hm-card-facts .is-down { color: var(--fb-negative); }
.mkv-merged .mm-disc-price { margin-top: 12px; }
.mkv-merged .mm-disc-h { margin: 0 0 6px; font-size: 0.95rem; }
@media (max-width: 600px) { .mkv-merged .mm-disc-t { display: block; overflow-x: auto; } }
.mkv-merged .mm-disc-t { width: 100%; border-collapse: separate; border-spacing: 3px; font-size: 0.85rem; }
.mkv-merged .mm-disc-t th { text-align: left; font-weight: 600; color: var(--fb-muted); padding: 4px 6px; }
.mkv-merged .mm-disc-t td { text-align: center; padding: 6px; border-radius: 6px; background: var(--fb-card); border: 1px solid var(--fb-line); font-weight: 600; }
.mkv-merged .mm-disc-t tr.is-exact th { color: var(--fb-ink); }
.mkv-merged .mm-towers { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 12px; margin: 12px 0 4px; }
.mkv-merged .mm-hm-yearnav { display: flex; align-items: center; gap: 10px; flex-wrap: wrap; }
.mkv-merged .mm-hm-yearnav .mm-lw-h { margin: 0; }
.mkv-merged .mm-hm-yb { background: var(--fb-card); border: 1px solid var(--fb-line); color: var(--fb-text); border-radius: 6px; padding: 2px 10px; cursor: pointer; font: inherit; }
.mkv-merged .mm-hm-yb:disabled { opacity: .35; cursor: default; }
.mkv-merged .mm-hm-yb.is-reset { font-size: 12px; }
.mkv-merged .mm-disc-t td.is-avoid { background: color-mix(in srgb, var(--fb-negative) 20%, var(--fb-card)); border-color: var(--fb-negative); color: var(--fb-negative); }
.mkv-merged .mm-disc-t td.is-good { background: color-mix(in srgb, var(--fb-good-text) 22%, var(--fb-card)); border-color: var(--fb-good-text); color: var(--fb-good-text); }
.mkv-merged .mm-weak { border-left: 3px solid var(--fb-negative); background: color-mix(in srgb, var(--fb-negative) 10%, transparent); padding: 8px 12px; border-radius: 6px; margin: 6px 0 10px; }
.mkv-merged .mm-note { color: var(--fb-ink-2); padding: 10px 0; }
.mkv-merged .mm-foot { color: var(--fb-muted); font-size: 0.82rem; margin-top: 16px; border-top: 1px solid var(--fb-line); padding-top: 8px; }
.mkv-merged .mm-big { font-size: 1.02rem; line-height: 1.5; color: var(--fb-ink); margin: 6px 0; max-width: 72ch; }
.mkv-merged .mm-line { color: var(--fb-ink-2); margin-top: 3px; font-size: 0.94rem; }
.mkv-merged .mm-strong { color: var(--fb-ink); font-weight: 550; }
.mkv-merged .mm-dim { color: var(--fb-muted); font-weight: 400; }

.mkv-merged .mm-today { background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 14px; padding: 12px 16px 6px; margin: 0 0 12px; }
.mkv-merged .mm-nows { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 10px; margin: 10px 0; }
.mkv-merged .mm-nows.is-small { grid-template-columns: repeat(auto-fit, minmax(112px, 1fr)); }
.mkv-merged .mm-now { appearance: none; display: flex; flex-direction: column; min-width: 0; padding: 8px; border: 1px solid var(--fb-line); border-radius: 11px; background: var(--fb-hover); color: var(--fb-ink-2); font: inherit; text-align: left; text-decoration: none; cursor: pointer; }
.mkv-merged .mm-now:hover, .mkv-merged .mm-sum:hover { border-color: var(--fb-ink-2); }
.mkv-merged .mm-now:focus-visible, .mkv-merged .mm-sum:focus-visible { outline: 2px solid var(--fb-accent); outline-offset: 2px; }
.mkv-merged .mm-now-art { display: block; aspect-ratio: 460 / 215; border-radius: 7px; overflow: hidden; background: var(--fb-line); }
.mkv-merged .mm-now-art img { width: 100%; height: 100%; object-fit: cover; display: block; }
.mkv-merged .mm-now em { font-style: normal; font-size: 0.8rem; font-weight: 700; margin-top: 8px; }
.mkv-merged .mm-now b { color: var(--fb-title); line-height: 1.25; margin: 2px 0 6px; flex: 1; overflow-wrap: anywhere; }
.mkv-merged .mm-now strong { font-size: 1.3rem; line-height: 1.2; color: var(--fb-title); }
.mkv-merged .mm-now small { font-size: 0.8rem; }
.mkv-merged .mm-now.is-small { padding: 6px; } .mkv-merged .mm-now.is-small em { font-size: 0.74rem; margin-top: 6px; } .mkv-merged .mm-now.is-small b { font-size: 0.86rem; margin-bottom: 2px; }
.mkv-merged .mm-now.is-good em, .mkv-merged .mm-now.is-good strong, .mkv-merged .mm-sum.is-good .mm-tile-v { color: var(--fb-good-text); }
.mkv-merged .mm-now.is-bad em, .mkv-merged .mm-now.is-bad strong, .mkv-merged .mm-sum.is-bad .mm-tile-v { color: var(--fb-negative); }
.mkv-merged .mm-sums { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 10px; margin: 0 0 26px; }
.mkv-merged .mm-sum { appearance: none; display: flex; flex-direction: column; font: inherit; text-align: left; cursor: pointer; }
.mkv-merged [id^="mm-s-"] { scroll-margin-top: 16px; }
.mkv-merged .mm-today-head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; }
.mkv-merged .mm-today-head .mm-sub { margin: 0; }
.mkv-merged .mm-today-list { list-style: none; margin: 0; padding: 0; }
.mkv-merged .mm-today-list > li { display: grid; grid-template-columns: 82px 1fr; gap: 10px; padding: 7px 0; border-top: 1px solid var(--fb-line); line-height: 1.45; }
.mkv-merged .mm-today-list > li:first-child { border-top: 0; }
.mkv-merged .mm-today-sub { margin: 3px 0 2px; padding-left: 20px; font-size: 0.93rem; }
.mkv-merged .mm-today-sub li { padding: 1px 0; }
.mkv-merged .mm-today-sub a { margin-left: 0; white-space: normal; font-weight: 600; }
.mkv-merged .mm-kind { font-size: 0.72rem; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--fb-muted); padding-top: 3px; }
.mkv-merged .mm-kind.k-niche { color: var(--sw-1); }
.mkv-merged .mm-kind.k-rising { color: var(--sw-3); }
.mkv-merged .mm-kind.k-lead { color: var(--fb-good-text); }
.mkv-merged .mm-kind.k-breakout { color: var(--fb-warning); }
.mkv-merged .mm-today-text a { margin-left: 4px; white-space: nowrap; }
.mkv-merged .mm-new { display: inline-block; font-size: 0.68rem; font-weight: 750; letter-spacing: 0.04em; text-transform: uppercase; line-height: 1.5; padding: 0 6px; margin-right: 7px; border-radius: 999px; background: var(--fb-accent); color: var(--fb-card); vertical-align: 1px; }
.mkv-merged .mm-today-fold > summary { cursor: pointer; list-style: none; font-weight: 600; color: var(--fb-ink); }
.mkv-merged .mm-today-fold > summary::-webkit-details-marker { display: none; }
.mkv-merged .mm-today-fold > summary::after { content: " ▸"; color: var(--fb-link); }
.mkv-merged .mm-today-fold[open] > summary::after { content: " ▾"; }
.mkv-merged .mm-today-fold > summary:hover { color: var(--fb-link); }

.mkv-merged .mm-tabs { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; margin: 0 0 16px; }
.mkv-merged .mm-views { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 16px; }
.mkv-merged .mm-views button { appearance: none; min-height: 42px; padding: 8px 18px; border: 1px solid var(--fb-line); border-radius: 10px; background: var(--fb-card); color: var(--fb-title); font: inherit; font-weight: 650; cursor: pointer; }
.mkv-merged .mm-views button:hover { background: var(--fb-hover); }
.mkv-merged .mm-views button[aria-pressed="true"] { background: var(--fb-title); border-color: var(--fb-title); color: var(--fb-card); }
.mkv-merged .mm-tab { display: grid; grid-template-columns: auto 1fr; column-gap: 10px; text-align: left; padding: 10px 14px; border-radius: 12px; border: 1px solid var(--fb-line); background: var(--fb-card); color: var(--fb-ink); font: inherit; cursor: pointer; }
.mkv-merged .mm-tab:hover { background: var(--fb-hover); }
.mkv-merged .mm-tab[aria-selected="true"] { border-color: var(--fb-accent); box-shadow: inset 0 0 0 1px var(--fb-accent); }
.mkv-merged .mm-tab-n { grid-row: span 2; width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; background: var(--fb-card-2); color: var(--fb-ink-2); font-weight: 700; font-size: 0.85rem; }
.mkv-merged .mm-tab[aria-selected="true"] .mm-tab-n { background: var(--fb-accent); color: var(--fb-card); }
.mkv-merged .mm-tab-q { font-weight: 700; font-size: 1rem; line-height: 1.3; color: var(--fb-title); }
.mkv-merged .mm-tab-sub { color: var(--fb-muted); font-size: 0.84rem; line-height: 1.3; }

.mkv-merged .mm-section { margin: 0 0 22px; }
.mkv-merged .mm-controls { display: flex; flex-wrap: wrap; gap: 6px 8px; align-items: center; margin: 6px 0 8px; }
.mkv-merged .mm-seg { display: inline-flex; flex-wrap: wrap; border: 1px solid var(--fb-line); border-radius: 9px; overflow: hidden; background: var(--fb-card); }
.mkv-merged .mm-seg button { font: inherit; font-size: 0.88rem; padding: 5px 10px; border: 0; background: transparent; color: var(--fb-ink-2); cursor: pointer; border-right: 1px solid var(--fb-line); }
.mkv-merged .mm-seg button:last-child { border-right: 0; }
.mkv-merged .mm-seg button[aria-pressed="true"] { background: var(--fb-accent); color: var(--fb-card); font-weight: 600; }
.mkv-merged .mm-toggle, .mkv-merged .mm-btn { font: inherit; font-size: 0.88rem; padding: 5px 10px; border-radius: 9px; border: 1px solid var(--fb-line); background: var(--fb-card); color: var(--fb-ink); cursor: pointer; display: inline-flex; align-items: center; gap: 6px; }
.mkv-merged .mm-toggle:hover, .mkv-merged .mm-btn:hover { background: var(--fb-hover); }
.mkv-merged .mm-check { width: 15px; height: 15px; border-radius: 4px; border: 1.5px solid var(--fb-muted); display: inline-grid; place-items: center; font-size: 10px; line-height: 1; }
.mkv-merged .mm-toggle[aria-pressed="true"] .mm-check { background: var(--fb-accent); border-color: var(--fb-accent); color: var(--fb-card); }
.mkv-merged .mm-btn.mm-inline { padding: 0 8px; font-size: 0.82rem; margin-left: 6px; vertical-align: 1px; }
.mkv-merged .mm-btn.mm-more { margin-top: 8px; }
.mkv-merged .mm-linkbtn { font: inherit; font-weight: 700; color: var(--fb-link); background: none; border: 0; padding: 0; cursor: pointer; text-align: left; }
.mkv-merged .mm-linkbtn:hover { text-decoration: underline; }
.mkv-merged .mm-input { font: inherit; font-size: 0.9rem; padding: 5px 10px; border-radius: 9px; border: 1px solid var(--fb-line); background: var(--fb-card); color: var(--fb-ink); min-width: 0; width: 210px; max-width: 100%; }
.mkv-merged .mm-num-in { width: 110px; }
.mkv-merged .mm-field { display: inline-flex; align-items: center; gap: 6px; color: var(--fb-ink-2); font-size: 0.9rem; }

.mkv-merged .mm-conf { font-size: 0.76rem; font-weight: 650; border-radius: 999px; padding: 1px 8px; border: 1px solid currentColor; white-space: nowrap; }
.mkv-merged .mm-conf.is-solid { color: var(--fb-good-text); }
.mkv-merged .mm-conf.is-likely { color: var(--fb-ink-2); }
.mkv-merged .mm-conf.is-thin { color: var(--fb-warning); }
.mkv-merged .mm-gloss { color: var(--fb-muted); font-size: 0.84rem; font-style: italic; margin-top: 2px; line-height: 1.35; }
.mkv-merged .mm-filterbar { position: sticky; top: 0; z-index: 4; display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; padding: 8px 12px; margin: 0 0 14px; background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 12px; }
.mkv-merged .mm-filterbar-t { color: var(--fb-ink-2); font-size: 0.86rem; flex: 1 1 260px; }
.mkv-merged .mm-filterbar-t b { color: var(--fb-title); font-weight: 650; }

.mkv-merged .mm-rise { list-style: none; margin: 4px 0 0; padding: 0; border: 1px solid var(--fb-line); border-radius: 12px; background: var(--fb-card); overflow: hidden; }
.mkv-merged .mm-rise-row { display: grid; grid-template-columns: 150px minmax(0, 1fr) 124px; gap: 4px 12px; align-items: center; padding: 8px 12px; border-top: 1px solid var(--fb-line); }
.mkv-merged .mm-rise-side { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; }
.mkv-merged .mm-rise-n { width: 22px; height: 22px; border-radius: 50%; display: inline-grid; place-items: center; background: var(--fb-card-2); color: var(--fb-ink-2); font-size: 0.78rem; font-weight: 700; }
.mkv-merged .mm-rise-act { font-size: 0.88rem; line-height: 1.35; margin-top: 2px; color: var(--fb-ink); }
.mkv-merged .mm-rise-act.is-early b { color: var(--fb-good-text); }
.mkv-merged .mm-rise-act.is-crowded b { color: var(--fb-warning); }
.mkv-merged .mm-rise-act.is-late b { color: var(--fb-negative); }
.mkv-merged .mm-rise-row:first-child { border-top: 0; }
.mkv-merged details.mm-details:has(.mm-late-arrow) { margin-top: 8px; }
.mkv-merged details.mm-details:has(.mm-late-arrow) > summary { list-style: none; cursor: pointer; padding: 6px 2px; color: var(--fb-negative); }
.mkv-merged details.mm-details:has(.mm-late-arrow) > summary::-webkit-details-marker { display: none; }
.mkv-merged details.mm-details:has(.mm-late-arrow) > summary .mm-dim { color: var(--fb-muted); font-size: 0.86rem; }
.mkv-merged .mm-late-arrow { display: inline-block; transition: transform .15s; }
.mkv-merged details[open] > summary .mm-late-arrow { transform: rotate(90deg); }
.mkv-merged .mm-rise-row.is-sel { background: var(--fb-hover); box-shadow: inset 3px 0 0 var(--fb-accent); }
.mkv-merged .mm-rise-main { min-width: 0; }
.mkv-merged .mm-rise-words { color: var(--fb-ink-2); font-size: 0.88rem; line-height: 1.35; }
.mkv-merged .mm-stage { justify-self: start; font-size: 0.74rem; font-weight: 700; border-radius: 999px; padding: 1px 9px; border: 1px solid currentColor; white-space: nowrap; cursor: help; }
.mkv-merged .mm-stage.is-early { color: var(--fb-good-text); }
.mkv-merged .mm-stage.is-crowded { color: var(--fb-warning); }
.mkv-merged .mm-stage.is-late { color: var(--fb-negative); }
.mkv-merged .mm-stage.is-big { color: var(--fb-muted); border-style: dashed; }
.mkv-merged .mm-spark { width: 120px; height: 30px; display: block; }
.mkv-merged .mm-spark-line { fill: none; stroke: var(--sw-3); stroke-width: 1.8; stroke-linejoin: round; }
.mkv-merged .mm-spark-area { fill: var(--sw-3); opacity: .12; }
.mkv-merged .mm-spark-now { fill: var(--fb-ink); opacity: .06; }
.mkv-merged .mm-spark-dot { fill: var(--sw-3); }

.mkv-merged .mm-hscroll { overflow-x: auto; -webkit-overflow-scrolling: touch; }
.mkv-merged .mm-hscroll > .mm-svg { min-width: 620px; }
.mkv-merged .mm-barg { cursor: pointer; outline: none; }
.mkv-merged .mm-barval { fill: #fff; font-size: 11.5px; font-weight: 700; pointer-events: none; }
.mkv-merged .mm-barval-out { fill: var(--fb-ink); font-size: 11.5px; font-weight: 700; }
.mkv-merged .mm-low-sq { fill: var(--fb-card); fill-opacity: .4; }
.mkv-merged .mm-barg.is-low .mm-barval-out, .mkv-merged .mm-barg.is-low .mm-barname { fill: var(--fb-muted); }
.mkv-merged .mm-halo { paint-order: stroke; stroke: var(--fb-card); stroke-width: 3px; stroke-linejoin: round; }
.mkv-merged .mm-key-low { background: repeating-conic-gradient(color-mix(in srgb, var(--sw-1) 60%, var(--fb-card)) 0 25%, var(--sw-1) 0 50%) 0 0 / 5px 5px; }
.mkv-merged .mm-bar-selbox { fill: none; stroke: var(--fb-title); stroke-width: 2; pointer-events: none; }
.mkv-merged .mm-barg:hover .mm-bar-seg, .mkv-merged .mm-barg:focus .mm-bar-seg { filter: brightness(1.12); }
.mkv-merged .mm-key-selbox { background: none; box-shadow: inset 0 0 0 2px var(--fb-title); }
.mkv-merged .mm-barname { fill: var(--fb-ink-2); font-size: 11.5px; }
.mkv-merged .mm-barname.is-sel { fill: var(--fb-title); font-weight: 700; }

.mkv-merged .mm-dot { cursor: pointer; outline: none; }
.mkv-merged .mm-dot-c { stroke: none; fill-opacity: var(--op, .72); }
.mkv-merged .mm-dot:hover .mm-dot-c, .mkv-merged .mm-dot:focus .mm-dot-c { stroke: var(--fb-ink); stroke-width: 1.5; fill-opacity: 1; }
.mkv-merged .mm-sel-ring { fill: var(--fb-accent); fill-opacity: .22; stroke: var(--fb-accent); stroke-width: 2; }
.mkv-merged .mm-axis-end { fill: var(--fb-muted); font-style: italic; }
.mkv-merged .mm-key-sel { background: var(--fb-accent); box-shadow: 0 0 0 3px color-mix(in srgb, var(--fb-accent) 30%, transparent); }
.mkv-merged .mm-picked { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; margin-top: 6px; padding: 6px 10px; border-radius: 9px; background: var(--fb-card-2); font-size: 0.88rem; color: var(--fb-ink-2); }
.mkv-merged .mm-picked b { color: var(--fb-title); }

.mkv-merged .mm-ntable .mm-nrow { cursor: pointer; scroll-margin: 90px; }
.mkv-merged .mm-ntable .mm-nrow:hover td { background: var(--fb-hover); }
.mkv-merged .mm-ntable .mm-nrow:focus-visible { outline: 2px solid var(--fb-accent); outline-offset: -2px; }
.mkv-merged .mm-ntable .mm-nrow.is-sel td { background: var(--fb-hover); border-bottom-color: transparent; }
.mkv-merged .mm-ntable .mm-nrow.is-sel td:first-child { box-shadow: inset 3px 0 0 var(--fb-accent); }
.mkv-merged .mm-ntable .mm-ndetail td { white-space: normal; background: var(--fb-hover); padding: 2px 12px 10px; box-shadow: inset 3px 0 0 var(--fb-accent); }
.mkv-merged .mm-ntable .mm-ndetail p { max-width: 90ch; font-size: 0.9rem; color: var(--fb-ink); margin-top: 4px; }
.mkv-merged .mm-ntable .mm-ndetail .mm-line { color: var(--fb-ink-2); }
.mkv-merged .mm-cbar-w { width: 64px; }
.mkv-merged .mm-vs { position: relative; overflow: visible; width: 64px; }
.mkv-merged .mm-vs > b { position: absolute; top: -3px; bottom: -3px; width: 2px; margin-left: -1px; border-radius: 1px; background: var(--fb-ink); }
.mkv-merged .mm-explain { color: var(--fb-ink-2); font-size: 0.9rem; max-width: 86ch; margin: 6px 0; padding: 7px 10px; border-left: 3px solid var(--fb-accent); background: var(--fb-card); border-radius: 0 8px 8px 0; }
.mkv-merged .mm-explain b { color: var(--fb-title); }

.mkv-merged .mm-details { margin-top: 8px; }
.mkv-merged .mm-details > summary { cursor: pointer; color: var(--fb-link); font-size: 0.92rem; padding: 3px 0; }
.mkv-merged .mm-scroll { overflow-x: auto; max-width: 100%; -webkit-overflow-scrolling: touch; }
.mkv-merged .mm-table { border-collapse: collapse; width: 100%; font-size: 0.88rem; margin-top: 4px; font-variant-numeric: tabular-nums; }
.mkv-merged .mm-table th { text-align: left; color: var(--fb-muted); font-weight: 600; padding: 5px 8px; border-bottom: 1px solid var(--fb-line); white-space: nowrap; vertical-align: bottom; }
.mkv-merged .mm-table th[title] { cursor: help; }
.mkv-merged .mm-table th button { appearance: none; background: none; border: 0; padding: 0; font: inherit; color: inherit; cursor: pointer; }
.mkv-merged .mm-table th[aria-sort] { color: var(--fb-title); }
.mkv-merged .mm-table td { padding: 5px 8px; border-bottom: 1px solid var(--fb-line); color: var(--fb-ink); white-space: nowrap; }
.mkv-merged .mm-table .mm-num { text-align: right; }
.mkv-merged .mm-barcell { display: inline-flex; align-items: center; gap: 6px; justify-content: flex-end; }
.mkv-merged .mm-cbar { display: inline-block; width: 52px; height: 6px; border-radius: 3px; background: var(--fb-card-2); overflow: hidden; }
.mkv-merged .mm-cbar i { display: block; height: 100%; border-radius: 3px; }
.mkv-merged .mm-up { color: var(--sw-2); }
.mkv-merged .mm-down { color: var(--fb-good-text); }
.mkv-merged .mm-badge { display: inline-block; font-size: 0.7rem; font-weight: 600; padding: 0 6px; margin-left: 6px; border-radius: 10px; border: 1px solid var(--fb-line); color: var(--fb-ink-2); white-space: nowrap; vertical-align: 1px; }
.mkv-merged td > .mm-badge:first-child { margin-left: 0; }
.mkv-merged .mm-b-self { border-color: var(--fb-good-text); color: var(--fb-good-text); }
.mkv-merged .mm-b-godot { border-color: var(--sw-1); color: var(--fb-link); }
.mkv-merged .mm-sources { color: var(--fb-ink-2); font-size: 0.88rem; padding-left: 20px; margin: 4px 0; }

.mkv-merged .mm-alerts { list-style: none; padding: 0; margin: 6px 0 0; display: flex; flex-direction: column; gap: 6px; }
.mkv-merged .mm-alert { display: grid; grid-template-columns: 150px minmax(0, 1fr); gap: 10px; padding: 7px 10px; border-radius: 8px; background: var(--fb-card); border: 1px solid var(--fb-line); border-left: 3px solid var(--fb-warning); }
.mkv-merged .mm-alert.mm-g1 { border-left-color: var(--fb-good-text); }
.mkv-merged .mm-alert.mm-g2 { border-left-color: var(--sw-1); }
.mkv-merged .mm-alert.mm-g3 { border-left-color: var(--fb-line); }
.mkv-merged .mm-alert p { margin: 2px 0 0; font-size: 0.88rem; color: var(--fb-ink-2); line-height: 1.4; }
.mkv-merged .mm-alert a { color: var(--fb-link); text-decoration: none; }

.mkv-merged .mm-chart { position: relative; background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 12px; padding: 10px 12px 8px; margin: 6px 0 10px; }
.mkv-merged .mm-svg { display: block; width: 100%; height: auto; touch-action: pan-y; overflow: visible; }
.mkv-merged .mm-svg text { font-family: inherit; }
.mkv-merged .mm-grid { stroke: var(--fb-line); stroke-width: 1; }
.mkv-merged .mm-base { stroke: var(--fb-muted); stroke-width: 1; }
.mkv-merged .mm-cross { stroke: var(--fb-muted); stroke-width: 1; stroke-dasharray: 3 3; }
.mkv-merged .mm-ref { stroke: var(--fb-muted); stroke-width: 1; stroke-dasharray: 4 3; }
.mkv-merged .mm-ref-bars { stroke: var(--fb-ink); stroke-opacity: .4; stroke-width: 1; stroke-dasharray: 2 4; pointer-events: none; }
.mkv-merged .mm-med-tick { font-style: italic; }
.mkv-merged .mm-gapzone { fill: var(--sw-3); opacity: .11; }
.mkv-merged .mm-axis { fill: var(--fb-muted); font-size: 12px; }
.mkv-merged .mm-axis-title { fill: var(--fb-ink-2); font-weight: 600; }
.mkv-merged .mm-dl { fill: var(--fb-ink-2); font-size: 10.5px; font-weight: 500; cursor: pointer; paint-order: stroke; stroke: var(--fb-card); stroke-width: 2.5px; stroke-linejoin: round; }
.mkv-merged .mm-dl-zone { fill: var(--fb-ink); }
.mkv-merged .mm-dl-sel { fill: var(--fb-title); font-size: 12px; font-weight: 750; paint-order: stroke; stroke: var(--fb-card); stroke-width: 3px; stroke-linejoin: round; }
.mkv-merged .mm-dot { cursor: pointer; outline: none; }
.mkv-merged .mm-endlabel { fill: var(--fb-ink); font-size: 14px; font-weight: 700; }
.mkv-merged .mm-endname { fill: var(--fb-ink-2); font-size: 12px; }
.mkv-merged .mm-legend { display: flex; flex-wrap: wrap; gap: 3px 14px; font-size: 0.84rem; color: var(--fb-ink-2); margin-bottom: 4px; }
.mkv-merged .mm-key { display: inline-block; width: 10px; height: 10px; border-radius: 50%; margin-right: 5px; vertical-align: -1px; }
.mkv-merged .mm-legend-keys { gap: 4px 22px; align-items: center; }
.mkv-merged .mm-keygroup { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; max-width: 100%; }
.mkv-merged .mm-keyitem { display: inline-flex; align-items: center; gap: 2px; color: var(--fb-muted); font-size: 0.8rem; }
.mkv-merged .mm-keysvg { display: block; overflow: visible; }
.mkv-merged .mm-key-dot { fill: var(--fb-muted); fill-opacity: .55; }
.mkv-merged .mm-key-pace { fill: var(--fb-ink-2); fill-opacity: var(--op); }
.mkv-merged .mm-key-zone { background: var(--sw-3); opacity: .3; border-radius: 2px; width: 12px; height: 12px; }
.mkv-merged .mm-line-key { display: inline-block; width: 12px; height: 3px; border-radius: 2px; margin-right: 6px; vertical-align: middle; }
.mkv-merged .mm-dash-key { background: repeating-linear-gradient(90deg, var(--fb-ink-2) 0 4px, transparent 4px 7px); }
.mkv-merged .mm-lw-lists { display: grid; grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); gap: 10px 24px; margin: 6px 0 12px; }
.mkv-merged .mm-lw-h { font-size: 0.95rem; margin: 0 0 6px; }
.mkv-merged .mm-lw-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 6px; }
.mkv-merged .mm-lw-item { display: grid; grid-template-columns: 24px 1fr auto; grid-template-rows: auto auto; column-gap: 10px; align-items: center; padding: 7px 10px; border: 1px solid var(--fb-line); border-radius: 8px; background: var(--fb-card); }
.mkv-merged .mm-lw-rank { grid-row: span 2; width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; font-size: 0.8rem; font-weight: 700; color: #fff; }
.mkv-merged .mm-lw-item.is-best .mm-lw-rank { background: var(--fb-good-text); }
.mkv-merged .mm-lw-item.is-worst .mm-lw-rank { background: var(--fb-negative); }
.mkv-merged .mm-lw-pct { font-size: 1.15rem; font-weight: 700; text-align: right; }
.mkv-merged .mm-lw-item.is-best .mm-lw-pct { color: var(--fb-good-text); }
.mkv-merged .mm-lw-item.is-worst .mm-lw-pct { color: var(--fb-negative); }
.mkv-merged .mm-lw-n { grid-column: 2 / 4; color: var(--fb-muted); }
.mkv-merged .mm-cal-how { margin: 10px 0 6px; }
.mkv-merged .mm-tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; margin: 10px 0 12px; }
.mkv-merged .mm-tile { border: 1px solid var(--fb-line); border-radius: 10px; background: var(--fb-card); padding: 10px 12px; }
.mkv-merged .mm-tile.is-ai { border-color: color-mix(in srgb, var(--sw-2) 55%, transparent); }
.mkv-merged .mm-tile-l { font-size: 0.85rem; color: var(--fb-muted); font-weight: 600; }
.mkv-merged .mm-tile-v { font-size: 1.7rem; font-weight: 700; line-height: 1.2; margin: 2px 0; }
.mkv-merged .mm-tile-s { font-size: 0.8rem; color: var(--fb-muted); }
.mkv-merged .mm-hm-wrap { margin: 18px 0 10px; position: relative; }
.mkv-merged .mm-hm-d:focus-visible { outline: 2px solid var(--fb-ink); outline-offset: 1px; }
.mkv-merged .mm-hm-card { position: absolute; z-index: 20; width: 320px; max-width: 100%; background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 10px; padding: 12px 14px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.35); pointer-events: none; font-size: 0.88rem; }
.mkv-merged .mm-hm-card[hidden] { display: none; }
.mkv-merged .mm-hm-card-date { font-weight: 700; font-size: 1rem; }
.mkv-merged .mm-hm-card-top { display: flex; align-items: center; gap: 10px; margin: 4px 0; }
.mkv-merged .mm-hm-card-pct { font-size: 1.8rem; font-weight: 700; }
.mkv-merged .mm-hm-card-pct.is-good { color: var(--fb-good-text); }
.mkv-merged .mm-hm-card-pct.is-avoid { color: var(--fb-negative); }
.mkv-merged .mm-hm-card-top .mm-cal-tag:not(.is-good):not(.is-avoid) { border: 1.5px solid var(--fb-muted); color: var(--fb-muted); }
.mkv-merged .mm-hm-card-p { margin: 0 0 8px; color: var(--fb-muted); }
.mkv-merged .mm-hm-card-facts { display: grid; gap: 2px; padding: 6px 0; border-top: 1px solid var(--fb-line); border-bottom: 1px solid var(--fb-line); margin-bottom: 8px; }
.mkv-merged .mm-hm-card-evs { display: grid; gap: 4px; }
.mkv-merged .mm-hm-card-evs i { display: inline-block; width: 8px; height: 8px; border-radius: 50%; margin-right: 6px; }
.mkv-merged .mm-hm { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 12px; margin: 8px 0; }
.mkv-merged .mm-hm-month { border: 1px solid var(--fb-line); border-radius: 10px; background: var(--fb-card); padding: 10px; }
.mkv-merged .mm-hm-month.is-avoid, .mkv-merged .mm-cal-month.is-avoid { border: 2px solid var(--fb-negative); }
.mkv-merged .mm-hm-month.is-good, .mkv-merged .mm-cal-month.is-good { border: 2px solid var(--fb-good-text); }
.mkv-merged .mm-cal-name .mm-cal-tag { margin-left: 8px; vertical-align: 2px; }
.mkv-merged .mm-hm-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 3px; }
.mkv-merged .mm-hm-wd { font-size: 0.7rem; color: var(--fb-muted); text-align: center; font-weight: 600; }
.mkv-merged .mm-hm-d { position: relative; aspect-ratio: 1; border-radius: 5px; font-size: 0.74rem; display: flex; align-items: flex-start; justify-content: center; padding-top: 3px; color: var(--fb-ink); cursor: default; }
.mkv-merged .mm-hm-d.is-strong { font-weight: 700; }
.mkv-merged .mm-hm-dots { position: absolute; bottom: 3px; left: 0; right: 0; display: flex; justify-content: center; gap: 2px; }
.mkv-merged .mm-hm-dots i { width: 6px; height: 6px; border-radius: 50%; box-shadow: 0 0 0 1px var(--fb-card); }
.mkv-merged .mm-hm-scale { display: inline-flex; gap: 2px; }
.mkv-merged .mm-hm-sw { font-size: 0.72rem; padding: 2px 6px; border-radius: 4px; font-weight: 600; }
.mkv-merged .mm-pcs { display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 8px; margin: 10px 0; }
.mkv-merged .mm-pc { border: 1px solid var(--fb-line); border-radius: 10px; background: var(--fb-card); padding: 10px; display: flex; flex-direction: column; gap: 2px; align-items: flex-start; }
.mkv-merged .mm-pc.is-best { border-color: var(--fb-good-text); background: color-mix(in srgb, var(--fb-good-text) 10%, var(--fb-card)); }
.mkv-merged .mm-pc-label { font-weight: 700; font-size: 1.05rem; }
.mkv-merged .mm-pc-bar { width: 100%; height: 6px; border-radius: 3px; background: var(--fb-line); margin-top: 4px; overflow: hidden; }
.mkv-merged .mm-pc-bar i { display: block; height: 100%; background: var(--sw-1); }
.mkv-merged .mm-pc-v { font-size: 1.5rem; font-weight: 700; margin-top: 6px; }
.mkv-merged .mm-pc-odds { font-weight: 600; margin-top: 4px; font-size: 0.9rem; }
.mkv-merged .mm-days-wrap { margin: 18px 0 10px; }
.mkv-merged .mm-hrs-wrap { margin: 18px 0 10px; }
.mkv-merged .mm-hrs-read { margin: 4px 0 0; font-size: 0.88rem; font-weight: 600; min-height: 1.4em; }
.mkv-merged .mm-hm-d.is-safe { box-shadow: inset 0 0 0 2px var(--fb-good-text); }
.mkv-merged .mm-hm-star { position: absolute; top: 0; right: 2px; font-size: 0.62rem; color: #fff; text-shadow: 0 0 2px var(--fb-good-text); }
.mkv-merged .mm-hm-wk { margin: -3px; border: 2px solid var(--fb-good-text); border-radius: 7px; pointer-events: none; z-index: 1; }
.mkv-merged .mm-hm-wk.is-worst { border-color: var(--fb-negative); }
.mkv-merged .mm-cal-wk { display: inline-flex; align-items: center; gap: 5px; font-size: 0.75rem; }
.mkv-merged .mm-cal-wk::before { content: ""; width: 16px; height: 10px; border-radius: 3px; border: 2px solid var(--fb-good-text); }
.mkv-merged .mm-cal-wk.is-worst::before { border-color: var(--fb-negative); }
.mkv-merged .mm-hrs-safe { font-size: 10px; fill: #fff; }
.mkv-merged .mm-hrs-med { font-size: 10px; fill: var(--fb-ink); }
.mkv-merged .mm-hrs-med.is-top { fill: var(--fb-good-text); font-weight: 700; }
.mkv-merged .mm-hrs-med.is-low { fill: var(--fb-negative); }
.mkv-merged .mm-hrs-pct { font-size: 10px; fill: var(--fb-muted); }
.mkv-merged .mm-hrs-lbl { font-size: 11px; font-weight: 700; fill: var(--fb-ink); }
.mkv-merged .mm-hrs-lbl.is-good { fill: var(--fb-good-text); }
.mkv-merged .mm-days { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 6px; margin-top: 8px; }
@media (max-width: 640px) { .mkv-merged .mm-days { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
.mkv-merged .mm-day { border: 1px solid var(--fb-line); border-radius: 10px; background: var(--fb-card); padding: 9px 10px; display: flex; flex-direction: column; gap: 3px; align-items: flex-start; }
.mkv-merged .mm-day.is-good { background: color-mix(in srgb, var(--fb-good-text) 16%, var(--fb-card)); border-color: color-mix(in srgb, var(--fb-good-text) 45%, transparent); }
.mkv-merged .mm-day.is-avoid { background: color-mix(in srgb, var(--fb-negative) 20%, var(--fb-card)); border-color: var(--fb-negative); }
.mkv-merged .mm-day-name { font-weight: 700; }
.mkv-merged .mm-day-pct { font-size: 1.4rem; font-weight: 700; }
.mkv-merged .mm-day.is-good .mm-day-pct { color: var(--fb-good-text); }
.mkv-merged .mm-day.is-avoid .mm-day-pct { color: var(--fb-negative); }
.mkv-merged .mm-cal-legend { display: flex; flex-wrap: wrap; gap: 6px 12px; align-items: center; margin: 0 0 10px; font-size: 0.85rem; }
.mkv-merged .mm-cal { display: grid; grid-template-columns: repeat(auto-fill, minmax(260px, 1fr)); gap: 12px; margin: 0 0 10px; }
.mkv-merged .mm-cal-month { border: 1px solid var(--fb-line); border-radius: 10px; background: var(--fb-card); padding: 10px 10px 8px; }
.mkv-merged .mm-cal-name { font-weight: 700; font-size: 1.05rem; }
.mkv-merged .mm-cal-sum { display: flex; gap: 14px; font-size: 0.85rem; color: var(--fb-muted); margin: 2px 0 8px; padding-bottom: 7px; border-bottom: 1px solid var(--fb-line); }
.mkv-merged .mm-cal-sum b { color: var(--fb-ink); font-size: 0.95rem; }
.mkv-merged .mm-cal-sum b.is-good { color: var(--fb-good-text); }
.mkv-merged .mm-cal-sum b.is-avoid { color: var(--fb-negative); }
.mkv-merged .mm-cal-week { display: grid; grid-template-columns: 1fr 48px auto; align-items: center; gap: 2px 8px; padding: 5px 8px; border-radius: 6px; margin-bottom: 3px; font-size: 0.88rem; border: 1px solid transparent; }
.mkv-merged .mm-cal-week.is-good { background: color-mix(in srgb, var(--fb-good-text) 16%, transparent); border-color: color-mix(in srgb, var(--fb-good-text) 45%, transparent); }
.mkv-merged .mm-cal-week.is-avoid { background: color-mix(in srgb, var(--fb-negative) 20%, transparent); border-color: var(--fb-negative); }
.mkv-merged .mm-cal-when { font-weight: 600; white-space: nowrap; }
.mkv-merged .mm-cal-pct { font-weight: 700; font-size: 1rem; text-align: right; }
.mkv-merged .mm-cal-week.is-good .mm-cal-pct { color: var(--fb-good-text); }
.mkv-merged .mm-cal-week.is-avoid .mm-cal-pct { color: var(--fb-negative); }
.mkv-merged .mm-cal-right { min-width: 74px; text-align: right; }
.mkv-merged .mm-cal-tag { display: inline-block; font-size: 0.72rem; font-weight: 700; padding: 1px 7px; border-radius: 999px; white-space: nowrap; }
.mkv-merged .mm-cal-tag.is-good { color: var(--fb-good-text); border: 1.5px solid var(--fb-good-text); }
.mkv-merged .mm-cal-tag.is-avoid { color: var(--fb-negative); border: 1.5px solid var(--fb-negative); }
.mkv-merged .mm-cal-tag.is-top.is-good { background: var(--fb-good-text); color: #fff; }
.mkv-merged .mm-cal-tag.is-top.is-avoid { background: var(--fb-negative); color: #fff; }
.mkv-merged .mm-cal-evs { grid-column: 1 / -1; display: flex; flex-wrap: wrap; gap: 2px 10px; }
.mkv-merged .mm-cal-ev { font-size: 0.76rem; color: var(--fb-ink-2, var(--fb-ink)); white-space: nowrap; }
.mkv-merged .mm-cal-ev i { display: inline-block; width: 7px; height: 7px; border-radius: 50%; margin-right: 4px; vertical-align: 1px; }
.mkv-merged .mm-cal-yrs { color: var(--fb-muted); }
.mkv-merged .mm-lw-lane { font-size: 10px; font-weight: 600; fill: var(--fb-ink); pointer-events: none; }
.mkv-merged .mm-lw-dot { font-size: 10px; font-weight: 700; fill: #fff; pointer-events: none; }
.mkv-merged .mm-tip { display: none; position: absolute; pointer-events: none; z-index: 5; background: var(--fb-card); color: var(--fb-ink); border: 1px solid var(--fb-line); border-radius: 8px; padding: 6px 10px; font-size: 0.84rem; line-height: 1.45; box-shadow: 0 6px 20px rgba(0,0,0,0.18); max-width: 300px; }
.mkv-merged .mm-tip-t { font-weight: 700; color: var(--fb-title); margin-bottom: 1px; }
.mkv-merged .mm-tip-raw { color: var(--fb-muted); }

@media (max-width: 900px) {
  .mkv-merged .mm-tabs { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 720px) {
  .mkv-merged .mm-tabs { grid-template-columns: 1fr; gap: 6px; }
  .mkv-merged .mm-tab { padding: 8px 12px; }
  .mkv-merged .mm-today { padding: 10px 12px 4px; }
  .mkv-merged .mm-today-list > li { grid-template-columns: 1fr; gap: 0; }
  .mkv-merged .mm-input { width: 100%; }
  .mkv-merged .mm-chart { padding: 8px 6px 6px; }
  .mkv-merged .mm-alert { grid-template-columns: minmax(0, 1fr); gap: 2px; }
  .mkv-merged .mm-axis { font-size: 15px; }
  .mkv-merged .mm-hscroll .mm-axis { font-size: 12px; }
  .mkv-merged .mm-rise-row { grid-template-columns: minmax(0, 1fr) auto; padding: 7px 10px; }
  .mkv-merged .mm-rise-side { grid-column: 1 / -1; }
  .mkv-merged .mm-spark { width: 90px; }
  .mkv-merged .mm-filterbar { position: static; }
}
`;

function injectStyle() {
  if (document.getElementById("mk-merged-style")) return;
  const el = document.createElement("style");
  el.id = "mk-merged-style";
  el.textContent = CSS + NICHE_CSS + VIEW_CSS;
  document.head.append(el);
}

export const _test = { tagReviewPace, paceLevel, opportunityScores, risingNow, riseAction, glossary, oneIn, confidence, spread, sureLabel, isJoke, rankNiches, unpackGames, unpackUpcoming, upcomingLeads, releasedLeads, steamGrowth, releasesList, rankAlerts, todayItems, releaseText };
