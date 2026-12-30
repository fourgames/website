// Which niches a game idea is closest to, from its description alone: no Claude call, so it always works and costs nothing.
// Words shared with the niche's name and its one-line description count by how rare they are, and the idea's Steam tags
// must agree with the tags the niche's games carry. One description often sits between niches, so the chance of a hit is
// the average of the closest ones, the closest counting most.

const CLOSE = 5, MIN_GAMES = 5, FLOOR = 0.12;   // niches kept; games a niche needs; under FLOOR nothing is like it
const WORDS_CAP = 1.3, TAGS_BASE = 0.35;        // words alone can't win: the tags have to agree as well
const STOP = new Set(`the and you your with for that this from are can will have has into all not but its their they them our out one more each every
game games play player players new also where when what who how there these those than then through about other some any only own make making get like
working title sentence steam tags camera top down side first third person art style core loop minute progression upgrades skill tree unlocks modes story
endless free scope team months hours price while after before between until`.split(/\s+/));
// Lines of the idea template (market-ideas.js) that don't say what the game is, or only partly.
const SKIP = /^(2d or 3d|art style|scope|price|extras|players?\b|team)/, PARTLY = /^(progression|modes?|games like)/;
// A niche of one of these kinds only fits an idea that says it is one.
const FORMATS = [[/\bfmv\b/i, /\bfmv\b|live[- ]action/i], [/visual novel|otome|kinetic novel/i, /visual novel|otome|dating|romance|love interest/i], [/\bvr\b/i, /\bvr\b|virtual reality/i],
  [/\bmmo/i, /\bmmo|massively/i], [/yuri|boys' love|\bbl\b/i, /yuri|boys.? love|lgbt/i], [/\bonline\b|co-op|multiplayer/i, /online|co-?op|multiplayer|friends|two-player|party game|players/i]];

const stem = (w) => w.replace(/(ings?|ers?|ies|es|ed|s)$/, "");
const words = (t) => (String(t || "").toLowerCase().match(/[a-z][a-z0-9]{2,}/g) || []).filter((w) => !STOP.has(w)).map(stem);
const put = (map, list, weight) => { for (const w of new Set(list)) map.set(w, Math.max(map.get(w) || 0, weight)); };

const kept = new WeakMap();   // the niches' words and tags, worked out once per list of niches
function indexOf(rows) {
  if (kept.has(rows)) return kept.get(rows);
  const docs = rows.filter((r) => !r.alone && r.n >= MIN_GAMES).map((r) => {
    const own = new Map(), tags = new Map();
    put(own, words(r.about), 0.6);
    put(own, words(r.name), 1);
    for (const g of r.games) for (const t of g.allTags) tags.set(t, (tags.get(t) || 0) + 1 / r.games.length);
    return { r, own, tags };
  });
  const inDocs = new Map(), usual = new Map();
  for (const { own, tags } of docs) {
    for (const w of own.keys()) inDocs.set(w, (inDocs.get(w) || 0) + 1);
    for (const [t, share] of tags) usual.set(t, (usual.get(t) || 0) + share / docs.length);
  }
  const rare = (w) => inDocs.has(w) ? Math.log(1 + docs.length / inDocs.get(w)) : 0;
  for (const d of docs) d.size = Math.sqrt([...d.own].reduce((s, [w, v]) => s + (v * rare(w)) ** 2, 0)) || 1;
  const out = { docs, usual, rare };
  kept.set(rows, out);
  return out;
}

// { rows: the closest niches, chance: their average } or null when nothing is like it. tags: Steam tag ids, the core one first.
export function closestNiches(rows, text, tags = []) {
  const { docs, usual, rare } = indexOf(rows), said = new Map();
  for (const line of String(text).split("\n")) {
    const m = line.match(/^([^:]{3,70}):\s*(.*)$/), key = (m?.[1] || "").toLowerCase();
    if (!SKIP.test(key)) put(said, words(m ? m[2] : line), PARTLY.test(key) ? 0.4 : 1);
  }
  const about = String(text).split("\n").filter((l) => !SKIP.test(l.toLowerCase())).map((l) => l.replace(/^[^:]{3,70}:/, "")).join("\n");
  const want = tags.slice(0, 8).map((t, i) => [t, Math.log(1 / Math.max(usual.get(t) || 0, 0.001)) * (i < 3 ? 1 : 0.6)]).filter(([, w]) => w > 0);
  const all = want.reduce((s, [, w]) => s + w, 0);
  const near = docs.filter(({ r }) => FORMATS.every(([kind, says]) => !kind.test(r.name) || says.test(about))).map((d) => {
    let same = 0;
    for (const [w, v] of d.own) if (said.has(w)) same += v * rare(w) ** 2 * said.get(w);
    const agree = all ? want.reduce((s, [t, w]) => s + w * (d.tags.get(t) || 0), 0) / all : TAGS_BASE;
    return [d.r, Math.min(same / d.size / 6, WORDS_CAP) * (TAGS_BASE + agree)];
  }).filter(([, s]) => s >= FLOOR).sort((a, b) => b[1] - a[1]).slice(0, CLOSE);
  if (!near.length) return null;
  const sum = near.reduce((s, [, x]) => s + x * x, 0);
  return { rows: near.map(([r]) => r), chance: near.reduce((s, [r, x]) => s + r.chance * x * x, 0) / sum };
}
