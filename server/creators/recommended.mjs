// The dashboard's preset tiers for the reveal queue (reveal.py), from the dashboard's own code so the
// queue and the list can never disagree about who is in Tight or Recommended.
//   node recommended.mjs <creators.json.gz> <appid>...
// prints {"<appid>": {"<channel id>": [tier, score], ...}, ...}: tier 0 Tight, 1 Recommended,
// 2 Generous, 3 Wide (PRESET_LINES in creators.js); a channel in none is left out. Also "doubtful": the
// channels with an unspent hidden-email button whose only address may not be theirs ("held back").
import fs from "node:fs";
import zlib from "node:zlib";
import { presetTiers, sureEmail } from "../../src/lib/feedback/creators.js";

const [file, ...appids] = process.argv.slice(2);
const data = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)));
data.metaSet = new Set(data.meta || []);
for (const c of data.creators) { c.e ||= []; c.g ||= []; c.p ||= []; c.k ||= {}; }
const out = {};
for (const a of appids) {
  out[a] = {};
  for (const [id, { tier, score }] of presetTiers(data, Number(a))) out[a][id] = [tier, Math.round(score * 1e6) / 1e6];
}
out.doubtful = data.creators.filter((c) => c.b === 1 && !c.ra && c.e.length && sureEmail(c, data)?.level === "doubtful").map((c) => c.id);
process.stdout.write(JSON.stringify(out));
