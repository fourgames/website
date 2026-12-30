// The numbers behind market-mygame.js, without the page: which games to compare a niche's game with, what they charge, which
// tags their hits carry, and finding a niche by words.

export const HIT = 90, ENOUGH = 8, FULL = 24;   // under ENOUGH games of its own, a niche borrows the most similar ones, up to FULL
const FEW_HITS = 3;   // what "hits charge" needs, so one lucky game doesn't set a price
const BANDS = [["Under $5", 0, 500], ["$5 to $10", 500, 1000], ["$10 to $15", 1000, 1500], ["$15 and up", 1500, Infinity]];
const middle = (xs) => xs.length ? [...xs].sort((a, b) => a - b)[(xs.length - 1) >> 1] : null;   // one that's really charged

// The games to compare with: the niche's own, and when those are few, the similar ones first and then alike (by tags).
export function company(r, alike = []) {
  const games = [...r.games], ids = new Set(games.map((g) => g.appid));
  if (games.length < ENOUGH) for (const g of [...r.near, ...alike]) if (games.length < FULL && !ids.has(g.appid)) { ids.add(g.appid); games.push(g); }
  return games;
}

// What the paid ones cost, by band, and what the hits typically charge.
export function nichePrices(all) {
  const games = all.filter((g) => g.price > 0);
  const hits = games.filter((g) => g.earn >= HIT), rest = games.filter((g) => !(g.earn >= HIT));
  return { n: games.length, hits: hits.length, hit: hits.length >= FEW_HITS ? middle(hits.map((g) => g.price)) : null, other: middle(rest.map((g) => g.price)),
    level: hits.length >= 8 ? 3 : hits.length >= FEW_HITS ? 2 : 1,
    bands: BANDS.map(([name, from, to]) => { const list = games.filter((g) => g.price >= from && g.price < to).sort((a, b) => (b.rev || 0) - (a.rev || 0)); return { name, from, to, games: list, hits: list.filter((g) => g.earn >= HIT).length }; }) };
}

// The tags the hits carry (every game, with under two hits), the most typical first: [{ tag, hits, of, fromHits, weight }].
// skip: tags on nearly every game.
export function nicheTags(games, skip = new Set()) {
  const won = games.filter((g) => g.earn >= HIT), fromHits = won.length >= 2, src = fromHits ? won : games, by = new Map();
  for (const g of src) g.allTags.forEach((t, i) => { if (skip.has(t)) return; const x = by.get(t) || { tag: t, hits: 0, weight: 0 }; x.hits++; x.weight += 1 / (1 + i * 0.15); by.set(t, x); });
  return [...by.values()].map((x) => ({ ...x, of: src.length, fromHits })).filter((x) => x.hits >= Math.min(2, src.length)).sort((a, b) => b.weight - a.weight);
}

const stem = (w) => w.replace(/(ing|ers|er|es|s)$/, "");
const wordsOf = (s) => new Set((String(s).toLowerCase().match(/[a-z0-9]{3,}/g) || []).map(stem));
// Niches by words: in the name most, then what it says you do, then its games' names. Rare words count for more.
export function findNiches(rows, q, limit = 8) {
  const want = [...wordsOf(q)];
  if (!want.length) return [];
  const docs = rows.map((r) => [r, wordsOf(r.name), wordsOf(r.about), wordsOf(r.games.slice(0, 12).map((g) => g.name).join(" "))]);
  const rare = new Map(want.map((w) => [w, Math.log((docs.length + 1) / (1 + docs.filter((d) => d[1].has(w) || d[2].has(w)).length))]));
  return docs.map(([r, a, b, c]) => [r, want.reduce((s, w) => s + rare.get(w) * (a.has(w) ? 3 : b.has(w) ? 1.2 : c.has(w) ? 0.6 : 0), 0)])
    .filter(([, s]) => s > 0).sort((x, y) => y[1] - x[1] || y[0].chance - x[0].chance).slice(0, limit).map(([r]) => r);
}
