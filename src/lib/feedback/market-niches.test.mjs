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
