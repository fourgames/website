// Tests for market-niches.js. Run: node --test src/lib/feedback/market-niches.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { nicheData, newNiches, insideGroup } from "./market-niches.js";

const TODAY = 20000;
const COLS = ["appid", "name", "day", "price", "reviews", "pos", "tags", "flags", "earn", "rev", "niche"];
// n games in a niche, released `age` days ago, `hits` of them with earn 95, the rest 40.
function rows(start, n, niche, age, hits, tags = [1]) {
  return Array.from({ length: n }, (_, i) => [start + i, `G${start + i}`, TODAY - age, 999, 10, 90, tags, 0, i < hits ? 95 : 40, 1000, [niche]]);
}
const games = {
  columns: COLS, flags: { free: 32 },
  rows: [
    ...rows(1, 40, 1, 600, 4),          // an old niche, average
    ...rows(100, 30, 2, 100, 12, [1, 2]),  // new and hot: all in the last year
    ...rows(200, 10, 2, 800, 1, [2]),
    ...rows(300, 60, 3, 200, 3),        // growing but cold
    ...rows(400, 5, 1, 5, 5),           // too young to judge
    [999, "Unsorted", TODAY - 50, 999, 10, 90, [1], 0, 99, 1000, null],
  ],
  niches: { families: { 7: ["cleaning sim", "Cleaning"] }, niches: { 1: ["house cleaning", 7, "clean houses", 0], 2: ["power-washing sim", 7, "wash", 0], 3: ["crime-scene cleanup", 7, "mop", 0] } },
};
const upcoming = { columns: ["appid", "name", "day", "tags", "flags", "niche"], rows: [[5000, "Soon", TODAY + 30, [1], 0, [2]]] };

test("rates are pulled toward the average, and too-young games aren't judged", () => {
  const d = nicheData({ games, upcoming }, TODAY);
  assert.equal(d.sorted.length, 145);
  assert.equal(d.total, 146);
  assert.equal(d.base.paid, 141);   // every game, the unsorted one too
  assert.equal(d.base.hit, 21 / 141);
  const one = d.rows.find((r) => r.id === 1);
  assert.equal(one.games, 45);
  assert.equal(one.paid, 40);
  assert.equal(one.hitRate, (4 + 30 * (21 / 141)) / 70);
  const two = d.rows.find((r) => r.id === 2);
  assert.equal(two.soon, 1);
  assert.equal(two.familyName, "cleaning sim");
  assert.equal(two.best[0].earn, 95);
});

test("new niches: growing share and a high recent hit chance; cold growth is left out", () => {
  const d = nicheData({ games, upcoming }, TODAY);
  const fresh = newNiches(d.rows);
  assert.deepEqual(fresh.map((r) => r.id), [2]);
  assert.ok(d.rows.find((r) => r.id === 3).growth > 1.3);
});

test("inside a tag: only the games with the tag", () => {
  const d = nicheData({ games, upcoming }, TODAY);
  const t2 = insideGroup(d, "tag", 2, TODAY);
  assert.deepEqual(t2.map((r) => [r.id, r.games]), [[2, 40]]);
  assert.equal(insideGroup(d, "family", 7, TODAY).length, 3);
});

test("old files without the niche column give nothing", () => {
  const d = nicheData({ games: { columns: ["appid"], rows: [[1]] }, upcoming: null }, TODAY);
  assert.equal(d.hasColumn, false);
  assert.equal(d.rows.length, 0);
});

import { followUps, likeness, hitStateAt } from "./market-niche-views.js";

test("after a hit: same-kind games that came later, by tags or niche", () => {
  const today = 20000;
  const g = (appid, name, day, tags, extra = {}) => ({ appid, name, day, tags: tags.slice(0, 5), allTags: tags, free: false, earn: 50, rev: 1000, reviews: 10, price: 999, niche: null, ...extra });
  const kind = [492, 723991, 42804, 1716, 3959, 4885];
  const games = [
    g(1, "Breakout", 19000, kind, { earn: 99, rev: 20e6, reviews: 100000 }),
    g(2, "Two point oh", 19500, [723991, 42804, 1716, 3959, 4885], { earn: 98, rev: 345000 }),
    g(3, "Came before", 18800, kind),
    g(4, "Other kind", 19500, [492, 1, 2, 3, 4]),
    g(5, "Same niche, other tags", 19600, [5, 6, 7], { niche: [9] }),
    g(6, "Too soon after", 19005, kind),
  ];
  games[0].niche = [9];
  assert.ok(likeness(games[0], games[1]) > 0.95);
  const [x] = followUps(games, today);
  assert.equal(x.hit.name, "Breakout");
  assert.deepEqual(x.followers.map((f) => f.name), ["Two point oh", "Same niche, other tags"]);
  assert.equal(x.hits, 1);
  assert.equal(x.closest[0].name, "Two point oh");
  assert.ok(Math.abs(x.followers[0].of - 345000 / 20e6) < 1e-9);
});

test("after a hit: did the follower come out while the hit was still updating?", () => {
  const today = 20000;
  const g = (appid, name, day, extra = {}) => ({ appid, name, day, tags: [723991, 42804, 1716, 3959, 4885], allTags: [723991, 42804, 1716, 3959, 4885], free: false, earn: 50, rev: 1000, reviews: 10, price: 999, niche: null, ...extra });
  const games = [
    // Megabonk-like: updates for three months, then silence.
    g(1, "Breakout", 19000, { earn: 99, rev: 20e6, reviews: 100000, upd90: 0, updLast: 19100, updDays: [19010, 19040, 19100] }),
    g(2, "While updating", 19150),
    g(3, "After it went quiet", 19500, { earn: 98 }),
  ];
  const [x] = followUps(games, today);
  const by = Object.fromEntries(x.followers.map((f) => [f.name, f]));
  assert.equal(by["While updating"].hitQuiet, false);
  assert.equal(by["After it went quiet"].hitQuiet, true);
  assert.equal(by["After it went quiet"].hitSince, 400);
  assert.equal(x.split.quiet.rate, 1);
  assert.equal(x.split.active.rate, 0);
  assert.deepEqual(hitStateAt({ updDays: null }, 19500), { quiet: null, since: null });
});

test("my game's niche: its rivals (most alike first, not itself) and the last year's hits", async () => {
  const { nicheFacts, fakeIdea } = await import("./market-niche-mine.js");
  const d = nicheData({ games, upcoming }, TODAY);
  const self = d.all.find((g) => g.appid === 100);
  const f = nicheFacts(d, 2, TODAY, self);
  assert.equal(f.row.id, 2);
  assert.equal(f.n, 39, "every other game in the niche");
  assert.ok(!f.rivals.some((g) => g.appid === 100));
  assert.ok(f.rivals[0].like >= f.rivals.at(-1).like);
  assert.ok(f.hits.length && f.hits.every((g) => g.earn >= 90 && TODAY - g.day <= 365));
  assert.equal(nicheFacts(d, null, TODAY), null);
  assert.equal(fakeIdea(d, "A crime-scene cleanup sim where you mop up").niche.name, "crime-scene cleanup");
});

test("crowding counts games with a review; 'found no players' is the share of games 3+ months old with none", () => {
  const mk = (id, age, reviews, earn) => [id, `G${id}`, TODAY - age, 999, reviews, 90, [1], 0, earn, 1000, [1]];
  const g = { ...games, rows: [
    ...Array.from({ length: 12 }, (_, i) => mk(1 + i, 200, i < 3 ? 0 : 8, i === 5 ? 95 : 40)),  // 3 of 12 found no players
    mk(50, 20, 0, 40),   // too young to count as "found no players", and no rival yet
    mk(51, 20, 2, 40),
  ] };
  const d = nicheData({ games: g, upcoming }, TODAY);
  const r = d.rows.find((x) => x.id === 1);
  assert.equal(r.games, 10);          // 9 older + 1 new game with a review
  assert.equal(r.rel90, 1);
  assert.equal(r.paid, 14);           // hit chance still judges every paid game, reviewed or not
  assert.equal(r.aged, 12);
  assert.equal(r.unfound, 3);
  assert.equal(r.noPlayers, 3 / 12);
  assert.equal(d.base.noPlayers, 3 / 12);
});

test("gap groups: few games that hit, sold but hardly made now, one of a kind, crowded; big and adult games left out", async () => {
  const { gapData, pickGroups } = await import("./market-niche-gaps.js");
  let id = 0;
  // n games in a niche `age` days old, `hits` of them hits; tag 492 (Indie) makes them small.
  const mk = (n, niche, age, hits, { tags = [492, 1], price = 999 } = {}) => Array.from({ length: n }, (_, i) =>
    [++id, `G${id}`, TODAY - age, price, 10, 90, tags, 0, i < hits ? 95 : 40, 1000 * (n - i), niche && [niche]]);
  const file = { columns: COLS, flags: { free: 32 }, rows: [
    ...mk(4, 1, 500, 3),                                   // few, most hit
    ...mk(20, 2, 600, 8),                                  // sold well, none lately
    ...mk(100, 3, 100, 2),                                 // crowded
    ...mk(3, 4, 500, 3, { tags: [1], price: 6999 }),       // only big games hit here
    ...mk(3, 5, 500, 3, { tags: [492, 77] }),              // adult
    ...mk(300, 6, 800, 10),                                // average
    ...mk(1, null, 300, 1), ...mk(1, null, 300, 1),        // fit no niche
  ] };
  const [aloneId, sharedId] = [id - 1, id];
  file.niches = { families: { 7: ["f", null] }, niches: Object.fromEntries(["one", "two", "three", "four", "five", "six"].map((n, i) => [i + 1, [n, 7, "", 0]])) };
  const d = nicheData({ games: file, upcoming }, TODAY);
  const alone = { [aloneId]: ["submarine salvage", 1], [sharedId]: ["dog hotel", 3] };
  const { groups, rows } = gapData(d, TODAY, alone, [], new Set([77]));
  assert.deepEqual(groups.few.map((r) => r.name), ["One"]);
  assert.deepEqual(groups.quiet.map((r) => r.name), ["Two"]);
  assert.deepEqual(groups.alone.map((r) => r.name), ["Submarine salvage"], "a name other games share isn't one of a kind");
  assert.deepEqual(groups.crowded.map((r) => r.name), ["Three"]);
  const one = rows.find((r) => r.name === "One");
  assert.deepEqual([one.hits, one.n, one.made], [3, 4, 0]);
  assert.ok(one.games.slice(0, 3).every((g) => g.earn >= 90) && one.games[0].rev >= one.games[1].rev, "hits first, most made first");
  const big = file.rows.find((r) => r[3] === 6999)[0];
  const near = gapData(d, TODAY, alone, [], new Set([77]), { 1: [aloneId, big, 999999] }).rows.find((r) => r.name === "One");
  assert.deepEqual(near.near.map((g) => g.appid), [aloneId], "similar games: judged small ones only");
  assert.deepEqual([near.hits, near.n], [one.hits, one.n], "similar games never count in the numbers");
  const picked = pickGroups(groups, { tag: 1 });
  assert.deepEqual(picked.few[0], one, "a tag picks niches, it never changes their numbers");
  assert.equal(pickGroups(groups, { tag: 5 }).few.length, 0);
  assert.equal(pickGroups(groups, { family: "7" }).quiet.length, 1);
});

test("new hits lead the similar games, and one breakout doesn't lead the few-games niches", async () => {
  const { gapData, spread } = await import("./market-niche-gaps.js");
  const g = (id, age, earn, rev, niche) => [id, `G${id}`, TODAY - age, 999, 10, 90, [492], 0, earn, rev, niche && [niche]];
  const file = { columns: COLS, flags: { free: 32 }, rows: [
    g(1, 500, 95, 100000, 1), g(2, 500, 95, 1000, 1), g(3, 500, 95, 1000, 1),   // three hits, one made nearly all
    g(4, 500, 95, 5000, 2), g(5, 500, 95, 5000, 2), g(6, 500, 40, 10, 2),       // two even hits and a miss
    g(10, 800, 99, 900000, null),   // big, but old
    g(11, 100, 99, 90000, null),    // the new hit
    g(12, 100, 91, 4000, null),     // new, made less than the niche's middle hit
    g(13, 100, 60, 9000, null),     // new, no hit
    g(14, 100, 96, 300000, null),   // a bigger new hit, less alike
    ...rows(100, 300, 3, 800, 10, [492]),
  ] };
  file.niches = { families: { 7: ["f", null] }, niches: { 1: ["breakout", 7, "", 0], 2: ["even", 7, "", 0], 3: ["rest", 7, "", 0] } };
  const { groups } = gapData(nicheData({ games: file, upcoming }, TODAY), TODAY, { 11: ["forging roguelite", 1] }, [], new Set(), { 2: [10, 12, 11, 13, 14] });
  assert.deepEqual(groups.few.map((r) => r.name), ["Even", "Breakout"]);
  assert.deepEqual(groups.few[0].near.map((x) => x.appid), [14, 11, 10, 12, 13], "new hits first, biggest first; the rest keep their order");
  assert.deepEqual(groups.few[0].fresh, { 11: "Forging roguelite", 14: "" });
  assert.equal(spread([{ rev: 5 }, { rev: 5 }]), 2);
  assert.equal(spread([{ rev: 0 }]), 0);
});

test("looking back: only games out by then, and what came out the year after", async () => {
  const { gapData } = await import("./market-niche-gaps.js");
  const { filesOn } = await import("./market-niches.js");
  const g = (id, age, earn) => [id, `G${id}`, TODAY - age, 999, 10, 90, [492], 0, earn, 1000, [1]];
  const file = { columns: COLS, flags: { free: 32 }, rows: [g(1, 500, 95), g(2, 450, 95), g(3, 300, 40), g(4, 200, 95), g(5, 10, 40), ...rows(100, 100, 2, 800, 10, [492])],
    niches: { families: { 7: ["f", null] }, niches: { 1: ["forging", 7, "", 0], 2: ["rest", 7, "", 0] } } };
  const files = { games: file, upcoming }, then = TODAY - 365;
  const past = nicheData(filesOn(files, then), then);
  const row = gapData(past, then, {}, [], new Set(), {}, nicheData(files, TODAY).sorted).rows.find((r) => r.name === "Forging");
  assert.deepEqual([row.games.map((x) => x.appid), row.hits, row.soon, row.next], [[1, 2], 2, 0, [3, 1]]);
  const now = gapData(nicheData(files, TODAY), TODAY).rows.find((r) => r.name === "Forging");
  assert.deepEqual([now.n, now.next], [4, null], "today is untouched");
});

test("filters narrow a list and can be combined; a sort never drops a niche", async () => {
  const { filterRows } = await import("./market-niche-gaps.js");
  const rows = [{ key: "a", chance: 0.2, hits: 3, aiHits: 0, typical: 5000, made: 2, n: 5 }, { key: "b", chance: 0.1, hits: 15, aiHits: 9, typical: 90000, made: 30, n: 50 }, { key: "c", chance: 0.3, hits: 1, aiHits: 1, typical: 60000, made: null, n: 1 }];
  const keys = (...x) => filterRows(rows, ...x).map((r) => r.key).join("");
  assert.equal(keys(), "abc");
  assert.equal(keys({ chance: 0.15 }), "ac");
  assert.equal(keys({ typical: 50000, made: 5 }), "c", "a one-of-a-kind game has no count of new games");
  assert.equal(keys({}, "typical"), "bca");
  assert.equal(keys({}, "trust"), "bac");
  assert.equal(keys({ trust: 3 }), "b", "30 or more games is high trust");
  assert.equal(keys({ ai: 0.5 }), "bc", "by the share of hits, not of games");
  assert.equal(rows.map((r) => r.key).join(""), "abc", "the list itself keeps its order");
});

test("the chance of a hit is pulled hard toward the family and the average; few games never look certain", async () => {
  const { gapData, trustOf } = await import("./market-niche-gaps.js");
  const today = 20000, g = (appid, niche, earn) => ({ appid, name: `g${appid}`, day: today - 100, niche: [niche], earn, rev: 1000, reviews: 50, price: 999, tags: [], allTags: [] });
  const games = [g(1, 1, 95), g(2, 1, 95), ...Array.from({ length: 60 }, (_, i) => g(10 + i, 2, i < 30 ? 95 : 10)), ...Array.from({ length: 60 }, (_, i) => g(100 + i, 3, 10))];
  const d = { base: { hit: 0.1 }, sorted: games, soon: [], all: games, listed: { 1: ["small", 1, ""], 2: ["proven", 2, ""], 3: ["dead", 3, ""] } };
  const by = Object.fromEntries(gapData(d, today).rows.map((r) => [r.id, r]));
  assert.ok(by[1].rate === 1 && by[1].chance > 0.1 && by[1].chance < 0.2, "2 of 2 is a hint");
  assert.ok(by[2].chance > by[1].chance && by[3].chance < 0.1);
  assert.deepEqual([2, 5, 10, 30].map((n) => trustOf(n)[2]), ["Low", "Low", "Medium", "High"]);
});

test("a card draws with every kind of detail, screenshots included", async () => {
  const { nicheKit } = await import("./market-niche-gaps.js");
  const el = (tag, props, kids) => ({ tag, props, kids: kids.flat(Infinity).filter((x) => x != null), addEventListener() {}, remove() {}, classList: { add() {} } });
  const h = (tag, props, ...kids) => props && typeof props === "object" && !Array.isArray(props) && !props.tag ? el(tag, props, kids) : el(tag, {}, [props, ...kids]);
  const today = 20000, columns = ["appid", "name", "day", "earn", "rev", "reviews", "price", "tags", "flags", "niche"];
  const files = { overview: { tags: {} }, games: { columns, rows: Array.from({ length: 6 }, (_, i) => [i + 1, `Game ${i + 1}`, today - 400, i < 3 ? 95 : 20, 1000 * (9 - i), 50, 499, [492], 0, [1]]),
    niches: { niches: { 1: ["blacksmith sim", 0, "Forge things"] }, families: { 0: ["Craft"] }, voices: { 1: [3, 90, [["fun", 2, "so fun"]], [], []] }, creators: { 1: [["UC1", "Someone", 1000, 2, 5000, "abc"]] },
      experiments: { look: { 1: [3, 3, [["cheerful", 3, 1, [[1, "steam/apps/1/ss_1.jpg"]]]]] }, pitch: { 1: [3, 3, [["humour", 1, 2, [4]]]] }, updates: { 1: [3, 3, 5, 1] } } } } };
  const d = nicheData(files, today), kit = nicheKit({ h }, files, d, today, [], () => {});
  const found = [], walk = (x) => { if (!x || typeof x !== "object") return; if (x.tag?.includes("mng-about")) found.push(x); (x.kids || []).forEach(walk); };
  walk(kit.card(kit.row(1)));
  assert.equal(found.length, 1);
  found[0].props.onclick();
  const shots = [], look = (x) => { if (!x || typeof x !== "object") return; if (x.props?.src) shots.push(x.props.src); (x.kids || []).forEach(look); };
  look(kit.card(kit.row(1)));
  assert.ok(shots.includes("https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/1/ss_1.jpg"));
});

test("easy and pays well: quick niches with hits that paid come first, online games and thin evidence stay out", async () => {
  const { gapData } = await import("./market-niche-gaps.js");
  const today = 20000, listed = {}, all = [];
  const niche = (id, hits, rev, n = 20) => { listed[id] = [`n${id}`, 0, ""]; for (let i = 0; i < n; i++) all.push({ appid: id * 100 + i, name: "g", day: today - 400, niche: [id], earn: i < hits ? 95 : 10, rev: i < hits ? rev : 100, reviews: 50, price: 999, tags: [], allTags: [] }); };
  niche(1, 6, 100000); niche(2, 6, 100000); niche(3, 6, 1000); niche(4, 6, 100000); niche(5, 4, 9e6); niche(6, 6, 100000);
  const work = (months, online = 0) => [months, 2, 2, 2, online, "Balancing"];
  const { groups, rows } = gapData({ base: { hit: 0.1 }, sorted: all, soon: [], all, listed }, today, {}, [], new Set(), {}, null, { 1: work(3), 2: work(12), 3: work(3), 4: work(1, 1), 5: work(1) });
  const ids = groups.easy.map((r) => r.id);
  assert.equal(ids[0], 1);
  assert.deepEqual([...ids].sort(), [1, 3], "2 takes a year, 4 is online, 5 has too few hits, 6 isn't rated");
  assert.equal(rows.find((r) => r.id === 1).hitMade, 100000);
});

test("no real rival: a game that towers over all its niches, not one with a close second", async () => {
  const { gapData, searchNiches } = await import("./market-niche-gaps.js");
  const g = (appid, name, niche, rev, day = 19900) => ({ appid, name, day, niche, earn: rev > 1e5 ? 98 : 40, rev, reviews: 90, price: 999, tags: [], allTags: [] });
  const all = [g(1, "Palworld", [1, 2], 9e7), g(2, "Tame It", [1], 1e6), g(3, "Forge Life", [3], 3e6), g(4, "ForgeTax", [3], 2e6), g(5, "Iron Days", [3], 1e6), g(6, "Loot", [2], 5e7)];
  const listed = { 1: ["creature collector", 0, ""], 2: ["survival crafting", 0, ""], 3: ["blacksmith crafting sim", 0, "Work metal"] };
  const make = (list) => gapData({ base: { hit: 0.1 }, sorted: list, soon: [], all: list, listed }, 20000, {}, [], new Set());
  assert.deepEqual(make(all).groups.rival, [], "Loot is close in its other niche");
  const { groups, rows } = make(all.slice(0, 5));
  assert.deepEqual(groups.rival.map((r) => [r.games[0].name, r.second]), [["Palworld", 1e6]]);
  assert.ok(groups.rival[0].of.lists.includes("rival"));
  assert.deepEqual(groups.fresh.map((r) => r.id), [3], "three hits within the year");
  assert.equal(searchNiches(rows, "blacksm")[0][0].id, 3);
  assert.equal(searchNiches(rows, "forgetax")[0][1].name, "ForgeTax");
  assert.deepEqual(searchNiches(rows, "zzz"), []);
});

test("an idea goes to the niches its description fits; a filmed niche only takes a filmed idea", async () => {
  const { closestNiches } = await import("./market-idea-match.js");
  const row = (id, name, about, tags, chance) => ({ id, name, about, n: 9, chance, games: [{ name: "x", allTags: tags }] });
  const rows = [row(1, "Blacksmith crafting sim", "forge and sell swords", [10, 11], 0.2), row(2, "FMV detective mystery", "solve a murder", [12], 0.4), row(3, "Murder mystery investigation", "question suspects about a murder", [12], 0.1), row(4, "Cooking sim", "cook meals", [13], 0.1)];
  const forge = closestNiches(rows, "In one sentence: Forge swords as a village blacksmith.\nArt style: murder mystery look", [10]);
  assert.equal(forge.rows[0].id, 1);
  assert.ok(!forge.rows.some((r) => r.id === 3), "the art style line isn't what the game is");
  assert.ok(!closestNiches(rows, "Solve a murder mystery in a small town", [12]).rows.some((r) => r.id === 2));
  assert.ok(closestNiches(rows, "A live-action murder mystery", [12]).rows.some((r) => r.id === 2));
  assert.equal(closestNiches(rows, "qwerty", []), null);
});

test("small team only goes by the niche's rating, and by tags when it has none", async () => {
  const { smallTeam } = await import("./market-niche-gaps.js");
  const work = { months: 8, code: 3, art: 4, content: 4, online: false }, row = (x, name = "Forging") => ({ name, work: { ...work, ...x }, games: [{ tags: [1] }] });
  assert.ok(smallTeam(row({})));
  for (const x of [{ months: 13 }, { art: 5 }, { online: true }]) assert.ok(!smallTeam(row(x)));
  assert.ok(!smallTeam(row({}, "FMV mystery")));
  const alone = (tags) => ({ name: "One", alone: true, work: null, games: [{ tags }] });
  assert.ok(!smallTeam(alone([1, 2]), { 1: "Indie", 2: "Online PvP" }));
  assert.ok(smallTeam(alone([1]), { 1: "Indie" }));
});

test("the Godot switch wants a hit made with Godot", async () => {
  const { SWITCHES } = await import("./market-niche-gaps.js");
  const godot = SWITCHES.find(([key]) => key === "godot")[3];
  assert.ok(godot({ games: [{ godot: true, earn: 95 }, { earn: 20 }] }));
  assert.ok(!godot({ games: [{ godot: true, earn: 40 }, { earn: 95 }] }));
});

test("the trust switch wants 30 games, and leaves one-of-a-kind games in", async () => {
  const { SWITCHES } = await import("./market-niche-gaps.js");
  const trust = SWITCHES.find(([key]) => key === "trust")[3];
  assert.deepEqual([{ n: 30 }, { n: 29 }, { n: 1, alone: true }, { n: 1, alone: true, of: { n: 12 } }, { n: 1, alone: true, of: { n: 80 } }].map((r) => trust(r)), [true, false, true, false, true]);
});
