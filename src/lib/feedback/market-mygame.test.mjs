// Tests for market-mygame-numbers.js. Run: node --test src/lib/feedback/market-mygame.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { company, findNiches, nichePrices, nicheTags } from "./market-mygame-numbers.js";

const g = (appid, price, earn, allTags = [1], rev = 1000) => ({ appid, name: `G${appid}`, price, earn, allTags, rev });

test("a small niche borrows similar games, a big one doesn't", () => {
  const near = [g(1, 499, 20), g(50, 999, 95)], alike = [g(50, 999, 95), g(60, 499, 20)];
  assert.deepEqual(company({ games: [g(1, 499, 20)], near }, alike).map((x) => x.appid), [1, 50, 60]);
  const many = Array.from({ length: 8 }, (_, i) => g(i, 499, 20));
  assert.equal(company({ games: many, near }, alike).length, 8);
});

test("prices: what hits charge is a price really charged, free games don't count", () => {
  const p = nichePrices([g(1, 499, 95), g(2, 999, 95), g(3, 1499, 95), g(4, 299, 10), g(5, 0, 95), g(6, null, 95)]);
  assert.equal(p.n, 4);
  assert.equal(p.hit, 999);
  assert.equal(p.other, 299);
  assert.equal(nichePrices([g(1, 999, 95), g(2, 499, 10)]).hit, null);   // one hit says nothing
  assert.deepEqual(p.bands.map((b) => [b.hits, b.games.length]), [[1, 2], [1, 1], [1, 1], [0, 0]]);
});

test("tags come from the hits, and from every game when there are hardly any", () => {
  const list = nicheTags([g(1, 499, 95, [9, 2, 3]), g(2, 499, 95, [9, 2, 4]), g(3, 499, 10, [9, 5])], new Set([9]));
  assert.deepEqual(list.map((t) => [t.tag, t.hits, t.of, t.fromHits]), [[2, 2, 2, true]]);
  assert.equal(nicheTags([g(1, 499, 95, [2]), g(2, 499, 10, [2])])[0].fromHits, false);
});

test("a niche is found by what it's called before what its games are called", () => {
  const rows = [{ name: "Horror visual novel", about: "Read a story", chance: 0.1, games: [{ name: "Train of Fear" }] }, { name: "Train driving sim", about: "Drive trains", chance: 0.1, games: [] }];
  assert.equal(findNiches(rows, "a train driving game")[0].name, "Train driving sim");
  assert.deepEqual(findNiches(rows, "??"), []);
});
