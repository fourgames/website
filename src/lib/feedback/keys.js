// The Creators page's Keys tab: how many Steam keys are left for each game, and where the rest went.
//
// The keys themselves live in the key bot's own database on the server (server/keybot), which hands
// them out on Discord and in outreach emails. This reads counts only, through the game-data server
// (GET /admin/keys, server/gamedata/admin.py): no key value ever reaches the browser.
//
// Contract, like launch.js: keysView(ctx, data, redraw) returns one root the tab draws.

let C = null;
const ks = { data: null, error: null, loading: false };

const REASONS = [
  ["member", "Members", "YouTube members who used /claim on Discord"],
  ["creator", "Creators", "Creators who verified a channel, and keys sent in outreach emails"],
  ["press", "Press", "Outlets, by request or by email"],
  ["manual", "By hand", "Keys the team granted with /keys grant"],
];
// What a key does when it is activated (server/keybot/db.py KINDS), and who the bot may give it to.
// A member claiming on Discord never gets an override key: those play the game before release, so
// they are kept for creators and press, who need to play it to cover it.
const KINDS = [
  ["release", "release", "Ordinary keys: they sit in the account and unlock the game when it comes out. Anyone can be given one."],
  ["override", "press-ready", "Release state override keys: they play the game before it is out. Creators and press get these first; /claim never hands one out."],
  ["dev", "dev", "Developer autogrant keys, for our own machines and an external dev team. Only the team hands these out."],
];
// Same cut as the bot's own warning (server/keybot/db.py stock_level): 10% of everything imported.
const LOW_SHARE = 0.1;

async function load(redraw) {
  if (ks.loading) return;
  ks.loading = true;
  try {
    const res = C.dataOverride
      ? await fetch(`${C.dataOverride}/keys.json`, { cache: "no-store" })
      : await C.adminGet("keys");
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    ks.data = await res.json();
    ks.error = null;
  } catch (e) {
    if (e.signedOut) return;
    ks.error = /not_built|404/.test(e.message)
      ? "The key bot has no database yet: it makes one the first time keys are added."
      : `Couldn't load the key supply: ${e.message}`;
  } finally {
    ks.loading = false;
  }
  redraw();
}

// Out of keys or nothing left to claim first, then low stock, then the rest by name: the games
// that need more come first. A public game with override keys only looks stocked, but /claim says no.
export function order(games) {
  const share = (g) => (g.total > 0 ? g.available / g.total : 1);
  const dry = (g) => g.available === 0 || (g.public && g.left && !g.left.release);
  const rank = (g) => (dry(g) ? 0 : share(g) <= LOW_SHARE ? 1 : 2);
  return [...games].sort((a, b) => rank(a) - rank(b) || share(a) - share(b) || a.name.localeCompare(b.name));
}

export function stockNote(g) {
  if (!g.total) return { kind: "out", text: "No keys imported yet" };
  if (!g.available) return { kind: "out", text: "Out of keys" };
  // Keys left, but none a member may claim: the game looks stocked and /claim still says no.
  if (g.public && g.left && !g.left.release) return { kind: "low", text: "Nothing left to claim" };
  if (g.available / g.total <= LOW_SHARE) return { kind: "low", text: "Running low" };
  return null;
}

// "840 release · 160 press-ready", left out when every key is an ordinary one.
export function kindParts(g, h) {
  const left = g.left || {};
  const there = KINDS.filter(([key]) => left[key]);
  if (there.length < 2 && !left.override && !left.dev) return null;
  return there.map(([key, label, about]) =>
    h("span", { class: `kv-kind kv-kind-${key}`, title: about }, h("b", C.fmtNum(left[key])), " ", label));
}

// Opening the tab again tries again after a failed load: an error is kept only while the tab stays
// open, so a redraw can't loop on it, but a server that was down a minute ago is asked once more.
export function keysOpened() {
  if (ks.error) ks.error = null;
}

export function keysView(ctx, d, redraw) {
  C = ctx;
  injectCss();
  const { h } = C;
  const wrap = h("div.kv");
  if (!ks.data && !ks.loading && !ks.error) load(redraw);
  if (!ks.data) { wrap.append(h("p.empty", ks.error || "Loading the key supply…")); return wrap; }

  const games = order(ks.data.games || []);
  if (!games.length) {
    wrap.append(h("p.empty", "The key bot has no games yet. Add the first batch on Discord with /keys add."));
    return wrap;
  }
  const sum = (pick) => games.reduce((n, g) => n + pick(g), 0);
  const left = sum((g) => g.available), given = sum((g) => g.givenTotal), total = sum((g) => g.total);
  const open = sum((g) => g.openRequests);

  wrap.append(h("div.cr-row.kv-top",
    h("div.kv-sum", h("div.kv-sum-v", C.fmtNum(left)), h("div.kv-sum-l", "keys left")),
    h("div.kv-sum", h("div.kv-sum-v", C.fmtNum(given)), h("div.kv-sum-l", "given out")),
    h("div.kv-sum", h("div.kv-sum-v", C.fmtNum(total)), h("div.kv-sum-l", "imported in all")),
    open ? h("div.kv-sum", h("div.kv-sum-v", C.fmtNum(open)), h("div.kv-sum-l", (open === 1 ? "request" : "requests") + " waiting")) : null));
  wrap.append(h("p.cr-muted.kv-how", "Ask Steamworks for a batch on the game's page (Request Steam Product Keys), then add the download on Discord with /keys add, with type: set to what you asked Steam for. Release state override keys play before the game is out, so the bot keeps those for creators and press and never hands one to a member's /claim. Nothing here can see a key."));

  for (const g of games) {
    const note = stockNote(g);
    const pct = g.total ? Math.round((g.available / g.total) * 100) : 0;
    const bar = h("div.kv-bar", { title: `${C.fmtNum(g.available)} of ${C.fmtNum(g.total)} left` },
      h("div.kv-bar-fill", { style: `width:${pct}%` }));
    const parts = REASONS.filter(([key]) => g.given[key]).map(([key, label, about]) =>
      h("span.kv-part", { title: about }, h("b", C.fmtNum(g.given[key])), " ", label.toLowerCase()));
    wrap.append(h("div", { class: `kv-game${note ? " is-" + note.kind : ""}` },
      h("div.kv-head",
        h("span.kv-name", g.name),
        g.public ? null : h("span.kv-tag", { title: "Only the team hands these out" }, "private"),
        note ? h("span.kv-note", note.text) : null,
        h("span.kv-left", h("b", C.fmtNum(g.available)), " left")),
      bar,
      kindParts(g, h) ? h("div.kv-kinds", kindParts(g, h)) : null,
      h("div.kv-sub",
        parts.length ? parts : h("span.cr-muted", "none given out yet"),
        g.openRequests ? h("span.kv-part.kv-open", `${C.fmtNum(g.openRequests)} waiting`) : null,
        h("span.cr-muted.kv-of", `${C.fmtNum(g.total)} imported${g.lastAdded ? `, last ${C.fmtDate(g.lastAdded)}` : ""}`))));
  }
  return wrap;
}

let cssDone = false;
function injectCss() {
  if (cssDone) return;
  cssDone = true;
  const css = `
.kv { max-width: 640px; }
.kv .kv-top { gap: 22px; margin-bottom: 6px; }
.kv .kv-sum-v { font-size: 1.5rem; font-weight: 700; color: var(--fb-title); line-height: 1.15; }
.kv .kv-sum-l { color: var(--fb-ink-2); }
.kv .kv-how { margin: 0 0 14px; }
.kv .kv-game { background: var(--fb-card); border: 1px solid var(--fb-line); border-radius: 12px; padding: 12px 14px; margin-bottom: 10px; }
.kv .kv-game.is-low { border-color: var(--fb-accent); }
.kv .kv-game.is-out { border-color: var(--fb-negative); }
.kv .kv-head { display: flex; gap: 8px; align-items: baseline; flex-wrap: wrap; }
.kv .kv-name { font-weight: 700; color: var(--fb-title); }
.kv .kv-tag { color: var(--fb-ink-2); border: 1px solid var(--fb-line); border-radius: 999px; padding: 0 7px; font-size: .82em; }
.kv .kv-note { font-weight: 600; color: var(--fb-accent); }
.kv .kv-game.is-out .kv-note { color: var(--fb-negative); }
.kv .kv-left { margin-left: auto; white-space: nowrap; color: var(--fb-ink-2); }
.kv .kv-left b { font-size: 1.15rem; color: var(--fb-title); }
.kv .kv-bar { height: 6px; border-radius: 999px; background: var(--fb-line); overflow: hidden; margin: 9px 0 8px; }
.kv .kv-bar-fill { height: 100%; background: var(--fb-positive); border-radius: 999px; }
.kv .kv-game.is-low .kv-bar-fill { background: var(--fb-accent); }
.kv .kv-kinds { display: flex; gap: 8px; flex-wrap: wrap; margin: 0 0 7px; }
.kv .kv-kind { border: 1px solid var(--fb-line); border-radius: 999px; padding: 0 8px; color: var(--fb-ink-2); font-size: .9em; }
.kv .kv-kind b { color: var(--fb-title); }
.kv .kv-kind-override { border-color: var(--fb-accent); }
.kv .kv-sub { display: flex; gap: 14px; flex-wrap: wrap; color: var(--fb-ink-2); }
.kv .kv-open { color: var(--fb-accent); }
.kv .kv-of { margin-left: auto; }
`;
  document.head.append(C.h("style", css));
}
