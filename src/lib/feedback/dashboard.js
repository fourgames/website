// The player feedback dashboard behind /fb-dash (src/views/FeedbackView.vue). Plain DOM code, loaded
// only when that page opens, so the rest of the site never ships it. All the data is in a private repo,
// fourgames/feedback-data (written by .github/workflows/feedback.yml, which runs in this public repo
// and writes it with a deploy key), read through GitHub's API, so new data shows up without a deploy.
// Signing in is with Steam, the owner's accounts only: the game-data server (server/gamedata,
// admin.py) checks the sign-in and passes the dashboard's GitHub calls on with its own token, so no
// token is kept in the browser, and nobody else sees any of it. It also has the players' game data
// (the Game data section).
// Add ?data=<base url> to read another copy of the data, e.g. a local test run.
import STEAM_DATA from "@/data/generated/steam.json";
import CSS from "./dashboard.css?inline";
import { SITE } from "@/data/site.js";
import { videoImpact, videoImpactCard } from "./video-impact.js";
import { saved, savedAt, clearSaved } from "./saved.js";

// The data is read from its newest commit (see dataBase), so a file never mixes two runs; "main" only
// when GitHub's API can't say which commit that is.
const DATA_OVERRIDE = new URLSearchParams(location.search).get("data")?.replace(/\/$/, "");
// The game-data server: the Steam sign-in, the GitHub proxy (the same paths as api.github.com/repos/
// fourgames/<repo>/…, for the calls this file makes) and the players' sessions.
const GAMEDATA = SITE.gamedata;
const ADMIN = `${GAMEDATA}/admin`;
const DATA_REPO = `${ADMIN}/github/feedback-data`;
const SITE_REPO = `${ADMIN}/github/website`;
const SIGN_IN = `${GAMEDATA}/auth/steam?return=/fb-dash`;
const SERVER_STATUS = "https://api.fourgames.se/status/own.json";
let DATA = "main"; // the data commit on screen
const DAY = 86400;
const URGENCY = { urgent: "Urgent", high: "High", medium: "Medium", low: "Low" };
const KIND = { review: "Review", topic: "Thread", reply: "Reply", video: "YouTube video", comment: "YouTube comment", refund: "Refund note" };
const state = { index: null, games: {}, game: null, home: false, tab: "issues", filters: { home: { game: "all", kind: "all", category: "all", q: "", shown: 50 }, issues: { status: "active", q: "", sort: "priority" }, suggestions: { status: "active", q: "", sort: "priority" }, feed: { kind: "all", category: "all", version: "all", q: "", shown: 50 }, stats: { range: 0 }, media: { source: "all", shown: 30 }, sales: { range: 90 } }, sales: null };

const store = {
  get(k) { try { return localStorage.getItem("fb-dash:" + k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem("fb-dash:" + k, v); } catch {} },
  del(k) { try { localStorage.removeItem("fb-dash:" + k); } catch {} },
};

// The owner's "View as" (Team): every call to the server carries the team member's id, and the
// server answers as if they were signed in (and saves nothing). Kept for this tab only.
const VIEW_AS = (() => { try { return JSON.parse(sessionStorage.getItem("fb-dash:viewAs")); } catch { return null; } })();
const asHeaders = (headers = {}) => VIEW_AS ? { ...headers, "X-View-As": VIEW_AS.id } : headers;
function viewAs(member) {
  try { member ? sessionStorage.setItem("fb-dash:viewAs", JSON.stringify({ id: member.id, name: member.name })) : sessionStorage.removeItem("fb-dash:viewAs"); } catch {}
  location.reload();
}

// DOM helper: h("div.card", {onclick}, child, "text"…). Text always goes in as text nodes.
function h(tag, props, ...kids) {
  const [name, ...classes] = tag.split(".");
  const el = document.createElement(name);
  if (classes.length) el.className = classes.join(" ");
  // A first argument that isn't a props object (text, a number like 0, a node, a list) is a child.
  if (props != null && (typeof props !== "object" || props instanceof Node || Array.isArray(props))) { kids.unshift(props); props = null; }
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className += " " + v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid instanceof Node ? kid : String(kid));
  return el;
}
const svgEl = (tag, attrs = {}) => { const el = document.createElementNS("http://www.w3.org/2000/svg", tag); for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v); return el; };
const now = () => Math.floor(Date.now() / 1000);
const fmtDate = (t) => new Date(t * 1000).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
const fmtShort = (t) => new Date(t * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric" });
// Date and time, always on a 24-hour clock ("Oct 18, 2026, 08:00"), whatever the browser's language.
const fmtDateTime = (t) => new Date(t * 1000).toLocaleString(undefined, { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const fmtTime = (t) => new Date(t * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const sameDay = (a, b) => new Date(a * 1000).toDateString() === new Date(b * 1000).toDateString();
// A length of time: "45 min", "3 h 20 min", "2 d 4 h".
function fmtSpan(s) {
  const m = Math.max(1, Math.round(s / 60));
  if (m < 60) return `${m} min`;
  const hrs = Math.floor(m / 60), d = Math.floor(hrs / 24);
  if (hrs < 24) return m % 60 ? `${hrs} h ${m % 60} min` : `${hrs} h`;
  return hrs % 24 ? `${d} d ${hrs % 24} h` : `${d} d`;
}
// From–to of a stretch of time, the date written once when it's the same day:
// "Oct 13, 00:48 – 01:48 · 1 h", or "Since Oct 13, 00:48 · 2 h so far" while it lasts.
function fmtRange(a, b) {
  const from = `${fmtShort(a)}, ${fmtTime(a)}`;
  if (b == null) return `Since ${from} · ${fmtSpan(now() - a)} so far`;
  return `${from} – ${sameDay(a, b) ? "" : fmtShort(b) + ", "}${fmtTime(b)} · ${fmtSpan(b - a)}`;
}
function ago(t) {
  const s = now() - t;
  if (s < 3600) return Math.max(1, Math.round(s / 60)) + " min ago";
  if (s < DAY) return Math.round(s / 3600) + " h ago";
  if (s < 30 * DAY) return Math.round(s / DAY) + " d ago";
  return fmtDate(t);
}
// The same in words, for menus: "today", "yesterday", "2 days ago", "3 weeks ago"…
function agoWords(t) {
  const days = Math.floor((now() - t) / DAY);
  if (days < 1) return "today";
  if (days < 2) return "yesterday";
  const [n, unit] = days < 14 ? [days, "day"] : days < 60 ? [Math.round(days / 7), "week"] : days < 730 ? [Math.round(days / 30), "month"] : [Math.round(days / 365), "year"];
  return `${plural(n, unit)} ago`;
}
// Posted or reported in the last 48 hours: tagged "New", like recent posts on the rest of the site.
const isRecent = (t) => t && now() - t < 2 * DAY;
const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;

function toast(msg) {
  const el = document.getElementById("fb-toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => el.classList.remove("show"), 1600);
}
async function copy(text, button) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = h("textarea", { style: "position:fixed;opacity:0" }, text);
    document.body.append(ta); ta.select(); document.execCommand("copy"); ta.remove();
  }
  toast("Copied");
  if (button) { const old = button.textContent; button.textContent = "Copied ✓"; button.classList.add("done"); setTimeout(() => { button.textContent = old; button.classList.remove("done"); }, 1500); }
}

// Through the browser's saved copies (saved.js): a data commit's file opens with no download, an
// older copy shows at once while the new one comes in (then freshLater redraws). Not with a test
// copy of the data, nor while viewing as a team member (their view isn't the owner's).
function getJson(path) {
  if (DATA_OVERRIDE || VIEW_AS) return fetchJson(path);
  return saved(`gh:${path}`, () => fetchText(path), { version: DATA === "main" ? null : DATA, onFresh: freshLater, onlySaved: savedOnly })
    .catch((e) => { if (e.notSaved) missedSaved = true; throw e; });
}

// quickStart's first draw: only what's saved, nothing waited for (a file never saved, like one
// that doesn't exist yet, counts as missing until refresh).
let savedOnly = false;
let missedSaved = false;  // and one wasn't, so init reads them properly after the sign-in check

// New files came in behind saved copies: put them in place and redraw once they've all landed
// (they come in close together), keeping the reader's place; not while they type in a search box.
let freshTimer = null;
function freshLater() {
  clearTimeout(freshTimer);
  freshTimer = setTimeout(applyFresh, 400);
}
async function applyFresh() {
  if (!document.getElementById("fb-view")) return;
  if (document.activeElement?.matches?.(".fb input")) { freshTimer = setTimeout(applyFresh, 5000); return; }
  try {
    // All from this visit's copies now, so no network.
    state.index = await getIndex();
    await loadCleared();
    await loadSales();
    for (const id of Object.keys(state.games)) state.games[id] = await getGame(Number(id));
  } catch { return; }
  renderStatus();
  // Market, Creators and the rest don't read these files: only the game views redraw.
  if (!state.game && !state.home) return;
  if (state.game && state.games[state.game.appId]) state.game = { ...state.games[state.game.appId], meta: metaOf(state.game.appId) };
  const y = window.scrollY;
  render();
  window.scrollTo(0, y);
}

async function fetchJson(path) {
  return JSON.parse(await fetchText(path));
}
async function fetchText(path) {
  if (DATA_OVERRIDE) {
    const res = await fetch(`${DATA_OVERRIDE}/${path}`, { cache: "no-store", signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.text();
  }
  // A commit's files never change, so the browser may keep them; "main" is always asked again.
  const cache = DATA === "main" ? "no-store" : "default";
  const meta = await fetch(`${DATA_REPO}/contents/${path}?ref=${DATA}`, { cache, credentials: "include", signal: AbortSignal.timeout(20000),
    headers: asHeaders({ Accept: "application/vnd.github.object+json" }) });
  if (!meta.ok) throw await failure(path, meta);
  const file = await meta.json();
  // A file under 1 MB comes with the answer. A bigger one (a research game's can be 30 MB) is read
  // from its download link, which carries a short-lived key and comes compressed (the API's own
  // copy doesn't: about 7 times the bytes).
  if (file.content) return b64.decode(file.content);
  const res = await fetch(file.download_url, { cache, signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw Object.assign(new Error(`${path}: HTTP ${res.status}`), { status: res.status });
  return res.text();
}

// A game's file, its posts joined back from games/<appid>/<n>.json when there are too many for one
// file (GitHub's limit is 100 MB; feedback/run.py save_game splits them).
async function getGame(appId) {
  const data = await getJson(`games/${appId}.json`);
  const parts = await Promise.all(Array.from({ length: data.parts || 0 }, (_, n) => getJson(`games/${appId}/${n}.json`)));
  for (const part of parts) Object.assign(data.items, part.items);
  delete data.parts;
  return data;
}

// index.json, with the research games' summaries from their own file (their own workflow writes
// it) as `research`, like before they moved out.
async function getIndex() {
  const [index, research] = await Promise.all([getJson("index.json"), getJson("research-index.json").catch(() => null)]);
  if (research) index.research = research.games;
  return index;
}

// ---------------------------------------------------------------------------
// Ticking off bugs and ideas you've fixed, to get the bug count to 0. Saved in
// cleared.json in the data repo ({appId: {issueId: {as: "fixed", at, title, note, release}}}, release
// being the gid of the update it's in, or null for the next one) so every browser sees it; the
// collecting workflow only reads that file, so the two never conflict. The site is static, so saving
// goes to GitHub's API through the game-data server, which takes it only from the owner's Steam
// sign-in and adds its own token. With ?data= (a test copy) nothing is saved.
// The next collecting run has Claude judge your line like a patch-notes line (feedback/run.py:
// apply_manual_fixes, which records its verdict in the game's manualFixes): a real fix becomes
// "likely fixed", with reply drafts (once the update is out) and "still happening" as after a
// release; anything less is "partly addressed" and back on the list.
// ---------------------------------------------------------------------------

const CLEARED_PATH = "cleared.json";

// The files only the dashboard writes: what you marked fixed, your Claude credit, the games you
// want to bundle with and the games you compare with.
async function loadCleared() {
  const [cleared, credit, bundleWith, compareWith, research, niches] = await Promise.allSettled([getJson("cleared.json"), getJson("credit.json"), getJson("bundles.json"), getJson("competitors.json"), getJson("research.json"), getJson("niches.json")]);
  // None saved yet (or a test copy of the data without them): keep what's on screen.
  state.cleared = cleared.value || state.cleared || {};
  state.credit = credit.value || state.credit || null;
  state.bundleWith = bundleWith.value || state.bundleWith || {};
  state.compareWith = compareWith.value || state.compareWith || {};
  state.research = research.value || state.research || {};
  // Market section 7's niche sorting: {paused, capUsd, at} (server/steamdata/niches.py reads it).
  state.niches = niches.value || state.niches || {};
}

// Steam's sales for every game (feedback/sales.py), one file; kept as it was if it can't be read.
async function loadSales() {
  try { state.sales = await getJson("sales.json"); } catch {}
  try { state.wishlists = await getJson("wishlists.json"); } catch {}
  try { state.steamworks = await getJson("steamworks.json"); } catch {}
  try { state.traffic = await getJson("traffic.json"); } catch {} // store visits by source (feedback/traffic.js)
}

// The game's wishlist days (feedback/wishlists.py), oldest first: [[date, {adds, deletes, purchases,
// gifts, …}]], and the running balance (wishlists still on players' lists) at the end of each day.
function wishlistDays() {
  return Object.entries(state.wishlists?.apps?.[state.game.appId]?.days || {}).sort(([a], [b]) => a.localeCompare(b));
}
const wishNet = (d) => (d.adds || 0) - (d.deletes || 0) - (d.purchases || 0) - (d.gifts || 0);
// While older days are missing, wishlists added before them are still removed in the days read, so
// counting from 0 runs negative: the balance is lifted by its lowest point, as it can't go below 0.
function wishlistBalance() {
  let total = 0;
  const series = wishlistDays().map(([d, v]) => [dayTime(d) + DAY / 2, (total += wishNet(v))]);
  const lift = Math.max(0, -Math.min(0, ...series.map(([, n]) => n)));
  return lift ? series.map(([t, n]) => [t, n + lift]) : series;
}
// While older days are still being filled in, the balance only counts from the oldest one read.
function wishlistPartial() {
  const w = state.wishlists?.apps?.[state.game.appId];
  const first = wishlistDays()[0]?.[0];
  return w?.minDate && first && first > w.minDate ? first : null;
}

const clearedEntry = (issue) => state.cleared?.[state.game.appId]?.[issue.id] || null;
const fixKey = (issue, c) => `${issue.id}@${c.at}`;
// The updates you can say a fix is in, newest first.
const releaseLabel = (r) => r.version ? `v${r.version}` : r.name;
const updates = () => (state.game.releases || []).slice().sort((a, b) => b.time - a.time);
const fixedWhere = (c) => {
  const r = c.release && updates().find((u) => u.gid === c.release);
  return r ? `in ${releaseLabel(r)}` : "in the next update";
};

// Your fix, while it's waiting for Claude (after that, Claude's verdict shows instead), and not once
// a player has reported it again.
function clearedAs(issue) {
  const c = clearedEntry(issue);
  if (!c || c.as === "wontfix" || issue.lastSeen > c.at) return null;
  return state.game.manualFixes?.[fixKey(issue, c)] ? null : c;
}
// Your fix, waiting for Claude or taken by Claude as the fix: the check button shows it ticked.
const ticked = (issue) => {
  const c = clearedEntry(issue);
  return !!(clearedAs(issue) || (c && issue.status === "likely_fixed" && issue.manualFix === fixKey(issue, c)));
};

const b64 = {
  encode: (text) => { let s = ""; for (const b of new TextEncoder().encode(text)) s += String.fromCharCode(b); return btoa(s); },
  decode: (data) => new TextDecoder().decode(Uint8Array.from(atob(data.replace(/\s/g, "")), (c) => c.charCodeAt(0))),
};

// The data repo, through the game-data server: the browser sends only its sign-in cookie.
async function github(path, options = {}) {
  return fetch(`${DATA_REPO}/${path}`, { ...options, cache: "no-store", credentials: "include", signal: AbortSignal.timeout(15000),
    headers: asHeaders({ Accept: "application/vnd.github+json", ...(options.body ? { "Content-Type": "application/json" } : {}) }) });
}

// An Error for a refused call, with its status and what the server (or GitHub) said.
async function failure(what, res) {
  let message = "";
  try { message = (await res.clone().json()).message || ""; } catch {}
  return Object.assign(new Error(`${what}: HTTP ${res.status}${message ? ` (${message})` : ""}`), { status: res.status, reason: message });
}

// A small form in a dialog. `check(form)` returns what to resolve with, or throws an Error whose
// message is shown; cancelling resolves to null.
function formDialog(title, body, submitLabel, check) {
  return new Promise((resolve) => {
    let result = null;
    const error = h("p.dlg-error", { hidden: true });
    const submit = h("button.btn.primary", { type: "submit" }, submitLabel);
    const form = h("form", h("h3", title), ...body, error,
      h("div.actions", h("button.btn", { type: "button", onclick: () => dlg.close() }, "Cancel"), submit));
    const dlg = h("dialog.fb-dialog", form);
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      submit.disabled = true;
      error.hidden = true;
      try {
        result = await check(form);
        dlg.close();
      } catch (err) {
        error.textContent = err.name === "TimeoutError" ? "GitHub didn't answer; try again." : err.message;
        error.hidden = false;
        submit.disabled = false;
      }
    });
    dlg.addEventListener("close", () => { dlg.remove(); resolve(result); });
    document.querySelector(".fb:has(#fb-view)").append(dlg);
    dlg.showModal();
    form.querySelector("input, textarea")?.focus();
  });
}

// What this sign-in may open (the owner: everything; a team member: what the owner ticked). The
// server enforces it; this only hides what would be refused. A test copy (?data=) opens everything.
const can = (area) => DATA_OVERRIDE || !state.areas || (state.areas.includes(area) && (area !== "creators" || state.allowedGames == null));
// The server's refusal of a team member (403 not_allowed), as opposed to a sign-in that isn't the owner's.
async function notAllowed(res) {
  if (res.status !== 403) return false;
  try { return (await res.clone().json()).error === "not_allowed"; } catch { return false; }
}

// Who's signed in, asked of the game-data server: "admin", or why not ("signedOut", "notAdmin",
// "wrongSite", "unreachable").
async function whoAmI() {
  try {
    const res = await fetch(`${ADMIN}/me`, { credentials: "include", cache: "no-store", signal: AbortSignal.timeout(10000), headers: asHeaders() });
    const body = await res.json().catch(() => ({}));
    if (res.ok) {
      state.signedInUntil = body.until || null;
      state.isOwner = !!body.owner;
      // Lets the next visit draw from the saved copies before asking again (quickStart).
      if (!VIEW_AS) body.owner ? store.set("owner", "1") : store.del("owner");
      state.areas = body.areas || [];
      state.allowedGames = body.games ?? null;
      state.preview = body.preview || null;
      return "admin";
    }
    // Previewing someone who's since been taken off the team: back to your own view.
    if (VIEW_AS && body.error === "not_on_team") { viewAs(null); return "unreachable"; }
    return res.status === 401 ? "signedOut" : body.error === "not_admin" ? "notAdmin" : body.error === "bad_origin" ? "wrongSite" : "unreachable";
  } catch {
    return "unreachable";
  }
}

// What Steam's sign-in said, when it sent you back here without signing you in (?signin=failed or
// cancelled), taken off the address.
function signInResult() {
  const params = new URLSearchParams(location.search);
  const result = params.get("signin");
  if (!result) return null;
  params.delete("signin");
  const query = params.toString();
  history.replaceState(history.state, "", `${location.pathname}${query ? "?" + query : ""}${location.hash}`);
  return result === "cancelled" ? "cancelled" : "failed";
}

async function signOut() {
  try {
    await fetch(`${GAMEDATA}/auth/signout`, { method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: "{}", signal: AbortSignal.timeout(10000) });
  } catch {}
  store.del("api");
  store.del("owner");
  await clearSaved();  // the saved copies hold what only a signed-in owner may see
  state.signedInUntil = null;
  state.areas = null;
  renderAccount();
  locked("signedOutNow");
}

// Signed in, in the page header: until when, and Sign out.
function renderAccount() {
  const el = document.getElementById("fb-account");
  if (!el) return;
  if (DATA_OVERRIDE || !state.signedInUntil) return el.replaceChildren();
  if (VIEW_AS) return el.replaceChildren(h("span.view-as", `Viewing as ${state.preview || VIEW_AS.name}: what they see, nothing is saved`),
    h("button.linkish", { type: "button", onclick: () => viewAs(null) }, "Stop viewing as"));
  el.replaceChildren(...[h("span", `Signed in with Steam until ${fmtDateTime(state.signedInUntil)}`),
    state.isOwner ? h("button.linkish", { type: "button", onclick: teamDialog }, "Team") : null,
    h("button.linkish", { type: "button", onclick: signOut }, "Sign out")].filter(Boolean));
}

// Who else may open the dashboard (the owner only): add by Steam profile link or name, remove at once.
async function teamApi(method, path = "", body) {
  const res = await fetch(`${ADMIN}/team${path}`, { method, credentials: "include", cache: "no-store", signal: AbortSignal.timeout(15000),
    ...(method === "GET" ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body || {}) }) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
  return data;
}
function teamDialog() {
  let areaNames = {};
  let members = [];
  const opened = new Set(); // whose access is open for editing (one click on their row)
  const list = h("ul.team-list");
  const error = h("p.dlg-error", { hidden: true });
  const fail = (err) => { error.textContent = err.name === "TimeoutError" ? "The server didn't answer; try again." : err.message; error.hidden = false; };
  // One save at a time, each worked out from the member as the server last said (so quick clicks
  // can't overwrite each other); the person's box is dimmed meanwhile.
  let busy = false;
  const save = async (m, change) => {
    if (busy) return;
    busy = true;
    error.hidden = true;
    list.classList.add("team-busy");
    const now = members.find((x) => x.id === m.id) || m;
    try { show((await teamApi("PUT", `/${m.id}`, typeof change === "function" ? change(now) : change)).members); }
    catch (err) { fail(err); show(members); }
    finally { busy = false; list.classList.remove("team-busy"); }
  };
  // Short names for the chips; the server's longer ones are the tooltips. Grouped like the sidebar:
  // what they see of each game, and the studio's own pages.
  const SHORT = { sales: "Sales", gamedata: "Game data", market: "Market", creators: "Creators", status: "Services" };
  const GAME_AREAS = ["sales", "gamedata"], STUDIO_AREAS = ["market", "creators", "status"];
  const chip = (label, on, onclick, title) => h("button.team-chip", { type: "button", "aria-pressed": String(on), title, onclick, disabled: !onclick }, on ? "✓ " : "", label);
  const own = () => (state.index?.games || []).map((g) => [g.appId, g.name]);
  const research = () => (state.index?.research || []).map((g) => [g.appId, g.name]);
  const nameOf = (id) => [...own(), ...research()].find(([i]) => i === id)?.[1];
  // Admin: every area, changes included, and every game (managing the team stays yours).
  // No games ticked: nothing of the games at all (Feedback off).
  const hasGames = (m) => m.games == null || m.games.length > 0;
  const isAdmin = (m) => m.games == null && Object.keys(areaNames).every((a) => m.areas.includes(a));
  // One line: what they see of the games, which games, the studio pages, and whether they can change things.
  const summary = (m) => {
    if (isAdmin(m)) return "Admin: everything";
    const studio = STUDIO_AREAS.filter((a) => m.areas.includes(a) && (a !== "creators" || m.games == null)).map((a) => SHORT[a]);
    const games = hasGames(m) ? [["Feedback", ...GAME_AREAS.filter((a) => m.areas.includes(a)).map((a) => SHORT[a])].join(", "),
      m.games == null ? "all games" : m.games.length <= 2 ? m.games.map((id) => nameOf(id) || id).join(", ") : plural(m.games.length, "game")] : [];
    if (!games.length && !studio.length) return "Nothing yet: click to choose";
    return [...games, studio.length ? `Studio: ${studio.join(", ")}` : null,
      m.areas.includes("edit") ? "can change things" : "view only"].filter(Boolean).join(" · ");
  };
  const editor = (m) => {
    const flip = (list, x) => list.includes(x) ? list.filter((y) => y !== x) : [...list, x];
    const areas = (area) => () => save(m, (now) => ({ areas: flip(now.areas, area) }));
    const ownIds = () => own().map(([id]) => id);
    // A game: ticking off the last one leaves no games (Feedback off), never all of them.
    // From "All games", a click takes that one game out of all of them (research games included).
    const games = (id) => () => save(m, (now) => ({ games: flip(now.games ?? [...ownIds(), ...research().map(([i]) => i)], id) }));
    const gameChips = (rows) => rows.map(([id, name]) => chip(name, m.games == null || m.games.includes(id), games(id)));
    const picked = research().filter(([id]) => m.games?.includes(id)).length;
    const admin = h("label.team-switch.team-admin", h("input", { type: "checkbox", checked: isAdmin(m), onchange: () =>
      save(m, (now) => isAdmin(now) ? { areas: [], games: [] } : { areas: Object.keys(areaNames), games: null }) }),
      h("span", "Admin ", h("span.dlg-hint", "(sees and changes everything; only you manage the team)")));
    if (isAdmin(m)) return h("div.team-edit", admin);
    const on = hasGames(m);
    // Feedback is the games' part as a whole: off takes away the games (and their sales and game
    // data); on gives your own games back, to trim below.
    const feedback = chip("Feedback", on, () => save(m, (now) => hasGames(now)
      ? { games: [], areas: now.areas.filter((a) => !GAME_AREAS.includes(a)) } : { games: ownIds() }), "The games' reviews, bugs and ideas");
    return h("div.team-edit", admin,
      h("div.team-head", "Games"),
      h("div.team-chips", feedback, ...(on ? GAME_AREAS.map((a) => chip(SHORT[a], m.areas.includes(a), areas(a), areaNames[a])) : [])),
      on ? h("div.team-sub", "Which games") : null,
      on ? h("div.team-chips", chip("All games", m.games == null, () => save(m, (now) => ({ games: now.games == null ? ownIds() : null })),
        m.games == null ? "Every game, new ones too: click to pick games instead" : "Every game, new ones too"),
        ...gameChips(own())) : null,
      on && research().length ? h("details.team-more", picked ? { open: true } : null,
        h("summary.dlg-hint", `Research games (${research().length})`), h("div.team-chips", ...gameChips(research()))) : null,
      h("div.team-head", "Studio"),
      // Creators (outreach, launch checklists, events) covers every game, so it needs All games.
      h("div.team-chips", ...STUDIO_AREAS.map((a) => a === "creators" && m.games != null
        ? chip(SHORT[a], false, null, "Creators covers every game: give them All games first")
        : chip(SHORT[a], m.areas.includes(a), areas(a), areaNames[a]))),
      h("label.team-switch", h("input", { type: "checkbox", checked: m.areas.includes("edit"), onchange: areas("edit") }),
        h("span", "Can change things ", h("span.dlg-hint", "(mark fixed, ideas, emails)"))));
  };
  const show = (got) => {
    members = got;
    list.replaceChildren(...(members.length ? members.map((m) => h("li",
      h("div.team-row",
        h("button.team-who", { type: "button", "aria-expanded": String(opened.has(m.id)), onclick: () => { opened.has(m.id) ? opened.delete(m.id) : opened.add(m.id); show(members); } },
          h("span.team-name", m.name, h("span.team-caret", opened.has(m.id) ? " ▴" : " ▾")), h("span.dlg-hint", summary(m))),
        h("span.team-actions",
          h("button.linkish", { type: "button", title: "See the dashboard as they do (nothing you do is saved)", onclick: () => viewAs(m) }, "View as"),
          h("button.linkish", { type: "button", onclick: async (e) => {
            if (!confirm(`Remove ${m.name}? They're signed out at once.`)) return;
            e.target.disabled = true;
            try { show((await teamApi("DELETE", `/${m.id}`)).members); toast(`${m.name} removed`); } catch (err) { fail(err); e.target.disabled = false; }
          } }, "Remove"))),
      opened.has(m.id) ? editor(m) : null)) : [h("li.dlg-hint", "Only you so far.")]));
  };
  const who = h("input.dlg-input", { type: "text", required: true, placeholder: "Their Steam profile link", "aria-label": "Steam profile link",
    title: "On their Steam profile: right-click, Copy Page URL. A SteamID64 or custom profile name works too." });
  const add = h("button.btn.primary", { type: "submit" }, "Add");
  const form = h("form", h("h3", "Team"),
    h("p.dlg-sub", "Who else can open this dashboard. Click a name to choose what they see."),
    h("div.team-add", who, add),
    error,
    list,
    h("div.actions", h("button.btn", { type: "button", onclick: () => dlg.close() }, "Close")));
  const dlg = h("dialog.fb-dialog", form);
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    add.disabled = true;
    error.hidden = true;
    try {
      const data = await teamApi("POST", "", { who: who.value });
      opened.add(data.member.id);
      show(data.members);
      toast(`${data.member.name} added: choose what they see`);
      who.value = "";
    } catch (err) { fail(err); }
    add.disabled = false;
  });
  dlg.addEventListener("close", () => dlg.remove());
  document.querySelector(".fb:has(#fb-view)").append(dlg);
  dlg.showModal();
  teamApi("GET").then((d) => { areaNames = d.areas || {}; show(d.members); }, fail);
}

// What you changed and where, for Claude to judge like a patch-notes line.
function askFix(issue) {
  const note = h("textarea.dlg-input", { rows: 2, required: true }, `Fixed: ${issue.title}`);
  // Every update, older ones too: a player can report something on an old build after it was fixed
  // (feedback/run.py then counts the reports as from before the fix).
  const list = updates();
  const pick = h("select.dlg-select", { "aria-label": "Update", onchange: () => { out.checked = true; } },
    ...list.map((r) => h("option", { value: r.gid, title: `${r.name}, ${fmtDate(r.time)}` }, `${r.name} · ${agoWords(r.time)}`)));
  const next = h("input", { type: "radio", name: "fix-where", checked: true });
  const out = h("input", { type: "radio", name: "fix-where" });
  return formDialog("Mark fixed", [
    h("p.dlg-sub", issue.title),
    h("label.dlg-label", "What did you change?", note),
    h("p.dlg-hint", "Like a patch-notes line. Claude checks it against what players said."),
    h("div.dlg-label", "Where is the fix?"),
    h("label.dlg-opt", next, h("span", "In the next update ", h("span.dlg-hint", "(not out yet)"))),
    list.length ? h("label.dlg-opt", out, h("span", "Already out in"), pick) : null,
  ], "Mark fixed", () => {
    if (!note.value.trim()) throw new Error("Write what you changed first.");
    return { note: note.value.trim(), release: out.checked ? pick.value : null };
  });
}

// Marks an issue fixed (asking what and where), or undoes that. Shown at once, then saved.
async function setFixed(issue, fixed) {
  const fix = fixed ? await askFix(issue) : {};
  if (!fix) return;
  const as = fixed ? "fixed" : null;
  const appId = String(state.game.appId);
  const at = Math.max(now(), issue.lastSeen);
  await saveData("cleared", CLEARED_PATH, (data) => {
    const game = (data[appId] ||= {});
    if (as) game[issue.id] = { as, at, title: issue.title, ...fix };
    else delete game[issue.id];
    if (!Object.keys(game).length) delete data[appId];
    return data;
  }, `Feedback: ${as ? "fixed" : "reopen"} "${issue.title}"`, as ? "Marked fixed: Claude checks it within 5 min" : "Back on the list");
}

// Changes one of the files only the dashboard writes (state[key], saved at path in the repo): shown
// at once, then saved through GitHub's API (by way of the game-data server). When something else
// saved the file in between, GitHub refuses and it goes again; when saving fails, the change is
// taken back.
async function saveData(key, path, change, message, done) {
  const before = structuredClone(state[key] || {});
  state[key] = change(structuredClone(before));
  redraw();
  toast(done);
  if (DATA_OVERRIDE) return toast("Test copy of the data: not saved");
  try {
    for (let attempt = 0; ; attempt++) {
      const res = await github(`contents/${path}?ref=main`);
      if (!res.ok && res.status !== 404) throw res;
      const file = res.ok ? await res.json() : null;
      const data = change(file ? JSON.parse(b64.decode(file.content)) : {});
      const put = await github(`contents/${path}`, { method: "PUT",
        body: JSON.stringify({ message, branch: "main", sha: file?.sha, content: b64.encode(JSON.stringify(data, null, 1) + "\n") }) });
      if (put.ok) {
        // Read the data from this commit on, so a refresh doesn't show the old file for a minute.
        const { commit } = await put.json();
        DATA = commit.sha;
        store.del("api");
        state[key] = data;
        return;
      }
      if (![409, 422].includes(put.status) || attempt >= 2) throw put;
    }
  } catch (err) {
    state[key] = before;
    redraw();
    // The sign-in ran out, or it's not the owner's: sign in again. GitHub's own refusals (of the
    // server's token) come as 502 with what GitHub said.
    if (err instanceof Response && await notAllowed(err)) return toast("You can look here, but not change things");
    if (err.status === 401 || err.status === 403) return locked(err.status === 401 ? "expired" : "notAdmin");
    const reason = err instanceof Response ? (await failure("", err)).reason : "";
    toast(reason ? `Couldn't save: ${reason}` : "Couldn't save to GitHub; try again");
  }
}

// Redraws in place after a change, keeping the scroll position.
function redraw() {
  const y = window.scrollY;
  renderStatus();
  render();
  window.scrollTo(0, y);
}


// A flag for a language: the country it's most associated with (a language isn't a country, but
// it reads at a glance). Reviews carry Steam's own language code; forum posts the name Claude gave.
const STEAM_LANG = {
  english: "gb", koreana: "kr", japanese: "jp", schinese: "cn", tchinese: "tw", german: "de", french: "fr",
  spanish: "es", latam: "mx", portuguese: "pt", brazilian: "br", russian: "ru", polish: "pl", italian: "it",
  turkish: "tr", ukrainian: "ua", dutch: "nl", swedish: "se", danish: "dk", norwegian: "no", finnish: "fi",
  czech: "cz", hungarian: "hu", romanian: "ro", thai: "th", vietnamese: "vn", indonesian: "id", greek: "gr",
  bulgarian: "bg", arabic: "sa",
};
const LANG_NAME = {
  english: "gb", korean: "kr", japanese: "jp", chinese: "cn", "simplified chinese": "cn", "chinese (simplified)": "cn",
  "traditional chinese": "tw", "chinese (traditional)": "tw", german: "de", french: "fr", spanish: "es",
  "latin american spanish": "mx", "spanish (latin america)": "mx", portuguese: "pt", "brazilian portuguese": "br",
  "portuguese (brazil)": "br", russian: "ru", polish: "pl", italian: "it", turkish: "tr", ukrainian: "ua", dutch: "nl",
  swedish: "se", danish: "dk", norwegian: "no", finnish: "fi", czech: "cz", hungarian: "hu", romanian: "ro", thai: "th",
  vietnamese: "vn", indonesian: "id", greek: "gr", bulgarian: "bg", arabic: "sa",
};
function flag(code) {
  return code ? [...code.toUpperCase()].map((c) => String.fromCodePoint(0x1f1a5 + c.charCodeAt(0))).join("") : "";
}
function langFlag(name, steamCode) {
  return flag(STEAM_LANG[steamCode] || LANG_NAME[(name || "").toLowerCase()]);
}
const withFlag = (name, steamCode) => [langFlag(name, steamCode), name].filter(Boolean).join(" ");

// A country with its flag, from a two-letter code (the sales and wishlist APIs) or the English name
// Steamworks' reports print ("Korea, Republic of"); a region gets a globe instead.
let regionNames = null;
try { regionNames = new Intl.DisplayNames(["en"], { type: "region" }); } catch {}
const COUNTRY_ALIASES = {
  "korea, republic of": "kr", "russian federation": "ru", "iran (islamic republic of)": "ir", "bosnia and herzegowina": "ba",
  "czech republic": "cz", turkey: "tr", "steam china": "cn", "hong kong": "hk", macau: "mo", macao: "mo", "viet nam": "vn",
  "taiwan, province of china": "tw", "united states of america": "us", "moldova, republic of": "md",
};
const GLOBES = {
  africa: "🌍", europe: "🌍", "western europe": "🌍", "eastern europe": "🌍", "middle east": "🌍",
  asia: "🌏", "central asia": "🌏", "south asia": "🌏", "south east asia": "🌏", oceania: "🌏",
  "north america": "🌎", "latin america": "🌎", "south america": "🌎", "central america": "🌎",
};
// Codes Intl still names but that aren't countries now ("DD" is also "Germany").
const OLD_CODES = new Set(["BU", "CS", "DD", "DY", "EU", "EZ", "FX", "HV", "NH", "NT", "QO", "RH", "SU", "TP", "UN", "VD", "YD", "YU", "ZR", "ZZ"]);
let countryCodes = null;
function countryCode(name) {
  if (!countryCodes) {
    countryCodes = { ...COUNTRY_ALIASES };
    for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      if (OLD_CODES.has(code)) continue;
      try { const n = regionNames?.of(code); if (n && n !== code) countryCodes[n.toLowerCase()] ||= code.toLowerCase(); } catch {}
    }
  }
  return countryCodes[(name || "").toLowerCase()];
}
function country(nameOrCode) {
  const s = String(nameOrCode || "");
  const code = /^[A-Za-z]{2}$/.test(s) ? s : countryCode(s);
  // Intl's short name ("South Korea", not Steamworks' "Korea, Republic of"); Steam China stays itself.
  const name = code && !/^steam /i.test(s) ? regionNames?.of(code.toUpperCase()) || s : s;
  const mark = code ? flag(code) : GLOBES[s.toLowerCase()];
  return mark ? `${mark} ${name}` : name;
}

const ICONS = {
  issues: "M8 2l1.88 1.88M14.12 3.88 16 2M9 7.13v-1a3 3 0 1 1 6 0v1M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6M12 20v-9M6.53 9C4.6 8.8 3 7.1 3 5M6 13H2M3 21c0-2.1 1.7-3.9 3.8-4M20.97 5c0 2.1-1.6 3.8-3.5 4M22 13h-4M17.2 17c2.1.1 3.8 1.9 3.8 4",
  suggestions: "M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5M9 18h6M10 22h4",
  feed: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  loved: "M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7z",
  updates: "M12 19V5M5 12l7-7 7 7M4 21h16",
  achievements: "M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0zM17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3",
  bundles: "M16.5 9.4 7.5 4.2M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16zM3.3 7 12 12l8.7-5M12 22V12",
  competitors: "M3 3v18h18M7 15l4-4 3 3 6-6",
  sales: "M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6",
  stats: "M3 3v18h18M7 16v-5M12 16V8M17 16v-8",
  curators: "M12 2l3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01z",
  more: "M3 5c0-1.7 4-3 9-3s9 1.3 9 3-4 3-9 3-9-1.3-9-3zM3 5v14c0 1.7 4 3 9 3s9-1.3 9-3V5M3 12c0 1.7 4 3 9 3s9-1.3 9-3",
  media: "M4.9 19.1C1 15.2 1 8.8 4.9 4.9M7.8 16.2c-2.3-2.3-2.3-6.1 0-8.5M16.2 7.8c2.3 2.3 2.3 6.1 0 8.5M19.1 4.9C23 8.8 23 15.1 19.1 19M14 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0",
};
function icon(name) {
  const svg = svgEl("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2, "stroke-linecap": "round", "stroke-linejoin": "round", class: "icon", "aria-hidden": "true" });
  svg.append(svgEl("path", { d: ICONS[name] }));
  return svg;
}

// One-click filter buttons (replaces every dropdown).
// options are [value, text] or [value, text, full], where full is the long name behind a shortened
// or picture-only chip: it becomes the tooltip and what a screen reader reads out.
function chips(options, value, onChange, label) {
  const group = h("div.chips", { role: "group", "aria-label": label });
  for (const [v, text, full] of options) {
    group.append(h("button", { type: "button", "aria-pressed": String(v === value), title: full || null,
      "aria-label": full || null, onclick: (e) => {
      group.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", "false"));
      e.currentTarget.setAttribute("aria-pressed", "true");
      onChange(v);
    } }, text));
  }
  return group;
}

// A small single-series trend line for the KPI cards.
function spark(values, color = "var(--fb-accent)") {
  const svg = svgEl("svg", { viewBox: "0 0 100 30", preserveAspectRatio: "none", class: "spark", "aria-hidden": "true" });
  if (values.length < 2 || !values.some((v) => v)) return svg;
  const max = Math.max(...values), min = Math.min(0, ...values);
  const pts = values.map((v, i) => [(i / (values.length - 1)) * 100, 28 - ((v - min) / (max - min || 1)) * 26]);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
  svg.append(svgEl("path", { d: `${line}L100,30L0,30Z`, fill: color, opacity: 0.14 }));
  svg.append(svgEl("path", { d: line, fill: "none", stroke: color, "stroke-width": 2, "vector-effect": "non-scaling-stroke", "stroke-linejoin": "round" }));
  return svg;
}
// Per-day values for the last `n` days.
function daily(n, valueOf) {
  const today = Math.floor(now() / DAY);
  return Array.from({ length: n }, (_, i) => valueOf((today - n + 1 + i) * DAY));
}

// ---------------------------------------------------------------------------
// Load
// ---------------------------------------------------------------------------

// Points DATA at the newest data commit and shows when it was made. Falls back to "main" if the
// GitHub API is unreachable or rate-limited. And, at the same time, how the server's last run went.
async function dataBase() {
  if (DATA_OVERRIDE) return;
  await Promise.all([apiBase(), serverBase()]);
}

// The server's feedback loop (feedback@own) writes how each run went to a status file, served
// without GitHub (server/Caddyfile). Missing (before the switch-over) or unreachable: null, and the
// collector's state comes from the workflow runs as before.
async function serverBase() {
  try {
    const res = await fetch(SERVER_STATUS, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    const s = res.ok ? await res.json() : null;
    state.server = typeof s?.lastRunAt === "number" ? s : null;
  } catch {
    state.server = null;
  }
  // When it was read: its age is judged from then, not from now (see renderStatus).
  state.serverAt = now();
}

async function apiBase() {
  const read = (k) => { try { return JSON.parse(store.get(k)); } catch { return null; } };
  // A recent answer is reused, so refreshing the page doesn't ask GitHub again (its hourly limit is
  // the server's token's, shared with everything else that uses it).
  const cached = read("api");
  if (cached && Date.now() - cached.at < 60 * 1000) return applyApi(cached);
  // After a timeout or the hourly limit, skip the API until it's likely back, and load the data
  // straight from the repo instead of waiting each time.
  if ((read("apiDownUntil") || 0) > Date.now()) return cached ? applyApi(cached, true) : (DATA = "main");
  let limitedUntil = null;
  // GitHub's API sometimes hangs rather than failing; never wait more than a few seconds for it.
  const api = (path, repo = SITE_REPO) => fetch(`${repo}/${path}`, { cache: "no-store", credentials: "include", signal: AbortSignal.timeout(5000), headers: asHeaders() })
    .then((res) => {
      if (!res.ok) limitedUntil = Number(res.headers.get("x-ratelimit-reset")) * 1000 || Date.now() + 10 * 60 * 1000;
      return res.json();
    });
  // Both at once: the newest data commit, and whether the collecting workflow is running (data is
  // only committed when something changed, so its date alone can look stale).
  // And the newest site deploy, to say when the site was rebuilt (or that it's rebuilding now).
  const [commits, runs, deploys] = await Promise.allSettled([api("commits?per_page=1", DATA_REPO), api("actions/workflows/feedback.yml/runs?per_page=1"),
    api("actions/workflows/static.yml/runs?per_page=1")]);
  const c = Array.isArray(commits.value) ? commits.value[0] : null;
  const run = runs.value?.workflow_runs?.[0];
  const deploy = deploys.value?.workflow_runs?.[0];
  if (!c?.sha) {
    store.set("apiDownUntil", JSON.stringify(limitedUntil || Date.now() + 5 * 60 * 1000));
    return cached ? applyApi(cached, true) : (DATA = "main");
  }
  const answer = {
    at: Date.now(),
    sha: c.sha,
    dataChanged: Date.parse(c.commit.committer.date) / 1000,
    checks: run ? { running: run.status !== "completed", ok: run.conclusion !== "failure", at: Date.parse(run.updated_at) / 1000 } : null,
    deploy: deploy ? { running: deploy.status !== "completed", ok: deploy.conclusion !== "failure", sha: deploy.head_sha.slice(0, 7),
      at: Date.parse(deploy.updated_at) / 1000, url: deploy.html_url } : null,
  };
  store.set("api", JSON.stringify(answer));
  applyApi(answer);
}

// Which data is on screen: its commit, and its own last-change time (for data straight from main).
const drawnKey = () => `${DATA}@${state.index?.changedAt || ""}`;

// Uses an API answer; an old one only for the times (its data commit may be outdated), reading the
// data straight from main meanwhile so a page left open keeps updating while the API is limited.
function applyApi(answer, stale = false) {
  DATA = stale ? "main" : answer.sha;
  state.dataChanged = answer.dataChanged;
  if (answer.checks) state.checks = answer.checks;
  if (answer.deploy) state.deploy = answer.deploy;
}

// Not signed in as the owner: say why there's nothing here, with what to do about it.
const LOCKED = {
  signedOut: "The feedback and the players' game data are private: sign in with your Steam account.",
  signedOutNow: "Signed out. Sign in with Steam to open the dashboard again.",
  expired: "Your sign-in has run out (it lasts 30 days): sign in with Steam again.",
  failed: "Steam's sign-in didn't go through: try again.",
  cancelled: "The sign-in was cancelled on Steam.",
  notAdmin: "This Steam account isn't on the team. Sign out and sign in with another, or ask the owner to add it.",
  wrongSite: "The game-data server only answers the dashboard on fourgames.se/fb-dash.",
  unreachable: "The game-data server (api.fourgames.se) can't be reached, so the dashboard can't tell who you are. Try again in a minute.",
};
// Back from Status to the main view box, for a view that writes into it before render() runs.
function showView() {
  document.getElementById("fb-view").hidden = false;
  const up = document.getElementById("fb-uptime");
  if (up) up.hidden = true;
}
function locked(reason) {
  showView();
  document.getElementById("fb-title").textContent = "Locked";
  document.getElementById("fb-updated").textContent = "";
  for (const id of ["fb-stats", "fb-links", "fb-expand"]) document.getElementById(id)?.replaceChildren();
  const signIn = h("a.btn.primary", { href: SIGN_IN }, "Sign in with Steam");
  const action = reason === "notAdmin" ? h("button.btn", { type: "button", onclick: signOut }, "Sign out")
    : reason === "unreachable" ? h("button.btn.primary", { type: "button", onclick: () => init() }, "Try again")
    : reason === "wrongSite" ? null : signIn;
  document.getElementById("fb-view").replaceChildren(h("div.card",
    h("p", LOCKED[reason] || LOCKED.signedOut),
    action ? h("div.gd-actions", action) : null,
    // The note about signing in.
    h("p.gd-note", "Signing in goes through Steam and the game-data server (api.fourgames.se), which reads and saves the feedback on GitHub with its own token and keeps the players' game data. All this browser keeps is the server's sign-in cookie, for 30 days.")));
}

// Draws the page at once from this browser's saved copies (saved.js) of the data commit it showed
// last, before the sign-in check and GitHub's newest commit, which each take a round trip or
// more. Only for the owner who was signed in here last time (signing out clears the copies and
// the mark); init then checks the sign-in as always and locks the page if it fails, and refresh()
// brings in a newer commit. False when there's nothing saved to draw from.
async function quickStart() {
  if (DATA_OVERRIDE || VIEW_AS || !store.get("owner")) return false;
  let api = null;
  try { api = JSON.parse(store.get("api")); } catch {}
  if (!api?.sha || !(await savedAt("gh:index.json"))) return false;
  applyApi(api);
  savedOnly = true;
  try {
    state.index = await getIndex();
    await loadCleared();
    await loadSales();
  } catch { return false; } finally { savedOnly = false; }
  // A game opened from here may still need its file fetched: that's an ordinary load.
  renderStatus();
  showStart();
  return true;
}

async function init() {
  // The GitHub token this page used to keep (before the Steam sign-in): gone for good.
  store.del("token");
  const result = signInResult();
  const quick = !result && await quickStart();
  // Nothing is shown without the owner's sign-in.
  if (!DATA_OVERRIDE) {
    const who = await whoAmI();
    // Can't reach the server (offline, a blip): the saved copy already on screen stays, it's this
    // browser's own. A real answer that you're not signed in locks the page and clears the copies.
    if (quick && who === "unreachable") return toast("Can't reach the server: showing your saved copy");
    if (who !== "admin") {
      if (quick) await clearSaved();
      return locked(who === "signedOut" && result ? result : who);
    }
    renderAccount();
  }
  // Drawn from the saved copies: refresh reads the newest commit and redraws if it's newer.
  if (quick) {
    if (missedSaved) {
      missedSaved = false;
      await loadCleared();
      await loadSales();
      renderStatus();
      if (state.game || state.home) { const y = window.scrollY; render(); window.scrollTo(0, y); }
    }
    return refresh();
  }
  await dataBase();
  try {
    state.index = await getIndex();
  } catch (e) {
    if ((e.status === 401 || e.status === 403) && !DATA_OVERRIDE) {
      store.del("api");
      return locked(e.status === 401 ? "expired" : "notAdmin");
    }
    document.getElementById("fb-updated").textContent = "No data yet: the feedback workflow hasn't committed anything. (" + e.message + ")" +
      (e.status === 404 && !DATA_OVERRIDE ? " If it has, the server's GitHub token may not see fourgames/feedback-data." : "");
    // The players' game data doesn't come from GitHub: it opens all the same.
    state.index = { games: [] };
    document.getElementById("fb-view").replaceChildren(h("p.empty", h("button.btn", { type: "button", onclick: pickGameData }, "Open the game data")));
    return;
  }
  await loadCleared();
  await loadSales();
  renderStatus();
  showStart();
}

// The view the address (or the last visit) asks for.
function showStart() {
  const games = [...(state.index.games || []), ...researchGames()];
  const hash = new URLSearchParams(location.hash.slice(1));
  const wanted = hash.get("app") || store.get("app");
  state.tab = NAV.some(([, tabs]) => tabs.some(([id]) => id === hash.get("tab"))) ? hash.get("tab") : state.tab;
  // All games first, unless a game was asked for (or was the last one open), or the game data.
  if (wanted === "gamedata" && can("gamedata")) pickGameData();
  else if (wanted === "status" && can("status")) pickUptime();
  else if (wanted === "market" && can("market")) pickMarket();
  else if (wanted === "creators" && can("creators")) pickCreators();
  else if (games.some((g) => g.appId === Number(wanted))) pickGame(Number(wanted));
  else if (games.length) pickHome(wanted === "all" && hash.get("tab") === "sales" && can("sales"));
  // No games shared with this team member: their first studio page, or a note.
  else if (can("market")) pickMarket();
  else if (can("creators")) pickCreators();
  else if (can("status") && !DATA_OVERRIDE) pickUptime();
  else {
    renderGames();
    document.querySelector(".fb .side-views").hidden = true;
    document.getElementById("fb-nav-top").hidden = true;
    document.getElementById("fb-title").textContent = "Nothing here yet";
    document.getElementById("fb-view").replaceChildren(h("p.empty", "Nothing's shared with you yet. Ask the owner to give you a game or a page."));
  }
}

// Brand marks for the service cards: Steam, Discord and GitHub as in the site's Icon.vue, Claude
// from the same source (Simple Icons, CC0).
const BRAND = {
  steam: "M11.98 0C5.68 0 .51 4.86.02 11.04l6.43 2.66c.55-.37 1.2-.59 1.92-.59h.19l2.86-4.14V8.9a4.53 4.53 0 1 1 4.52 4.53h-.1l-4.08 2.91v.16a3.4 3.4 0 0 1-6.72.67L.44 15.27A12 12 0 1 0 11.98 0zM7.54 18.21l-1.47-.61a2.55 2.55 0 1 0 1.42-3.34l1.52.63a1.88 1.88 0 1 1-1.47 3.32zm11.42-9.3a3.02 3.02 0 1 0-6.03 0 3.02 3.02 0 0 0 6.03 0zm-5.28 0a2.27 2.27 0 1 1 4.53 0 2.27 2.27 0 0 1-4.53 0z",
  discord: "M20.32 4.37a19.8 19.8 0 0 0-4.89-1.52.07.07 0 0 0-.08.04c-.21.38-.44.87-.61 1.25a18.27 18.27 0 0 0-5.49 0 12.64 12.64 0 0 0-.62-1.25.08.08 0 0 0-.08-.04 19.74 19.74 0 0 0-4.89 1.52.07.07 0 0 0-.03.03C.53 9.05-.32 13.58.1 18.06a.08.08 0 0 0 .03.05 19.9 19.9 0 0 0 5.99 3.03.08.08 0 0 0 .08-.03c.46-.63.87-1.3 1.23-1.99a.08.08 0 0 0-.04-.1 13.1 13.1 0 0 1-1.87-.9.08.08 0 0 1-.01-.12l.37-.3a.07.07 0 0 1 .08-.01c3.93 1.8 8.18 1.8 12.06 0a.07.07 0 0 1 .08.01l.37.3a.08.08 0 0 1-.01.12c-.6.35-1.22.65-1.87.9a.08.08 0 0 0-.04.1c.36.7.77 1.36 1.22 1.99a.08.08 0 0 0 .08.03 19.84 19.84 0 0 0 6.01-3.03.08.08 0 0 0 .03-.05c.5-5.18-.84-9.68-3.55-13.66a.06.06 0 0 0-.03-.03zM8.02 15.33c-1.18 0-2.16-1.09-2.16-2.42 0-1.33.96-2.42 2.16-2.42 1.21 0 2.18 1.1 2.16 2.42 0 1.33-.96 2.42-2.16 2.42zm7.97 0c-1.18 0-2.16-1.09-2.16-2.42 0-1.33.96-2.42 2.16-2.42 1.21 0 2.18 1.1 2.16 2.42 0 1.33-.95 2.42-2.16 2.42z",
  github: "M12 .3a12 12 0 0 0-3.8 23.38c.6.12.83-.26.83-.57L9 21.07c-3.34.72-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.08-.74.09-.73.09-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.83 2.8 1.3 3.49 1 .1-.78.42-1.31.76-1.61-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.14-.3-.54-1.52.1-3.18 0 0 1-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.28-1.55 3.29-1.23 3.29-1.23.64 1.66.24 2.88.12 3.18a4.65 4.65 0 0 1 1.23 3.22c0 4.61-2.8 5.63-5.48 5.92.42.36.81 1.1.81 2.22l-.01 3.29c0 .31.2.69.82.57A12 12 0 0 0 12 .3",
  // The collector's own server: a two-unit rack with its lights.
  server: "M4 3h16a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zm0 10h16a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1zm2.5 2.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zm0-10a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM11 6v2h7V6zm0 10v2h7v-2z",
  // Twitch and YouTube from the same source; news is a plain newspaper.
  twitch: "M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0L1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143l-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714Z",
  youtube: "M23.5 6.19a3.02 3.02 0 0 0-2.12-2.14C19.5 3.55 12 3.55 12 3.55s-7.5 0-9.38.5A3.02 3.02 0 0 0 .5 6.19C0 8.07 0 12 0 12s0 3.93.5 5.81a3.02 3.02 0 0 0 2.12 2.14c1.87.5 9.38.5 9.38.5s7.5 0 9.38-.5a3.02 3.02 0 0 0 2.12-2.14C24 15.93 24 12 24 12s0-3.93-.5-5.81zM9.55 15.57V8.43L15.82 12l-6.27 3.57z",
  news: "M4 4h13a1 1 0 0 1 1 1v1h2a1 1 0 0 1 1 1v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a1 1 0 0 1 1-1zm14 4v10a1 1 0 0 0 2 0V8zM6 7v4h5V7zm7 0v1.5h3V7zm0 2.5V11h3V9.5zM6 13v1.5h10V13zm0 3v1.5h10V16z",
  claude: "m4.7144 15.9555 4.7174-2.6471.079-.2307-.079-.1275h-.2307l-.7893-.0486-2.6956-.0729-2.3375-.0971-2.2646-.1214-.5707-.1215-.5343-.7042.0546-.3522.4797-.3218.686.0608 1.5179.1032 2.2767.1578 1.6514.0972 2.4468.255h.3886l.0546-.1579-.1336-.0971-.1032-.0972L6.973 9.8356l-2.55-1.6879-1.3356-.9714-.7225-.4918-.3643-.4614-.1578-1.0078.6557-.7225.8803.0607.2246.0607.8925.686 1.9064 1.4754 2.4893 1.8336.3643.3035.1457-.1032.0182-.0728-.164-.2733-1.3539-2.4467-1.445-2.4893-.6435-1.032-.17-.6194c-.0607-.255-.1032-.4674-.1032-.7285L6.287.1335 6.6997 0l.9957.1336.419.3642.6192 1.4147 1.0018 2.2282 1.5543 3.0296.4553.8985.2429.8318.091.255h.1579v-.1457l.1275-1.706.2368-2.0947.2307-2.6957.0789-.7589.3764-.9107.7468-.4918.5828.2793.4797.686-.0668.4433-.2853 1.8517-.5586 2.9021-.3643 1.9429h.2125l.2429-.2429.9835-1.3053 1.6514-2.0643.7286-.8196.85-.9046.5464-.4311h1.0321l.759 1.1293-.34 1.1657-1.0625 1.3478-.8804 1.1414-1.2628 1.7-.7893 1.36.0729.1093.1882-.0183 2.8535-.607 1.5421-.2794 1.8396-.3157.8318.3886.091.3946-.3278.8075-1.967.4857-2.3072.4614-3.4364.8136-.0425.0304.0486.0607 1.5482.1457.6618.0364h1.621l3.0175.2247.7892.522.4736.6376-.079.4857-1.2142.6193-1.6393-.3886-3.825-.9107-1.3113-.3279h-.1822v.1093l1.0929 1.0686 2.0035 1.8092 2.5075 2.3314.1275.5768-.3218.4554-.34-.0486-2.2039-1.6575-.85-.7468-1.9246-1.621h-.1275v.17l.4432.6496 2.3436 3.5214.1214 1.0807-.17.3521-.6071.2125-.6679-.1214-1.3721-1.9246L14.38 17.959l-1.1414-1.9428-.1397.079-.674 7.2552-.3156.3703-.7286.2793-.6071-.4614-.3218-.7468.3218-1.4753.3886-1.9246.3157-1.53.2853-1.9004.17-.6314-.0121-.0425-.1397.0182-1.4328 1.9672-2.1796 2.9446-1.7243 1.8456-.4128.164-.7164-.3704.0667-.6618.4008-.5889 2.386-3.0357 1.4389-1.882.929-1.0868-.0062-.1579h-.0546l-6.3385 4.1164-1.1293.1457-.4857-.4554.0608-.7467.2307-.2429 1.9064-1.3114Z",
};

// The services each run uses (feedback/status.py): what they're for, what their "last" time means,
// and where a problem is fixed. GitHub (collecting and storing the data) is checked from here.
const SERVICES = {
  steam: ["Steam", "Reviews, players in game, store pages and update posts", "no new data yet", "https://github.com/fourgames/website/actions/workflows/feedback.yml", "See the runs"],
  forums: ["Discussions", "Threads, replies and comments on your announcements", "no new posts yet", "https://github.com/fourgames/website/actions/workflows/feedback.yml", "See the runs"],
  sales: ["Sales", "Revenue, units, refunds and countries per day, hourly (feedback/sales.py)", "no sales data yet", "https://github.com/fourgames/website/settings/secrets/actions", "GitHub secrets", "https://partner.steamgames.com/pub/groups/"],
  wishlists: ["Wishlists", "Wishlist adds, deletes and purchases per day, by country, language and platform, hourly (feedback/wishlists.py)", "no wishlist data yet", "https://github.com/fourgames/website/settings/secrets/actions", "GitHub secrets", "https://partner.steamgames.com/pub/groups/"],
  refunds: ["Refund notes", "What players wrote when refunding, read daily from Steamworks by a task on your Mac (feedback/refunds.js)", "no notes read yet", "https://partner.steampowered.com/package/steam/", "Steamworks"],
  claude: ["Claude", "Translates posts, sorts them into bugs and ideas, matches patch notes", "nothing sorted yet", "https://platform.claude.com/settings/billing", "Add credit"],
  discord: ["Discord", "Pings you for new negative reviews and bug reports, urgent issues, flipped reviews and shared complaints", "no alerts sent yet", "https://github.com/fourgames/website/settings/secrets/actions", "GitHub secrets"],
  announce: ["Announcements", "Posts your new YouTube videos and your YouTube and Twitch streams in Discord's announcements channel, checked every 5 min (feedback/announce.py)", "nothing announced yet", "https://github.com/fourgames/website/actions/workflows/feedback.yml", "See the runs"],
  // Media (feedback/media.py). The last entry: where the key a missing secret needs is made.
  twitch: ["Twitch", "Who's streaming your games right now, checked every 5 min", "no streams yet", "https://github.com/fourgames/website/settings/secrets/actions", "GitHub secrets", "https://dev.twitch.tv/console/apps"],
  youtube: ["YouTube", "New videos about your games, about hourly", "no videos yet", "https://github.com/fourgames/website/settings/secrets/actions", "GitHub secrets", "https://console.cloud.google.com/apis/library/youtube.googleapis.com"],
  transcripts: ["Transcripts", "What's said in each video, for Claude's review of it", "no videos reviewed yet", "https://github.com/fourgames/website/actions/workflows/feedback.yml", "See the runs"],
  news: ["News", "Articles about your games on Google News, and articles, Reddit threads, web pages and download copies from your Google Alerts", "nothing found yet", "https://github.com/fourgames/website/actions/workflows/feedback.yml", "See the runs", "https://www.google.com/alerts"],
  github: ["GitHub", "Runs it all every 5 min, saves the data, rebuilds the site on store changes", "no changes yet", "https://github.com/fourgames/website/actions/workflows/feedback.yml", "See the runs"],
};
// Accounts the services rely on but nothing here checks: links under the cards.
const ACCOUNTS = [
  ["Strato", "https://www.strato.se/apps/CustomerService", "Server, domain and email"],
  ["Strato Webmail", "https://webmail.strato.com/", "The company inbox"],
];
// The GitHub card's name, text and link while the collector runs on the server instead of the workflow.
const ON_SERVER = ["Server", "Runs it all every 5 min on the server, saves the data to GitHub, rebuilds the site on store changes", "https://github.com/fourgames/website/blob/main/server/README.md", "Server setup"];

// Whether the collector works: from the server's status file while it's fresh (a run every 5 min),
// otherwise from the workflow runs (`checks`), as before the switch-over. A stale server file with no
// workflow running means the server's loop stopped. `t`: now, in seconds.
const SERVER_STALE = 15 * 60;
function collector(checks, server, t) {
  if (server && t - server.lastRunAt < SERVER_STALE) {
    return { onServer: true, ok: !!server.lastRunOk, message: server.lastRunOk ? null : "The last run on the server failed.", since: server.lastRunAt };
  }
  if (server && !checks?.running) {
    return { onServer: true, ok: false, message: "The collector on the server stopped: no run for over 15 min.", since: server.lastRunAt };
  }
  return {
    ok: checks ? checks.running || checks.ok : undefined,
    message: checks && !checks.running && !checks.ok ? "The collecting workflow stopped with an error." : null,
    since: checks?.at,
  };
}

// ---------------------------------------------------------------------------
// What Claude costs. feedback/run.py counts every call's tokens per game, per day and per task
// (record_usage) and, once, estimates the time before counting started from the saved posts
// (estimate_past_usage); each game's summary is in index.json. The cost is estimated from the
// token counts at list price, which matches the bill when the collector is all that uses the key.
// Your credit: set once from the billing page (data/credit.json: {at, spent, free: {left, until,
// name}, own, onlyFree}, see feedback/billing.py). Each run works out what's left (index.json
// claudeBilling): from Anthropic's real cost per product when the collector has an admin key, else
// from its own count. Free credit goes first; Claude pauses before it would use your own.
// ---------------------------------------------------------------------------

const TASKS = { sort: "Sorting posts", translate: "Translating your posts", patch: "Checking patch notes and your fixes", merge: "Merging duplicates", reply: "Drafting replies" };
const fmtTokens = (n) => n < 1000 ? String(Math.round(n)) : n < 1e6 ? `${Math.round(n / 1000)}k` : `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)}M`;
const fmtCost = (usd) => usd > 0 && usd < 0.01 ? "< $0.01" : `$${usd.toFixed(2)}`;
const isoDay = (t) => new Date(t * 1000).toISOString().slice(0, 10);
const claudeGames = () => [...(state.index?.games || []), ...researchGames()].filter((g) => g.claude);

// Cost per day, counted and estimated, for one game's summary or all of them.
function costDays(list = claudeGames().map((g) => g.claude)) {
  const days = {};
  for (const c of list) {
    for (const [d, v] of Object.entries(c.days || {})) (days[d] ||= { counted: 0, past: 0 }).counted += v;
    for (const [d, v] of Object.entries(c.past?.days || {})) (days[d] ||= { counted: 0, past: 0 }).past += v;
  }
  return days;
}
const totalCost = (c) => (c.cost || 0) + (c.past?.cost || 0);
const monthCost = (days) => Object.entries(days).filter(([d]) => d.startsWith(isoDay(now()).slice(0, 7))).reduce((n, [, v]) => n + v.counted + v.past, 0);
// The average day over the last two weeks (or since the first day with any cost, if sooner).
function dailyRate(days) {
  const first = Object.keys(days).sort()[0];
  if (!first) return 0;
  const span = Math.min(14, Math.max(1, Math.round((now() - Date.parse(first) / 1000) / DAY) + 1));
  const from = isoDay(now() - (span - 1) * DAY);
  return Object.entries(days).filter(([d]) => d >= from).reduce((n, [, v]) => n + v.counted + v.past, 0) / span;
}
// What's left: the last run's numbers for the credit you last set, or until the next run, an estimate
// from the collector's own count, free credit first.
function billing() {
  const c = state.credit;
  if (!c) return null;
  const b = state.index?.claudeBilling;
  if (b && b.creditAt === c.at) return b;
  const counted = claudeGames().reduce((n, g) => n + (g.claude.cost || 0), 0);
  const used = Math.max(counted - (c.spent || 0), 0);
  if (!("own" in c)) return { source: "estimate", free: null, own: { left: c.balance - used, spent: used }, paused: null };
  const free = c.free ? { ...c.free, left: now() >= c.free.until ? 0 : Math.max(c.free.left - used, 0) } : null;
  const overflow = c.free ? Math.max(used - c.free.left, 0) : used;
  return { source: "estimate", free, own: { left: c.own - overflow, spent: overflow }, paused: null };
}
// The money Claude spends next: the free credit while there is one, else your own.
function creditLeft() {
  const b = billing();
  return !b ? null : b.free && now() < b.free.until ? b.free.left : b.own.left;
}
function lasts(left, rate) {
  if (!rate) return null;
  const days = left / rate;
  return days < 1 ? "runs out today" : days < 14 ? `lasts about ${plural(Math.round(days), "day")}` : days < 120 ? `lasts about ${plural(Math.round(days / 7), "week")}` : "lasts months";
}

// Under a game's name: what Claude has cost for it.
function gameCost(c) {
  if (!c) return null;
  const days = costDays([c]);
  const estimated = c.past?.cost ? ` Includes ≈ ${fmtCost(c.past.cost)} estimated for the time before counting started${c.since ? ` (${fmtDate(c.since)})` : ""}.` : "";
  return h("div.usage", { title: `${plural((c.calls || 0) + (c.past?.calls || 0), "Claude call")}, estimated at list price.${estimated}` },
    `Claude: ${fmtCost(totalCost(c))} total · ${fmtCost(monthCost(days))} this month · ${fmtTokens((c.input || 0) + (c.past?.input || 0))} tokens in, ${fmtTokens((c.output || 0) + (c.past?.output || 0))} out`);
}

// In the Claude card: free credit left and when it expires, your own credit, and what it's cost.
function claudeCard() {
  const days = costDays();
  const b = billing();
  const source = b?.source === "anthropic"
    ? `Anthropic's real cost for everything on your account${b.refreshedAt ? `, complete to ${fmtDateTime(b.refreshedAt)}` : ""}, plus what the collector counted since.`
    : "Estimated from what the feedback collector counted. Add an admin key (ANTHROPIC_ADMIN_KEY) for the real cost of everything on your account.";
  const lines = [];
  if (!b) lines.push(h("button.linkish", { type: "button", onclick: setCredit }, "Set your credit to see what's left"));
  else {
    if (b.paused) lines.push(h("div.svc-credit.low", h("b", "Paused: "), "free credit used up, your own is untouched"));
    if (b.free) {
      const left = Math.max(b.free.left, 0), rate = lasts(left, dailyRate(days));
      lines.push(h(`div.svc-credit${left < 2 ? ".low" : ""}`, { title: source }, h("b", `≈ ${fmtCost(left)} free`),
        now() >= b.free.until ? " · expired" : ` · expires ${fmtShort(b.free.until)}`, rate && now() < b.free.until ? ` · ${rate}` : ""));
    }
    const ownLeft = Math.max(b.own.left, 0), ownRate = !b.free && lasts(ownLeft, dailyRate(days));
    lines.push(h(`div.svc-credit${b.own.spent >= 0.01 && b.free ? ".low" : ""}`, { title: source }, b.free ? "Your own: " : "", h("b", `≈ ${fmtCost(ownLeft)}${b.free ? "" : " left"}`),
      b.free && b.own.spent >= 0.01 ? ` · ${fmtCost(b.own.spent)} used` : ownRate ? ` · ${ownRate}` : ""));
  }
  return h("div.svc-cost", ...lines,
    claudeGames().length ? h("div", `${fmtCost(monthCost(days))} this month · ${fmtCost(claudeGames().reduce((n, g) => n + totalCost(g.claude), 0))} total`) : null,
    claudeGames().length ? h("span.kpi-more.svc-more", state.costsOpen ? "Hide chart ▴" : "Chart ▾") : null);
}

function setCredit() {
  const b = billing(), c = state.credit || {};
  const money = (value, placeholder) => h("input.dlg-input", { type: "number", min: "0", step: "0.01", placeholder, value: value != null ? Math.max(value, 0).toFixed(2) : null });
  const free = money(b?.free?.left, "87.51");
  const day = (t) => { const d = new Date(t * 1000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const until = h("input.dlg-input", { type: "date", value: b?.free ? day(b.free.until) : null });
  const own = money(b?.own.left, "4.14");
  const onlyFree = h("input", { type: "checkbox", checked: c.onlyFree !== false });
  formDialog("Your Claude credit", [
    h("p", "Copy these from your ", h("a", { href: "https://platform.claude.com/settings/billing", target: "_blank", rel: "noopener" }, "billing page ↗"), " once. After that the dashboard keeps count by itself; set them again only when you top up or get new free credit."),
    h("label.dlg-label", "Free credit left ($), the promotional credit", free),
    h("label.dlg-label", "Free credit expires on", until),
    h("label.dlg-label", "Your own credit ($), the balance you paid for", own),
    h("label.dlg-check", onlyFree, " Only use free credit: pause Claude before it spends your own"),
  ], "Save", () => {
    const left = free.value === "" ? null : Number(free.value), mine = Number(own.value || 0);
    if (left != null && !(left >= 0)) throw new Error("Enter the free credit like 87.51, or leave it empty.");
    if (left != null && !until.value) throw new Error("Enter when the free credit expires.");
    if (!(mine >= 0)) throw new Error("Enter your own credit like 4.14.");
    // The start of that day, your time: the billing page's expiry is early that morning.
    const expires = left != null ? Math.floor(new Date(`${until.value}T00:00`).getTime() / 1000) : null;
    return { free: left != null ? { left, until: expires, name: c.free?.name || "Promotional credit" } : null, own: mine, onlyFree: onlyFree.checked };
  }).then((v) => {
    if (v == null) return;
    const spent = claudeGames().reduce((n, g) => n + (g.claude.cost || 0), 0);
    saveData("credit", "credit.json", () => ({ at: now(), spent: Math.round(spent * 1e6) / 1e6, ...v }),
      `Feedback: Claude credit${v.free ? ` $${v.free.left.toFixed(2)} free +` : ""} $${v.own.toFixed(2)} own [skip ci]`, "Credit saved");
  });
}

// Under the service cards: cost per day for the last 30 days, and per game and task.
function costPanel() {
  const days = costDays();
  const n = 30;
  const list = Array.from({ length: n }, (_, k) => { const d = isoDay(now() - (n - 1 - k) * DAY); return { d, ...(days[d] || { counted: 0, past: 0 }) }; });
  const max = Math.max(0.01, ...list.map((x) => x.counted + x.past));
  const W = 600, H = 120, bw = W / n;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: "none", class: "cost-chart", role: "img", "aria-label": "Claude cost per day, last 30 days" });
  list.forEach((x, k) => {
    const hp = (x.past / max) * H, hc = (x.counted / max) * H;
    const g = svgEl("g");
    const title = svgEl("title");
    title.textContent = `${x.d}: ${fmtCost(x.counted + x.past)}${x.past ? ` (≈ ${fmtCost(x.past)} estimated)` : ""}`;
    g.append(title, svgEl("rect", { x: k * bw + 1, y: 0, width: bw - 2, height: H, class: "cost-hit" }));
    if (hp) g.append(svgEl("rect", { x: k * bw + 2, y: H - hp - hc, width: bw - 4, height: hp, class: "cost-past", rx: 2 }));
    if (hc) g.append(svgEl("rect", { x: k * bw + 2, y: H - hc, width: bw - 4, height: hc, class: "cost-bar", rx: 2 }));
    svg.append(g);
  });
  const rate = dailyRate(days);
  const stat = (label, value) => h("div.cost-stat", h("b", value), h("span", label));
  const games = claudeGames().slice().sort((a, b) => totalCost(b.claude) - totalCost(a.claude));
  const row = (g) => {
    const c = g.claude;
    const tasks = {};
    for (const src of [c.tasks || {}, c.past?.tasks || {}]) for (const [t, v] of Object.entries(src)) tasks[t] = (tasks[t] || 0) + v;
    return h("div.cost-game",
      h("div.cost-game-head", h("b", g.name), h("span", `${fmtCost(totalCost(c))} total · ${fmtCost(monthCost(costDays([c])))} this month`)),
      h("div.cost-tasks", ...Object.entries(tasks).sort((a, b) => b[1] - a[1]).map(([t, v]) => h("span", `${TASKS[t] || t} ${fmtCost(v)}`))));
  };
  const left = creditLeft();
  return h("section.cost-panel",
    h("div.cost-stats",
      stat("today", fmtCost((days[isoDay(now())]?.counted || 0) + (days[isoDay(now())]?.past || 0))),
      stat("a day, on average", fmtCost(rate)),
      stat("this month", fmtCost(monthCost(days))),
      left != null ? stat(lasts(Math.max(left, 0), rate) || "left", `≈ ${fmtCost(Math.max(left, 0))}`) : null),
    svg,
    h("div.cost-axis", h("span", fmtShort(Date.parse(list[0].d) / 1000)), h("span", "today")),
    h("p.cost-note", h("span.cost-key"), " counted  ", h("span.cost-key.past"), " estimated for the time before counting started (on the low side: it can't see posts sorted twice or failed calls)"),
    ...games.map(row),
    h("div.actions", h("button.btn", { type: "button", onclick: setCredit }, left == null ? "Set your credit" : "Update your credit"),
      h("a.btn.link-btn", { href: "https://platform.claude.com/settings/billing", target: "_blank", rel: "noopener" }, "Billing ↗")));
}

// In the page header: a card per service, saying whether it works and when it last did something.
function renderStatus() {
  const el = document.getElementById("fb-status");
  if (!el || !state.index) return;
  // A team member without "Services and status" gets a calmer page: no service cards at all.
  if (!can("status")) return el.replaceChildren();
  const status = { ...(state.index.status || {}) };
  // GitHub's state comes from the server's status file or the workflow runs (unknown when its API
  // limit is used up; see collector); its last change from the data itself, or the newest data commit.
  // The last known run state is kept for an hour, so a page load during GitHub's hourly API limit
  // still shows it.
  if (state.checks) store.set("checks", JSON.stringify({ ...state.checks, seen: now() }));
  let kept = null;
  try { kept = JSON.parse(store.get("checks")); } catch {}
  const checks = state.checks || (kept && now() - kept.seen < 3600 ? kept : null);
  status.github = {
    // Judged as of when the server's file was read, not now: in a background tab or after the Mac
    // slept, the browser holds back the 5-minute refresh while the minute clock still redraws, and
    // a status read 20 minutes ago would look like the server stopped.
    ...collector(checks, state.server, state.serverAt || now()),
    active: Math.max(state.index.changedAt || 0, state.dataChanged || 0) || null,
    activeWhat: "data changed",
  };
  const kindOf = (key) => { const s = status[key]; return !s || s.ok === undefined ? "idle" : s.ok ? "ok" : "bad"; };
  const brandMark = (key) => {
    const mark = svgEl("svg", { viewBox: "0 0 24 24", class: "svc-mark", "aria-hidden": "true", fill: "currentColor" });
    mark.append(svgEl("path", { d: BRAND[key === "forums" || key === "sales" || key === "wishlists" || key === "refunds" ? "steam" : key === "transcripts" ? "youtube" : key === "announce" ? "discord" : key], "fill-rule": key === "news" || key === "server" ? "evenodd" : "nonzero" }));
    return mark;
  };
  const STATE = { ok: "Working", bad: "Needs attention", idle: "Unknown" };
  // Folded into one line while everything works (they're mostly a distraction then); open by
  // themselves when anything needs attention, or when you've opened them (remembered).
  const keys = Object.keys(SERVICES);
  const bad = keys.filter((k) => kindOf(k) === "bad");
  const open = bad.length > 0 || store.get("statusOpen") === "1";
  const toggleAll = () => {
    store.set("statusOpen", open ? "0" : "1");
    if (open) state.costsOpen = false;
    renderStatus();
  };
  if (!open) {
    const working = keys.filter((k) => kindOf(k) === "ok").length;
    const unknown = keys.filter((k) => kindOf(k) === "idle").map((k) => SERVICES[k][0]);
    el.replaceChildren(h("button.svc-bar", { type: "button", "aria-expanded": "false", onclick: toggleAll },
      h("span.svc-bar-items", ...keys.map((k) => h(`span.svc-chip.svc-${kindOf(k)}`, { title: `${SERVICES[k][0]}: ${STATE[kindOf(k)]}` }, brandMark(k), h("span.svc-dot")))),
      h("span.svc-bar-note", working === keys.length ? `All ${keys.length} working` : `${working} of ${keys.length} working${unknown.length ? ` · ${unknown.join(", ")} unknown` : ""}`,
        status.github.active ? ` · data changed ${ago(status.github.active)}` : ""),
      h("span.svc-bar-more", "Details ▾")));
    return;
  }
  const card = ([key, [name, what, none, href, action, keyPage]]) => {
    const s = status[key];
    const kind = kindOf(key);
    // Out of credit is the one with a fix behind a button; other services link to where they're fixed.
    // The GitHub card while the collector runs on the server: says so, and links to its setup.
    const onServer = key === "github" && s?.onServer;
    const fix = key === "claude" && s && !/credit/i.test(s.message || "") ? ["https://platform.claude.com/settings/keys", "API keys"] : onServer ? ON_SERVER.slice(2) : [href, action];
    const mark = brandMark(onServer ? "server" : key);
    // A card: mark, name and state; what it does; and at the bottom (so every card lines up) what it
    // last did and when. Problems get their message and fix below that.
    // The Claude card opens its cost chart below, like the players and reviews cards do theirs.
    const opens = key === "claude" && claudeGames().length;
    const toggle = (e) => {
      if (e.type === "keydown" && e.key !== "Enter" && e.key !== " ") return;
      if (e.target.closest("a, button")) return;
      e.preventDefault();
      state.costsOpen = !state.costsOpen;
      renderStatus();
    };
    return h(`div.svc.svc-${kind}${opens ? ".svc-open" : ""}`, opens ? { role: "button", tabindex: "0", "aria-expanded": String(!!state.costsOpen), onclick: toggle, onkeydown: toggle } : null,
      h("div.svc-head", mark, h("b", onServer ? ON_SERVER[0] : name),
        h("span.svc-state", h("span.svc-dot"), STATE[kind])),
      h("div.svc-what", onServer ? ON_SERVER[1] : what),
      key === "claude" ? claudeCard() : null,
      key === "github" ? siteBuilt() : null,
      h("div.svc-last", s?.active ? `${s.activeWhat || "last activity"} ${ago(s.active)}` : none),
      key === "github" && kind === "idle" ? h("div.svc-msg", "GitHub's hourly request limit is used up; back within the hour.") : null,
      kind === "bad" ? h("div.svc-msg", s.message || "Failed.", s.since ? h("span.svc-since", ` · since ${ago(s.since)}`) : null) : null,
      // A missing key: where to make it, then where to add it.
      kind === "bad" && keyPage && /secret/i.test(s.message || "") ? h("a.btn.svc-fix", { href: keyPage, target: "_blank", rel: "noopener" }, "Get a key ↗") : null,
      kind === "bad" ? h("a.btn.primary.svc-fix", { href: fix[0], target: "_blank", rel: "noopener" }, fix[1], " ↗") : null);
  };
  el.replaceChildren(...[
    bad.length ? null : h("div.svc-top", h("button.linkish", { type: "button", "aria-expanded": "true", onclick: toggleAll }, "Hide details ▴")),
    h("div.svc-grid", ...Object.entries(SERVICES).map(card)),
    h("div.svc-links", "Accounts: ", ...ACCOUNTS.flatMap(([name, href, what], i) => [i ? " · " : null, h("a", { href, target: "_blank", rel: "noopener", title: what }, name, " ↗")].filter(Boolean))),
    state.costsOpen && claudeGames().length ? costPanel() : null,
  ].filter(Boolean));
}

// When the site you're looking at was built, and whether a newer deploy is running, failed or is
// already live (then a reload shows it). Handy after pushing a change to this dashboard.
const BUILT = typeof __BUILD_TIME__ === "undefined" ? null : __BUILD_TIME__;
const BUILT_SHA = typeof __BUILD_SHA__ === "undefined" ? "" : __BUILD_SHA__;
function siteBuilt() {
  const d = state.deploy;
  const link = (text) => d?.url ? h("a", { href: d.url, target: "_blank", rel: "noopener" }, text) : text;
  const line = [BUILT ? `site built ${ago(BUILT)}` : "site built just now (dev server)"];
  if (d?.running) line.push(" · ", link("rebuilding now…"));
  else if (d && !d.ok) line.push(" · ", h("span.svc-warn", link("last rebuild failed")));
  else if (d && BUILT_SHA && d.sha !== BUILT_SHA && d.at > (BUILT || 0))
    line.push(" · ", h("button.linkish", { type: "button", onclick: () => location.reload() }, "newer version live: reload"));
  return h("div.svc-built", { title: BUILT_SHA ? `This page is commit ${BUILT_SHA}` : "" }, ...line);
}

// Released games first, newest release on top; then coming-soon games, soonest first.
// One list: the game with the newest player post on top (newest release breaks ties).
function orderedGames() {
  return [...(state.index.games || [])].sort((a, b) => (b.lastPost || 0) - (a.lastPost || 0) || (b.released || 0) - (a.released || 0));
}

// Research games: other studios' games you add to learn from (feedback/run.py: research_run),
// saved in research.json in the data repo ({appId: {at, name, group?}}). The collector reads and sorts every
// review and thread like your own games' (up to a Claude cost cap each), without alerts or replies.
// A group (a studio, say) lists its games under their own heading. Adding one needs the
// owner's sign-in, like every save.
const RESEARCH_PATH = "research.json";
const researchGames = () => {
  const collected = new Map((state.index?.research || []).map((g) => [g.appId, g]));
  // A game you just added shows at once, until the collector has looked it up.
  return Object.entries(state.research || {}).map(([appId, w]) => ({ ...(collected.get(Number(appId)) || { appId: Number(appId), name: w.name || `App ${appId}`, research: true, added: w.at }), group: w.group || null, paused: !!w.paused }))
    .sort((a, b) => (a.group || "").localeCompare(b.group || "") || a.name.localeCompare(b.name));
};
const metaOf = (appId) => [...(state.index.games || []), ...researchGames()].find((g) => g.appId === appId);
const isResearch = () => !!state.game?.meta?.research;
// Only these views mean anything for someone else's game.
const RESEARCH_TABS = ["issues", "suggestions", "loved", "feed", "updates", "achievements"];

function researchStatus(g) {
  const left = g.skipped ? ` · ${fmtNum(g.skipped)} left out (${RESEARCH_PER_MONTH} a month are sorted)` : "";
  return researchState(g) + left;
}

// feedback/run.py RESEARCH_PER_MONTH
const RESEARCH_PER_MONTH = 200;

function researchState(g) {
  if (g.paused) return g.pending ? `past research · ${fmtNum(g.pending)} posts not sorted` : "past research";
  if (g.added && !g.status) return "added: read on the next run (within 5 min)";
  if (g.capped) return `stopped at the Claude cap · ${fmtNum(g.pending)} posts not sorted`;
  if (g.pending) return `sorting: ${fmtNum(g.pending)} posts to go${g.sorting ? ` · ${fmtNum(g.sorting)} with Claude now` : ""}`;
  return g.lastPost ? `last player post ${ago(g.lastPost)}` : "no player posts yet";
}

function askResearch() {
  const input = h("input.dlg-input", { type: "text", required: true, placeholder: "https://store.steampowered.com/app/678800/… or 678800", spellcheck: "false" });
  const groups = [...new Set(Object.values(state.research || {}).map((w) => w.group).filter(Boolean))];
  const group = h("input.dlg-input", { type: "text", placeholder: "none", list: "fb-research-groups" });
  formDialog("Add a research game", [
    h("p", "Every review and discussion thread of the game is read and sorted by Claude into bugs, ideas and what players love, like your own games. A big game's first sort costs a few dollars of Claude credit (it stops at $40 per game)."),
    h("label.dlg-label", "Store link or app id", input),
    h("label.dlg-label", "Group (optional, e.g. a studio: listed under its own heading)", group, h("datalist", { id: "fb-research-groups" }, ...groups.map((g) => h("option", { value: g }))))], "Add", () => {
    const m = input.value.trim().match(/\/app\/(\d+)(?:\/([^/?#]+))?/) || input.value.trim().match(/^(\d+)$/);
    if (!m) throw new Error("Paste the game's Steam store link, or its app id (the number in the link).");
    const appId = Number(m[1]);
    if ((state.index.games || []).some((g) => g.appId === appId)) throw new Error("That's one of your own games.");
    if (state.research?.[appId]) throw new Error("That game is already on the list.");
    let name = null;
    try { name = m[2] ? decodeURIComponent(m[2]).replace(/_/g, " ") : null; } catch {}
    return { appId, name, group: group.value.trim() || undefined };
  }).then((got) => got && setResearch(got.appId, { name: got.name, at: now(), group: got.group }, "Added: read on the next run"));
}

// Market section 7: pause or resume niche sorting, or set its spend cap or model (server/steamdata/niches.py auto
// reads niches.json from the data repo every 10 minutes and stops before it sends anything more).
function setNiches(fields, done) {
  const what = "paused" in fields ? (fields.paused ? "paused" : "resumed") : "model" in fields ? `model ${fields.model}` : `cap $${fields.capUsd}`;
  saveData("niches", "niches.json", (data) => ({ ...data, ...fields, at: now() }), `Market niches: ${what} [skip ci]`, done);
}

function setResearch(appId, fields, done) {
  saveData("research", RESEARCH_PATH, (data) => {
    if (fields) data[appId] = { ...(data[appId] || {}), ...fields };
    else delete data[appId];
    return data;
  }, `Feedback: research game ${appId} ${fields ? ("paused" in fields ? (fields.paused ? "paused" : "resumed") : "added") : "removed"} [skip ci]`, done);
}

function renderGames() {
  const games = orderedGames();
  const research = researchGames();
  const players = (g) => g.lastPost ? `last player post ${ago(g.lastPost)}` : g.status === "upcoming" ? "coming soon, no player posts yet" : "no player posts yet";
  const sub = (g) => players(g) + (g.lastDevPost > (g.lastPost || 0) ? ` · you posted ${ago(g.lastDevPost)}` : "");
  const item = (g) => h("button.g-item", { type: "button", title: g.name, "aria-current": String(!state.home && state.game?.appId === g.appId), onclick: () => pickGame(g.appId) },
    g.capsule ? h("img.g-thumb", { src: g.capsule, alt: "", loading: "lazy" }) : h("span.g-thumb"),
    h("span.g-name", g.name, h("span.g-sub", sub(g))));
  const home = () => h("button.g-item", { type: "button", "aria-current": String(state.home), onclick: pickHome },
    h("span.g-thumb.g-all", "All"), h("span.g-name", "All games", h("span.g-sub", "needs attention and every post")));
  const data = () => h("button.g-item", { type: "button", "aria-current": String(!!state.gameData), onclick: pickGameData },
    h("span.g-thumb.g-all", "Data"), h("span.g-name", "Game data", h("span.g-sub", "players' sessions, for replays")));
  const uptime = () => h("button.g-item", { type: "button", "aria-current": String(!!state.uptime), onclick: pickUptime },
    h("span.g-thumb.g-all", "Up"), h("span.g-name", "Status", h("span.g-sub", "whether the site, server and bots run")));
  const market = () => h("button.g-item", { type: "button", "aria-current": String(!!state.market), onclick: pickMarket },
    h("span.g-thumb.g-all", "Mkt"), h("span.g-name", "Market", h("span.g-sub", "all of Steam: trends, gaps, Godot games")));
  const creators = () => h("button.g-item", { type: "button", "aria-current": String(!!state.creators), onclick: pickCreators },
    h("span.g-thumb.g-all", "YT"), h("span.g-name", "Creators", h("span.g-sub", "YouTubers who play games like ours, with emails")));
  const researchItem = (g) => h("button.g-item", { type: "button", title: g.name, "aria-current": String(!state.home && state.game?.appId === g.appId), onclick: () => pickGame(g.appId) },
    g.capsule ? h("img.g-thumb", { src: g.capsule, alt: "", loading: "lazy" }) : h("span.g-thumb"),
    h("span.g-name", g.name, h("span.g-sub", g.paused ? pastSub(g) : researchStatus(g))));
  // Under "Past research" the heading already says so: the studio and how recent its posts are.
  const pastSub = (g) => [g.group, g.lastPost ? `last player post ${ago(g.lastPost)}` : null].filter(Boolean).join(" · ") || "not collected now";
  // Adding a research game is a save every game shares: not for someone limited to some games.
  const add = () => state.allowedGames != null || !can("edit") || VIEW_AS ? null : h("button.g-item.g-add", { type: "button", onclick: askResearch }, h("span.g-thumb.g-all", "+"), h("span.g-name", "Add a research game", h("span.g-sub", "another studio's game, to learn from")));
  // Active research: ungrouped games under "Research", then each group under its own heading.
  // Past research (paused: no longer collected) folds away under its own heading below.
  const active = research.filter((g) => !g.paused), past = research.filter((g) => g.paused);
  const groups = [...new Set(active.map((g) => g.group))].sort((a, b) => (a || "").localeCompare(b || ""));
  const pastOpen = past.some((g) => !state.home && state.game?.appId === g.appId);
  // Status and Market aren't about one of your games, so they get their own card above the games.
  const mkt = can("market") ? market() : null, crs = can("creators") ? creators() : null, dat = can("gamedata") ? data() : null;
  const up = can("status") ? uptime() : null;
  const studio = [up, mkt, crs].filter(Boolean);
  document.getElementById("fb-studio-side").replaceChildren(...(studio.length ? [h("div.side-label", "Studio"), ...studio] : []));
  document.getElementById("fb-studio-side").hidden = !studio.length;
  // A team member with no games shared: no Games card at all.
  const anyGames = games.length || research.length;
  document.getElementById("fb-games-side").replaceChildren(...(anyGames ? [h("div.side-label", "Games"), home(), dat, ...games.map(item)].filter(Boolean) : []));
  document.getElementById("fb-games-side").hidden = !anyGames;
  // Research games go in their own card at the bottom, under the views.
  document.getElementById("fb-research-side").replaceChildren(
    ...groups.flatMap((name) => [h("div.side-label", name ? `Research · ${name}` : "Research"), ...active.filter((g) => g.group === name).map(researchItem)]),
    ...[!active.length && past.length ? h("div.side-label", "Research") : null, add(), past.length ? h("details.side-past", pastOpen ? { open: true } : null,
      h("summary.side-label", `Past research (${past.length})`), ...past.map(researchItem)) : null].filter(Boolean));
  document.getElementById("fb-research-side").hidden = !document.getElementById("fb-research-side").childNodes.length;
  document.getElementById("fb-games-strip").replaceChildren(...[can("status") ? uptime() : null, can("market") ? market() : null, can("creators") ? creators() : null, anyGames ? home() : null, anyGames && can("gamedata") ? data() : null, ...games.map(item), ...active.map(researchItem), add(), ...past.map(researchItem)].filter(Boolean));
}

async function pickGame(appId) {
  store.set("app", appId);
  state.picked = appId;
  state.home = false;
  state.gameData = false;
  state.uptime = false;
  state.market = false;
  state.creators = false;
  const meta = metaOf(appId);
  if (!state.games[appId]) {
    // A research game's file can be tens of MB: say which game is coming instead of leaving the last
    // one's header up, and drop it if another game was picked meanwhile.
    document.getElementById("fb-title").textContent = meta.name || "";
    document.getElementById("fb-stats").replaceChildren();
    showView();
    document.getElementById("fb-view").replaceChildren(h("p.empty", `Loading ${meta.name || "the game"}…${meta.research ? " (a research game has every post, so this can take a few seconds)" : ""}`));
    try {
      const data = await getGame(appId);
      state.games[appId] = data;
      if (state.picked !== appId || state.home) return;
    } catch (e) {
      if (state.picked !== appId || state.home) return;
      state.game = { appId, meta, items: {}, issues: {}, players: [], releases: [], reviewTotals: {} };
      render();
      document.getElementById("fb-view").replaceChildren(h("p.empty", "No data for this game yet."));
      return;
    }
  }
  state.game = { ...state.games[appId], meta };
  render();
}

// The public status page (server/status-page, status.fourgames.se), shown here as it is: its checks
// run in the page itself, so there's one status page to keep up, not two.
const STATUS_PAGE = "https://status.fourgames.se/";
function pickUptime() {
  store.set("app", "status");
  state.home = false;
  state.gameData = false;
  state.game = null;
  state.picked = null;
  state.uptime = true;
  state.market = false;
  state.creators = false;
  render();
}

// Market: all of Steam, from the server's collector (server/steamdata); its own file,
// market-merged.js, loaded the first time it opens.
let marketModule = null;
let marketEl = null;  // the Market page once built (render)
async function loadMarketModule() {
  marketModule ??= await import("./market-merged.js");
}
async function pickMarket() {
  store.set("app", "market");
  state.home = false;
  state.gameData = false;
  state.uptime = false;
  state.game = null;
  state.picked = null;
  state.market = true;
  state.creators = false;
  await loadMarketModule();
  if (state.market) render();
}
// Creators: the YouTube creators the server found (server/creators), with emails and the best ones
// for each of our games; its own file, creators.js, loaded the first time it opens.
let creatorsModule = null;
async function pickCreators() {
  store.set("app", "creators");
  state.home = false;
  state.gameData = false;
  state.uptime = false;
  state.market = false;
  state.game = null;
  state.picked = null;
  state.creators = true;
  creatorsModule ??= await import("./creators.js");
  if (state.creators) render();
}
// Our own games' revenue so far, for the Market page to check its estimate against: Steamworks' net
// (after refunds and VAT, before Steam's cut) × 0.7, so it means the same as the market's estimate.
// sales.json has every day with a sale since each game launched (feedback/sales.py).
function ownSales() {
  const out = {};
  for (const apps of Object.values(state.sales?.days || {}))
    for (const [id, t] of Object.entries(apps)) if (id !== "0") out[id] = (out[id] || 0) + (t.net || 0) * 0.7;
  return Object.keys(out).length ? out : null;
}
// The same per game, with copies: { appid: { units, returnedUnits, gross, net } } (net: after refunds and
// VAT, before Steam's cut), for "Price my game" to say what buyers really paid per copy.
function ownSalesDetail() {
  const out = {};
  for (const apps of Object.values(state.sales?.days || {}))
    for (const [id, t] of Object.entries(apps)) {
      if (id === "0") continue;
      const o = out[id] ||= { units: 0, returnedUnits: 0, gross: 0, net: 0 };
      for (const k of ["units", "returnedUnits", "gross", "net"]) o[k] += t[k] || 0;
    }
  return Object.keys(out).length ? out : null;
}
// capsule: the store art the sidebar already shows, by app id, for views that only hold app ids.
const marketHelpers = () => ({ h, svgEl, chips, about, adminGet, adminSend, saved: DATA_OVERRIDE || VIEW_AS ? null : saved, fmtNum, fmtDate, fmtDateTime, plural, copy, store, dataOverride: DATA_OVERRIDE, ownSales: ownSales(), ownSalesDetail: ownSalesDetail(),
  // Niche sorting's switch and cap (niches.json), saved like research.json; the credit Claude may still use.
  niches: () => state.niches || {}, setNiches: setNiches, creditLeft: () => creditLeft(),
  // Our games, for section 7's "My games in their niches" (index.json games).
  ownGames: () => (state.index?.games || []).map((g) => ({ appId: g.appId, name: g.name })),
  capsule: (appId) => [...(state.index?.games || []), ...researchGames()].find((g) => g.appId === Number(appId))?.capsule
    // Our own unreleased games have no capsule in the index yet - Deadstop had none, so every view
    // that shows store art showed a blank for the one game being readied. The site's own Steam data
    // has its header image from the day the store page goes up.
    || STEAM_DATA.apps?.[String(appId)]?.headerImage || null });
function renderUptimeTop() {
  document.getElementById("fb-capsule").hidden = true;
  document.getElementById("fb-title").replaceChildren("Status");
  document.getElementById("fb-updated").replaceChildren("The public status page, checked from this browser every minute");
  document.getElementById("fb-links").replaceChildren(h("a.btn", { href: STATUS_PAGE, target: "_blank", rel: "noopener" }, "Open status.fourgames.se ↗"));
  for (const id of ["fb-stats", "fb-expand"]) document.getElementById(id).replaceChildren();
}
const uptimeView = () => h("iframe.uptime-frame", { src: STATUS_PAGE, title: "Four Games status" });

function setHash() {
  // Keep vue-router's history state; only the hash changes. A link into a Market tab (m, v, g: the
  // weekly niche post) stays until the Market view has read it (market-merged.js restore()).
  const keep = new URLSearchParams(location.hash.slice(1));
  const link = state.market && keep.get("m") ? `&${new URLSearchParams([...keep].filter(([k]) => ["m", "v", "g"].includes(k)))}` : "";
  history.replaceState(history.state, "", `${location.pathname}${location.search}${state.market ? `#app=market${link}` : state.creators ? "#app=creators" : state.uptime ? "#app=status" : state.gameData ? "#app=gamedata" : state.home ? `#app=all${state.homeSales ? "&tab=sales" : ""}` : `#app=${state.game.appId}&tab=${state.tab}`}`);
}

// ---------------------------------------------------------------------------
// Derived data
// ---------------------------------------------------------------------------

// A YouTube comment about the video or creator rather than the game is kept but not shown.
const items = () => Object.values(state.game.items || {}).filter((i) => !i.offTopic);
const issues = (kind) => Object.values(state.game.issues || {}).filter((i) => i.kind === kind);
const english = (item) => (item.triage && item.triage.english) || item.text || "";
// Still to do: not fixed by an update, and not cleared by you.
const isActive = (i) => i.status !== "likely_fixed" && !clearedAs(i);

function playersAt(series, t) {
  let v = null;
  for (const [ts, n] of series) { if (ts > t) break; v = n; }
  return v;
}
// The stretch of a step series around t where the value stayed the same: [from, to (null while it
// lasts), value]. Repeated samples of the same value count as one stretch.
function stepAt(series, t) {
  let i = -1;
  while (i + 1 < series.length && series[i + 1][0] <= t) i++;
  if (i < 0) return null;
  const v = series[i][1];
  let a = i, b = i + 1;
  while (a > 0 && series[a - 1][1] === v) a--;
  while (b < series.length && series[b][1] === v) b++;
  return [series[a][0], series[b]?.[0] ?? null, v];
}

function renderHeader() {
  const meta = state.game.meta || {};
  const img = document.getElementById("fb-capsule");
  img.hidden = !meta.capsule;
  if (meta.capsule) img.src = meta.capsule;
  document.getElementById("fb-title").replaceChildren(...[meta.name || "", meta.research ? h("span.pill", "Research") : null, meta.status === "upcoming" ? h("span.pill", "Coming soon") : null, meta.demo ? h("span.pill", "Demo live") : null].filter(Boolean));
  const g = state.game;
  // The newest numbered update; a launch post or an unnumbered one only when there's nothing else.
  const release = (g.releases || []).filter((r) => r.version).at(-1) || (g.releases || []).at(-1);
  document.getElementById("fb-updated").replaceChildren(...[
    meta.research ? h("div", `By ${(meta.details?.developers || []).join(", ") || "another studio"} · ${researchStatus(meta)} · `,
      h("button.linkish", { type: "button", onclick: () => setResearch(meta.appId, { paused: !state.research?.[meta.appId]?.paused }, `${meta.name} ${state.research?.[meta.appId]?.paused ? "research resumed: read on the next run" : "moved to past research: no more Claude credit used until you resume it"}`) }, state.research?.[meta.appId]?.paused ? "Resume research" : "Stop researching"),
      state.research?.[meta.appId]?.paused ? " (uses Claude credit again)" : " (uses no more Claude credit)",
      " · ",
      h("button.linkish", { type: "button", onclick: () => confirm(`Stop collecting ${meta.name}? What's collected stays in the repo.`) && setResearch(meta.appId, null, `${meta.name} removed`) }, "Remove")) : null,
    release ? `Latest update ${release.version ? "v" + release.version : release.name}, ${ago(release.time)}` : null,
    gameCost(g.meta?.claude),
  ].filter(Boolean));
  const id = state.game.appId;
  const links = [
    ["Store page", `https://store.steampowered.com/app/${id}/`],
    ["Reviews", `https://steamcommunity.com/app/${id}/reviews/?browsefilter=mostrecent`],
    ["Discussions", `https://steamcommunity.com/app/${id}/discussions/`],
    ["News", `https://store.steampowered.com/news/app/${id}`],
    ["Steamworks", `https://partner.steamgames.com/apps/landing/${id}`],
    // Steamworks' own sales report, for what the Sales view doesn't show (packages, wishlists…).
    ["Sales", `https://partner.steampowered.com/app/details/${id}/`],
    // Store traffic: impressions, visits and click-through per source (discovery queue, search…).
    ["Traffic", `https://partner.steamgames.com/apps/navtrafficstats/${id}`],
    // Why players refunded, with their notes. Steamworks keeps it per package: the game's best seller.
    ...(refundPackage() ? [["Refund reasons", `https://partner.steampowered.com/package/refunds/${refundPackage()}/`]] : []),
    ...(meta.demo ? [["Demo store page", `https://store.steampowered.com/app/${meta.demo.appId}/`], ["Demo Steamworks", `https://partner.steamgames.com/apps/landing/${meta.demo.appId}`]] : []),
  ].slice(0, meta.research ? 4 : undefined); // Steamworks, sales and traffic are only yours
  document.getElementById("fb-links").replaceChildren(
    h("details.steam-menu",
      h("summary.btn", "Steam ▾"),
      h("div.menu", ...links.map(([label, href]) => h("a", { href, target: "_blank", rel: "noopener" }, label, " ↗")))));
}

function renderStats() {
  const g = state.game;
  const series = g.players || [];
  const t = now();
  const current = series.length ? series[series.length - 1][1] : null;
  const totalsKey = Object.keys(g.reviewTotals || {}).sort().pop();
  const totals = totalsKey ? g.reviewTotals[totalsKey] : null;
  // 14-day trends for every card.
  const peaks = daily(14, (d) => Math.max(playersAt(series, d) ?? 0, ...series.filter(([ts]) => ts >= d && ts < d + DAY).map(([, n]) => n)));
  const reviewsPerDay = daily(14, (d) => items().filter((i) => i.kind === "review" && i.created >= d && i.created < d + DAY).length);
  const openBugsPerDay = daily(14, (d) => issues("bug").filter((i) => i.firstSeen < d + DAY && !(i.status === "likely_fixed" && i.fixedAt < d + DAY)).length);
  const postsPerDay = daily(14, (d) => items().filter((i) => !i.dev && i.created >= d && i.created < d + DAY).length);
  const bugs = issues("bug").filter(isActive);
  const urgent = bugs.filter((i) => i.urgency === "urgent" || i.urgency === "high");
  const still = bugs.filter((i) => i.status === "still_happening");
  const fresh = items().filter((i) => !i.dev && i.created >= t - DAY);
  // `chart` is the chart it opens below, or a function: then the card opens that view instead.
  const tile = (label, value, sub, trend, color, chart) => {
    const go = typeof chart === "function";
    const body = [h("div.label", label, chart ? h("span.kpi-more", go ? "Sales →" : state.expanded === chart ? "Hide chart ▴" : "Chart ▾") : null), h("div.value", value), ...(Array.isArray(sub) ? sub : [sub]).filter(Boolean).map((line) => h("div.sub", line)), trend ? spark(trend, color) : null];
    if (!chart) return h("div.kpi", ...body);
    if (go) return h("button.kpi.kpi-open", { type: "button", title: "Open Sales", onclick: chart }, ...body);
    return h("button.kpi.kpi-open", { type: "button", "aria-expanded": String(state.expanded === chart), onclick: () => {
      state.expanded = state.expanded === chart ? null : chart;
      renderStats();
    } }, ...body);
  };
  const score = reviewScore(totals);
  const byDay = new Map(salesDays());
  const revenue = daily(14, (d) => byDay.get(isoDay(d))?.gross || 0);
  const grossAll = salesDays().reduce((a, [, t]) => a + (t.gross || 0), 0);
  // The two chart cards stay minimal, like SteamDB's: the number and what it is. Their details
  // (peaks, positive and negative counts) are in the panel that opens below.
  const cards = {
    // A fire when the players in game right now are the most ever recorded.
    players: tile("Players", current == null ? "–" : `${current}${current && current >= Math.max(...series.map(([, n]) => n)) ? " 🔥" : ""}`,
      current != null ? (current && current >= Math.max(...series.map(([, n]) => n)) ? "In-Game · all-time peak" : "In-Game") : "not released", peaks, undefined, "players"),
    // The demo's own players (feedback/run.py records them with the game's), once it's out.
    demo: g.meta?.demo ? demoTile(tile) : null,
    reviews: tile("Reviews", score ? `${score.rating.toFixed(2)}%` : "–", score ? plural(score.total, "review") : "no reviews yet", reviewsPerDay, "var(--fb-positive)", "reviews"),
    followers: tile("Followers", g.followers?.length ? g.followers[g.followers.length - 1][1] : "–", g.followers?.length ? growthLine(g.followers) : "on Steam",
      daily(14, (d) => playersAt(g.followers || [], d + DAY - 1) ?? 0), "var(--type-praise)", "followers"),
    discord: state.index.discord?.members?.length
      ? tile("Discord", state.index.discord.members.at(-1)[1], [`${state.index.discord.online?.at(-1)?.[1] ?? 0} online`],
        daily(14, (d) => playersAt(state.index.discord.members, d + DAY - 1) ?? 0), "#5865f2", "discord")
      : null,
    wishlists: wishlistDays().length ? wishlistTile(tile) : null,
    revenue: salesDays().length ? tile("Gross all time", usd(grossAll), `${usd(revenue.slice(-7).reduce((a, b) => a + b, 0))} in the last 7 days`, revenue, "var(--fb-positive)",
      () => { state.tab = "sales"; render(); }) : null,
    bugs: tile("Open bugs", bugs.length, still.length ? `${still.length} still happening` : urgent.length ? `${urgent.length} high or urgent` : "none high or urgent", openBugsPerDay, "var(--type-bug)"),
    posts: tile("New posts", fresh.length, "last 24 h", postsPerDay),
  };
  // Up front only what you can act on: before release, the following you're building; after it,
  // players, reviews, money and bugs. The rest waits behind "+ more" (remembered), and the card
  // whose chart is open stays out either way.
  const upcoming = g.meta?.status === "upcoming";
  // A research game's demo players are collected like yours; its followers, wishlists and money aren't.
  if (isResearch()) for (const k of ["followers", "discord", "wishlists", "revenue"]) cards[k] = null; // yours, or not collected
  const main = upcoming ? ["demo", "wishlists", "followers", "bugs"] : ["players", "reviews", "wishlists", "revenue", "bugs"];
  const more = store.get("kpis-more") === "1";
  const extra = Object.keys(cards).filter((k) => !main.includes(k) && cards[k]);
  const shown = Object.keys(cards).filter((k) => cards[k] && (more || main.includes(k) || k === state.expanded));
  const toggle = extra.length ? h("button.kpi.kpi-toggle", { type: "button", "aria-expanded": String(more), onclick: () => {
    store.set("kpis-more", more ? "0" : "1");
    renderStats();
  } }, more ? "Fewer" : `+ ${extra.filter((k) => !shown.includes(k)).length} more`) : null;
  document.getElementById("fb-stats").replaceChildren(...shown.map((k) => cards[k]), toggle);
  document.getElementById("fb-expand").replaceChildren(...(state.expanded ? [chartPanel(state.expanded)] : []));
}

function demoTile(tile) {
  const series = state.game.demoPlayers || [];
  const current = series.length ? series[series.length - 1][1] : null;
  const best = Math.max(0, ...series.map(([, n]) => n));
  return tile("Demo players", current == null ? "–" : `${current}${current && current >= best ? " 🔥" : ""}`,
    current == null ? "counted from the next run" : current && current >= best ? "In-Game · all-time peak" : `In-Game · peak ${best}`,
    daily(14, (d) => Math.max(playersAt(series, d) ?? 0, ...series.filter(([ts]) => ts >= d && ts < d + DAY).map(([, n]) => n))), "var(--fb-accent)", "demo");
}

// "+12 this week" (or "no change this week") under a count that's stored on change.
function growthLine(series) {
  const d = series[series.length - 1][1] - (playersAt(series, now() - 7 * DAY) ?? series[0][1]);
  return d ? `${d > 0 ? "+" : ""}${d} this week` : "no change this week";
}

// SteamDB's rating: the positive share pulled towards 50% when there are few reviews,
// rating = p − (p − 0.5)·2^(−log10(n + 1)); and Steam's own summary words for the share.
function reviewScore(totals) {
  const pos = totals?.positive || 0, neg = totals?.negative || 0, n = pos + neg;
  if (!n) return null;
  const p = pos / n;
  const rating = (p - (p - 0.5) * 2 ** -Math.log10(n + 1)) * 100;
  const share = p * 100;
  const label = share >= 95 && n >= 500 ? "Overwhelmingly Positive" : share >= 80 && n >= 50 ? "Very Positive" : share >= 80 ? "Positive"
    : share >= 70 ? "Mostly Positive" : share >= 40 ? "Mixed" : share >= 20 ? "Mostly Negative"
    : n >= 500 ? "Overwhelmingly Negative" : n >= 50 ? "Very Negative" : "Negative";
  const tone = share >= 70 ? "good" : share >= 40 ? "mixed" : "bad";
  return { pos, neg, total: n, share, rating, label, tone };
}

// The big numbers above an opened chart, SteamDB-style.
function statHeader(which) {
  const g = state.game, series = (which === "demo" ? g.demoPlayers : g.players) || [], t = now();
  const stat = (value, label, cls) => h(`div.sh-stat${cls ? "." + cls : ""}`, h("div.sh-value", value), h("div.sh-label", label));
  if (which === "players" || which === "demo") {
    const current = series.length ? series[series.length - 1][1] : 0;
    const day = Math.max(current, playersAt(series, t - DAY) ?? 0, ...series.filter(([ts]) => ts >= t - DAY).map(([, n]) => n));
    const best = series.reduce((b, s) => (s[1] > b[1] ? s : b), [0, 0]);
    return h("div.stat-header",
      stat(current, "players right now"),
      stat(`${day}${day && day >= best[1] ? " 🔥" : ""}`, "24-hour peak"),
      stat(`${best[1]} 🔥`, best[0] ? `all-time peak ${ago(best[0])}` : "all-time peak"));
  }
  // Followers and Discord: now, and the change over a week and a month.
  const growth = (series, unit) => {
    const current = series.length ? series[series.length - 1][1] : 0;
    const since = (days) => { const was = playersAt(series, t - days * DAY) ?? series[0]?.[1] ?? current; const d = current - was; return `${d >= 0 ? "+" : ""}${d}`; };
    return [stat(current, unit), stat(since(7), "last 7 days"), stat(since(30), "last 30 days")];
  };
  if (which === "followers") return h("div.stat-header", ...growth(g.followers || [], "followers on Steam"));
  if (which === "wishlists") {
    const days = wishlistDays(), sum = (k, n) => days.slice(-n).reduce((a, [, v]) => a + (v[k] || 0), 0);
    const adds = sum("adds", Infinity), bought = sum("purchases", Infinity) + sum("gifts", Infinity);
    return h("div.stat-header", ...growth(wishlistBalance(), "wishlists"),
      stat(`+${sum("adds", 7)} / −${sum("deletes", 7)}`, "added / removed, last 7 days"),
      stat(bought, `bought or gifted from a wishlist${adds ? ` (${Math.round((bought / adds) * 100)}% of adds)` : ""}`));
  }
  if (which === "discord") {
    const online = state.index.discord?.online || [];
    return h("div.stat-header", ...growth(state.index.discord?.members || [], "Discord members"), stat(online.length ? online[online.length - 1][1] : 0, "online now"));
  }
  const totalsKey = Object.keys(g.reviewTotals || {}).sort().pop();
  const score = reviewScore(totalsKey ? g.reviewTotals[totalsKey] : null);
  const left = REVIEW_GOAL - (score?.total || 0);
  const toGoal = left > 0 ? stat(`${left} to go`, `until ${REVIEW_GOAL} reviews, when Steam shows a review score and starts showing the game in more places`) : null;
  if (!score) return h("div.stat-header", stat("–", "no reviews yet"), toGoal);
  return h("div.stat-header", toGoal,
    stat(score.label, "Steam's summary", `tone-${score.tone}`),
    stat(`${score.rating.toFixed(2)}%`, "rating (SteamDB's formula)"),
    stat(score.pos, `${score.share.toFixed(1)}% positive reviews`, "tone-good"),
    stat(score.neg, `${(100 - score.share).toFixed(1)}% negative reviews`, "tone-bad"));
}

// The chart behind an opened stat card, with its own time range.
function chartPanel(which) {
  const f = state.filters.stats;
  const wrap = h("div.expand.chart-card", statHeader(which));
  const body = h("div");
  const draw = () => {
    const end = now();
    // Never before the game's release (nothing to show there): "All" starts at the oldest data or
    // the release, whichever is later; the fixed ranges are cut at the release too.
    // Followers and Discord count from before the release too (that's when wishlists build up).
    const own = { followers: state.game.followers, discord: state.index.discord?.members, demo: state.game.demoPlayers || [], wishlists: wishlistBalance() }[which];
    const released = own ? 0 : state.game.meta?.released || 0;
    const oldest = Math.min(end - DAY, ...(own || []).map((p) => p[0]), ...(own ? [] : [...(state.game.players || []).map((p) => p[0]), ...items().map((i) => i.created)]));
    const start = Math.min(end - DAY, Math.max(released, f.range ? end - f.range * DAY : oldest));
    const releases = markers(start, end);
    body.replaceChildren({ players: playersChart, demo: demoChart, reviews: reviewsChart, followers: followersChart, discord: discordChart, wishlists: wishlistsChart }[which](start, end, releases));
  };
  const range = chips([[2, "48h"], [7, "1w"], [30, "1m"], [90, "3m"], [180, "6m"], [365, "1y"], [0, "max"]], f.range, (v) => { f.range = v; draw(); }, "Zoom");
  wrap.append(h("div.filters", h("span.zoom-label", "Zoom"), range), body);
  draw();
  return wrap;
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

// The views, in groups so the list reads at a glance: what players say, the game itself, and money.
const NAV = [
  ["Players", [["issues", "Bugs"], ["suggestions", "Ideas"], ["loved", "Loved"], ["feed", "All posts"]]],
  ["Game", [["updates", "Updates"], ["achievements", "Achievements"], ["stats", "Steam stats"], ["media", "Media"], ["curators", "Curators"]]],
  ["Business", [["sales", "Sales"], ["bundles", "Bundles"], ["competitors", "Competitors"]]],
  ["Later", [["more", "More data"]]],
];

// A view's explanation, folded away so the view itself comes first; one click opens it.
const about = (...kids) => h("details.about", h("summary", "How this works"), h("p", ...kids));

function render() {
  state.drawn = drawnKey(); // what's on screen, so a refresh only redraws for new data
  renderGames();
  // On All games (and Game data) the views are one game's, so they're hidden.
  document.querySelector(".fb .side-views").hidden = state.home || state.gameData || state.uptime || state.market || state.creators;
  document.getElementById("fb-nav-top").hidden = state.home || state.gameData || state.uptime || state.market || state.creators;
  // Status lives in a box of its own beside the view, hidden rather than taken out when you leave:
  // an iframe taken out of the page loads its whole site again when it's put back, so every visit
  // to Status started all its checks over.
  document.getElementById("fb-view").hidden = !!state.uptime;
  document.getElementById("fb-uptime").hidden = !state.uptime;
  if (state.creators) {
    creatorsModule.creatorsTop(marketHelpers());
    setHash();
    // Kept while it's open, so a refresh of the feedback data doesn't reset its filters or scroll.
    if (!document.querySelector("#fb-view .crv")) document.getElementById("fb-view").replaceChildren(creatorsModule.creatorsView(marketHelpers()));
    return;
  }
  if (state.market) {
    marketModule.marketTop(marketHelpers());
    setHash();
    // Kept while it's open, so a refresh of the feedback data doesn't reset its filters or scroll.
    // And kept after you leave too: building it again took a fifth of a second each visit, and the
    // same element put back shows the tab, filters and scroll you left it on.
    if (!document.querySelector("#fb-view [data-market]")) {
      marketEl ??= h("div", { "data-market": "merged" }, marketModule.marketView(marketHelpers()));
      document.getElementById("fb-view").replaceChildren(marketEl);
    }
    return;
  }
  if (state.uptime) {
    renderUptimeTop();
    setHash();
    const box = document.getElementById("fb-uptime");
    if (!box.firstChild) box.append(uptimeView());
    return;
  }
  if (state.gameData) {
    renderDataTop();
    setHash();
    document.getElementById("fb-view").replaceChildren(gameDataView());
    return;
  }
  if (state.home) {
    renderHomeTop();
    setHash();
    document.getElementById("fb-view").replaceChildren(state.homeSales ? allSalesView() : homeView());
    return;
  }
  if (isResearch() && !RESEARCH_TABS.includes(state.tab)) state.tab = "issues";
  if ((state.tab === "sales" && !can("sales")) || !NAV.some(([, tabs]) => tabs.some(([id]) => id === state.tab))) state.tab = "issues";
  const nav = NAV.map(([group, tabs]) => [group, tabs.filter(([id]) => (!isResearch() || RESEARCH_TABS.includes(id)) && (id !== "sales" || can("sales")))]).filter(([, tabs]) => tabs.length);
  renderHeader();
  renderStats();
  const counts = {
    issues: issues("bug").filter(isActive).length,
    suggestions: issues("suggestion").filter(isActive).length,
    feed: items().filter((i) => !i.dev).length,
    loved: issues("praise").length,
    achievements: state.game.achievements?.list?.length || null,
    curators: state.game.curators?.list?.length || null,
    bundles: bundleWith().length || null,
    competitors: competitors().length || null,
    stats: belowAverage() || null,
    media: liveNow().length ? `${liveNow().length} live` : talk().filter((m) => m.at > now() - 7 * DAY).length || null,
  };
  // The view on screen counts as seen now; any other view with something from the last 48 hours
  // that's newer than when you last opened it gets "New", like a new post.
  store.set(`seen:${state.game.appId}:${state.tab}`, now());
  const button = ([id, label]) =>
    h("button.nav-btn", { type: "button", "aria-current": String(state.tab === id), onclick: () => { state.tab = id; render(); } },
      icon(id), h("span", label), id !== state.tab && hasNew(id) ? h("span.pc-new.nav-new", "New") : null, counts[id] != null ? h(`span.count${id === "media" && liveNow().length ? ".count-live" : id === "stats" ? ".count-bad" : ""}`, counts[id]) : null);
  // The side card lists the views under their group's name; the phone tabs keep them in one row,
  // with a gap between groups.
  document.getElementById("fb-nav-side").replaceChildren(...nav.flatMap(([group, tabs]) => [...(group ? [h("div.nav-group", group)] : []), ...tabs.map(button)]));
  document.getElementById("fb-nav-top").replaceChildren(...nav.flatMap(([, tabs], i) => [...(i ? [h("span.nav-gap")] : []), ...tabs.map(button)]));
  setHash();
  const view = { issues: () => issueView("bug"), suggestions: () => issueView("suggestion"), loved: lovedView, updates: updatesView, media: mediaView, achievements: achievementsView, curators: curatorsView, stats: steamStatsView, bundles: bundlesView, competitors: competitorsView, sales: salesView, more: moreView, feed: feedView }[state.tab]();
  document.getElementById("fb-view").replaceChildren(view);
}

// How far players get: the share who unlocked each achievement (feedback/community.py), most common
// first, so a big step down shows where many players stop.
function achievementsView() {
  const a = state.game.achievements;
  if (!a?.list?.length) return h("p.empty", state.game.meta?.status === "upcoming" ? "Not out yet: achievement stats start once players have it." : "No achievement stats on Steam for this game.");
  const list = a.list.slice().sort((x, y) => y.percent - x.percent);
  let drop = null;
  list.forEach((x, i) => { if (i && list[i - 1].percent - x.percent > (drop?.by || 0)) drop = { at: i, by: list[i - 1].percent - x.percent }; });
  const since = achievementsSince(a.history || []);
  return h("div",
    about( `The share of players who unlocked each achievement, from Steam, most common first. If they follow the game's progress, a big step down is where many players stop. Updated daily, last ${ago(a.at)}. `,
      "Steam's shares are over everyone who ever played, so an update moves them slowly. The change since an update is in points; the rough share among new players (copies sold and keys activated since, from sales) shows how the players who started on the new version are doing, without collecting anything from the game."),
    achievementsChart(a.history || []),
    ...list.map((x, i) => h("div.card.ach",
      x.icon ? h("img.ach-icon", { src: x.icon, alt: "", loading: "lazy" }) : null,
      h("div.ach-body",
        h("div.ach-head", h("b", x.name),
          drop && drop.at === i && drop.by >= 10 ? h("span.pc-new.ach-drop", { title: "The biggest step down from the achievement above" }, `−${drop.by.toFixed(1)} points: biggest drop`) : null,
          h("span.ach-pct", `${x.percent.toFixed(1)}%`)),
        x.desc && x.desc !== x.name ? h("div.ach-desc", x.desc) : null,
        h("div.ach-bar", h("i", { style: `width:${Math.max(0.5, x.percent)}%` })),
        since ? achievementChange(x, since) : null))));
}

// Copies sold plus keys activated up to a time: Steam's achievement shares count roughly these players.
function ownersAt(t) {
  const day = isoDay(t);
  return salesDays().filter(([d]) => d <= day).reduce((n, [, s]) => n + (s.units || 0) + (s.activations || 0), 0);
}

// What the shares are compared with: the last sample before the newest update that has one, else the
// first sample there is.
function achievementsSince(history) {
  if (history.length < 2) return null;
  const releases = (state.game.releases || []).slice().sort((a, b) => b.time - a.time);
  const release = releases.find((r) => history[0][0] < r.time && r.time < history[history.length - 1][0]);
  const base = release ? history.filter(([t]) => t < release.time).pop() : history[0];
  const [t0, shares] = base;
  const [t1] = history[history.length - 1];
  const owners = [ownersAt(t0), ownersAt(t1)];
  return { label: release ? `since ${updateName(release)}` : `since ${fmtDate(t0)}`, shares, owners, newPlayers: owners[1] - owners[0] };
}

// One achievement's change since the comparison point, and its rough share among the players who
// started after it: (now × owners now − then × owners then) ÷ new owners.
function achievementChange(x, since) {
  const before = since.shares[x.name];
  if (before == null) return null;
  const diff = x.percent - before;
  const parts = [h("span", { class: Math.abs(diff) < 0.5 ? "" : diff > 0 ? "ach-up" : "ach-down" }, `${diff >= 0 ? "+" : "−"}${Math.abs(diff).toFixed(1)} points ${since.label}`)];
  if (since.newPlayers >= 10) {
    const share = Math.max(0, Math.min(100, (x.percent * since.owners[1] - before * since.owners[0]) / since.newPlayers));
    parts.push(h("span", { title: `${since.newPlayers} copies sold or keys activated since; a rough estimate, as returning players unlock achievements too` }, ` · ≈${Math.round(share)}% of new players (was ${before.toFixed(1)}% overall)`));
  }
  return h("div.ach-change", ...parts);
}

// Each achievement's share over time (stored on change), with updates marked.
function achievementsChart(history) {
  if (history.length < 2) return null;
  const start = history[0][0], end = Math.max(now(), history[history.length - 1][0] + 1);
  const names = Object.keys(history[history.length - 1][1]);
  const x = (t) => M.left + ((t - start) / (end - start)) * (W - M.left - M.right);
  const y = (v) => H - M.bottom - (v / 100) * (H - M.top - M.bottom);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img", "aria-label": "Share of players with each achievement over time" });
  yAxis(svg, y, 100, (v) => `${v}%`);
  timeAxis(svg, x, start, end);
  releaseMarkers(svg, x, markers(start, end));
  const paths = {};
  for (const name of names) {
    let d = "";
    history.forEach(([t, shares], i) => {
      const v = shares[name];
      if (v == null) return;
      d += d ? `H${x(t).toFixed(1)}V${y(v).toFixed(1)}` : `M${x(t).toFixed(1)},${y(v).toFixed(1)}`;
      if (i === history.length - 1) d += `H${x(end).toFixed(1)}`;
    });
    paths[name] = svgEl("path", { d, fill: "none", stroke: "var(--fb-muted)", "stroke-width": 1.5, opacity: 0.6, "stroke-linejoin": "round" });
    svg.append(paths[name]);
  }
  const cross = svgEl("line", { y1: M.top, y2: H - M.bottom, class: "cross", visibility: "hidden" });
  svg.append(cross);
  const { card, tip } = chartCard("Achievements over time", "The share of all players with each achievement, sampled daily. Dashed lines are updates; a line that bends after one is the update at work.", null, svg, null);
  const highlight = (name) => { for (const [n, p] of Object.entries(paths)) { p.setAttribute("stroke", n === name ? "var(--fb-accent)" : "var(--fb-muted)"); p.setAttribute("stroke-width", n === name ? 2.5 : 1.5); p.setAttribute("opacity", n === name || !name ? 1 : 0.35); } };
  svg.addEventListener("pointermove", (e) => {
    const box = svg.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W, py = ((e.clientY - box.top) / box.height) * H;
    const t = Math.min(end, Math.max(start, start + ((px - M.left) / (W - M.left - M.right)) * (end - start)));
    const shares = history.filter(([s]) => s <= t).pop()?.[1] || history[0][1];
    const rows = names.filter((n) => shares[n] != null).sort((a, b) => shares[b] - shares[a]);
    const nearest = rows.reduce((a, n) => (Math.abs(y(shares[n]) - py) < Math.abs(y(shares[a]) - py) ? n : a), rows[0]);
    highlight(nearest);
    cross.setAttribute("x1", x(t)); cross.setAttribute("x2", x(t)); cross.setAttribute("visibility", "visible");
    showTip(card, tip, svg, x(t), y(shares[nearest]), [h("div.t", fmtDate(t)),
      ...rows.map((n) => h("div", n === nearest ? h("b", `${shares[n].toFixed(1)}% ${n}`) : `${shares[n].toFixed(1)}% ${n}`))]);
  });
  svg.addEventListener("pointerleave", () => { tip.style.display = "none"; cross.setAttribute("visibility", "hidden"); highlight(null); });
  return card;
}

// Steam curators who reviewed the game (feedback/community.py, every 6 hours), most followers first,
// with what they said and where to thank them or reply.
const CURATOR_STATE = { recommended: ["Recommended", ".pill-good"], not_recommended: ["Not recommended", ".pill-bad"], informative: ["Informational", ""] };

// Steamworks' report pages that have no API (feedback/steamworks.js, read twice a day by the task on
// your Mac into steamworks.json). Each page is kept as Steam's own tables; this reads every number out
// of them by their row labels and column headings, grouped by question (playtime, players, controllers,
// Steam Deck, downloads) as tiles and bars. The game's demo follows it.
const swRows = (app, page) => (app.pages[page] || []).flatMap((t) => t.rows);
const swFind = (rows, re) => rows.find((r) => re.test(r[0] || ""));
// A row's first cell after the label that holds a number.
const swValue = (r) => r?.slice(1).find((c) => /\d/.test(c) && !/^\(.*\)$/.test(c));
const swNum = (c) => Number(String(c ?? "").replace(/[^\d.]/g, "")) || 0;
// "1 hour 0 minutes" → "1 h", "30 minutes" → "30 min", "2 hours 4 minutes" → "2 h 4 min".
const swTime = (c) => String(c || "").replace(/ 0 minutes?/, "").replace(/ hours?/g, " h").replace(/ minutes?/g, " min");

const swTile = (label, value, sub) => value != null && value !== "" ? h("div.kpi", h("div.label", label), h("div.value", String(value)), h("div.sub", sub || "")) : null;
// Steam's own verdict on a number, "(well below average as compared to other Steam games)", as a
// colored badge: red below average, amber average, green above. Higher is better for what Steam
// compares here (playtime); `lowerIsBetter` flips it (a refund rate).
const STEAM_VERDICT = /\((well below|below|about|above|well above)?\s*average as compared to (other [^)]*)\)/i;
function swVerdict(text, lowerIsBetter = false) {
  const m = STEAM_VERDICT.exec(text || "");
  if (!m) return null;
  const level = (m[1] || "about").toLowerCase();
  const rank = { "well below": -2, below: -1, about: 0, above: 1, "well above": 2 }[level] * (lowerIsBetter ? -1 : 1);
  const word = level === "about" ? "Average" : `${level[0].toUpperCase()}${level.slice(1)} average`;
  return { rank, word, against: m[2], node: h(`span.verdict.v${rank < 0 ? "bad" : rank > 0 ? "good" : "mid"}`, { title: `Steam: ${m[0].slice(1, -1)}` }, word) };
}
// Every verdict Steam gave on this app's pages, worst first, for the strip at the top.
function swVerdicts(app) {
  const LABEL = { playtime: (r) => `Players past ${swTime(r[0])}` };
  const out = [];
  for (const [page, tables] of Object.entries(app.pages || {}))
    for (const t of tables) for (const r of t.rows || []) {
      const v = swVerdict(r.find((c) => STEAM_VERDICT.test(c || "")));
      if (v) out.push({ ...v, label: (LABEL[page] || ((x) => x[0]))(r), value: r[1] });
    }
  return out.sort((a, b) => a.rank - b.rank);
}
const swPct = (part, whole) => whole ? `${Math.round((part / whole) * 100)}%` : null;
// A titled group of tiles, then whatever else it has (bars, lists); left out when Steam had nothing.
const swGroup = (title, hint, tiles, ...more) => {
  const shown = tiles.filter(Boolean);
  const rest = more.filter(Boolean);
  return shown.length || rest.length ? h("section.ov-section", h("h3", title), hint ? h("p.meta", hint) : null, shown.length ? h("div.kpis", ...shown) : null, ...rest) : null;
};
// How a whole splits up, as one bar cut into its biggest five parts and "Other" (part-to-whole reads
// faster along one line than as pie angles, and long names fit beside it), each part labeled with
// its share; the full list follows for exact numbers. Colors: a validated categorical set (--sw-1..5).
function swSplit(rows) {
  const total = rows.reduce((a, [, n]) => a + n, 0);
  if (!total || rows.length < 2) return null;
  const sorted = [...rows].sort((a, b) => b[1] - a[1]);
  const top = sorted.slice(0, sorted.length > 6 ? 5 : 6);
  const rest = sorted.slice(top.length).reduce((a, [, n]) => a + n, 0);
  const parts = [...top.map(([label, n], i) => ({ label, n, color: `var(--sw-${i + 1})` })), ...(rest ? [{ label: "Other", n: rest, color: "var(--fb-muted)" }] : [])];
  const pct = (n) => `${Math.round((n / total) * 100)}%`;
  return h("div.sw-split-wrap",
    h("div.sw-split", { role: "img", "aria-label": parts.map((x) => `${x.label} ${pct(x.n)}`).join(", ") },
      ...parts.map((x) => h("span", { style: `flex:${x.n};background:${x.color}`, title: `${x.label}: ${x.n} (${pct(x.n)})` }))),
    h("div.sw-legend", ...parts.map((x) => h("span", h("i", { style: `background:${x.color}` }), h("b", pct(x.n)), " ", x.label))));
}

// A table of [label, number, …] rows as a split bar and a bar list, its zero rows left out.
const swBars = (head, t) => {
  const places = /^(Country|Region)$/.test(head[0]);
  const rows = (t?.rows || []).slice(1).map((r) => [places ? country(r[0]) : r[0], swNum(r[1])]).filter(([, n]) => n > 0);
  return rows.length ? h("div", swSplit(rows), shareTable(head, rows)) : null;
};

// How far players get: the share still playing at each playtime mark, with the biggest drop called out.
function swReach(app) {
  const marks = swRows(app, "playtime").filter((r) => /^\d+ (minutes?|hours?)/.test(r[0] || "") && /%$/.test(r[1] || ""))
    .map((r) => ({ label: swTime(r[0]), pct: swNum(r[1]) }));
  const shown = marks.filter((m, i) => m.pct > 0 || (i > 0 && marks[i - 1].pct > 0));
  if (!shown.length) return null;
  let drop = null;
  for (let i = 1; i < shown.length; i++) {
    const by = shown[i - 1].pct - shown[i].pct;
    if (!drop || by > drop.by) drop = { by, from: shown[i - 1].label, to: shown[i].label };
  }
  return h("div",
    h("div.sw-reach", ...shown.map((m) => h("div.sw-row", { title: `${m.pct}% played at least ${m.label}` },
      h("span.sw-label", m.label), h("span.sw-track", h("span.sw-bar", { style: `width:${m.pct}%` })), h("span.sw-pct", `${m.pct}%`)))),
    drop?.by >= 10 ? h("p.sw-drop", `Most players stop between ${drop.from} and ${drop.to}: ${drop.by} points fewer.`) : null);
}

function swPlaytime(app) {
  const play = swRows(app, "playtime");
  const median = swFind(play, /^Median time played/), average = swFind(play, /^Average time played/);
  const hour = swFind(play, /^1 hour 0 minutes/), measured = swFind(play, /^Lifetime users measured/);
  return swGroup("Playtime", "How long players have played in all; the bars are the share who got past each mark.", [
    swTile("Median playtime", median && swTime(median[1]), "half played longer"),
    swTile("Average playtime", average && swTime(average[1]), "pulled up by long sessions"),
    swTile("Past 1 hour", hour?.[1], swVerdict(hour?.[2])?.node || ""),
    swTile("Players measured", swValue(measured), "everyone who played"),
  ], swReach(app));
}

function swPlayers(app) {
  const rows = swRows(app, "players");
  const v = (re) => swValue(swFind(rows, re));
  const countries = (app.pages.players || []).find((t) => t.rows[0]?.[0] === "Country");
  const byCountry = countries ? countries.rows.slice(1).map((r) => [country(r[0]), swNum(r[1])]).filter(([, n]) => n > 0) : [];
  return swGroup("Players", "Daily and concurrent players over the game's whole life.", [
    swTile("Daily players lately", v(/^Recent avg daily active/), `lifetime average ${v(/^Lifetime avg daily active/) ?? "?"}`),
    swTile("Best day", v(/^Maximum daily active users/), `on average ${v(/^Average daily active users/) ?? "?"} a day`),
    swTile("Most at once", v(/^Maximum daily peak concurrent/), `usually ${v(/^Average daily peak concurrent/) ?? "?"} at the peak`),
    swTile("Playing now", v(/^Current players/), "when it was read"),
  ], byCountry.length ? h("div", h("h4", "Where players play"), shareTable(["Country", "Share of players", "Share"], byCountry, (n) => `${n}%`)) : null);
}

function swControllers(app) {
  const rows = swRows(app, "controllers");
  const total = swNum(swValue(swFind(rows, /^Total players of/)));
  // "…that have played any game on Steam with a controller" is the row before the game's own.
  const anywhere = swNum(swValue(swFind(rows, /that have played any game on Steam with a controller$/)));
  const here = swNum(swValue(swFind(rows, /^Players who have played .* with a controller$/)));
  const all = swFind(rows, /^All Sessions$/), pads = swFind(rows, /^All Controllers$/);
  const sessions = (app.pages.controllers || []).find((t) => t.rows[0]?.[0] === "Controller Type");
  const kinds = sessions ? { rows: sessions.rows.filter((r, i) => i === 0 || !/^(All |- )/.test(r[0])) } : null;
  const gap = anywhere - here;
  return swGroup("Controllers", null, [
    swTile("Controller in this game", swPct(here, total), total ? `${here} of ${total} players` : ""),
    swTile("Use one in other games", swPct(anywhere, total), total ? `${anywhere} of ${total} players` : ""),
    swTile("Controller sessions", pads && swPct(swNum(pads[1]), swNum(all?.[1])), pads ? `${pads[1]} of ${all?.[1]} sessions` : ""),
    swTile("With Steam Input", pads?.[5] || null, "of controller sessions"),
  ], total && gap > 0 && gap / total >= 0.2 ? h("p.sw-drop", `${gap} players use a controller in other games but didn't here: worth checking controller support and saying so on the store page.`) : null,
    swBars(["Controller", "Sessions", "Share"], kinds));
}

function swDeck(app, deck) {
  // Steam's Steam Deck page covers every game: this one's row, read by its column headings.
  const t = (deck || []).find((x) => x.rows.slice(1).some((r) => r[0] === app.name));
  const row = t?.rows.slice(1).find((r) => r[0] === app.name);
  const col = (re) => { const i = t ? t.rows[0].findIndex((c) => re.test(c)) : -1; return i > 0 ? row[i] : null; };
  const players = swFind(swRows(app, "players"), /^Average daily Steam Deck users/);
  const share = players?.find((c) => /^\(\d+%\)$/.test(c))?.slice(1, -1);
  const quick = col(/sessions < 2 min/);
  return swGroup("Steam Deck", null, [
    swTile("Daily players on Deck", share, players ? `about ${swValue(players)} a day` : ""),
    swTile("Playtime on Deck", col(/of\s*total playtime/) != null ? `${Math.round(swNum(col(/of\s*total playtime/)))}%` : null, row ? `${col(/^Deck\s*playtime hours$/) ?? "?"} hours in all` : ""),
    swTile("Deck quits under 2 min", quick != null ? `${Math.round(swNum(quick))}%` : null, "of Deck sessions"),
    swTile("Most on Deck at once", swValue(swFind(swRows(app, "players"), /^Maximum daily Steam Deck users/)), "on its best day"),
  ]);
}

function swDownloads(app) {
  const tables = app.pages.downloads || [];
  const lists = [
    swBars(["Region", "Downloads", "Share"], tables.find((t) => t.rows[0]?.[0] === "Region")),
    swBars(["Country", "Downloads", "Share"], tables.find((t) => t.rows[0]?.[0] === "Country")),
  ].filter(Boolean);
  return lists.length ? swGroup("Downloads", "Where the game was downloaded, keys and free copies included.", [], h("div.sw-lists", ...lists)) : null;
}

// Whatever else Steam gives (the hardware survey and Remote Play, once they have numbers), as bars
// where a table is labels and numbers, else as it is.
function swOther(app) {
  const parts = [["hardware", "Hardware survey"], ["remotePlay", "Remote Play"]].filter(([k]) => app.pages[k]?.length).map(([k, title]) =>
    swGroup(title, null, [], ...app.pages[k].map((t) => (t.title ? h("h4", t.title) : null)), ...app.pages[k].map((t) => swBars(["", "Count", "Share"], { rows: [[], ...t.rows] }))));
  return parts.filter(Boolean);
}

// How many of Steam's verdicts on the game (and its demo) are below average.
function belowAverage() {
  const sw = state.steamworks?.apps || {};
  return [state.game.appId, state.game.meta?.demo?.appId].filter((id) => sw[id]).flatMap((id) => swVerdicts(sw[id])).filter((v) => v.rank < 0).length;
}

// What Steam itself says compared with other games, first, so a below-average number can't hide in a tile.
function verdictStrip(app) {
  const list = swVerdicts(app);
  return list.length ? h("div.verdicts", ...list.map((v) => h("div.verdict-row", v.node,
    h("span", h("b", v.label), v.value ? `: ${v.value}` : "", h("span.verdict-vs", ` · vs ${v.against}`))))) : null;
}

function steamStatsView() {
  const sw = state.steamworks;
  const ids = [state.game.appId, state.game.meta?.demo?.appId].filter(Boolean).map(String);
  const apps = ids.filter((id) => sw?.apps?.[id]).map((id) => [id, sw.apps[id]]);
  const intro = about("Steamworks' own reports for this game, which have no API: playtime, players, controllers, Steam Deck, downloads, and the hardware survey and Remote Play once Steam has numbers for them. ",
    "The task on your Mac reads them twice a day in your Chrome (signed in to Steamworks) and saves them to the private data repo.");
  if (!apps.length) return h("div", intro, h("p.empty", sw ? "Steamworks has no numbers for this game yet." : "Not read yet: the task on your Mac reads these pages twice a day."));
  return h("div", intro,
    ...apps.flatMap(([id, app]) => [
      apps.length > 1 ? h("h2.sw-app", id === String(state.game.appId) ? "The game" : "The demo") : null,
      verdictStrip(app), swPlaytime(app), swPlayers(app), swControllers(app), swDeck(app, sw.deck), swDownloads(app), ...swOther(app),
    ]),
    h("p.meta", `Read from Steamworks ${sw.read ? ago(sw.read) : ""}.`));
}

function curatorsView() {
  const c = state.game.curators;
  const list = c?.list || [];
  const reach = list.reduce((n, x) => n + x.followers, 0);
  const counts = Object.entries(CURATOR_STATE).map(([k, [label]]) => [list.filter((x) => x.state === k).length, label.toLowerCase()]).filter(([n]) => n);
  const link = (href, text, primary) => href ? h(`a.btn${primary ? ".primary" : ""}`, { href, target: "_blank", rel: "noopener" }, text, " ↗") : null;
  const card = (x) => {
    const [label, cls] = CURATOR_STATE[x.state] || CURATOR_STATE.recommended;
    return h("div.card.cur",
      x.avatar ? h("img.cur-avatar", { src: x.avatar, alt: "", loading: "lazy", onerror: (e) => { e.currentTarget.hidden = true; } }) : null,
      h("div.bundle-body",
        h("div.bundle-head", h("a", { href: x.url, target: "_blank", rel: "noopener" }, h("b", x.name)), h(`span.pill${cls}`, label),
          isRecent(x.seen) ? h("span.pc-new", "New") : null),
        h("div.bundle-meta", [`${fmtNum(x.followers)} followers`, x.time ? h("span", { title: fmtDateTime(x.time) }, fmtDate(x.time)) : null,
          x.free ? "got the game free" : null, x.paid ? "paid to review" : null].filter(Boolean).flatMap((f, i) => i ? [" · ", f] : [f])),
        x.blurb ? h("p.bundle-note", x.blurb) : null,
        h("div.bundle-actions", link(x.link, "Their full review", true), link(x.url, "Curator page"), link(x.group, "Their Steam group"))));
  };
  return h("div",
    about("The Steam curators who reviewed this game, most followers first, from the list on the store's ",
      h("a", { href: `https://store.steampowered.com/curators/curatorsreviewing/?appid=${state.game.appId}`, target: "_blank", rel: "noopener" }, "Curators reviewing this game ↗"),
      " page, checked every 6 hours", c?.at ? `, last change ${ago(c.at)}` : "", ". Discord pings you for each new one. To thank a curator or reply, use their full review if it links to one, or leave a comment in their Steam group. Steam has no official way to read this list, so it can stop working if Steam changes that page. ",
      h("a", { href: "https://partner.steamgames.com/doc/marketing/curators", target: "_blank", rel: "noopener" }, "Curators and Curator Connect ↗")),
    list.length ? h("p.ov-calm", { style: "margin:0 0 12px" }, `${plural(list.length, "curator")}: ${counts.map(([n, l]) => `${n} ${l}`).join(", ")}. ${fmtNum(reach)} followers in all.`) : null,
    ...(list.length ? list.map(card) : [h("p.empty", c ? "No curator has reviewed this game yet." : "Looked up on the next run (within 5 min).")]));
}

// Bundles: the ones on Steam the game is in (feedback/community.py reads them daily from its store
// page), and the games you'd like to bundle it with, saved in bundles.json in the data repo
// ({appId: {otherAppId: {at, name, status, note}}}). The collector looks each of those up on the
// next run: name, developer, price and reviews.
const BUNDLE_PATH = "bundles.json";
const BUNDLE_STATUS = [["idea", "Idea"], ["contacted", "Contacted"], ["yes", "Said yes"], ["no", "Said no"]];
// Steam's support form for a game: its first page lists how to reach the developer.
const contactUrl = (appId) => `https://help.steampowered.com/en/wizard/HelpWithGameTechnicalIssue?appid=${appId}`;
const bundleWith = () => Object.entries(state.bundleWith?.[state.game.appId] || {})
  .map(([appId, w]) => ({ appId: Number(appId), ...w, info: state.game.partners?.[appId] || null }))
  .sort((a, b) => b.at - a.at);

function bundlesView() {
  const id = state.game.appId;
  const list = state.game.bundles?.list || [];
  const bundled = new Set(list.flatMap((b) => b.apps.map((a) => a.appId)));
  const wanted = bundleWith();
  const storeLink = (appId, text) => h("a", { href: `https://store.steampowered.com/app/${appId}/`, target: "_blank", rel: "noopener" }, text);
  const bundleCard = (b) => h("div.card.bundle",
    b.image ? h("img.bundle-img", { src: b.image, alt: "", loading: "lazy" }) : null,
    h("div.bundle-body",
      h("div.bundle-head", h("b", b.name), b.bundleDiscount ? h("span.pill", `−${b.bundleDiscount}% bundle discount`) : null),
      h("div.bundle-apps", plural(b.apps.length, "game"), ": ", ...b.apps.flatMap((a, i) => [i ? ", " : null, a.appId === id ? h("b", a.name || a.appId) : storeLink(a.appId, a.name || `App ${a.appId}`)])),
      h("div.bundle-meta", b.price ? (b.fullPrice && b.fullPrice !== b.price ? [h("s", b.fullPrice), " ", b.price] : b.price) : null, b.price ? " · " : null,
        h("a", { href: `https://store.steampowered.com/bundle/${b.id}/`, target: "_blank", rel: "noopener" }, "Store page ↗"))));
  const wantCard = (w) => {
    const info = w.info;
    const name = info?.name || w.name || `App ${w.appId}`;
    const makers = [...new Set([...(info?.developers || []), ...(info?.publishers || [])])];
    const r = info?.reviews;
    const facts = [
      makers.length ? `by ${makers.join(", ")}` : null,
      info?.comingSoon ? "coming soon" : info?.released ? `out ${info.released}` : null,
      info?.price || null,
      // Steam's word for the score, except when it has too few reviews for one ("7 user reviews").
      r?.total ? `${/^\d/.test(r.desc || "") ? "" : `${r.desc}: `}${Math.round(100 * r.positive / r.total)}% of ${plural(r.total, "review")} positive` : info && !info.missing ? "no reviews yet" : null,
    ].filter(Boolean);
    return h("div.card.bundle",
      h("img.bundle-img", { src: info?.capsule || `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${w.appId}/header.jpg`, alt: "", loading: "lazy", onerror: (e) => { e.currentTarget.hidden = true; } }),
      h("div.bundle-body",
        h("div.bundle-head", storeLink(w.appId, h("b", name)), bundled.has(w.appId) ? h("span.pill.pill-good", "In a bundle together") : null),
        info?.missing ? h("div.bundle-meta", "Steam has no public store page for this app id.") : facts.length ? h("div.bundle-meta", facts.join(" · ")) : h("div.bundle-meta", "Looked up on the next run (within 5 min)."),
        w.note ? h("p.bundle-note", w.note) : null,
        h("div.bundle-actions",
          h("a.btn.primary", { href: contactUrl(w.appId), target: "_blank", rel: "noopener" }, "Contact the developer ↗"),
          chips(BUNDLE_STATUS, w.status || "idea", (v) => setBundleWith(w.appId, { status: v }, `${name}: ${BUNDLE_STATUS.find(([k]) => k === v)[1].toLowerCase()}`), "Status"),
          h("button.linkish", { type: "button", onclick: () => askBundleWith(w) }, "Note"),
          h("button.linkish", { type: "button", onclick: () => setBundleWith(w.appId, null, `${name} removed`) }, "Remove"))));
  };
  return h("div",
    h("section.ov-section",
      h("h3", "Bundles on Steam", h("span.ov-count", list.length)),
      about( "The bundles this game is in, from its store page, checked daily", state.game.bundles?.at ? `, last ${ago(state.game.bundles.at)}` : "", ". ",
        h("a", { href: "https://partner.steamgames.com/doc/store/application/bundles", target: "_blank", rel: "noopener" }, "How bundles work ↗")),
      ...(list.length ? list.map(bundleCard) : [h("p.empty", "Not in any bundle yet.")])),
    h("section.ov-section",
      h("h3", "Games to bundle with", h("span.ov-count", wanted.length), h("button.btn", { type: "button", style: "margin-left:auto", onclick: () => askBundleWith() }, "+ Add a game")),
      about( "Games you'd like to bundle this one with. Contact the developer opens Steam's support page for that game, which lists how to reach them; mark where each one stands."),
      ...(wanted.length ? wanted.map(wantCard) : [h("p.empty", "None yet: add a game by its store link or app id.")])));
}

// Adds a game to bundle with (by its store link or app id), or edits the note on one.
function askBundleWith(w) {
  const input = w ? null : h("input.dlg-input", { type: "text", required: true, placeholder: "https://store.steampowered.com/app/3203590/… or 3203590", spellcheck: "false" });
  const note = h("textarea.dlg-input", { rows: 2, placeholder: "Why it fits, who you talked to…" }, w?.note || "");
  formDialog(w ? `Note: ${w.info?.name || w.name || `App ${w.appId}`}` : "Add a game to bundle with", [
    input ? h("label.dlg-label", "Store link or app id", input) : null,
    h("label.dlg-label", "Note (optional)", note),
  ], w ? "Save" : "Add", () => {
    if (!input) return { appId: w.appId };
    return appFromInput(input.value, state.bundleWith);
  }).then((got) => {
    if (!got) return;
    const fields = { note: note.value.trim() || null, ...(w ? {} : { name: got.name, status: "idea", at: now() }) };
    setBundleWith(got.appId, fields, w ? "Note saved" : "Added: looked up on the next run");
  });
}

// {appId, name} from a Steam store link or an app id typed in a dialog; throws what's wrong with it.
// `saved` is the dashboard file the game goes in ({appId: {otherAppId: …}}).
function appFromInput(text, saved) {
  const m = text.trim().match(/\/app\/(\d+)(?:\/([^/?#]+))?/) || text.trim().match(/^(\d+)$/);
  if (!m) throw new Error("Paste the game's Steam store link, or its app id (the number in the link).");
  const appId = Number(m[1]);
  if (appId === state.game.appId) throw new Error("That's this game.");
  if (saved?.[state.game.appId]?.[appId]) throw new Error("That game is already on the list.");
  // A name from the link until the collector looks the game up.
  let name = null;
  try { name = m[2] ? decodeURIComponent(m[2]).replace(/_/g, " ") : null; } catch {}
  return { appId, name };
}

// Changes one game on the list (null removes it).
function setBundleWith(appId, fields, done) {
  const game = String(state.game.appId);
  saveData("bundleWith", BUNDLE_PATH, (data) => {
    const list = (data[game] ||= {});
    if (fields) list[appId] = { ...(list[appId] || {}), ...fields };
    else delete list[appId];
    if (!Object.keys(list).length) delete data[game];
    return data;
  }, `Feedback: bundle with ${appId} ${fields ? "updated" : "removed"} [skip ci]`, done);
}

// Competitors: similar games you compare this one with, saved in competitors.json in the data repo
// ({appId: {otherAppId: {at, name}}}). feedback/community.py reads each one hourly: the day's peak
// players, its review totals per day and its update posts (state.game.competitors), so a drop shows
// as "everyone dropped" or "only we dropped".
const COMPETITOR_PATH = "competitors.json";
const competitors = () => Object.entries(state.compareWith?.[state.game.appId] || {})
  .map(([appId, w]) => ({ appId: Number(appId), ...w, info: state.game.competitors?.[appId] || null }))
  .sort((a, b) => b.at - a.at);
const WEEK = 7;

// The game's own daily peak players ({day: n}, UTC days like the collector's) from its player count,
// which is stored on change: a count holds until the next one.
function ownPeaks() {
  const series = state.game.players || [];
  const peaks = {};
  series.forEach(([t, n], i) => {
    const until = series[i + 1]?.[0] ?? now();
    for (let d = Math.floor(t / DAY); d <= Math.floor(until / DAY); d++) {
      const key = isoDay(d * DAY);
      peaks[key] = Math.max(n, peaks[key] ?? 0);
    }
  });
  return peaks;
}
// Average daily peak over `days` full days ending `ago` days before today (today is still going).
function peakAverage(peaks, days, ago = 1) {
  const today = Math.floor(now() / DAY);
  const values = Array.from({ length: days }, (_, i) => peaks[isoDay((today - ago - i) * DAY)]).filter((v) => v != null);
  return values.length >= Math.ceil(days * 0.7) ? values.reduce((a, b) => a + b, 0) / values.length : null;
}
// Players this week against the week before, as a share (−0.2 is 20% fewer), or null without the data.
function weekChange(peaks) {
  const was = peakAverage(peaks, WEEK, WEEK + 1), is = peakAverage(peaks, WEEK);
  return was == null || is == null || was < 1 ? null : is / was - 1;
}
// Review totals ({day: {positive, negative}}): the newest, and how many came in over the last week.
function reviewFacts(totals) {
  const days = Object.keys(totals || {}).sort();
  if (!days.length) return null;
  const last = totals[days[days.length - 1]];
  const weekAgo = days.filter((d) => d <= isoDay(now() - WEEK * DAY)).pop();
  const count = (r) => r.positive + r.negative;
  return { total: count(last), positive: last.positive, week: weekAgo ? count(last) - count(totals[weekAgo]) : null };
}
const pct = (share) => `${share > 0 ? "+" : share < 0 ? "−" : "±"}${Math.abs(Math.round(share * 100))}%`;
const median = (list) => { const s = list.slice().sort((a, b) => a - b); return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2; };

// How much a game's players usually swing week to week: the spread (standard deviation) of its
// weekly changes over the 8 weeks before this one, or null with under 3 of them.
function weeklySwing(peaks) {
  const changes = [];
  for (let k = 1; k <= 8; k++) {
    const was = peakAverage(peaks, WEEK, 1 + WEEK * (k + 1)), is = peakAverage(peaks, WEEK, 1 + WEEK * k);
    if (was != null && is != null && was >= 1) changes.push(is / was - 1);
  }
  if (changes.length < 3) return null;
  const m = changes.reduce((a, b) => a + b, 0) / changes.length;
  return Math.sqrt(changes.reduce((a, c) => a + (c - m) ** 2, 0) / (changes.length - 1));
}
const MIN_COMPARE_PLAYERS = 10; // average daily peak, this week and last, before a drop means anything
const DEFAULT_SWING = 0.15; // until a game has 4 weeks of history

// The one line that says what the numbers mean: did only this game drop, or everyone? A gap only
// counts when it's bigger than 2 × the usual week-to-week swing of this game and of the others
// (median), together; less is normal ups and downs.
function competitorVerdict(own, others) {
  if (!others.length) return null;
  const m = median(others.map((o) => o.change));
  const vs = `similar games ${pct(m)} (median of ${others.length})`;
  if (own.change == null || own.players < MIN_COMPARE_PLAYERS) return ["calm", `Too few players of your own these two weeks to compare (needs an average daily peak of ${MIN_COMPARE_PLAYERS}). Players this week against last: ${vs}.`];
  const swing = (x) => Math.max(0.03, x ?? DEFAULT_SWING);
  const theirs = median(others.map((o) => swing(o.swing)));
  const band = Math.max(0.1, 2 * Math.sqrt(swing(own.swing) ** 2 + theirs ** 2));
  const noise = `Your players usually swing ${own.swing == null ? "(not known yet, under 4 weeks)" : `about ${pct(own.swing).slice(1)}`} a week, so only a gap over ${Math.round(band * 100)} points counts.`;
  if (own.change - m <= -band) return ["bad", `Only you dropped: players ${pct(own.change)} this week against last, while ${vs}. ${noise} Look at what changed for this game: an update, a bug, a sale ending.`];
  if (own.change - m >= band) return ["good", `You're beating the market: players ${pct(own.change)} this week against last, while ${vs}. ${noise}`];
  if (m <= -theirs * 2 && m <= -0.1) return ["calm", `Everyone dropped: players ${pct(own.change)} this week against last, and ${vs}. Likely the season or a big release elsewhere, not your game.`];
  if (Math.abs(own.change - m) >= 0.15) return ["calm", `Within your usual ups and downs: players ${pct(own.change)} this week against last, ${vs}. ${noise}`];
  return ["calm", `In step with similar games: players ${pct(own.change)} this week against last, ${vs}.`];
}

function competitorsView() {
  const list = competitors();
  const mine = ownPeaks();
  const rows = list.map((w) => ({ ...w, name: w.info?.name || w.name || `App ${w.appId}`, peaks: w.info?.peaks || {} }));
  const facts = (peaks) => ({ change: weekChange(peaks), swing: weeklySwing(peaks), players: Math.min(peakAverage(peaks, WEEK) ?? 0, peakAverage(peaks, WEEK, WEEK + 1) ?? 0) });
  const verdict = competitorVerdict(facts(mine), rows.map((r) => facts(r.peaks)).filter((v) => v.change != null));
  const since = Math.min(...rows.flatMap((r) => Object.keys(r.peaks)).map(dayTime));
  const storeLink = (appId, text) => h("a", { href: `https://store.steampowered.com/app/${appId}/`, target: "_blank", rel: "noopener" }, text);
  const row = ({ appId, name, capsule, peaks, reviews, updates, info, own }) => {
    const change = weekChange(peaks);
    const r = reviewFacts(reviews);
    const lastUpdate = (updates || []).slice().sort((a, b) => b.time - a.time)[0];
    const yesterday = peaks[isoDay(now() - DAY)] ?? peaks[isoDay(now())];
    const facts = [
      yesterday != null ? `peak ${fmtNum(yesterday)} players yesterday` : null,
      r?.total ? `${Math.round(100 * r.positive / r.total)}% of ${fmtNum(r.total)} reviews positive${r.week ? `, +${r.week} this week` : ""}` : null,
    ].filter(Boolean);
    return h(`div.card.bundle${own ? ".cmp-own" : ""}`,
      h("img.bundle-img.cmp-img", { src: capsule || `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appId}/header.jpg`, alt: "", loading: "lazy", onerror: (e) => { e.currentTarget.hidden = true; } }),
      h("div.bundle-body",
        h("div.bundle-head", own ? h("b", name, " (you)") : storeLink(appId, h("b", name)),
          change != null ? h(`span.cmp-change.${change <= -0.15 ? "down" : change >= 0.15 ? "up" : "level"}`, { title: "Average daily peak players, the last 7 days against the 7 before" }, pct(change), " this week") : null),
        info?.missing ? h("div.bundle-meta", "Steam has no public store page for this app id.")
          : info || own ? h("div.bundle-meta", facts.join(" · ") || "Players and reviews show after the next hourly check.")
          : h("div.bundle-meta", "Looked up on the next run (within 5 min)."),
        lastUpdate ? h("div.bundle-meta", "Last update: ", h("a", { href: lastUpdate.url, target: "_blank", rel: "noopener" }, lastUpdate.version ? `v${lastUpdate.version}` : lastUpdate.name.slice(0, 50)), `, ${ago(lastUpdate.time)}`) : null,
        own ? null : h("div.bundle-actions", h("button.linkish", { type: "button", onclick: () => setCompareWith(appId, null, `${name} removed`) }, "Remove"))));
  };
  const own = { appId: state.game.appId, name: state.game.meta?.name || "This game", capsule: state.game.meta?.capsule, peaks: mine, reviews: state.game.reviewTotals, updates: state.game.releases, own: true };
  return h("div",
    h("section.ov-section",
      h("h3", "Compared with similar games", h("span.ov-count", list.length), h("button.btn", { type: "button", style: "margin-left:auto", onclick: () => askCompareWith() }, "+ Add a game")),
      verdict ? h(`p.cmp-verdict.${verdict[0]}`, verdict[1])
        : h("p.ov-calm", !list.length ? "Add 5 to 10 games like this one (same genre, size or price) to see whether a drop in players is yours alone or everyone's."
          : `Needs two weeks of players to compare: collecting${Number.isFinite(since) ? ` since ${fmtShort(since)}` : " from the next run"}. Steam keeps no history, so it starts when a game is added.`),
      list.length ? competitorChart(own, rows) : null,
      about("Each game is read hourly from Steam: its player count (kept as the day's peak), its reviews and its update posts. \"This week\" is the average daily peak over the last 7 full days against the 7 before, so a game with 10 players and one with 10,000 compare fairly. A gap only counts when it's bigger than these games' usual week-to-week swings, and only from an average daily peak of 10 players. Days are UTC."),
      row(own),
      ...rows.map((r) => row({ ...r, ...(r.info || {}), name: r.name, peaks: r.peaks }))));
}

// Daily peak players for this game and the median of the others, each as a share of its own average
// over the chart, so games of any size line up; the others are faint lines behind.
function competitorChart(own, rows) {
  // The last 60 days, or from the first day any similar game was read.
  const end = Math.floor(now() / DAY) * DAY;
  const first = Math.min(...rows.flatMap((r) => Object.keys(r.peaks)).map((d) => Date.parse(d + "T00:00:00Z") / 1000));
  const start = Math.max(end - 60 * DAY, Math.min(first, end - 2 * DAY));
  const days = Array.from({ length: (end - start) / DAY }, (_, i) => isoDay(start + i * DAY));
  const indexed = (peaks) => {
    const values = days.map((d) => peaks[d] ?? null);
    const known = values.filter((v) => v != null);
    const avg = known.reduce((a, b) => a + b, 0) / (known.length || 1);
    return avg >= 1 ? values.map((v) => (v == null ? null : v / avg)) : null;
  };
  const others = rows.map((r) => ({ name: r.name, values: indexed(r.peaks), peaks: r.peaks })).filter((o) => o.values && o.values.filter((v) => v != null).length >= 2);
  const mine = indexed(own.peaks);
  if (!others.length) return null;
  const med = days.map((_, i) => { const v = others.map((o) => o.values[i]).filter((x) => x != null); return v.length ? median(v) : null; });
  const max = Math.max(2, Math.ceil(Math.max(...others.flatMap((o) => o.values), ...(mine || []), ...med) * 2) / 2);
  const x = (t) => M.left + ((t - start) / (end - DAY - start)) * (W - M.left - M.right);
  const y = (v) => H - M.bottom - (v / max) * (H - M.top - M.bottom);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img", "aria-label": "Daily peak players against each game's own average" });
  yAxis(svg, y, max, (v) => `${Math.round(v * 100)}%`);
  svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: y(1), y2: y(1), class: "grid" }));
  timeAxis(svg, x, start, end - DAY);
  releaseMarkers(svg, x, markers(start, end));
  const path = (values, attrs) => {
    let d = "", pen = false;
    values.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? "L" : "M"}${x(start + i * DAY).toFixed(1)},${y(v).toFixed(1)}`; pen = true; });
    if (d) svg.append(svgEl("path", { d, fill: "none", "stroke-linejoin": "round", ...attrs }));
  };
  for (const o of others) path(o.values, { stroke: "var(--fb-muted)", "stroke-width": 1, opacity: 0.35 });
  path(med, { stroke: "var(--fb-ink-2)", "stroke-width": 2, "stroke-dasharray": "5 3" });
  if (mine) path(mine, { stroke: "var(--fb-accent)", "stroke-width": 2.5 });
  const cross = svgEl("line", { y1: M.top, y2: H - M.bottom, class: "cross", visibility: "hidden" });
  svg.append(cross);
  const legend = h("div.legend", h("span", h("i", { style: "background:var(--fb-accent)" }), "You"), h("span", h("i", { style: "background:var(--fb-ink-2)" }), "Median of similar games"), h("span", h("i", { style: "background:var(--fb-muted);opacity:.5" }), "Each similar game"));
  const { card, tip } = chartCard("Players against their usual", "Each game's daily peak players as a share of its own average over the chart, the last 60 days at most (100% is a usual day). Lines apart are what's yours alone; lines together are the market.", legend, svg, null);
  svg.addEventListener("pointermove", (e) => {
    const box = svg.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const i = Math.max(0, Math.min(days.length - 1, Math.round(((px - M.left) / (W - M.left - M.right)) * (days.length - 1))));
    const t = start + i * DAY;
    cross.setAttribute("x1", x(t)); cross.setAttribute("x2", x(t)); cross.setAttribute("visibility", "visible");
    const line = (label, v, n) => v == null ? null : h("div", h("b", `${Math.round(v * 100)}%`), ` ${label}`, n != null ? h("span.t", ` (${fmtNum(n)} peak)`) : null);
    showTip(card, tip, svg, x(t), y(mine?.[i] ?? med[i] ?? 1), [h("div.t", fmtDate(t)), line("you", mine?.[i], own.peaks[days[i]]), line("median of similar games", med[i])].filter(Boolean));
  });
  svg.addEventListener("pointerleave", () => { tip.style.display = "none"; cross.setAttribute("visibility", "hidden"); });
  return card;
}

// Adds a game to compare with, by its store link or app id.
function askCompareWith() {
  const input = h("input.dlg-input", { type: "text", required: true, placeholder: "https://store.steampowered.com/app/3203590/… or 3203590", spellcheck: "false" });
  formDialog("Add a game to compare with", [h("label.dlg-label", "Store link or app id", input)], "Add", () => appFromInput(input.value, state.compareWith))
    .then((got) => got && setCompareWith(got.appId, { name: got.name, at: now() }, "Added: read on the next run"));
}

// Changes one game on the list (null removes it).
function setCompareWith(appId, fields, done) {
  const game = String(state.game.appId);
  saveData("compareWith", COMPETITOR_PATH, (data) => {
    const list = (data[game] ||= {});
    if (fields) list[appId] = { ...(list[appId] || {}), ...fields };
    else delete list[appId];
    if (!Object.keys(list).length) delete data[game];
    return data;
  }, `Feedback: compare with ${appId} ${fields ? "added" : "removed"} [skip ci]`, done);
}

// Everything else the collector keeps, by topic, each folded away: numbers that aren't worth a view
// of their own yet but might be one day. Each section says where its data comes from.
function moreView() {
  const sections = [moreWishlists(), moreReviews(), moreStore(), moreCommunity(), moreUpdates(), moreSales(), moreMedia(), moreCompetitors(), moreClaude()].filter(Boolean);
  return h("div",
    about("Everything else the collector saves that has no view of its own: open a topic to see it. All of it comes from the same runs as the rest of the dashboard."),
    sections.length ? sections : h("p.empty", "Nothing extra collected for this game yet."));
}
const moreSection = (title, hint, ...kids) => h("details.card.more", h("summary", h("b", title), hint ? h("span.meta", " · " + hint) : null), ...kids);
const kvTable = (rows) => h("table.data", ...rows.filter(([, v]) => v != null && v !== "" && !(Array.isArray(v) && !v.length))
  .map(([k, v]) => h("tr", h("th", k), h("td", Array.isArray(v) ? v.join(", ") : v))));
const share = (n, d) => d ? `${Math.round((n / d) * 100)}%` : "–";
// A breakdown as rows with a share bar: [[label, value, extra]] biggest first.
// The 15 biggest; the share still counts all of them.
function shareTable(head, rows, fmt = (v) => v) {
  const total = rows.reduce((a, [, v]) => a + Math.max(0, v), 0);
  return h("table.data.share", h("tr", ...head.map((x) => h("th", x))),
    ...rows.sort((a, b) => b[1] - a[1]).slice(0, 15).map(([label, v, extra]) => h("tr", h("td", label), h("td", fmt(v)),
      h("td", h("span.share-bar", { style: `width:${total ? Math.max(2, Math.round((Math.max(0, v) / total) * 80)) : 0}px` }), " ", share(Math.max(0, v), total)),
      extra != null ? h("td", extra) : null)));
}

function moreWishlists() {
  const days = wishlistDays();
  if (!days.length) return null;
  const sum = { adds: 0, deletes: 0, purchases: 0, gifts: 0, windows: 0, mac: 0, linux: 0 }, countries = {}, languages = {};
  for (const [, v] of days) {
    for (const k of Object.keys(sum)) sum[k] += v[k] || 0;
    for (const [into, from] of [[countries, v.countries], [languages, v.languages]])
      for (const [k, a] of Object.entries(from || {})) { const r = (into[k] ||= [0, 0, 0, 0]); a.forEach((n, i) => { r[i] += n; }); }
  }
  const rows = (o, name) => Object.entries(o).map(([k, [a, d, p, g]]) => [name(k), a - d - p - g, `+${a} −${d} · ${p + g} bought`]);
  const partial = wishlistPartial();
  return moreSection("Wishlists", `Steam's daily wishlist report, ${partial ? `from ${fmtDate(dayTime(partial))} (older days still filling in)` : "all days"}`,
    kvTable([
      ["Added", sum.adds.toLocaleString("en-US")], ["Removed", sum.deletes.toLocaleString("en-US")],
      ["Bought from a wishlist", sum.purchases.toLocaleString("en-US")], ["Gifted", sum.gifts.toLocaleString("en-US")],
      ["Kept", sum.adds ? share(sum.adds - sum.deletes, sum.adds) + " of adds weren't removed" : null],
    ]),
    h("h4", "Where players added it from"), shareTable(["Platform", "Adds", "Share"], [["Windows", sum.windows], ["Mac", sum.mac], ["Linux", sum.linux]].filter(([, n]) => n)),
    Object.keys(countries).length ? [h("h4", "By country (still wishlisted)"), shareTable(["Country", "Wishlists", "Share", "Activity"], rows(countries, country))] : null,
    Object.keys(languages).length ? [h("h4", "By store language (still wishlisted)"), shareTable(["Language", "Wishlists", "Share", "Activity"], rows(languages, (k) => k))] : null);
}

function moreReviews() {
  const reviews = items().filter((i) => i.kind === "review" && !i.dev);
  if (!reviews.length) return null;
  const pos = reviews.filter((r) => r.votedUp), neg = reviews.filter((r) => !r.votedUp);
  const month = reviews.filter((r) => r.created > now() - 30 * DAY);
  const hours = (list) => list.length ? `${Math.round(median(list.map((r) => r.playtime || 0)) * 10) / 10} h` : "–";
  const totals = Object.entries(state.game.reviewTotals || {}).sort().at(-1)?.[1];
  const helpful = reviews.filter((r) => r.votesUp || r.votesFunny || r.comments).sort((a, b) => (b.helpfulness || 0) - (a.helpfulness || 0) || b.votesUp - a.votesUp).slice(0, 5);
  return moreSection("Reviews", "from Steam's review data, refreshed hourly",
    kvTable([
      ["Steam's rating", totals?.desc ? `${totals.desc}${totals.score ? ` (${totals.score}/9)` : ""}` : null],
      ["Last 30 days", month.length ? `${share(month.filter((r) => r.votedUp).length, month.length)} positive of ${plural(month.length, "review")}` : "no reviews"],
      ["Median hours at review", `${hours(pos)} positive · ${hours(neg)} negative`],
      ["Negative under 2 h", `${neg.filter((r) => (r.playtime || 0) < 2).length} of ${neg.length} (inside Steam's refund window)`],
      ["Still playing", `${reviews.filter((r) => r.playtimeRecent).length} of ${reviews.length} played in the last two weeks (${pos.filter((r) => r.playtimeRecent).length} positive, ${neg.filter((r) => r.playtimeRecent).length} negative)`],
      ["Played more since", `${reviews.filter((r) => (r.playtimeForever || 0) > (r.playtime || 0) + 0.5).length} kept playing after reviewing`],
      ["Steam Deck", `${reviews.filter((r) => r.deck).length} mostly on Deck`],
      ["Bought on Steam", `${reviews.filter((r) => r.steamPurchase).length} · key ${reviews.filter((r) => r.steamPurchase === false && !r.receivedForFree).length} · free ${reviews.filter((r) => r.receivedForFree).length}`],
      ["Early Access", reviews.some((r) => r.earlyAccess) ? `${reviews.filter((r) => r.earlyAccess).length} written in Early Access` : null],
      ["Refunded", reviews.some((r) => "refunded" in r) ? `${reviews.filter((r) => r.refunded).length} refunded after reviewing` : null],
      ["Replies under reviews", plural(reviews.reduce((a, r) => a + (r.comments || 0), 0), "comment")],
    ]),
    helpful.length ? [h("h4", "Most helpful"), ...helpful.map((r) => h("div.more-line",
      h("a", { href: r.url, target: "_blank", rel: "noopener" }, r.votedUp ? "👍 " : "👎 ", (r.triage?.summary || r.text || "").slice(0, 120)),
      h("span.meta", ` · ${r.votesUp || 0} helpful · ${r.votesFunny || 0} funny · ${plural(r.comments || 0, "comment")}`)))] : null);
}

function moreStore() {
  const d = state.game.meta?.details;
  if (!d) return null;
  return moreSection("Store page", "from Steam's store data, every run",
    kvTable([
      ["Recommendations", d.recommendations?.toLocaleString("en-US")],
      ["Metacritic", d.metacritic ? h("a", { href: d.metacriticUrl, target: "_blank", rel: "noopener" }, d.metacritic, " ↗") : null],
      ["Price", d.free ? "Free" : d.price != null ? usd(d.price / 100, 2) : null],
      ["DLC", d.dlc || null],
      ["Achievements", d.achievements],
      ["Genres", d.genres],
      ["Features", (d.categories || []).filter((c) => !c.startsWith("#"))],
      ["Platforms", d.platforms],
      ["Controller", d.controller],
      ["Languages", d.languages?.length ? `${d.languages.length}: ${d.languages.join(", ")}` : null],
      ["Age rating", d.age],
      ["Developer", d.developers], ["Publisher", d.publishers],
      ["Website", d.website ? h("a", { href: d.website, target: "_blank", rel: "noopener" }, d.website) : null],
    ]));
}

function moreCommunity() {
  const online = state.game.followersOnline || [], inGame = state.game.followersInGame || [];
  const invite = state.index.discord?.invite;
  if (!online.length && !inGame.length && !invite) return null;
  const peak = (series, days) => Math.max(0, ...series.filter(([t]) => t > now() - days * DAY).map(([, v]) => v));
  return moreSection("Community", "followers on Steam, hourly",
    kvTable([
      ["Followers online now", online.at(-1)?.[1]],
      ["Most online, 7 days", online.length ? peak(online, 7) : null],
      ["Followers in the game now", inGame.at(-1)?.[1]],
      ["Most in the game, 7 days", inGame.length ? peak(inGame, 7) : null],
      ["Discord invite", invite ? h("a", { href: invite.startsWith("http") ? invite : `https://discord.gg/${invite}`, target: "_blank", rel: "noopener" }, invite) : null],
    ]),
    online.length > 1 ? h("div.meta", "Online followers, last 7 days: ", spark(online.filter(([t]) => t > now() - 7 * DAY).map(([, v]) => v))) : null);
}

function moreUpdates() {
  const list = updates();
  if (!list.length) return null;
  return moreSection("Updates", "from the update posts on Steam",
    h("table.data", h("tr", h("th", "Update"), h("th", "Date"), h("th", "Build"), h("th", "👍"), h("th", "👎"), h("th", "Comments"), h("th", "Tags")),
      ...list.map((r) => h("tr", h("td", h("a", { href: r.url, target: "_blank", rel: "noopener" }, releaseLabel(r))), h("td", fmtDate(r.time)),
        h("td", r.buildId ? `${r.buildId}${r.branch ? ` (${r.branch})` : ""}` : ""), h("td", r.votesUp ?? ""), h("td", r.votesDown ?? ""), h("td", r.comments ?? ""),
        h("td", (r.tags || []).filter((t) => t !== "mod_reviewed").join(", "))))),
    ...list.filter((r) => r.notes).map((r) => h("details.issue-more", h("summary", `Patch notes: ${releaseLabel(r)}`), h("div.text.notes", r.notes))));
}

// The game's package that sold the most units (from the sales breakdown), for its refund page.
function refundPackage() {
  const units = {};
  for (const [, t] of salesDays()) for (const [pkg, [, n]] of Object.entries(t.breakdown?.packages || {})) units[pkg] = (units[pkg] || 0) + n;
  return Object.entries(units).sort((a, b) => b[1] - a[1])[0]?.[0] || null;
}

function moreSales() {
  const days = salesDays();
  if (!days.length) return null;
  const names = state.sales?.names || {};
  const sum = {}, totals = { tax: 0, returns: 0, gross: 0 };
  for (const [, t] of days) {
    totals.tax += t.tax || 0; totals.returns += t.returns || 0; totals.gross += t.gross || 0;
    for (const [kind, rows] of Object.entries(t.breakdown || {})) for (const [k, [net, units]] of Object.entries(rows)) {
      const r = ((sum[kind] ||= {})[k] ||= [0, 0]);
      r[0] += net; r[1] += units;
    }
  }
  const label = (kind, k) => kind === "sales" ? (k === "full price" ? "Full price" : names.sales?.[k] || `Sale ${k}`)
    : kind === "packages" ? names.packages?.[k] || `Package ${k}` : kind === "bundles" ? names.bundles?.[k] || `Bundle ${k}`
    : kind === "items" ? names.items?.[k] || `Item ${k}` : /Countries|countryReturns/.test(kind) ? country(k) : k;
  const TITLES = { platforms: "Platform", types: "Type", packages: "Package", bundles: "Bundle", sales: "Price", currencies: "Currency", items: "In-game item", countryReturns: "Refunds by country", activationCountries: "Key activations by country" };
  const tables = Object.entries(TITLES).filter(([kind]) => sum[kind]).map(([kind, title]) => {
    const rows = Object.entries(sum[kind]).map(([k, [net, units]]) => kind === "activationCountries" ? [label(kind, k), units] : [label(kind, k), net, `${units} units`]);
    return [h("h4", title), kind === "activationCountries" ? shareTable([title, "Keys", "Share"], rows) : shareTable([title, "Net", "Share", "Units"], rows, (v) => usd(v, 2))];
  });
  return moreSection("Sales", "every day Steam has, from the sales API",
    kvTable([["Gross", usd(totals.gross, 2)], ["Refunded", usd(totals.returns, 2)], ["Tax", usd(totals.tax, 2)]]),
    tables.length ? tables.flat() : h("p.meta", "The platform, price, package and currency split shows after the next sales sync."));
}

function moreMedia() {
  const tw = state.game.media?.twitch || {};
  const yt = Object.values(state.game.media?.items || {}).filter((i) => i.source === "youtube");
  const clips = Object.values(tw.clips || {}), vods = Object.values(tw.videos || {});
  const comments = yt.filter((v) => v.topComments?.length);
  const countries = {}, tags = {};
  for (const v of yt) {
    if (v.channel?.country) countries[v.channel.country] = (countries[v.channel.country] || 0) + 1;
    for (const t of [...(v.tags || []), ...(v.topics || [])]) tags[t.toLowerCase()] = (tags[t.toLowerCase()] || 0) + 1;
  }
  if (!clips.length && !vods.length && !comments.length && !Object.keys(countries).length && !tw.category) return null;
  const mediaLine = (m) => h("div.more-line", h("a", { href: m.url, target: "_blank", rel: "noopener" }, m.title || "Untitled"),
    h("span.meta", ` · ${m.author || ""} · ${(m.views || 0).toLocaleString("en-US")} views · ${m.at ? ago(m.at) : ""}`));
  return moreSection("Media", "Twitch clips and VODs, YouTube comments and channels",
    tw.category ? h("p.meta", `Twitch category: ${tw.category.name}`) : null,
    clips.length ? [h("h4", `Twitch clips (${clips.length}, last 30 days)`), ...clips.sort((a, b) => b.views - a.views).slice(0, 10).map(mediaLine)] : null,
    vods.length ? [h("h4", `Twitch VODs (${vods.length})`), ...vods.sort((a, b) => b.views - a.views).slice(0, 10).map(mediaLine)] : null,
    comments.length ? [h("h4", "Top YouTube comments"), ...comments.map((v) => h("details.issue-more", h("summary", v.title),
      ...v.topComments.slice(0, 5).map((c) => h("div.more-line", h("b", c.author || "Someone"), ": ", c.text, h("span.meta", ` · ${c.likes} likes${c.replies ? ` · ${plural(c.replies, "reply")}` : ""}`)))))] : null,
    Object.keys(countries).length ? [h("h4", "Where the YouTube channels are"), shareTable(["Country", "Videos", "Share"], Object.entries(countries).map(([k, n]) => [country(k), n]))] : null,
    Object.keys(tags).length ? [h("h4", "Most used video tags"), h("p.meta", Object.entries(tags).sort((a, b) => b[1] - a[1]).slice(0, 25).map(([t, n]) => `${t} (${n})`).join(", "))] : null);
}

function moreCompetitors() {
  const list = Object.entries(state.game.competitors || {}).filter(([, c]) => c.store);
  if (!list.length) return null;
  // Five columns to fit a phone; Metacritic, DLC and platforms are on hover.
  return moreSection("Competitors' store pages", "daily, for the games on Competitors",
    h("table.data", h("tr", h("th", "Game"), h("th", "Rating"), h("th", "Recs"), h("th", "Price"), h("th", "Langs")),
      ...list.map(([id, c]) => h("tr", { title: [c.store.metacritic ? `Metacritic ${c.store.metacritic}` : null, c.store.dlc ? plural(c.store.dlc, "DLC") : null, (c.store.platforms || []).join(", ")].filter(Boolean).join(" · ") },
        h("td", h("a", { href: `https://store.steampowered.com/app/${id}/`, target: "_blank", rel: "noopener" }, c.name || id)),
        h("td", c.reviewScore?.desc || ""), h("td", c.store.recommendations?.toLocaleString("en-US") ?? ""),
        h("td", c.store.free ? "Free" : c.store.price != null ? usd(c.store.price / 100, 2) : ""), h("td", c.store.languages?.length || "")))));
}

function moreClaude() {
  const days = Object.entries(state.game.usage?.days || {}).sort().slice(-30).reverse();
  if (!days.length) return null;
  const tasks = Object.keys(TASKS);
  // Short column names to fit a phone; the full task name is on hover.
  const SHORT = { sort: "Sort", translate: "Transl.", patch: "Patch", merge: "Merge", reply: "Reply" };
  return moreSection("Claude cost per day", "this game, last 30 days, by task",
    h("table.data", h("tr", h("th", "Day"), h("th", "Total"), ...tasks.map((t) => h("th", { title: TASKS[t] }, SHORT[t] || t))),
      ...days.map(([d, v]) => h("tr", h("td", fmtShort(dayTime(d))), h("td", fmtCost(v.cost || 0)), ...tasks.map((t) => h("td", v.tasks?.[t] ? fmtCost(v.tasks[t].cost) : ""))))));
}

// When the newest thing in each view arrived.
const NEWEST = {
  issues: () => issues("bug").filter(isActive).map((i) => i.lastSeen),
  suggestions: () => issues("suggestion").filter(isActive).map((i) => i.lastSeen),
  loved: () => issues("praise").map((i) => i.lastSeen),
  updates: () => (state.game.releases || []).map((r) => r.time),
  media: () => talk().filter((m) => !m.own).map((m) => m.at),
  curators: () => (state.game.curators?.list || []).map((c) => c.seen),
  feed: () => items().filter((i) => !i.dev).map((i) => i.created),
};
function hasNew(view) {
  const newest = Math.max(0, ...(NEWEST[view]?.() || []).filter(Boolean));
  return isRecent(newest) && newest > Number(store.get(`seen:${state.game.appId}:${view}`) || 0);
}

function issueView(kind) {
  const f = state.filters[kind === "bug" ? "issues" : "suggestions"];
  const wrap = h("div");
  const list = h("div");
  const draw = () => {
    const q = f.q.toLowerCase();
    const shown = issues(kind)
      .filter((i) => f.status === "all" || (f.status === "active" ? isActive(i) : f.status === "still" ? isActive(i) && i.status === "still_happening"
        : f.status === "cleared" ? clearedAs(i) : i.status === "likely_fixed" && !clearedAs(i)))
      .filter((i) => !q || (i.title + " " + i.area + " " + (i.summary || "")).toLowerCase().includes(q))
      .filter((i) => f.sort !== "first" || i.firstSession > 0)
      .filter((i) => f.sort !== "trending" || trend(i))
      .sort(SORTS[f.sort] || SORTS.priority);
    list.replaceChildren(...(shown.length ? shown.map((i) => issueCard(i)) : [h("p.empty", kind === "bug" ? "No issues here." : "No suggestions here.")]));
  };
  const status = chips([["active", "Open"], ["still", "Still happening"], ["fixed", "Likely fixed"], ["cleared", "Marked fixed"], ["all", "All"]], f.status, (v) => { f.status = v; draw(); }, "Status");
  // What costs the most reviews, what most players hit, or what turns new players away.
  const sort = chips([["priority", "Priority"], ["trending", "Trending"], ["negative", "Negative reviews"], ["players", "Most players"], ["first", "First 2 hours"]], f.sort, (v) => { f.sort = v; draw(); }, "Sort");
  const search = h("input", { type: "search", placeholder: "Search issues", value: f.q, oninput: (e) => { f.q = e.target.value; draw(); } });
  wrap.append(h("div.filters", status, h("span.zoom-label", "Sort"), sort, search),
    h("p.meta", "Priority: what reaches buyers counts most. Negative reviews (more with helpful votes), refunds, reports in the first 2 hours, videos and comments by views; Claude's urgency counts a little."),
    list);
  draw();
  return wrap;
}

// The players who raised an issue between two times (one per player, like its mention count).
function playersBetween(issue, from, to) {
  const posts = issue.items.map((id) => state.game.items[id]).filter((p) => p && p.created >= from && p.created < to);
  return new Set(posts.map((p) => p.author?.id || p.id)).size;
}
// Trending: at least 4 players this week, and clearly more than the week before once the game's
// overall post volume is taken into account (a launch or a sale brings more posts about everything):
// at least twice what the week before scaled by all players posting would give, and more than
// chance (2 × √expected). Only once the game has two weeks of posts: before that, everything is up
// on an empty week.
const TREND_MIN = 4;
let volumeCache = null;
function postVolume(t) {
  const key = `${state.game.appId}:${Math.floor(t / 3600)}:${items().length}`;
  if (volumeCache?.key === key) return volumeCache;
  const who = (from, to) => new Set(items().filter((p) => !p.dev && p.created >= from && p.created < to).map((p) => p.author?.id || p.id)).size;
  volumeCache = { key, week: who(t - 7 * DAY, t + 1), before: who(t - 14 * DAY, t - 7 * DAY) };
  return volumeCache;
}
function trend(issue) {
  const t = now();
  if (!items().some((p) => !p.dev && p.created < t - 14 * DAY)) return null;
  const week = playersBetween(issue, t - 7 * DAY, t + 1), before = playersBetween(issue, t - 14 * DAY, t - 7 * DAY);
  if (week < TREND_MIN) return null;
  const v = postVolume(t);
  const expected = before * (v.before ? v.week / v.before : 1);
  return week >= 2 * expected && week - expected >= 2 * Math.sqrt(Math.max(expected, 1)) ? { week, before, expected } : null;
}
const trendScore = (i) => { const t = trend(i); return t ? t.week - t.expected : -1; };
function trendTag(issue) {
  const t = trend(issue);
  return t ? h("span.pc-trend", { title: `${plural(t.week, "player")} in the last 7 days, ${t.before} the 7 days before (${Math.round(t.expected * 10) / 10} expected with this week's post volume)` }, "Trending") : null;
}

// The newest update (any update post), and whether an issue first came up after it, within its
// first 30 days: what the update may have broken.
const latestUpdate = () => (state.game.releases || []).reduce((a, r) => (!a || r.time > a.time ? r : a), null);
const updateName = (r) => r.version ? `v${r.version}` : "the latest update";
function sinceTag(issue) {
  const r = latestUpdate();
  if (!r || issue.kind === "praise" || issue.firstSeen < r.time || now() - r.time > 30 * DAY) return null;
  return h("span.pc-since", { title: `First reported ${ago(issue.firstSeen)}, after ${r.name} (${fmtDate(r.time)})` }, `Since ${updateName(r)}`);
}

const SORTS = {
  priority: (a, b) => b.priority - a.priority,
  trending: (a, b) => trendScore(b) - trendScore(a) || b.priority - a.priority,
  negative: (a, b) => (b.negativeReviews || 0) - (a.negativeReviews || 0) || b.mentions - a.mentions,
  players: (a, b) => b.mentions - a.mentions || (b.negativeReviews || 0) - (a.negativeReviews || 0),
  first: (a, b) => (b.firstSession || 0) - (a.firstSession || 0) || b.mentions - a.mentions,
};

// How much a bit of praise reaches buyers: each player once, a positive review (on the store page)
// worth 2, more with helpful votes (Steam shows the most voted first: 1 + log2(1 + votes) times),
// any other post 1.
function praiseWeight(issue) {
  const best = {};
  for (const p of issue.items.map((id) => state.game.items[id]).filter(Boolean)) {
    const w = p.kind === "review" && p.votedUp ? 2 * (1 + Math.log2(1 + (p.votesUp || 0))) : 1;
    const who = p.author?.id || p.id;
    best[who] = Math.max(best[who] || 0, w);
  }
  return Object.values(best).reduce((a, b) => a + b, 0);
}

// What players love: praise grouped like ideas, what buyers see most first, ready to copy for a store page.
function lovedView() {
  const list = issues("praise").map((i) => [i, praiseWeight(i)]).sort((a, b) => b[1] - a[1] || b[0].mentions - a[0].mentions || b[0].lastSeen - a[0].lastSeen).map(([i]) => i);
  const copyAll = h("button.btn.primary", { onclick: (e) => copy(list.map((i) => `- ${i.title} (${plural(i.mentions, "player")})`).join("\n"), e.currentTarget) }, "Copy the list");
  return h("div",
    about( "What players praise, grouped like ideas: things to keep, and wording for your store page and trailers. First: what buyers see most. A positive review counts double, more with helpful votes; other posts count once."),
    list.length ? h("div.filters", copyAll) : null,
    ...(list.length ? list.map((i) => issueCard(i)) : [h("p.empty", "No praise grouped yet.")]));
}

// How each update landed: negative reviews before and after it, what it fixed and whether those
// reports stopped, and what's new since.
function updatesView() {
  // Every update post, numbered or not (older ones are often only named).
  const all = (state.game.releases || []).slice().sort((a, b) => a.time - b.time);
  const reviews = items().filter((i) => i.kind === "review");
  const tally = (from, to) => {
    const list = reviews.filter((r) => r.created >= from && r.created < to);
    return { n: list.length, neg: list.filter((r) => !r.votedUp).length };
  };
  // How players took the update: the positive share of the reviews written after it (until the next
  // update) against the game's share in all reviews before it. A verdict only from 10 reviews on, and
  // only when the gap is bigger than chance (2 standard errors); else "about the same as before".
  const MIN_REVIEWS = 10;
  const reception = (w, last, before) => {
    if (!w.n) return h("div.impact-stat", h("b", "–"), h("span", last ? "no reviews since yet" : "no reviews before the next update"));
    const pos = w.n - w.neg, share = pos / w.n;
    const counted = w.n === 1 ? `the 1 review since was ${pos ? "positive" : "negative"}` : `${pos} of ${w.n} reviews since were positive`;
    if (w.n < MIN_REVIEWS) return h("div.impact-stat", h("b", "Too few reviews yet"), h("span", `${counted} (needs ${MIN_REVIEWS})`));
    if (!before.n) return h("div.impact-stat", h("b", `${Math.round(share * 100)}% positive`), h("span", `${counted}; no reviews before to compare with`));
    const was = (before.n - before.neg) / before.n;
    const band = 2 * Math.sqrt(Math.max(was * (1 - was), 0.01) / w.n);
    const [word, cls] = share - was >= band ? ["Liked", ".good"] : was - share >= band ? ["Disliked", ".bad"] : ["Same as before", ""];
    return h(`div.impact-stat${cls}`, { title: `Better or worse than ${Math.round(band * 100)} points counts; less could be chance.` },
      h("b", word), h("span", `${counted} (${Math.round(share * 100)}%), ${Math.round(was * 100)}% before`));
  };
  const cards = all.slice().reverse().map((r) => {
    const i = all.indexOf(r);
    const next = all[i + 1]?.time ?? now();
    const after = tally(r.time, next);
    // What the patch notes fixed, and what you marked fixed in this update.
    const fixed = [...new Set([...(r.matched || []).map((id) => state.game.issues?.[id]),
      ...Object.values(state.game.issues || {}).filter((x) => x.manualFix && x.status === "likely_fixed" && x.fixedUrl === r.url)])].filter(Boolean);
    const partly = (r.partly || []).map((id) => state.game.issues?.[id]).filter((x) => x && x.status !== "likely_fixed");
    const since = Object.values(state.game.issues || {}).filter((x) => x.kind !== "praise" && x.firstSeen >= r.time && x.firstSeen < next);
    const reportsAfter = (x) => x.items.map((id) => state.game.items[id]).filter((p) => p && p.created > r.time).length;
    return h("article.card",
      h("div.pc-top",
        h("div.pc-main", h("span.pc-type", isLaunch(r) ? "Launch" : r.version ? `v${r.version}` : r.name), h("span.pc-prio", fmtDate(r.time))),
        h("div.pc-aside.impact",
          reception(after, !all[i + 1], tally(0, r.time)))),
      fixed.length ? h("div.upd-section", h("b", "Fixed by this update"),
        h("ul.pc-points", ...fixed.map((x) => h("li", h(`span.pk.pk-${x.kind === "bug" ? "bug" : "suggestion"}`, x.kind === "bug" ? "Bug" : "Idea"),
          h("span", x.title, " · ", reportsAfter(x) ? h("span.vote-down", `${plural(reportsAfter(x), "report")} since`) : h("span.s-fixed", "no reports since")))))) : null,
      partly.length ? h("div.upd-section", h("b", "Partly addressed (still open)"),
        h("ul.pc-points", ...partly.map((x) => h("li", h(`span.pk.pk-${x.kind === "bug" ? "bug" : "suggestion"}`, x.kind === "bug" ? "Bug" : "Idea"), h("span", x.title))))) : null,
      since.length ? h("div.upd-section", h("b", "New since this update"),
        h("ul.pc-points", ...since.map((x) => sinceLine(x)))) : null,
      h("div.meta", h("a", { href: r.url, target: "_blank", rel: "noopener" }, "Patch notes ↗")));
  });
  return h("div",
    about( "Each update: how players took it (the share of positive reviews after it against before it; from 10 reviews on, and only a gap bigger than chance), what it fixed (and whether those reports stopped), what it only partly addressed, and what came up since (crossed out once a later update fixed it)."),
    ...(cards.length ? cards : [h("p.empty", "No updates yet.")]));
}

// A bug or idea that came up after an update: crossed out, with where, once a later update fixed it
// (dashed when one only partly fixed it).
function sinceLine(x) {
  const fixed = x.status === "likely_fixed";
  const partly = !fixed && partlyFixed(x);
  return h(`li${fixed ? ".pt-fixed" : partly ? ".pt-partly" : ""}`, h(`span.pk.pk-${x.kind === "bug" ? "bug" : "suggestion"}`, x.kind === "bug" ? "Bug" : "Idea"),
    h("span", `${x.title} (${plural(x.mentions, "player")})`),
    fixed ? h("a.pt-fixed-in", { href: x.fixedUrl || null, target: "_blank", rel: "noopener", title: x.fixReason || "" }, `✓ fixed in ${x.fixedIn}`) : null,
    partly ? partlyLink(partly) : null);
}

// The updates (or your fixes) that helped with an issue without doing what players asked, while
// it isn't fixed.
const partlyFixed = (issue) => issue && issue.status !== "likely_fixed" && issue.partly?.length ? issue.partly : null;
function partlyLink(partly) {
  return h("a.pt-partly-in", { href: partly.at(-1).url || null, target: "_blank", rel: "noopener", title: partly.map((p) => `${p.in}: ${p.reason}`).join("\n") },
    `◐ partly fixed in ${partly.map((p) => p.in).join(", ")}`);
}

function urgencyBadge(u) {
  return h(`span.badge.u-${u}`, h("span.dot", { "aria-hidden": "true" }), URGENCY[u] || u);
}

// Everything updates did about an issue: the fix (or, once players say it's still there, a fix that
// only partly worked, plus "still happening") and every update that partly addressed it.
function statusBadge(issue) {
  const link = (cls, url, title, text) => h(`a.badge.${cls}`, { href: url, target: "_blank", rel: "noopener", title: title || "" }, text);
  const partly = (issue.partly || []).filter((p) => p.in !== issue.fixedIn);
  const partlyBadge = partly.length
    ? link("s-partly", partly.at(-1).url, partly.map((p) => `${p.in}: ${p.reason}`).join("\n"), `◐ Partly addressed in ${partly.map((p) => p.in).join(", ")}`)
    : null;
  const cleared = clearedAs(issue);
  if (cleared) return [h("span.badge.s-fixed", { title: [`You marked this fixed on ${fmtDate(cleared.at)}`, cleared.note].filter(Boolean).join("\n") },
    `✓ Fixed ${fixedWhere(cleared)} · Claude is checking`)];
  // Cleared, then reported again: back on the list.
  const entry = clearedEntry(issue);
  // (After Claude took your note as the fix, it's Claude's "still happening" that says so.)
  const back = entry && issue.lastSeen > entry.at && issue.manualFix !== fixKey(issue, entry)
    ? h("span.badge.s-still", { title: `You marked this fixed on ${fmtDate(entry.at)}` }, "↻ Reported again since you marked it fixed") : null;
  if (issue.status === "likely_fixed")
    return [link("s-fixed", issue.fixedUrl, issue.fixReason, "✓ Likely fixed in " + issue.fixedIn), back];
  if (issue.status === "still_happening")
    return [link("s-partly", issue.fixedUrl, issue.fixReason, `◐ Worked on in ${issue.fixedIn}`), partlyBadge,
      h("span.badge.s-still", { title: "A player says it's still there after the fix" }, "↻ Still happening"), back];
  return [partlyBadge, back];
}

// A post as its own card: click to open the whole post (selecting it for the Speak Selection key),
// click again to fold it; not when using a link, button or toggle inside, or after a drag.
// With `focus` (an issue ID), only the points about that issue are listed.
function postCard(item, { clamp = true, focus = null } = {}) {
  return h(`div.card.post-card${clamp ? ".clamp" : ""}`, { onmousedown: (e) => { e.currentTarget.dataset.down = `${e.clientX},${e.clientY}`; }, onclick: (e) => {
    const [dx, dy] = (e.currentTarget.dataset.down || "0,0").split(",").map(Number);
    if (e.target.closest("a, button, summary") || Math.abs(e.clientX - dx) + Math.abs(e.clientY - dy) > 4) return;
    const card = e.currentTarget;
    const open = !card.classList.contains("is-open");
    card.classList.toggle("is-open", open);
    card.classList.toggle("clamp", clamp && !open);
    card.querySelectorAll("details.full").forEach((d) => { d.open = open; });
    if (open) selectText(card.querySelector("details.full .text") || card.querySelector(".post .text"));
    else window.getSelection().removeAllRanges();
  } }, postView(item, focus));
}

function thumbImg(up) {
  return h("img.thumb.thumb-inline", { src: up ? STEAM_THUMB.up : STEAM_THUMB.down, alt: up ? "positive" : "negative" });
}

// A bug or idea in the post cards' style: type and priority on the left, the rest to the right.
function issueCard(issue) {
  const posts = issue.items.map((id) => state.game.items[id]).filter(Boolean).sort((a, b) => b.created - a.created);
  const postList = h("div", { hidden: true });
  let filled = false;
  const toggle = h("button.btn", { onclick: () => {
    if (!filled) {
      postList.append(...posts.map((p) => postCard(p, { clamp: false, focus: issue.id })));
      filled = true;
    }
    postList.hidden = !postList.hidden;
    toggle.textContent = postList.hidden ? `Show ${plural(posts.length, "post")}` : "Hide posts";
  } }, `Show ${plural(posts.length, "post")}`);
  const copyText = issue.kind === "bug" ? issue.fixPrompt : suggestionText(issue, posts);
  const copyBtn = h("button.btn.primary", { onclick: (e) => copy(copyText, e.currentTarget) }, issue.kind === "bug" ? "Copy fix prompt" : "Copy summary");
  // A ready line for the patch notes, crediting how many players raised it.
  const patchLine = issue.kind === "bug" ? `Fixed: ${issue.title} (reported by ${plural(issue.mentions, "player")})`
    : `${issue.title} (suggested by ${plural(issue.mentions, "player")})`;
  const patchBtn = issue.kind === "praise" ? null : h("button.btn", { onclick: (e) => copy(patchLine, e.currentTarget) }, "Copy patch-note line");
  const [, kind] = CATEGORY[issue.kind] || [];
  const u = issue.kind === "praise" ? null : issue.urgency; // praise has no priority
  const bars = u ? h(`span.bars4.pt-${u}`, ...[1, 2, 3, 4].map((n) => h(n <= PRIORITY_BARS[u] ? "i.on" : "i"))) : null;
  const summary = issue.summary ? h("span", issue.summary) : null;
  const summaryLabel = summary ? h(`button.pk.pk-${issue.kind}`, { type: "button", title: "Select this sentence" }, POINT_LABEL[issue.kind] || kind) : null;
  summaryLabel?.addEventListener("click", (e) => { e.stopPropagation(); selectText(summary); });
  return h("article.card.issue-card",
    h("div.post.pc.neutral",
      h("div.pc-top",
        h("div.pc-main",
          h(`span.pc-type.tt-text-${issue.kind}`, typeIcon(issue.kind), kind),
          u ? h("span.pc-prio", { title: `Claude's urgency label. The list is sorted by priority ${issue.priority}: what reaches buyers, with urgency as a small part.` }, bars, `${URGENCY[u]} urgency`) : null,
          statusBadge(issue),
          isRecent(issue.firstSeen) ? h("span.pc-new", { title: `First reported ${ago(issue.firstSeen)}` }, "New")
            : isRecent(issue.lastSeen) ? h("span.pc-new", { title: `Last reported ${ago(issue.lastSeen)}` }, "New report") : null,
          trendTag(issue),
          sinceTag(issue)),
        // The impact, big: how many players reported it and how many negative reviews it's in.
        h("div.pc-aside.impact",
          h("div.impact-stat", h("b", issue.mentions), h("span", issue.kind === "praise" ? (issue.mentions === 1 ? "player loves it" : "players love it")
            : issue.mentions === 1 ? "player reported it" : "players reported it")),
          issue.kind === "praise" ? null : h(`div.impact-stat${issue.negativeReviews ? ".bad" : ""}`, h("b", issue.negativeReviews || 0),
            h("span", issue.negativeReviews === 1 ? "negative review" : "negative reviews")),
          // Players who refunded over it (their refund notes, from Steamworks): money lost.
          issue.refunds && issue.kind !== "praise" ? h("div.impact-stat.bad", h("b", issue.refunds), h("span", issue.refunds === 1 ? "refund" : "refunds")) : null,
          // Raised inside Steam's 2-hour refund window: what turns new players away.
          issue.firstSession && issue.kind !== "praise" ? h("div.impact-stat.warn", h("b", issue.firstSession), h("span", "in the first 2 hours")) : null)),
      h("h3.issue-title", issue.title),
      h("div.pc-block-sub.issue-facts", [
        (issue.languages || []).map((l) => withFlag(l)).join(", "),
        `last reported ${ago(issue.lastSeen)}`,
        issue.area,
      ].filter(Boolean).join(" · ")),
      summary ? h("ul.pc-points", h("li", summaryLabel, summary)) : null,
      (issue.details || []).length ? h("details.issue-more", h("summary", `Details players gave (${issue.details.length})`),
        h("ul", ...issue.details.map((d) => h("li", d)))) : null,
      fixVerdict(issue),
      issue.stillSince ? h("div.meta", `Still happening since ${fmtDate(issue.stillSince)}`) : null,
      isResearch() ? h("div.actions", issue.kind === "bug" ? null : copyBtn, toggle)
        : h("div.actions", issue.kind === "praise" ? null : copyBtn, toggle, patchBtn, issue.kind === "praise" ? null : checkButton(issue))),
    postList);
}

// What Claude made of the fix you marked: the real fix, or only part of it, and why.
function fixVerdict(issue) {
  const c = clearedEntry(issue);
  const v = c && state.game.manualFixes?.[fixKey(issue, c)];
  if (!v || v.pending || !v.reason) return null;
  return h("div.meta", h("b", v.fit === "direct" ? "Claude: your fix covers it. " : "Claude: your fix only partly covers it. "), v.reason);
}

// The check: ticks a bug or idea off as fixed, or (ticked) undoes that.
function checkButton(issue) {
  if (issue.status === "likely_fixed" && !ticked(issue)) return null; // an update already fixed it
  const on = ticked(issue);
  return h(`button.check-btn${on ? ".on" : ""}`, { type: "button", "aria-pressed": String(on),
    title: on ? "Marked fixed. Click to undo" : "Mark fixed", "aria-label": on ? "Undo marked fixed" : "Mark fixed",
    onclick: () => setFixed(issue, !on) }, svgCheck());
}
function svgCheck() {
  const svg = svgEl("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2.5, "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" });
  svg.append(svgEl("path", { d: "M5 12.5l4.5 4.5L19 7.5" }));
  return svg;
}

function suggestionText(issue, posts) {
  return [
    `${state.game.meta.name} suggestion: ${issue.title}`,
    `${plural(issue.mentions, "player")} (${(issue.languages || []).join(", ")}), area: ${issue.area}`,
    "",
    ...posts.slice(0, 10).map((p) => `- "${english(p).replace(/\s+/g, " ").slice(0, 300)}" ${p.url}`),
  ].join("\n");
}

// Opening a post selects its text, so pressing the Speak Selection key reads it with your own Mac
// voice (Siri included, which web pages can't use themselves). Reply texts select on a click.
function fullPost(text) {
  const details = h("details.full", h("summary", "Full post"), text);
  details.addEventListener("toggle", () => { if (details.open) selectText(text); });
  return details;
}

function selectText(el) {
  if (!el) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
}

function textRow(text) {
  return h("div.text", text);
}
function withSpeak(text) {
  const el = h("span.selectable", { title: "Click to select" }, text);
  el.addEventListener("click", (e) => { e.stopPropagation(); selectText(el); });
  return [el];
}

// Steam's "0.4 hrs on record (0.2 hrs at review time)": total hours now, and the hours when the
// review was written if they've played more since.
function playtime(item) {
  if (item.kind !== "review" || item.playtime == null) return null;
  const now = Math.max(item.playtimeForever || 0, item.playtime);
  return { total: `${now} h`, atReview: now > item.playtime ? `${item.playtime} h at review` : null };
}

// ---------------------------------------------------------------------------
// Post card: laid out like Steam's own review box. The header carries the verdict, hours and date
// on the left and the player's language with what triage made of it on the right.
// ---------------------------------------------------------------------------

const CATEGORY = { bug: ["🐞", "Bug"], suggestion: ["💡", "Suggestion"], question: ["❓", "Question"], praise: ["💬", "Praise"] };

const POINT_ORDER = ["bug", "complaint", "suggestion", "question", "praise"];
const POINT_LABEL = { bug: "Bug", complaint: "Complaint", suggestion: "Suggestion", question: "Question", praise: "Praise" };

// The parts of a post the card shows.
function postParts(item, focus = null) {
  const t = item.triage || {};
  const points = (t.points || []).filter((pt) => !focus || pt.issue === focus);
  const others = (t.points || []).length - points.length;
  const translated = t.english && t.english.trim() !== (item.text || "").trim();
  const flipped = (item.flips || []).at(-1);
  const parent = item.topic ? state.game.items[item.topic] : null;
  const review = item.kind === "review";
  return {
    t, review,
    flag: t.language ? langFlag(t.language, item.lang) : "",
    language: t.language || (item.dev ? "Your post" : "Not triaged yet"),
    hours: playtime(item)?.total || null,
    atReview: playtime(item)?.atReview || null,
    verdict: review ? (item.votedUp ? ["vote-up", "👍", "Recommended"] : ["vote-down", "👎", "Not recommended"]) : null,
    who: item.author?.name || null,
    when: fmtDate(item.created),
    kind: KIND[item.kind] + (item.forum ? ` · ${item.forum}` : ""),
    link: h("a", { href: item.url, target: "_blank", rel: "noopener" }, { video: "Watch on YouTube ↗", comment: "Open the comment ↗", refund: "Refund page ↗" }[item.kind] || "Open on Steam ↗"),
    // What happened to the post, and what triage made of it.
    flags: [
      item.edited ? h("span.badge", { title: `Edited · ${(item.versions || []).length} earlier version(s) kept` }, "edited") : null,
      flipped ? h("span.badge", { class: flipped.to === "negative" ? "s-still" : "s-fixed" }, `flipped ${flipped.to} ${fmtShort(flipped.at)}`) : null,
      item.deleted ? h("span.badge.s-still", "deleted on Steam") : null,
      item.dev ? h("span.badge", "Your post") : null,
      // What else Steam says about a review: how other players took it, and who wrote it.
      item.votesUp ? h("span.badge", { title: `Steam's helpfulness score ${Math.round((item.helpfulness || 0) * 100)}%` }, `${item.votesUp} found it helpful`) : null,
      item.votesFunny ? h("span.badge", `${item.votesFunny} found it funny`) : null,
      item.comments ? h("span.badge", plural(item.comments, "comment")) : null,
      item.deck ? h("span.badge", { title: item.deckPlaytime ? `${item.deckPlaytime} h on Deck at review` : "" }, "Steam Deck") : null,
      item.receivedForFree ? h("span.badge", "Got it free") : item.kind === "review" && item.steamPurchase === false ? h("span.badge", "Key") : null,
      item.earlyAccess ? h("span.badge", "Early Access") : null,
      item.refunded ? h("span.badge.s-still", "Refunded") : null,
      item.playtimeRecent ? h("span.badge.s-fixed", { title: `${item.playtimeRecent} h in the last two weeks` }, "Still playing") : null,
    ].filter(Boolean),
    tags: [t.category ? h("span.badge", t.category) : null, t.urgency ? urgencyBadge(t.urgency) : null].filter(Boolean),
    body: [
      // Where it was posted (a comment can sit under an older announcement than the version it was
      // written on, shown in the header).
      parent ? h("div.meta", parent.forum === "Events & Announcements" ? "Comment on the “" : "Reply in “", parent.title || "thread",
        parent.forum === "Events & Announcements" ? "” announcement" : "”") : null,
      item.title ? h("div", h("b", item.title)) : null,
      // Every post leads with its points (what kind of thing it says), most actionable first.
      ...(points.length ? [
        h("ul.pc-points", ...[...points].sort((a, b) => POINT_ORDER.indexOf(a.kind) - POINT_ORDER.indexOf(b.kind))
          .map((pt) => {
            // Clicking the label selects the sentence, ready for the Speak Selection key.
            // Hover shows the player's own words the point comes from.
            const sentence = h("span", pt.quote ? { title: `“${pt.quote}”` } : {}, pt.text);
            const label = h(`button.pk.pk-${pt.kind}`, { type: "button", title: "Select this point" }, POINT_LABEL[pt.kind]);
            label.addEventListener("click", (e) => {
              e.stopPropagation();
              const range = document.createRange();
              range.selectNodeContents(sentence);
              window.getSelection().removeAllRanges();
              window.getSelection().addRange(range);
            });
            // Struck through once an update fixed the issue it belongs to (for posts from before the fix);
            // a dashed amber line when one only partly fixed it.
            const issue = pt.issue ? state.game.issues?.[pt.issue] : null;
            const fixed = issue?.status === "likely_fixed" && item.created < issue.fixedAt;
            const partly = !fixed && partlyFixed(issue);
            // A video's point links to the moment it's said.
            const at = item.kind === "video" && pt.at != null
              ? h("a.md-at", { href: `${item.url}&t=${pt.at}s`, target: "_blank", rel: "noopener", title: "Watch from here", onclick: (e) => e.stopPropagation() }, clock(pt.at)) : null;
            return h(`li${fixed ? ".pt-fixed" : partly ? ".pt-partly" : ""}`, label, sentence, at,
              fixed ? h("a.pt-fixed-in", { href: issue.fixedUrl, target: "_blank", rel: "noopener", title: issue.fixReason || "" }, `✓ fixed in ${issue.fixedIn}`) : null,
              partly ? partlyLink(partly) : null);
          })),
        others ? h("div.meta", `+ ${plural(others, "other point")} about other things, in the full post`) : null,
        // Long posts fold away under their points; short ones stay readable as they are, except
        // under an issue, where only its points show.
        english(item).length > 280 || focus ? fullPost(textRow(english(item))) : textRow(english(item)),
      ] : [textRow(english(item))]),
      t.note ? h("div.pc-note", h("b", "Note "), t.note) : null,
      translated ? h("details", h("summary", `Original (${t.language})`), textRow(item.text)) : null,
      (item.versions || []).length ? h("details", h("summary", `Earlier versions (${item.versions.length})`),
        ...item.versions.slice().reverse().map((v) => h("div.text", `${fmtDate(v.at)}${v.votedUp == null ? "" : v.votedUp ? " · 👍" : " · 👎"}\n${v.title ? v.title + "\n" : ""}${v.text}`))) : null,
      item.devResponse ? h("details", h("summary", "Your reply on Steam"), textRow(item.devResponseEnglish || item.devResponse),
        item.devResponseEnglish ? h("details", h("summary", `Original (${item.devResponseLanguage})`), textRow(item.devResponse)) : null) : null,
    ].filter(Boolean),
  };
}

// The game version live when something was posted: the newest numbered update released before it
// (or the launch build, before the first one). An estimate from the update dates, since Steam
// doesn't record the version a player was on.
function versionAt(time) {
  const before = (state.game.releases || []).filter((r) => r.time <= time).sort((a, b) => a.time - b.time);
  const numbered = before.filter((r) => r.version).at(-1);
  if (numbered) return `v${numbered.version}`;
  return before.length || (state.game.meta?.released && state.game.meta.released <= time) ? "launch build" : null;
}

// Priority as signal bars, one to four.
const PRIORITY_BARS = { low: 1, medium: 2, high: 3, urgent: 4 };
// Steam's own review thumbs, and line icons for the types (Steam has none of its own for those).
const STEAM_THUMB = {
  up: "https://community.akamai.steamstatic.com/public/shared/images/userreviews/icon_thumbsUp_v6.png",
  down: "https://community.akamai.steamstatic.com/public/shared/images/userreviews/icon_thumbsDown_v6.png",
};
const TYPE_ICON = {
  bug: "M8 2l1.88 1.88M14.12 3.88 16 2M9 7.13v-1a3 3 0 1 1 6 0v1M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6M12 20v-9M6.53 9C4.6 8.8 3 7.1 3 5M6 13H2M3 21c0-2.1 1.7-3.9 3.8-4M20.97 5c0 2.1-1.6 3.8-3.5 4M22 13h-4M17.2 17c2.1.1 3.8 1.9 3.8 4",
  suggestion: "M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5M9 18h6M10 22h4",
  question: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM9.1 9a3 3 0 0 1 5.8 1c0 2-3 3-3 3M12 17h.01",
  praise: "M19 14c1.5-1.5 3-3.2 3-5.5A5.5 5.5 0 0 0 16.5 3c-1.8 0-3 .5-4.5 2-1.5-1.5-2.7-2-4.5-2A5.5 5.5 0 0 0 2 8.5c0 2.3 1.5 4 3 5.5l7 7z",
};
function typeIcon(cat) {
  const svg = svgEl("svg", { viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 2.2, "stroke-linecap": "round", "stroke-linejoin": "round", class: "type-icon", "aria-hidden": "true" });
  svg.append(svgEl("path", { d: TYPE_ICON[cat] }));
  return svg;
}

// Read left to right, most important first: the top line is the type (in its colour) and the
// priority (signal bars), with the player's language at the far right; the second line has
// Steam's verdict, hours and date. The card's left edge is blue for a recommending review, red
// for a negative one and grey for everything else.
function postView(item, focus = null) {
  const p = postParts(item, focus);
  const cat = p.t.category;
  const kind = (CATEGORY[cat] || [])[1];
  const u = p.t.urgency;
  const edge = p.verdict ? p.verdict[0].replace("vote-", "is-") : "neutral";
  const bars = u ? h(`span.bars4.pt-${u}`, ...[1, 2, 3, 4].map((n) => h(n <= PRIORITY_BARS[u] ? "i.on" : "i"))) : null;
  const up = p.verdict && p.verdict[0] === "vote-up";
  // Left: only what matters when skimming hundreds of posts, the type and priority. Right, smaller
  // and behind a divider: who wrote it, in what language, their verdict, hours and date.
  return h(`div.post.pc.${edge}`,
    h("div.pc-top",
      h("div.pc-main",
        kind ? h(`span.pc-type.tt-text-${cat}`, typeIcon(cat), kind) : h("span.pc-type.pc-kind", p.kind),
        u ? h("span.pc-prio", bars, `${URGENCY[u]} priority`) : null,
        p.t.tone && p.t.tone !== "sincere" ? h("span.pc-tone", { title: "How the post is meant" }, { joke: "Joke", sarcastic: "Sarcastic", mixed: "Partly joking" }[p.t.tone]) : null,
        isRecent(item.created) ? h("span.pc-new", { title: `Posted ${ago(item.created)}` }, "New") : null),
      // Two tidy blocks: who wrote it (name; language, library, reviews) and what it is (verdict or
      // kind; hours, date, version).
      h("div.pc-aside",
        h("div.pc-block",
          h("div.pc-block-main",
            item.author?.name ? h("a.pc-player", { href: item.author.profile || item.url, target: "_blank", rel: "noopener", title: item.kind === "video" || item.kind === "comment" ? "YouTube channel" : "Steam profile" },
              item.author.avatar ? h("img.avatar", { src: item.author.avatar, alt: "", loading: "lazy" }) : null, item.author.name) : h("span", item.kind === "refund" ? `Refunded: ${item.refundReason || "no reason given"}` : p.who || "Steam user")),
          h("div.pc-block-sub", [
            p.flag || p.language ? `${p.flag ? p.flag + " " : ""}${p.language}` : null,
            item.author?.games != null ? `${item.author.games.toLocaleString("en-US")} games` : null,
            item.kind === "review" && item.author?.reviews != null ? plural(item.author.reviews, "review") : null,
          ].filter(Boolean).join(" · "))),
        h("div.pc-block",
          h("div.pc-block-main",
            p.verdict ? h(`span.${p.verdict[0]}`, h("img.thumb", { src: up ? STEAM_THUMB.up : STEAM_THUMB.down, alt: "" }), p.verdict[2]) : h("span", KIND[item.kind])),
          h("div.pc-block-sub", { title: "Hours played · posted · the version live then (from the update dates)" }, [
            p.hours ? `${p.hours} played${p.atReview ? ` (${p.atReview})` : ""}` : null,
            p.when,
            versionAt(item.created),
          ].filter(Boolean).join(" · "))))),
    aboutPlayer(item.author?.about),
    gameDataSlot(item),
    ...p.body,
    h("div.meta", ...p.flags, item.forum && item.kind !== "review" ? h("span", item.forum) : null, p.link));
}

// Who the player is, from their public Steam profile (feedback/run.py add_profiles): where they're
// from (someone writing English may not be a native speaker), since when they're on Steam, a limited
// or banned account (often an alt behind a harsh review), and what they play most (hover for hours).
function aboutPlayer(about) {
  if (!about) return null;
  const year = about.since?.match(/\d{4}/)?.[0];
  const games = about.mostPlayed || [];
  const flags = [about.limited ? "Limited account" : null, about.vacBanned ? "VAC banned" : null, about.tradeBan ? `Trade ban: ${about.tradeBan}` : null].filter(Boolean);
  const parts = [
    about.location || null,
    year ? `on Steam since ${year}` : null,
    about.hours2wk && Number(about.hours2wk) > 0 ? `${about.hours2wk} h in the last 2 weeks` : null,
    games.length ? `plays ${games.slice(0, 2).map((g) => g.name).join(", ")}` : null,
  ].filter(Boolean);
  if (!parts.length && !flags.length) return null;
  return h("div.pc-about", { title: games.length ? `Most played:\n${games.map((g) => `${g.name}: ${g.hours} h`).join("\n")}` : "" },
    ...flags.map((f) => h("span.badge.s-still", f)), parts.join(" · "));
}

// Whether you've answered a post on Steam: a developer response, or a post of yours later in its thread.
function replied(item) {
  if (item.devResponse) return true;
  const thread = item.topic || item.id;
  return items().some((i) => i.dev && (i.id === thread || i.topic === thread) && i.created > item.created);
}

// Bugs that need you now: reported again after a fix, or high/urgent and still open.
function attention() {
  return Object.values(state.game.issues || {})
    .filter((i) => isActive(i) && i.kind === "bug" && (i.status === "still_happening" || i.urgency === "urgent" || i.urgency === "high"))
    .sort((a, b) => b.priority - a.priority);
}

// YouTube comments live under their video: one card with what the creator said on top and what
// their audience said below, instead of each comment as a post of its own. `list` is the filtered,
// newest-first [game, item] pairs; a video shows when it or any of its comments matched the
// filters. Returns entries in the same order, each a post ({ g, item }) or a thread ({ g, thread }).
function withVideoThreads(list) {
  const threads = new Map();
  const out = [];
  for (const [g, i] of list) {
    if (i.kind !== "video" && i.kind !== "comment") { out.push({ g, item: i }); continue; }
    const key = `${g.appId}|${i.media}`;
    let t = threads.get(key);
    if (!t) {
      const video = i.kind === "video" ? i : Object.values(g.items || {}).find((v) => v.kind === "video" && v.media === i.media) || null;
      t = { video, title: i.videoTitle || video?.title, url: (i.url || "").split("&lc=")[0], comments: [] };
      threads.set(key, t);
      out.push({ g, thread: t });
    }
    if (i.kind === "comment") t.comments.push(i);
  }
  return out;
}

const COMMENT_RANK = { bug: 0, suggestion: 1, question: 2, praise: 3 };

// The audience stays folded under the creator until you open it. Triage often can't tell a comment
// about the game from one about the video, so they're all kept together, game ones first.
function videoThread({ video, title, url, comments }) {
  const rank = (c) => (c.offTopic ? 10 : 0) + (COMMENT_RANK[c.triage?.category] ?? 4);
  const sorted = [...comments]
    .sort((a, b) => rank(a) - rank(b) || (PRIORITY_BARS[b.triage?.urgency] || 0) - (PRIORITY_BARS[a.triage?.urgency] || 0) || b.created - a.created);
  const counts = Object.entries(CATEGORY).map(([k, [, label]]) => [comments.filter((c) => !c.offTopic && c.triage?.category === k).length, label])
    .filter(([n]) => n).map(([n, label]) => `${n} ${label.toLowerCase()}${n === 1 || label === "Praise" ? "" : "s"}`);
  return h("div.vt-thread",
    video ? postView(video) : h("div.vt-head", h("a", { href: url, target: "_blank", rel: "noopener" }, title || "YouTube video", " ↗")),
    comments.length ? h("details.vt-audience",
      h("summary", h("b", `Show audience (${plural(comments.length, "comment")})`), counts.length ? h("span.vt-sum", counts.join(" · ")) : null),
      ...sorted.map(commentRow))
      : null);
}

// One audience comment, smaller than a post: who, when, its type, then its points and words.
function commentRow(item) {
  const p = postParts(item);
  const cat = p.t.category;
  const kind = (CATEGORY[cat] || [])[1];
  return h("div.vt-c",
    h("div.vt-c-top",
      item.author?.avatar ? h("img.avatar", { src: item.author.avatar, alt: "", loading: "lazy" }) : null,
      item.author?.profile ? h("a.pc-player", { href: item.author.profile, target: "_blank", rel: "noopener", title: "YouTube channel" }, p.who || "Viewer") : h("b", p.who || "Viewer"),
      kind ? h(`span.vt-c-type.tt-text-${cat}`, typeIcon(cat), kind) : null,
      h("span.meta", [p.flag ? `${p.flag} ${p.language}` : null, p.when].filter(Boolean).join(" · ")),
      h("a.vt-c-link", { href: item.url, target: "_blank", rel: "noopener", title: "Open the comment on YouTube" }, "↗")),
    ...p.body);
}

// Every post, newest first; on the All games page every game's posts together, each with its game.
function feedView({ everyGame = false } = {}) {
  const f = everyGame ? state.filters.home : state.filters.feed;
  if (f.kind === "comment") f.kind = "video";
  const wrap = h("div");
  const list = h("div");
  const games = everyGame ? gamesLoaded() : [state.game];
  // Before or since the newest update: what players said about the build they're on now.
  const update = everyGame ? null : latestUpdate();
  const draw = () => {
    const q = f.q.toLowerCase();
    const all = games.filter((g) => !f.game || f.game === "all" || g.appId === f.game)
      .flatMap((g) => Object.values(g.items || {}).map((i) => [g, i]))
      .filter(([, i]) => !i.dev || !(i.kind === "topic" && i.forum === "Events & Announcements"))
      // A video's comments come with it (the "YouTube" chip), never as posts of their own.
      .filter(([, i]) => f.kind === "all" || i.kind === f.kind || (f.kind === "video" && i.kind === "comment"))
      .filter(([, i]) => f.category === "all" || (f.category === "pending" ? !i.triage && !i.dev : i.triage?.category === f.category))
      .filter(([, i]) => f.version === "all" || !update || (f.version === "since") === (i.created >= update.time))
      .filter(([, i]) => !q || (english(i) + " " + (i.text || "") + " " + (i.title || "")).toLowerCase().includes(q))
      .sort(([, a], [, b]) => Math.max(b.created, b.updated || 0) - Math.max(a.created, a.updated || 0));
    const entries = withVideoThreads(all);
    const shown = entries.slice(0, f.shown);
    const card = (e) => {
      const build = () => e.thread ? videoThread(e.thread) : postView(e.item);
      return h(`div.card${e.thread ? ".vt" : ""}`, everyGame ? gameTag(e.g) : null, everyGame ? inGame(e.g, build) : build());
    };
    list.replaceChildren(...(shown.length ? shown.map(card) : [h("p.empty", "Nothing here yet.")]));
    if (entries.length > shown.length) list.append(h("button.btn.more", { onclick: () => { f.shown += 50; draw(); } }, `Show more (${entries.length - shown.length} left)`));
  };
  const sel = (label, key, options) => chips(options, f[key], (v) => { f[key] = v; f.shown = 50; draw(); }, label);
  wrap.append(
    h("div.filters",
      everyGame ? sel("Game", "game", [["all", "All games"], ...games.map((g) => [g.appId, [g.meta.capsule ? h("img.chip-thumb", { src: g.meta.capsule, alt: "", loading: "lazy" }) : null, g.meta.name]])]) : null,
      sel("Type", "kind", [["all", "All posts"], ["review", "Reviews"], ["topic", "Threads"], ["reply", "Replies"], ["video", "YouTube"], ["refund", "Refund notes"]]),
      sel("Category", "category", [["all", "Any category"], ["bug", "Bugs"], ["suggestion", "Suggestions"], ["question", "Questions"], ["praise", "Praise"], ["pending", "Not triaged yet"]]),
      update ? sel("Update", "version", [["all", "Any version"], ["since", `Since ${updateName(update)}`], ["before", `Before ${updateName(update)}`]]) : null,
      h("input", { type: "search", placeholder: "Search posts", value: f.q, oninput: (e) => { f.q = e.target.value; f.shown = 50; draw(); } })),
    list);
  draw();
  return wrap;
}

// ---------------------------------------------------------------------------
// All games: what needs you in any game up front, then every game's posts in one list.
// ---------------------------------------------------------------------------

// Every game whose data is loaded, in the side list's order, with its index entry as `meta`.
const gamesLoaded = () => orderedGames().filter((m) => state.games[m.appId]).map((m) => ({ ...state.games[m.appId], meta: m }));
// Builds something for another game than the one picked (the helpers read `state.game`).
function inGame(g, build) {
  const was = state.game;
  state.game = g;
  try { return build(); } finally { state.game = was; }
}
const gameTag = (g) => h("button.game-tag", { type: "button", title: `Open ${g.meta.name}`, onclick: () => pickGame(g.appId) },
  g.meta.capsule ? h("img", { src: g.meta.capsule, alt: "", loading: "lazy" }) : null, g.meta.name);
const NEW_REVIEW_DAYS = 3;

// `sales` (only when passed as true, not a click event) opens every game's sales together.
async function pickHome(sales) {
  store.set("app", "all");
  state.home = true;
  state.homeSales = sales === true;
  state.gameData = false;
  state.uptime = false;
  state.market = false;
  state.creators = false;
  state.game = null;
  showView();
  document.getElementById("fb-view").replaceChildren(h("p.empty", "Loading…"));
  await Promise.all(state.index.games.filter((g) => !state.games[g.appId])
    .map((g) => getGame(g.appId).then((data) => { state.games[g.appId] = data; }).catch(() => {})));
  render();
}

// Things to act on, from every game: bugs that are urgent or came back after a fix, and negative
// reviews from the last few days you haven't answered (replying early is what turns them around).
function homeAttention() {
  return gamesLoaded().flatMap((g) => inGame(g, () => [
    ...attention().map((i) => ({ g, at: i.lastSeen, rank: 2, open: () => { state.tab = "issues"; pickGame(g.appId); },
      title: i.title, what: [i.status === "still_happening" ? "came back after a fix" : `${URGENCY[i.urgency]} priority bug`, plural(i.mentions, "player"), `last ${ago(i.lastSeen)}`] })),
    ...items().filter((i) => i.kind === "review" && !i.dev && !i.votedUp && now() - i.created < NEW_REVIEW_DAYS * DAY && !replied(i))
      .map((i) => ({ g, at: i.created, rank: 1, href: i.url, title: (english(i).split("\n")[0] || "Negative review").slice(0, 140),
        what: [`👎 ${i.author?.name || "a player"}`, i.playtime != null ? `${i.playtime} h` : null, ago(i.created), "not answered yet"] })),
  ])).sort((a, b) => b.rank - a.rank || b.at - a.at);
}

function homeView() {
  const need = homeAttention();
  const live = gamesLoaded().flatMap((g) => inGame(g, () => liveNow().map((m) => h("div", gameTag(g), mediaCard(m)))));
  const row = (a) => {
    const kids = [a.g.meta.capsule ? h("img.att-thumb", { src: a.g.meta.capsule, alt: "", loading: "lazy" }) : h("span.att-thumb"),
      h("span.att-text", h("span.att-title", a.title), h("span.att-meta", [a.g.meta.name, ...a.what].filter(Boolean).join(" · "))), h("span.att-go", a.href ? "↗" : "→")];
    return a.href ? h("a.att-row", { href: a.href, target: "_blank", rel: "noopener" }, ...kids)
      : h("button.att-row", { type: "button", onclick: () => { a.open(); window.scrollTo({ top: 0 }); } }, ...kids);
  };
  return h("div",
    live.length ? h("section.ov-section", h("h3", "🔴 Live now", h("span.ov-count", live.length)), ...live) : null,
    h("section.ov-section",
      h("h3", "Needs attention", need.length ? h("span.ov-count", need.length) : null),
      need.length ? h("div.card.att-list", ...need.map(row))
        : h("p.ov-calm", `Nothing right now: no urgent bugs, nothing came back after a fix, and every negative review from the last ${NEW_REVIEW_DAYS} days is answered.`)),
    h("section.ov-section", h("h3", "All posts"), feedView({ everyGame: true })));
}

// The All games header: money and bugs added up over every game.
function renderHomeTop() {
  document.getElementById("fb-capsule").hidden = true;
  document.getElementById("fb-title").replaceChildren("All games");
  document.getElementById("fb-updated").replaceChildren(`${plural(gamesLoaded().length, "game")} · newest posts first`);
  document.getElementById("fb-links").replaceChildren();
  const games = gamesLoaded();
  const sales = Object.entries(state.sales?.days || {});
  const sum = (k, since = 0) => sales.filter(([d]) => dayTime(d) >= since).reduce((a, [, apps]) => a + Object.values(apps).reduce((b, t) => b + (t[k] || 0), 0), 0);
  const gross = daily(14, (d) => Object.values(state.sales?.days?.[isoDay(d)] || {}).reduce((a, t) => a + (t.gross || 0), 0));
  const bugs = games.flatMap((g) => inGame(g, () => issues("bug").filter(isActive)));
  const fresh = games.flatMap((g) => Object.values(g.items || {}).filter((i) => !i.dev && i.created >= now() - DAY));
  const tile = (label, value, sub, trend, color) => h("div.kpi", h("div.label", label), h("div.value", value), h("div.sub", sub), trend ? spark(trend, color) : null);
  // The money cards open (and close again) every game's sales added up.
  const money = (label, value, sub, trend, color) => h("button.kpi.kpi-open", { type: "button", "aria-expanded": String(!!state.homeSales), title: state.homeSales ? "Back to all posts" : "Sales, every game together", onclick: () => {
    state.homeSales = !state.homeSales;
    render();
  } }, h("div.label", label, h("span.kpi-more", state.homeSales ? "Close ▴" : "Sales →")), h("div.value", value), h("div.sub", sub), trend ? spark(trend, color) : null);
  document.getElementById("fb-stats").replaceChildren(...[
    sales.length ? money("Gross all time", usd(sum("gross")), `${usd(sum("net"))} net · every game`) : null,
    sales.length ? money("Gross, 7 days", usd(sum("gross", now() - 7 * DAY)), `${usd(sum("net", now() - 7 * DAY))} net`, gross, "var(--fb-positive)") : null,
    tile("Open bugs", bugs.length, `${bugs.filter((i) => i.urgency === "urgent" || i.urgency === "high").length} high or urgent`),
    tile("New posts", fresh.length, "last 24 h"),
  ].filter(Boolean));
  document.getElementById("fb-expand").replaceChildren();
}


// ---------------------------------------------------------------------------
// Media: Twitch streams, YouTube videos, news articles, Reddit posts, web pages and download copies that name the game
// (feedback/media.py, in the game's file under `media`).
// ---------------------------------------------------------------------------

const MEDIA = {
  twitch: { name: "Twitch", color: "#9146ff" },
  youtube: { name: "YouTube", color: "#ff0033" },
  news: { name: "News", color: "#3e63dd" },
  reddit: { name: "Reddit", color: "#ff4500" },
  web: { name: "Web", color: "#12a594" },
  copy: { name: "Download copies", color: "#71717a" },
};
// Copies of the game on download sites aren't anyone talking about it: they stay off the overview and charts.
const REMOVAL_FORM = "https://reportcontent.google.com/forms/dmca_search";
const MEDIA_SOURCES = Object.keys(MEDIA);
const mediaItems = () => Object.values(state.game?.media?.items || {});
const talk = () => mediaItems().filter((m) => m.source !== "copy");
// Live: a run saw it live in the last half hour (the data can be a few minutes behind).
const isLive = (m) => !!m.live && now() - (m.end || m.at) < 1800;
const liveNow = () => mediaItems().filter(isLive).sort((a, b) => (b.viewers || 0) - (a.viewers || 0));
const fmtNum = (n) => n < 1000 ? String(n) : n < 1e6 ? `${+(n / 1000).toFixed(n < 1e4 ? 1 : 0)}k` : `${+(n / 1e6).toFixed(1)}M`;
const fmtLength = (s) => s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : `${Math.max(1, Math.round(s / 60))} min`;
// How many people it reached (peak viewers, views or score), for the size of its chart mark.
const reach = (m) => m.peak || m.views || m.score || 0;

function mediaFacts(m) {
  const f = [];
  if (m.source === "twitch") {
    if (isLive(m)) f.push(`${fmtNum(m.viewers || 0)} watching now`, `live for ${fmtLength(now() - m.at)}`);
    else f.push(`streamed ${fmtLength(Math.max(60, (m.end || m.at) - m.at))}`, m.peak ? `peak ${plural(m.peak, "viewer")}` : null);
    if (m.followers != null) f.push(`${fmtNum(m.followers)} followers`);
  } else if (m.source === "youtube") {
    if (m.live && m.viewers) f.push(`${fmtNum(m.viewers)} watching now`);
    if (m.views != null) f.push(`${fmtNum(m.views)} views`);
    if (m.likes) f.push(`${fmtNum(m.likes)} likes`);
    if (m.comments) f.push(`${fmtNum(m.comments)} comments`);
    if (m.duration && !m.live) f.push(fmtLength(m.duration));
    if (m.subscribers != null) f.push(`${fmtNum(m.subscribers)} subscribers`);
  }
  return f.filter(Boolean);
}

function mediaCard(m) {
  const live = isLive(m);
  const src = MEDIA[m.source];
  const link = (props, ...kids) => h("a", { href: m.url, target: "_blank", rel: "noopener", ...props }, ...kids);
  // Twitch's preview picture only exists while the stream is live.
  const thumb = m.thumb && (m.source !== "twitch" || live)
    ? link({ class: "md-thumb", tabindex: "-1", "aria-hidden": "true" }, h("img", { src: m.thumb, alt: "", loading: "lazy", onerror: (e) => e.currentTarget.parentElement.remove() }))
    : null;
  const action = { twitch: live ? "Watch and chat" : "Channel", youtube: live ? "Watch and chat" : "Watch and comment", reddit: "Open the thread", news: "Read it", web: "Open the page", copy: "See the page" }[m.source];
  const facts = mediaFacts(m);
  return h(`div.card.md-card${live ? ".md-live" : ""}`, { style: `--md:${src.color}` },
    thumb,
    h("div.md-body",
      h("div.md-src", live ? h("span.md-dot") : null, h("b", src.name, live ? " · Live" : ""), h("span", { title: fmtDateTime(m.at) }, ` · ${live ? "started " : ""}${ago(m.at)}`)),
      h("h3", link({}, m.title || "(no title)")),
      h("div.md-who",
        m.authorUrl ? h("a", { href: m.authorUrl, target: "_blank", rel: "noopener" }, m.author) : m.author,
        m.own ? " · you" : null,
        m.by ? ` · u/${m.by}` : null,
        m.lang ? ` · ${m.lang.slice(0, 2).toUpperCase()}` : null),
      facts.length ? h("div.md-facts", facts.join(" · ")) : null,
      m.text && m.source !== "youtube" ? h("p.md-text", m.text) : null,
      m.review ? videoReview(m) : null,
      link({ class: `btn${live ? " primary" : ""} md-go` }, action, " ↗"),
      m.source === "copy" ? h("a.btn.md-go", { href: REMOVAL_FORM, target: "_blank", rel: "noopener", title: "Google's form to remove a copyright-infringing page from its search results" }, "Ask Google to remove it ↗") : null));
}

// Claude's review of a video from its transcript (feedback/run.py review_videos): how the creator felt,
// then what's worth acting on, each linking to its moment in the video. Praise and anything past the
// first few are behind a click.
const VERDICT = { positive: "Liked it", mixed: "Mixed", negative: "Didn't like it", unclear: "" };
const clock = (s) => s >= 3600 ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;

function videoReview(m) {
  const r = m.review;
  // Clicking a label (or the verdict) selects its sentence, ready for the Speak Selection key.
  const selectBtn = (sel, label, target) => {
    const b = h(sel, { type: "button", title: "Select this sentence" }, label);
    b.addEventListener("click", (e) => { e.stopPropagation(); selectText(target); });
    return b;
  };
  const line = (pt) => {
    const sentence = h("span", pt.quote ? { title: `“${pt.quote}”` } : {}, pt.text);
    return h("li", selectBtn(`button.pk.pk-${pt.kind}`, POINT_LABEL[pt.kind], sentence), sentence,
      pt.at != null ? h("a.md-at", { href: `${m.url}&t=${pt.at}s`, target: "_blank", rel: "noopener", title: "Watch from here" }, clock(pt.at)) : null);
  };
  const act = r.points.filter((pt) => pt.kind !== "praise");
  const first = act.slice(0, 4);
  const rest = r.points.filter((pt) => !first.includes(pt));
  const list = h("ul.pc-points", ...first.map(line));
  const more = rest.length ? h("button.btn.md-more", { type: "button", onclick: () => { list.append(...rest.map(line)); more.remove(); } },
    first.length ? `${plural(rest.length, "more point")}` : `${plural(rest.length, "point")}${act.length ? "" : " (praise)"}`) : null;
  const summary = h("span", r.summary);
  return h("div.md-review",
    h("p.md-sum", VERDICT[r.verdict] ? [selectBtn(`button.md-v.md-v-${r.verdict}`, VERDICT[r.verdict], summary), " · "] : null, summary,
      r.upTo ? h("span.meta", ` (from the first ${fmtLength(r.upTo)})`) : null),
    first.length ? list : h("div", list), more);
}

function mediaView() {
  const f = state.filters.media;
  const all = mediaItems();
  const live = liveNow();
  const list = h("div");
  const draw = () => {
    // What's live is already at the top.
    const shown = all.filter((m) => !isLive(m) && (f.source === "all" || m.source === f.source)).sort((a, b) => b.at - a.at);
    list.replaceChildren(...(shown.length ? shown.slice(0, f.shown).map(mediaCard) : [h("p.empty", "Nothing found yet.")]));
    if (shown.length > f.shown) list.append(h("button.btn.more", { onclick: () => { f.shown += 30; draw(); } }, `Show more (${shown.length - f.shown} left)`));
  };
  const count = (s) => all.filter((m) => m.source === s).length;
  const filter = chips([["all", `All (${all.length})`], ...MEDIA_SOURCES.map((s) => [s, `${MEDIA[s].name} (${count(s)})`])], f.source, (v) => { f.source = v; f.shown = 30; draw(); }, "Source");
  const twitch = state.game.media?.twitch;
  draw();
  return h("div",
    live.length ? h("section.ov-section", h("h3", "🔴 Live now", h("span.ov-count", live.length)), ...live.map(mediaCard)) : null,
    about(
      "Streams, videos, articles, Reddit threads and other web pages that name the game. Twitch is checked every 5 minutes, news every 30 and YouTube about hourly; Claude reviews each video from its transcript (bugs, complaints, ideas and praise, each linking to its moment), so you don't have to watch it; Reddit threads, web pages and download copies come from your Google Alerts. Discord pings you for each new stream, video and article. They're marked along the bottom of the player and review charts, so you can see what caused a jump; download copies aren't, and each has a link to Google's removal form."),
    twitch && twitch.category === null ? h("p.ov-calm", { style: "margin:0 0 12px" }, "Twitch has no category for this game yet, so its streams can't be found. Twitch adds games from IGDB: once the game is on igdb.com, it shows up within a day.") : null,
    alertSetup(),
    names(),
    h("div.filters", filter),
    list);
}

// The names it searches for: English and every localized name Steam has (or had) for the game.
const STEAM_LANG_NAME = { koreana: "Korean", schinese: "Simplified Chinese", tchinese: "Traditional Chinese", latam: "Spanish (Latin America)",
  spanish: "Spanish (Spain)", brazilian: "Portuguese (Brazil)", portuguese: "Portuguese (Portugal)" };
const langName = (lang) => STEAM_LANG_NAME[lang] || lang[0].toUpperCase() + lang.slice(1);
function names() {
  const local = Object.entries(state.game.media?.names || {}).flatMap(([lang, ns]) => ns.map((n) => [lang, n]));
  return h("details.md-names", h("summary", local.length ? `Searches for ${plural(local.length + 1, "name")}: English and every localized name on Steam` : "Searches for the English name (Steam has no localized ones)"),
    h("ul", h("li", h("b", "English"), " ", state.game.meta?.name || ""), ...local.map(([lang, n]) => h("li", h("b", langName(lang)), " ", n))),
    h("p.ov-calm", "Each language's names are searched in its own country's Google News. A name Steam had before (a changed translation) is kept."));
}

// The Google Alert for every name (web pages, Reddit threads and download copies come from it):
// one quiet line while it has every name, otherwise a prompt to give Claude, which makes or fixes it
// in your Chrome and updates the GOOGLE_ALERTS_FEEDS secret.
function alertQuery() {
  const all = [state.game.meta?.name, ...Object.values(state.game.media?.names || {}).flat()].filter(Boolean);
  return [...new Set(all)].map((n) => `"${n}"`).join(" OR ");
}
function alertSetup() {
  const want = alertQuery();
  const has = state.game.media?.alert;
  const quoted = (q) => new Set([...(q || "").matchAll(/"([^"]+)"/g)].map((m) => m[1].toLowerCase()));
  const missing = [...quoted(want)].filter((n) => !quoted(has).has(n));
  if (has && !missing.length) return h("p.ov-calm", { style: "margin:0 0 12px" }, "Google Alert ✓ searching the web for every name.");
  const game = state.game.meta?.name || "this game";
  const prompt = `Set up the Google Alert for ${game} (Steam app ${state.game.appId}) for the feedback dashboard.
1. Get the game's name in every Steam language: store.steampowered.com/api/appdetails?appids=${state.game.appId}&l=<language>&filters=basic for each language Steam has. Quote each distinct name and join them with OR (what the dashboard has now: ${want}).
2. In my Chrome, open google.com/alerts. If there's already an alert for this game, edit it to that search; otherwise create one. Under Show options: How often As-it-happens, Language Any Language, How many All results, Deliver to RSS feed.
3. Set the GOOGLE_ALERTS_FEEDS secret in fourgames/website (gh secret set) to every RSS feed link on the alerts page, one per line, so the other games' alerts stay in. Check each feed loads.`;
  return h("div.card.md-alert",
    h("h3", has ? "The Google Alert is missing names" : "No Google Alert for this game yet"),
    h("p.ov-calm", has ? `It doesn't search for ${missing.map((n) => `"${n}"`).join(", ")}, so pages using ${missing.length === 1 ? "that name" : "those names"} aren't found.`
      : "Web pages, Reddit threads and download copies of the game come from a Google Alert for all its names. Give Claude this prompt and it sets the alert up in your Chrome."),
    h("div.actions", h("button.btn.primary", { onclick: (e) => copy(prompt, e.currentTarget) }, "Copy prompt for Claude"),
      h("a.btn", { href: "https://www.google.com/alerts", target: "_blank", rel: "noopener" }, "Google Alerts ↗")));
}

// Streams, videos, articles and posts along the bottom of a chart: a stream as a bar for as long
// as it ran, anything else as a dot that's bigger the more people it reached. Returns the sources
// shown, for the legend.
function mediaMarks(svg, x, start, end) {
  const list = talk().filter((m) => (m.end || m.at) >= start && m.at <= end).sort((a, b) => reach(a) - reach(b));
  const y = H - M.bottom - 6;
  for (const m of list) {
    const color = MEDIA[m.source].color;
    if (m.source === "twitch") {
      const from = x(Math.max(start, m.at)), to = x(Math.min(end, isLive(m) ? end : m.end || m.at));
      svg.append(svgEl("rect", { x: from, y: y - 3, width: Math.max(4, to - from), height: 6, rx: 3, fill: color, opacity: 0.85, class: "md-mark" }));
    } else {
      svg.append(svgEl("circle", { cx: x(m.at), cy: y, r: 3 + Math.min(4, Math.log10(reach(m) + 1)), fill: color, opacity: 0.85, class: "md-mark" }));
    }
  }
  return MEDIA_SOURCES.filter((s) => list.some((m) => m.source === s));
}
const mediaLegend = (sources) => sources.map((s) => h("span", h("i", { style: `background:${MEDIA[s].color}` }), MEDIA[s].name));
// What was going on at a point of a chart: streams running then, anything else posted within `span`.
function mediaAt(t, span) {
  return talk()
    .filter((m) => m.source === "twitch" ? t >= m.at - span && t <= (isLive(m) ? now() : m.end || m.at) + span : Math.abs(m.at - t) <= span)
    .sort((a, b) => reach(b) - reach(a))
    .slice(0, 4)
    .map((m) => h("div.t.md-tip", { style: `--md:${MEDIA[m.source].color}` }, `${MEDIA[m.source].name}: ${m.author || ""}${mediaFacts(m)[m.source === "twitch" ? 1 : 0] ? ` · ${mediaFacts(m)[m.source === "twitch" ? 1 : 0]}` : ""}`));
}

// ---------------------------------------------------------------------------
// Sales (feedback/sales.py: Steam's totals per day and game, Pacific-time dates, USD before Valve's
// cut). Public on purpose, like other developers share theirs.
// ---------------------------------------------------------------------------

const usd = (v, digits = 0) => "$" + Number(v || 0).toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
const dayTime = (d) => Date.parse(d + "T12:00:00Z") / 1000;

// [[date, totals]] for the game on screen, oldest first.
function salesDays() {
  const id = String(state.game.appId);
  return Object.entries(state.sales?.days || {}).map(([d, apps]) => [d, apps[id]]).filter(([, t]) => t);
}

// [[date, totals]] with every game's totals added up, oldest first.
function allSalesDays() {
  return Object.entries(state.sales?.days || {}).map(([d, apps]) => {
    const t = { countries: {} };
    for (const s of Object.values(apps)) {
      for (const k of ["gross", "net", "units", "returnedUnits", "activations"]) t[k] = (t[k] || 0) + (s[k] || 0);
      t.discount = Math.max(t.discount || 0, s.discount || 0);
      for (const [cc, [net, units]] of Object.entries(s.countries || {})) {
        const c = (t.countries[cc] ||= [0, 0]);
        c[0] += net; c[1] += units;
      }
    }
    return [d, t];
  }).sort((a, b) => (a[0] < b[0] ? -1 : 1));
}

// All games: what every game earned together, with each game's launch marked and its share below.
function allSalesView() {
  const back = h("a", { href: "#", onclick: (e) => { e.preventDefault(); state.homeSales = false; render(); } }, "← All posts");
  return h("div", h("p.meta", back, " · Sales, every game added up"), salesView(true));
}

function salesView(all = false) {
  const daysOf = all ? allSalesDays : salesDays;
  if (!Object.keys(state.sales?.days || {}).length) {
    const s = state.index.status?.sales;
    return h("div.card", h("p", "No sales data yet."),
      h("p.meta", s && !s.ok ? s.message : "The collector reads Steam's sales hourly with the STEAM_FINANCIAL_KEY secret (a Financial API Group's key); they show here after its next run."));
  }
  if (!all && !salesDays().length) return h("p.empty", state.game.meta?.status === "upcoming" ? "Not out yet: sales show here from launch." : "No sales for this game in Steam's data yet.");
  const f = state.filters.sales;
  const body = h("div");
  const draw = () => {
    const days = daysOf();
    const end = now();
    // The chart starts at this game's first sale, never before (nothing to show there); the account
    // card counts the whole range, since other games sold earlier.
    const from = f.range ? end - f.range * DAY : 0;
    // (Key activations before launch, like press keys, don't count as the first sale.)
    const first = days.find(([, t]) => t.units || t.gross || t.net) || days[0];
    const start = Math.min(end - 7 * DAY, Math.max(from, dayTime(first[0]) - DAY));
    const inRange = days.filter(([d]) => dayTime(d) >= start);
    const sum = (list, k) => list.reduce((a, [, t]) => a + (t[k] || 0), 0);
    const units = sum(inRange, "units"), refunded = sum(inRange, "returnedUnits");
    const tile = (label, value, sub) => h("div.kpi", h("div.label", label), h("div.value", value), sub ? h("div.sub", sub) : null);
    body.replaceChildren(...[
      // All time first (what you'll look at most), then the zoomed range.
      h("section.kpis", { "aria-label": "Sales summary" },
        tile("Gross all time", usd(sum(days, "gross")), `${usd(sum(days, "net"))} net · ${sum(days, "units") - sum(days, "returnedUnits")} units kept`),
        tile("Gross in range", usd(sum(inRange, "gross")), `${usd(sum(inRange, "net"))} net, after refunds and tax`),
        tile("Units kept", units - refunded, `${units} sold, ${refunded} refunded (${units ? Math.round((100 * refunded) / units) : 0}%)`),
        sum(inRange, "activations") ? tile("Key activations", sum(inRange, "activations"), "keys from outside Steam") : null),
      revenueChart(inRange, start, end, all ? launchMarkers(start, end) : markers(start, end)),
      steamGoals(all),
      all ? null : refundReasons(),
      videoImpactCard({ h, fmtNum, usd, fmtDate }, all ? gamesLoaded().flatMap((g) => inGame(g, () => videoRows().map((r) => ({ ...r, game: g.meta.name })))) : videoRows()),
      accountTotals(from, all),
      countryBreakdown(inRange)].filter(Boolean));
  };
  const range = chips([[7, "1w"], [30, "1m"], [90, "3m"], [365, "1y"], [0, "max"]], f.range, (v) => { f.range = v; draw(); }, "Zoom");
  draw();
  return h("div", h("div.filters", h("span.zoom-label", "Zoom"), range,
    h("span.updated", "Steam's days are Pacific time; recent days can still change as payments settle.")), body);
}

// The game's YouTube videos next to its sales and wishlists around each (video-impact.js).
const videoRows = () => videoImpact({ videos: mediaItems(), sales: Object.fromEntries(salesDays()), wishlists: state.wishlists?.apps?.[state.game.appId]?.days || {},
  traffic: state.traffic?.apps?.[state.game.appId]?.days || {},
  events: markers(0, now()).map((r) => ({ ...r, launch: isLaunch(r) })), now: now(), salesLast: Object.keys(state.sales?.days || {}).sort().at(-1) });

// Why players refunded: the reason Steam asks for, split, then what they wrote, newest first
// (their notes, read daily from Steamworks by the task on your Mac). All time: there are few.
function refundReasons() {
  const notes = items().filter((i) => i.kind === "refund").sort((a, b) => b.created - a.created);
  // Steamworks' own counts (every refund, with a note or not), once the task on your Mac has read them;
  // before that, the notes'.
  const stats = state.game.refundStats;
  if (!notes.length && !stats?.refunded) return null;
  const by = {};
  if (stats?.reasons && Object.keys(stats.reasons).length) Object.assign(by, stats.reasons);
  else for (const n of notes) by[n.refundReason || "No reason given"] = (by[n.refundReason || "No reason given"] || 0) + 1;
  const reasons = Object.entries(by).filter(([, n]) => n > 0).sort((a, b) => b[1] - a[1]);
  const line = (n) => {
    const text = english(n), original = n.text && text !== n.text ? n.text : null;
    return h("div.more-line", h("b", n.refundReason || "No reason given"), ": ", text,
      h("div.meta", `${withFlag(n.noteLanguage || "English")} · ${fmtDate(n.created)}`),
      original ? h("div.meta", original) : null);
  };
  const rate = stats?.sold ? `${stats.refunded} of ${stats.sold} sold refunded (${Math.round((1000 * stats.refunded) / stats.sold) / 10}%), all time` : null;
  const showCards = notes.length ? h("a", { href: "#", onclick: (e) => { e.preventDefault(); Object.assign(state.filters.feed, { kind: "refund", category: "all", version: "all", q: "" }); state.tab = "feed"; render(); } }, "Show notes as cards") : null;
  return h("div.chart-card", h("h3", "Why players refunded"),
    h("div.sub", [rate, notes.length ? `${plural(notes.length, "player")} left a note` : "no one left a note"].filter(Boolean).join(" · ") + ". ",
      showCards, showCards ? " · " : null,
      h("a", { href: notes[0]?.url || "https://partner.steampowered.com/package/steam/", target: "_blank", rel: "noopener" }, "Refund page ↗")),
    swSplit(reasons) || h("p.meta", reasons.map(([r, n]) => `${r} (${n})`).join(", ")),
    ...notes.slice(0, 5).map(line),
    notes.length > 5 ? h("details.issue-more", h("summary", `${notes.length - 5} more`), ...notes.slice(5).map(line)) : null);
}

function revenueChart(days, start, end, releases) {
  const bucket = end - start > 120 * DAY ? 7 * DAY : DAY;
  const b0 = Math.floor(start / bucket) * bucket;
  const n = Math.ceil((end - b0) / bucket);
  const rows = Array.from({ length: n }, () => ({ gross: 0, net: 0, units: 0, refunded: 0, discount: 0 }));
  for (const [d, t] of days) {
    const k = Math.floor((dayTime(d) - b0) / bucket);
    if (k < 0 || k >= n) continue;
    rows[k].gross += t.gross || 0; rows[k].net += t.net || 0; rows[k].units += t.units || 0; rows[k].refunded += t.returnedUnits || 0;
    rows[k].discount = Math.max(rows[k].discount, t.discount || 0);
  }
  const max = niceMax(Math.max(1, ...rows.map((r) => Math.max(r.gross, r.net))));
  // A day with more refunded than sold has a negative net: it goes below the zero line, in red,
  // with room kept for the biggest one.
  const low = Math.min(0, ...rows.map((r) => r.net));
  const neg = low < 0 ? Math.min(max, niceMax(-low)) : 0;
  const x = (t) => M.left + ((t - start) / (end - start)) * (W - M.left - M.right);
  const y = (v) => M.top + ((max - Math.max(-neg, v)) / (max + neg)) * (H - M.top - M.bottom);
  const zero = y(0);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img", "aria-label": "Gross and net revenue over time" });
  const bw = Math.max(1, (W - M.left - M.right) / n - 2);
  // Days sold at a discount, from the sales themselves.
  rows.forEach((r, k) => {
    if (r.discount) svg.append(svgEl("rect", { x: Math.max(M.left, x(b0 + k * bucket)), y: M.top, width: bw + 2, height: H - M.top - M.bottom, class: "band" }));
  });
  yAxis(svg, y, max, (v) => usd(v));
  if (neg) {
    svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: y(-neg), y2: y(-neg), class: "grid" }));
    // Labelled only when it clears the $0 label above it.
    if (y(-neg) - zero > 14) {
      const t = svgEl("text", { x: M.left - 6, y: y(-neg) + 4, "text-anchor": "end" });
      t.textContent = "−" + usd(neg);
      svg.append(t);
    }
  }
  timeAxis(svg, x, start, end);
  releaseMarkers(svg, x, releases);
  // Gross as a faint bar, net in front of it: the gap is refunds and tax. A negative net (refunds
  // outweighing sales that day) hangs below the zero line in red.
  const bar = (bx, v, fill, opacity = 1) => {
    const tip = y(v), down = tip > zero, rr = Math.min(4, bw / 2, Math.abs(zero - tip));
    const s = down ? -1 : 1;
    svg.append(svgEl("path", { d: `M${bx},${zero}V${tip + s * rr}Q${bx},${tip} ${bx + rr},${tip}H${bx + bw - rr}Q${bx + bw},${tip} ${bx + bw},${tip + s * rr}V${zero}Z`, fill, opacity }));
  };
  rows.forEach((r, k) => {
    const bx = Math.max(M.left, x(b0 + k * bucket)) + 1;
    if (r.gross > 0) bar(bx, r.gross, "var(--fb-accent)", 0.3);
    if (r.net > 0) bar(bx, r.net, "var(--fb-accent)");
    if (r.net < 0) bar(bx, r.net, "var(--fb-negative)");
  });
  svg.append(svgEl("rect", { x: M.left, y: M.top, width: W - M.left - M.right, height: H - M.top - M.bottom, fill: "transparent" }));
  const legend = h("div.legend", h("span", h("i", { style: "background:var(--fb-accent);opacity:.3" }), "Gross"), h("span", h("i", { style: "background:var(--fb-accent)" }), "Net"),
    neg ? h("span", h("i", { style: "background:var(--fb-negative)" }), "Refunds over sales") : null, saleLegend());
  const table = h("details", h("summary", "Data table"),
    h("table.data", h("tr", h("th", bucket === DAY ? "Day" : "Week of"), h("th", "Gross"), h("th", "Net"), h("th", "Sold"), h("th", "Refunded"), h("th", "Discount")),
      ...rows.map((r, k) => [k, r]).filter(([, r]) => r.units || r.net).reverse()
        .map(([k, r]) => h("tr", h("td", fmtDate(b0 + k * bucket)), h("td", usd(r.gross, 2)), h("td", usd(r.net, 2)), h("td", r.units), h("td", r.refunded), h("td", r.discount ? r.discount + "%" : "")))));
  const total = rows.reduce((a, r) => a + r.net, 0), gross = rows.reduce((a, r) => a + r.gross, 0);
  const { card, tip } = chartCard(`Revenue per ${bucket === DAY ? "day" : "week"}`, total || gross ? `${usd(gross)} gross, ${usd(total)} net in this range. Dashed lines are updates; shaded days had a discount.` : "No sales in this range.", legend, svg, table);
  svg.addEventListener("pointermove", (e) => {
    const box = svg.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const k = Math.floor((start + ((px - M.left) / (W - M.left - M.right)) * (end - start) - b0) / bucket);
    if (k < 0 || k >= n) return;
    const r = rows[k];
    showTip(card, tip, svg, px, y(Math.max(0, r.gross, r.net)), [
      h("div.t", (bucket === DAY ? "" : "Week of ") + fmtDate(b0 + k * bucket)),
      h("div", h("b", usd(r.gross, 2)), " gross"),
      h("div", h("b", usd(r.net, 2)), " net"),
      h("div", `${r.units} sold${r.refunded ? `, ${r.refunded} refunded` : ""}`),
      r.discount ? h("div.t", `On sale, up to ${r.discount}% off`) : null,
    ].filter(Boolean));
  });
  svg.addEventListener("pointerleave", () => { tip.style.display = "none"; });
  return card;
}

// Steam milestones to aim for, as a ladder like the Creators email hunt: a big number, a thick bar to
// the next step, the steps passed lit up. Both use gross minus refunds ("adjusted gross"), which is
// what Steam's revenue share counts. The chocolate boxes are unofficial: Valve sends them each
// December to developers past roughly $800k / $2M that year (developer reports, Chris Zukowski), so
// that ladder counts this calendar year and starts again in January. Steam's cut drops per game, from
// launch. The small steps before them are only stepping stones, so there's always one in reach.
const YEAR_STEPS = [[1e3], [5e3], [10e3], [25e3], [50e3], [100e3], [250e3], [500e3], [800e3, "🍫", "Valve's chocolate box"], [2e6, "🍫", "Bigger chocolate box"]];
const GAME_STEPS = [[1e3], [10e3], [100e3], [1e6], [10e6, "📉", "Steam takes 25%"], [50e6, "📉", "Steam takes 20%"]];
const shortUsd = (n) => n >= 1e6 ? `$${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${+(n / 1e3).toFixed(n < 1e4 ? 1 : 0)}k` : usd(n);

function goalLadder(title, have, steps, pace, note) {
  const next = steps.find(([v]) => have < v);
  const prev = [...steps].reverse().find(([v]) => have >= v)?.[0] || 0;
  const pct = next ? Math.min(100, (100 * (have - prev)) / (next[0] - prev)) : 100;
  const days = next && pace > 0 ? Math.ceil((next[0] - have) / pace) : null;
  const when = days == null ? "no sales in the last 30 days" : days <= 1 ? "about a day at your 30-day pace"
    : days < 730 ? `about ${plural(days, "day")} at your 30-day pace` : `about ${Math.round(days / 365)} years at your 30-day pace`;
  return h("div.sg-track",
    h("div.sg-head", h("span.sg-title", title), h("span.sg-note", note)),
    h("div.sg-main",
      h("b.sg-big", usd(have)),
      next ? h("span.sg-next", "Next: ", h("b", `${next[1] ? next[1] + " " : ""}${next[2] || shortUsd(next[0])}`), next[2] ? ` at ${shortUsd(next[0])}` : "", ` · ${usd(next[0] - have)} to go`)
        : h("span.sg-next", h("b", "Every goal reached 🎉"))),
    h("div.sg-bar", h("div.sg-fill", { style: `width:${Math.max(pct, have > prev ? 2 : 0)}%` }), h("span.sg-pct", `${Math.floor(pct)}%`)),
    next ? h("div.sg-when", `${shortUsd(prev)} → ${shortUsd(next[0])} · ${when}`) : null,
    h("div.sg-steps", ...steps.map(([v, icon, label]) => h("span.sg-step", {
      class: have >= v ? "is-done" : next && v === next[0] ? "is-next" : icon ? "is-big" : null,
      title: label ? `${label} at ${shortUsd(v)}` : shortUsd(v),
    }, have >= v ? "✓ " : icon ? icon + " " : "", shortUsd(v)))));
}

function steamGoals(all) {
  const adjusted = (t) => (t.gross || 0) - (t.returns || 0);
  const days = Object.entries(state.sales?.days || {});
  const year = new Date().getFullYear();
  const add = (list, id) => list.reduce((a, [, apps]) => a + Object.entries(apps).filter(([k]) => !id || k === id).reduce((b, [, t]) => b + adjusted(t), 0), 0);
  const perGame = new Map();
  for (const [, apps] of days) for (const [id, t] of Object.entries(apps)) perGame.set(id, (perGame.get(id) || 0) + adjusted(t));
  const name = (id) => state.index.games.find((g) => String(g.appId) === id)?.name || state.sales.apps?.[id] || `App ${id}`;
  const gameId = all ? [...perGame].sort((a, b) => b[1] - a[1])[0]?.[0] : String(state.game.appId);
  const recent = days.filter(([d]) => dayTime(d) >= now() - 30 * DAY);
  return h("div.chart-card.sg", h("h3", "Steam goals"),
    goalLadder(`${year}, every game`, add(days.filter(([d]) => d.startsWith(year + "-"))), YEAR_STEPS, add(recent) / 30,
      "gross minus refunds · starts over in January · chocolate amounts are developer reports, not official"),
    gameId ? goalLadder(all ? `${name(gameId)}, all time` : "This game, all time", perGame.get(gameId) || 0, GAME_STEPS, add(recent, gameId) / 30,
      `${all ? "best seller · " : ""}Steam takes 30% of each game until $10M`) : null);
}

// Every game on the account together, in the range and since launch, and each game's share.
// Each game's launch in the range, named after the game, for the every-game chart.
const launchMarkers = (start, end) => gamesLoaded().flatMap((g) => inGame(g, () => markers(start, end).filter(isLaunch)
  .map((r) => ({ ...r, launch: true, name: `${g.meta.name} release` })))).sort((a, b) => a.time - b.time);

function accountTotals(start, all = false) {
  const per = new Map();
  for (const [d, apps] of Object.entries(state.sales?.days || {})) {
    for (const [id, t] of Object.entries(apps)) {
      const g = per.get(id) || { gross: 0, net: 0, units: 0, all: { gross: 0, net: 0, units: 0 } };
      const units = (t.units || 0) - (t.returnedUnits || 0);
      g.all.gross += t.gross || 0; g.all.net += t.net || 0; g.all.units += units;
      if (dayTime(d) >= start) { g.gross += t.gross || 0; g.net += t.net || 0; g.units += units; }
      per.set(id, g);
    }
  }
  const name = (id) => state.index.games.find((g) => String(g.appId) === id)?.name || state.sales.apps?.[id] || `App ${id}`;
  const rows = [...per].filter(([, g]) => g.all.gross || g.all.net).sort((a, b) => b[1].gross - a[1].gross || b[1].all.gross - a[1].all.gross);
  const total = (k, all) => rows.reduce((a, [, g]) => a + (all ? g.all[k] : g[k]), 0);
  const max = Math.max(1, ...rows.map(([, g]) => g.gross));
  const stat = (value, label) => h("div.sh-stat", h("div.sh-value", value), h("div.sh-label", label));
  return h("div.chart-card", h("h3", all ? "Per game" : "Your account"), h("div.sub", all ? "Each game's share" : "Every game together"),
    h("div.stat-header",
      stat(usd(total("gross")), "gross in this range"),
      stat(usd(total("net")), "net in this range"),
      stat(usd(total("gross", true)), "gross, all time"),
      stat(usd(total("net", true)), `net, all time · ${total("units", true)} units`)),
    h("div.bars", ...rows.flatMap(([id, g]) => [
      h("span", id === String(state.game?.appId) ? h("b", name(id)) : name(id)),
      h("div", h("div.bar", { style: `width:${(100 * g.gross) / max}%` })),
      h("span.n", `${usd(g.gross)} gross · ${usd(g.net)} net · ${g.units}`)])));
}

function countryBreakdown(days) {
  const totals = new Map();
  for (const [, t] of days) for (const [cc, [net, units]] of Object.entries(t.countries || {})) {
    const c = totals.get(cc) || [0, 0];
    totals.set(cc, [c[0] + net, c[1] + units]);
  }
  const rows = [...totals].filter(([, [net]]) => net > 0).sort((a, b) => b[1][0] - a[1][0]).slice(0, 12);
  const max = Math.max(1, ...rows.map(([, [net]]) => net));
  return h("div.chart-card", h("h3", "Top countries"), h("div.sub", rows.length ? "Net revenue and units in this range" : "No sales in this range."),
    h("div.bars", ...rows.flatMap(([cc, [net, units]]) => [
      h("span", country(cc)),
      h("div", h("div.bar", { style: `width:${(100 * net) / max}%` })),
      h("span.n", `${usd(net)} · ${units}`)])));
}

// ---------------------------------------------------------------------------
// Stats
// ---------------------------------------------------------------------------

const W = 760, H = 240, M = { top: 44, right: 12, bottom: 24, left: 40 };

function niceMax(v) {
  if (v <= 4) return Math.max(4, Math.ceil(v));
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * p).find((m) => m >= v);
}

function timeAxis(svg, x, start, end) {
  const span = end - start;
  const step = span <= 10 * DAY ? DAY : span <= 60 * DAY ? 7 * DAY : span <= 400 * DAY ? 30 * DAY : 90 * DAY;
  const first = Math.ceil(start / DAY) * DAY;
  let last = -1e9;
  for (let t = first; t <= end; t += step) {
    const px = x(t);
    if (px - last < 60) continue;
    last = px;
    const label = svgEl("text", { x: px, y: H - 6, "text-anchor": "middle" });
    label.textContent = fmtShort(t);
    svg.append(label);
  }
}

function yAxis(svg, y, max, fmt = (v) => v) {
  for (const v of [0, max / 2, max]) {
    svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: y(v), y2: y(v), class: v === 0 ? "base" : "grid" }));
    const t = svgEl("text", { x: M.left - 6, y: y(v) + 4, "text-anchor": "end" });
    t.textContent = fmt(Math.round(v * 10) / 10);
    svg.append(t);
  }
}

// Updates, the launch and the 10th review as lines, every one labelled: labels that would overlap
// move to the next of three rows above the plot.
const isLaunch = (r) => r.launch || /\b(out now|available now|now available|launch(ed)?|released?)\b/i.test(r.name || "");
// At 10 reviews Steam shows a review score and starts showing the game in more places (the
// discovery queue, "more like this"), so it's marked like a release once it's reached.
const REVIEW_GOAL = 10;
function reviewGoalAt() {
  const tenth = items().filter((i) => i.kind === "review").map((i) => i.created).sort((a, b) => a - b)[REVIEW_GOAL - 1];
  if (tenth) return tenth;
  // Fewer reviews collected than Steam counts: the first day Steam's own total reached 10.
  const day = Object.keys(state.game.reviewTotals || {}).sort().find((d) => { const r = state.game.reviewTotals[d]; return r.positive + r.negative >= REVIEW_GOAL; });
  return day ? Date.parse(day + "T12:00:00Z") / 1000 : null;
}
function markers(start, end) {
  const list = (state.game.releases || []).filter((r) => r.time >= start && r.time <= end);
  // No launch post: mark the store's release date instead.
  const released = state.game.meta?.released;
  if (!list.some(isLaunch) && released && released >= start && released <= end) list.push({ time: released, launch: true, name: "Release" });
  const goal = reviewGoalAt();
  if (goal && goal >= start && goal <= end) list.push({ time: goal, milestone: true, name: `${REVIEW_GOAL} reviews` });
  return list.sort((a, b) => a.time - b.time);
}
function releaseMarkers(svg, x, releases) {
  const rowEnd = [-1e9, -1e9, -1e9];
  for (const r of releases) {
    const px = x(r.time);
    const label = r.milestone ? "⭐ " + r.name : isLaunch(r) ? "🚀 Launch" : r.version ? "v" + r.version : r.name.slice(0, 14);
    const width = label.length * 6 + 8;
    let row = rowEnd.findIndex((e) => px - e > 4);
    if (row < 0) row = rowEnd.indexOf(Math.min(...rowEnd));
    rowEnd[row] = px + width;
    const y = M.top - 6 - row * 12;
    svg.append(svgEl("line", { x1: px, x2: px, y1: y + 2, y2: H - M.bottom, class: r.milestone ? "release milestone" : isLaunch(r) ? "release launch" : "release" }));
    const t = svgEl("text", { x: px + 3, y, class: "release-label" });
    t.textContent = label;
    svg.append(t);
  }
}

// Sale periods (recorded from the store's discount, see feedback/run.py record_discount) as shaded bands.
function saleBands(svg, x, start, end) {
  const series = state.game.discounts || [];
  const bands = [];
  series.forEach(([t, pct], i) => {
    if (!pct) return;
    const from = Math.max(t, start), to = Math.min(series[i + 1]?.[0] ?? end, end);
    if (to > from) bands.push([from, to, pct]);
  });
  for (const [from, to, pct] of bands) {
    svg.append(svgEl("rect", { x: x(from), y: M.top, width: Math.max(2, x(to) - x(from)), height: H - M.top - M.bottom, class: "band" }));
    const t = svgEl("text", { x: x(from) + 4, y: H - M.bottom - 6, class: "band-label" });
    t.textContent = `−${pct}%`;
    svg.append(t);
  }
  return bands.length > 0;
}
const saleLegend = () => h("span", h("i", { style: "background:var(--fb-warning);opacity:.45" }), "On sale");

function chartCard(title, sub, legend, svg, table) {
  const card = h("div.chart-card", h("h3", title), h("div.sub", sub), legend, svg, table);
  const tip = h("div.tip");
  card.append(tip);
  return { card, tip };
}

function showTip(card, tip, svg, px, py, lines) {
  tip.replaceChildren(...lines);
  tip.style.display = "block";
  const box = svg.getBoundingClientRect(), cbox = card.getBoundingClientRect();
  const sx = box.width / W, sy = box.height / H;
  let left = box.left - cbox.left + px * sx + 12;
  if (left + tip.offsetWidth > cbox.width - 8) left = box.left - cbox.left + px * sx - tip.offsetWidth - 12;
  tip.style.left = Math.max(4, left) + "px";
  tip.style.top = box.top - cbox.top + Math.max(0, py * sy - 20) + "px";
}

// A step chart of counts stored on change (players, followers, Discord members), with updates, sales
// and media marked like on every chart. `lines`: [{series, color, unit, dashed}]; the first is the
// main one (its data table, its dot).
function stepChart(start, end, releases, { title, sub, empty, aria, lines }) {
  const step = (series) => {
    // Each stored sample holds until the next one (samples are stored only on change).
    const pts = [];
    const first = playersAt(series, start);
    if (first != null) pts.push([start, first]);
    for (const [t, n] of series) if (t >= start && t <= end) pts.push([t, n]);
    if (pts.length) pts.push([end, pts[pts.length - 1][1]]);
    return pts;
  };
  const drawn = lines.map((l) => ({ ...l, pts: step(l.series || []) }));
  const pts = drawn[0].pts;
  const max = niceMax(Math.max(1, ...drawn.flatMap((l) => l.pts.map((p) => p[1]))));
  const x = (t) => M.left + ((t - start) / (end - start)) * (W - M.left - M.right);
  const y = (v) => H - M.bottom - (v / max) * (H - M.top - M.bottom);
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img", "aria-label": aria });
  const onSale = saleBands(svg, x, start, end);
  yAxis(svg, y, max);
  timeAxis(svg, x, start, end);
  releaseMarkers(svg, x, releases);
  const covered = mediaMarks(svg, x, start, end);
  for (const l of drawn.slice().reverse()) {
    if (!l.pts.length) continue;
    let d = `M${x(l.pts[0][0])},${y(l.pts[0][1])}`;
    for (let i = 1; i < l.pts.length; i++) d += `H${x(l.pts[i][0])}V${y(l.pts[i][1])}`;
    svg.append(svgEl("path", { d, fill: "none", stroke: l.color, "stroke-width": l.dashed ? 1.5 : 2, "stroke-dasharray": l.dashed ? "4 3" : "none", "stroke-linejoin": "round" }));
  }
  const cross = svgEl("line", { y1: M.top, y2: H - M.bottom, class: "cross", visibility: "hidden" });
  const dot = svgEl("circle", { r: 4, fill: drawn[0].color, stroke: "var(--fb-card)", "stroke-width": 2, visibility: "hidden" });
  // The hovered stretch (the value from one change to the next), shaded.
  const stretch = svgEl("rect", { y: M.top, height: H - M.top - M.bottom, fill: drawn[0].color, opacity: 0.15, visibility: "hidden", "pointer-events": "none" });
  svg.append(stretch, cross, dot);
  const main = drawn[0];
  const table = h("details", h("summary", "Data table"),
    h("table.data", h("tr", h("th", "Time"), h("th", main.unit[0].toUpperCase() + main.unit.slice(1))), ...(main.series || []).filter(([t]) => t >= start).slice(-200).reverse().map(([t, n]) => h("tr", h("td", fmtDateTime(t)), h("td", n)))));
  const legend = [onSale ? saleLegend() : null, ...(drawn.length > 1 ? drawn.map((l) => h("span", h("i", { style: `background:${l.color}` }), l.unit)) : []), ...mediaLegend(covered)].filter(Boolean);
  const { card, tip } = chartCard(title, pts.length ? `${sub} Dashed lines are updates${covered.length ? "; marks along the bottom are streams, videos and posts" : ""}.` : empty,
    legend.length ? h("div.legend", ...legend) : null, svg, table);
  svg.addEventListener("pointermove", (e) => {
    if (!pts.length) return;
    const box = svg.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const t = Math.min(end, Math.max(start, start + ((px - M.left) / (W - M.left - M.right)) * (end - start)));
    const v = playersAt(pts, t);
    const span = ((end - start) / (W - M.left - M.right)) * 6; // 6 px either side
    const media = mediaAt(t, span);
    if (v == null && !media.length) return;
    cross.setAttribute("x1", x(t)); cross.setAttribute("x2", x(t)); cross.setAttribute("visibility", "visible");
    dot.setAttribute("cx", x(t)); dot.setAttribute("cy", y(v ?? 0)); dot.setAttribute("visibility", v == null ? "hidden" : "visible");
    const near = releases.find((r) => Math.abs(x(r.time) - x(t)) < 6);
    const values = drawn.map((l) => [l, playersAt(l.pts, t)]).filter(([, n]) => n != null).map(([l, n]) => h("div", h("b", n), " ", l.unit));
    const run = stepAt(main.series || [], t);
    if (run) {
      const from = x(Math.max(start, run[0])), to = x(Math.min(end, run[1] ?? end));
      stretch.setAttribute("x", from); stretch.setAttribute("width", Math.max(1, to - from)); stretch.setAttribute("visibility", "visible");
    } else stretch.setAttribute("visibility", "hidden");
    showTip(card, tip, svg, x(t), y(v ?? 0), [...values, h("div.t", run ? fmtRange(run[0], run[1]) : fmtDateTime(t)), near ? h("div.t", near.milestone ? `⭐ Reached ${near.name}` : "Update: " + (near.version ? "v" + near.version : near.name)) : null, ...media].filter(Boolean));
  });
  svg.addEventListener("pointerleave", () => { tip.style.display = "none"; for (const el of [cross, dot, stretch]) el.setAttribute("visibility", "hidden"); });
  return card;
}

const playersChart = (start, end, releases) => stepChart(start, end, releases, {
  title: "Concurrent players", aria: "Concurrent players over time", sub: "Steam's current player count, sampled every run.", empty: "No player data in this range.",
  lines: [{ series: state.game.players || [], color: "var(--fb-accent)", unit: "players" }],
});
// The demo's concurrent players, a separate app on Steam.
const demoChart = (start, end, releases) => stepChart(start, end, releases, {
  title: `Demo players: ${state.game.meta?.demo?.name || "Demo"}`, aria: "Concurrent demo players over time", sub: "Steam's current player count for the demo, sampled every run.", empty: "No demo player data in this range.",
  lines: [{ series: state.game.demoPlayers || [], color: "var(--fb-accent)", unit: "players" }],
});
// Followers of the game's Steam community hub (feedback/community.py), which move with wishlists.
const followersChart = (start, end, releases) => stepChart(start, end, releases, {
  title: "Followers on Steam", aria: "Steam followers over time", sub: "Who follows the game on Steam, checked hourly. It moves with wishlists.", empty: "No follower data in this range.",
  lines: [{ series: state.game.followers || [], color: "var(--type-praise)", unit: "followers" }],
});
// Wishlists still on players' lists, from Steam's wishlist report (feedback/wishlists.py), and the
// adds each day.
const wishlistsChart = (start, end, releases) => stepChart(start, end, releases, {
  title: "Wishlists", aria: "Wishlists over time",
  sub: `Wishlists still on players' lists (adds minus removals, purchases and gifts), from Steam's daily wishlist report${wishlistPartial() ? `. Counting from ${fmtDate(dayTime(wishlistPartial()))} while older days are filled in, so it's a lower bound` : ""}.`,
  empty: "No wishlist data in this range.",
  lines: [{ series: wishlistBalance(), color: "var(--fb-accent)", unit: "wishlists" },
    { series: wishlistDays().map(([d, v]) => [dayTime(d) + DAY / 2, v.adds || 0]), color: "var(--type-praise)", unit: "added that day", dashed: true }],
});
function wishlistTile(tile) {
  const balance = wishlistBalance();
  const byDay = new Map(wishlistDays());
  const adds = daily(14, (d) => byDay.get(isoDay(d))?.adds || 0);
  return tile("Wishlists", balance.at(-1)[1].toLocaleString("en-US"), growthLine(balance), adds, "var(--fb-accent)", "wishlists");
}

// The studio's Discord server (feedback/community.py, in index.json), the same on every game.
const discordChart = (start, end, releases) => stepChart(start, end, releases, {
  title: `Discord: ${state.index.discord?.name || "your server"}`, aria: "Discord members over time", sub: "Members and members online, checked hourly. The same server for every game.", empty: "No Discord data in this range.",
  lines: [{ series: state.index.discord?.members || [], color: "#5865f2", unit: "members" }, { series: state.index.discord?.online || [], color: "#23a559", unit: "online", dashed: true }],
});

function reviewsChart(start, end, releases) {
  // New reviews per day (or week, for long ranges): recommended up, not recommended down.
  const bucket = end - start > 120 * DAY ? 7 * DAY : DAY;
  const b0 = Math.floor(start / bucket) * bucket;
  const n = Math.ceil((end - b0) / bucket);
  const up = new Array(n).fill(0), down = new Array(n).fill(0);
  for (const i of items()) {
    if (i.kind !== "review" || i.created < start) continue;
    const k = Math.floor((i.created - b0) / bucket);
    if (k >= 0 && k < n) (i.votedUp ? up : down)[k]++;
  }
  const max = niceMax(Math.max(1, ...up, ...down));
  const x = (t) => M.left + ((t - start) / (end - start)) * (W - M.left - M.right);
  const mid = M.top + (H - M.top - M.bottom) / 2;
  const half = (H - M.top - M.bottom) / 2;
  const svg = svgEl("svg", { viewBox: `0 0 ${W} ${H}`, class: "chart", role: "img", "aria-label": "New reviews over time" });
  for (const v of [max, max / 2]) {
    for (const yy of [mid - (v / max) * half, mid + (v / max) * half]) svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: yy, y2: yy, class: "grid" }));
  }
  for (const [v, yy] of [[max, M.top], [0, mid], [max, H - M.bottom]]) {
    const t = svgEl("text", { x: M.left - 6, y: yy + 4, "text-anchor": "end" });
    t.textContent = v;
    svg.append(t);
  }
  const onSale = saleBands(svg, x, start, end);
  releaseMarkers(svg, x, releases);
  const covered = mediaMarks(svg, x, start, end);
  // Each day (or week) gets its own bar, centred in its slot with a clear gap to the next, and its
  // count printed on it, so neighbouring days never run together.
  const slot = (k) => {
    const from = x(Math.max(start, b0 + k * bucket)), to = x(Math.min(end, b0 + (k + 1) * bucket));
    const w = Math.max(3, Math.min(44, (to - from) * 0.62));
    return [from + (to - from - w) / 2, w];
  };
  const bar = (k, value, sign, color) => {
    if (!value) return;
    const [bx, bw] = slot(k);
    const hgt = Math.max(2, (value / max) * half);
    const r = Math.min(4, bw / 2, hgt);
    // Rounded only at the data end, anchored square on the zero line.
    const d = sign > 0
      ? `M${bx},${mid}V${mid - hgt + r}Q${bx},${mid - hgt} ${bx + r},${mid - hgt}H${bx + bw - r}Q${bx + bw},${mid - hgt} ${bx + bw},${mid - hgt + r}V${mid}Z`
      : `M${bx},${mid}V${mid + hgt - r}Q${bx},${mid + hgt} ${bx + r},${mid + hgt}H${bx + bw - r}Q${bx + bw},${mid + hgt} ${bx + bw},${mid + hgt - r}V${mid}Z`;
    svg.append(svgEl("path", { d, fill: color }));
    if (bw >= 10) {
      const label = svgEl("text", { x: bx + bw / 2, y: sign > 0 ? mid - hgt - 4 : mid + hgt + 12, "text-anchor": "middle", class: "bar-count" });
      label.textContent = value;
      svg.append(label);
    }
  };
  for (let k = 0; k < n; k++) { bar(k, up[k], 1, "var(--fb-positive)"); bar(k, down[k], -1, "var(--fb-negative)"); }
  // Dates under their own bars when each slot has room for one; otherwise the usual time axis.
  const slotWidth = (W - M.left - M.right) / ((end - start) / bucket);
  if (slotWidth >= 46) {
    for (let k = 0; k < n; k++) {
      const from = x(Math.max(start, b0 + k * bucket)), to = x(Math.min(end, b0 + (k + 1) * bucket));
      if (to - from < 30) continue;
      const t = svgEl("text", { x: (from + to) / 2, y: H - 6, "text-anchor": "middle" });
      t.textContent = fmtShort(b0 + k * bucket);
      svg.append(t);
    }
  } else timeAxis(svg, x, start, end);
  svg.append(svgEl("line", { x1: M.left, x2: W - M.right, y1: mid, y2: mid, class: "base" }));
  const hit = svgEl("rect", { x: M.left, y: M.top, width: W - M.left - M.right, height: H - M.top - M.bottom, fill: "transparent" });
  svg.append(hit);
  const legend = h("div.legend", h("span", h("i", { style: "background:var(--fb-positive)" }), "Recommended"), h("span", h("i", { style: "background:var(--fb-negative)" }), "Not recommended"), onSale ? saleLegend() : null, ...mediaLegend(covered));
  const total = up.reduce((a, b) => a + b, 0) + down.reduce((a, b) => a + b, 0);
  const table = h("details", h("summary", "Data table"),
    h("table.data", h("tr", h("th", bucket === DAY ? "Day" : "Week of"), h("th", "👍"), h("th", "👎")),
      ...up.map((u, k) => [k, u, down[k]]).filter(([, u, d]) => u || d).reverse().map(([k, u, d]) => h("tr", h("td", fmtDate(b0 + k * bucket)), h("td", u), h("td", d)))));
  const { card, tip } = chartCard(`New reviews per ${bucket === DAY ? "day" : "week"}`, total ? `${total} in this range. Dashed lines are updates.` : "No reviews in this range.", legend, svg, table);
  svg.addEventListener("pointermove", (e) => {
    const box = svg.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const t = start + ((px - M.left) / (W - M.left - M.right)) * (end - start);
    const k = Math.floor((t - b0) / bucket);
    if (k < 0 || k >= n) return;
    showTip(card, tip, svg, px, mid - (up[k] / max) * half, [
      h("div.t", (bucket === DAY ? "" : "Week of ") + fmtDate(b0 + k * bucket)),
      h("div", h("b", up[k]), " recommended"),
      h("div", h("b", down[k]), " not recommended"),
      ...mediaAt(b0 + k * bucket + bucket / 2, bucket / 2),
    ]);
  });
  svg.addEventListener("pointerleave", () => { tip.style.display = "none"; });
  return card;
}


// ---------------------------------------------------------------------------
// Game data: the play sessions the games send to the game-data server (server/gamedata), newest
// first, with one session's key numbers and two ways to take it elsewhere: Copy for replay (the
// session as JSON, for the fourgames_data project's replay viewer: Paste session) and Copy for
// Claude (the summary that viewer makes, written by the server the same way).
// ---------------------------------------------------------------------------

const gd = { app: "all", test: "all", list: null, next: null, apps: [], error: null, loading: false, picked: null, session: null, text: null, detailError: null };

// One of the owner's endpoints. A sign-in that ran out (or isn't the owner's) shows the sign-in.
// timeout: how long to wait for the whole answer. Big files (the creator list) need far more than 30 s
// on a slow line.
async function adminGet(path, timeout = 30000) {
  const res = await fetch(`${ADMIN}/${path}`, { credentials: "include", cache: "no-store", signal: AbortSignal.timeout(timeout), headers: asHeaders() });
  if ((res.status === 401 || res.status === 403) && !(await notAllowed(res))) {
    gd.list = null;
    locked(res.status === 401 ? "expired" : "notAdmin");
    throw Object.assign(new Error("not signed in"), { signedOut: true });
  }
  if (!res.ok) throw await failure(path.split("?")[0], res);
  return res;
}
// A write to the admin API (POST, PUT or DELETE, with a JSON body), signed in like adminGet.
async function adminSend(path, method, body, timeout = 120000) {
  const res = await fetch(`${ADMIN}/${path}`, { method, credentials: "include", cache: "no-store", signal: AbortSignal.timeout(timeout),
    headers: asHeaders(body === undefined ? {} : { "Content-Type": "application/json" }), body: body === undefined ? undefined : JSON.stringify(body) });
  if ((res.status === 401 || res.status === 403) && !(await notAllowed(res))) {
    gd.list = null;
    locked(res.status === 401 ? "expired" : "notAdmin");
    throw Object.assign(new Error("not signed in"), { signedOut: true });
  }
  if (!res.ok) throw await failure(path.split("?")[0], res);
  return res;
}
const serverError = (e) => e.name === "TimeoutError" ? "The game-data server didn't answer; try again." : e.message;

function pickGameData() {
  store.set("app", "gamedata");
  state.home = false;
  state.game = null;
  state.picked = null;
  state.gameData = true;
  state.uptime = false;
  state.market = false;
  state.creators = false;
  render();
  if (!gd.list && !gd.loading) loadSessions();
}

function redrawData() {
  if (!state.gameData || !document.getElementById("fb-view")) return;
  const y = window.scrollY;
  renderDataTop();
  document.getElementById("fb-view").replaceChildren(gameDataView());
  window.scrollTo(0, y);
}

// The list for the filters, from the start, or the next page of it.
async function loadSessions(more = false) {
  const query = new URLSearchParams({ limit: "50" });
  if (gd.app !== "all") query.set("app_id", gd.app);
  if (gd.test !== "all") query.set("test", gd.test === "test" ? "1" : "0");
  if (more && gd.next) query.set("before", gd.next);
  const asked = query.toString();
  gd.loading = asked;
  if (!more) gd.list = null;
  redrawData();
  try {
    const body = await (await adminGet(`sessions?${asked}`)).json();
    if (gd.loading !== asked) return; // the filters changed meanwhile
    gd.list = more ? [...(gd.list || []), ...body.sessions] : body.sessions;
    gd.next = body.next;
    gd.apps = body.apps || [];
    gd.error = null;
  } catch (e) {
    if (e.signedOut || gd.loading !== asked) return;
    gd.error = serverError(e);
  }
  gd.loading = false;
  redrawData();
}

// Opens a session under its row (or closes it again): its data and its summary, both at once, so
// both copy buttons work straight away.
async function pickSession(id) {
  if (gd.picked === id) {
    gd.picked = null;
    return redrawData();
  }
  Object.assign(gd, { picked: id, session: null, text: null, detailError: null });
  redrawData();
  try {
    const found = await fetchSession(id);
    if (gd.picked !== id) return;
    Object.assign(gd, found);
  } catch (e) {
    if (e.signedOut || gd.picked !== id) return;
    gd.detailError = serverError(e);
  }
  redrawData();
}
// One session's data and its summary, asked for together.
async function fetchSession(id) {
  const [session, text] = await Promise.all([
    adminGet(`sessions/${id}`).then((res) => res.json()).then((body) => body.session),
    adminGet(`sessions/${id}/summary`).then((res) => res.text()),
  ]);
  return { session, text };
}

const appName = (appId) => metaOf(appId)?.name || `App ${appId}`;
// Seconds of play as a clock: "0:40", "12:05", "1:02:03".
function fmtPlay(s) {
  const t = Math.max(0, Math.floor(Number(s) || 0));
  const mm = String(Math.floor(t / 60) % 60), ss = String(t % 60).padStart(2, "0");
  return t >= 3600 ? `${Math.floor(t / 3600)}:${mm.padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}
const isoTime = (iso) => iso ? fmtDateTime(Date.parse(iso) / 1000) : null;

function renderDataTop() {
  document.getElementById("fb-capsule").hidden = true;
  document.getElementById("fb-title").replaceChildren("Game data");
  const total = gd.apps.reduce((a, x) => a + x.sessions, 0);
  const tests = gd.apps.reduce((a, x) => a + (x.test_sessions || 0), 0);
  document.getElementById("fb-updated").replaceChildren(gd.apps.length
    ? `${plural(total, "session")} from ${plural(gd.apps.length, "game")}, ${fmtNum(tests)} of them test sessions · newest first`
    : "What the games send while players play");
  for (const id of ["fb-links", "fb-stats", "fb-expand"]) document.getElementById(id).replaceChildren();
}

// The picked session's key numbers, from its data, and the two copy buttons. `d` holds the picked
// session as pickSession leaves it in gd (session, text, detailError); a post card's player panel
// keeps its own.
function sessionDetail(d = gd) {
  if (d.detailError) return h("div.gd-session", h("p.empty", d.detailError));
  const s = d.session;
  if (!s) return h("div.gd-session", h("p.empty", "Loading the session…"));
  const events = Array.isArray(s.events) ? s.events : [];
  const count = (type) => events.filter((e) => e?.type === type).length;
  const length = Math.max(events.reduce((m, e) => Math.max(m, Number(e?.t) || 0), 0), Number(s.playtime_s ?? s.summary?.playtime_s) || 0);
  const hw = s.hardware || {};
  const crashes = s.crashes || [];
  const rows = [
    ["Started", isoTime(s.started) || "?"],
    ["Ended", isoTime(s.ended) || "no end received (it crashed, was killed, or is still uploading)"],
    ["Length", `${fmtPlay(length)}${s.active_s != null ? ` (active ${fmtPlay(s.active_s)}, idle ${fmtPlay(s.idle_s)})` : ""}`],
    ["Game", [s.game_version && `v${s.game_version}`, s.build_id && `build ${s.build_id}`, s.godot_version && `Godot ${s.godot_version}`].filter(Boolean).join(" · ") || "?"],
    ["Where", [s.platform, s.locale, s.country && country(s.country), s.region].filter(Boolean).join(" · ") || "?"],
    ["Events", [fmtNum(events.length), plural(count("action"), "action"), plural(count("death"), "death"), plural(count("error"), "error")].join(" · ")],
    ["Crashes", crashes.length ? `${crashes.length} ${crashes.length === 1 ? "crash" : "crashes"} (${crashes.map((c) => c.signal || "?").join(", ")})` : "none"],
    ["Hardware", Object.keys(hw).length ? [hw.os, hw.cpu, hw.ram_mb && `${Math.round(hw.ram_mb / 1024)} GB RAM`, hw.gpu, hw.screen_w && `${hw.screen_w}×${hw.screen_h}`, hw.steam_deck && "Steam Deck"].filter(Boolean).join(" · ") : "not sent"],
    ["Last scene", s.last_scene || s.summary?.last_scene || "?"],
    ["Session", s.session_id],
  ];
  return h("div.gd-session",
    h("table.data", ...rows.map(([k, v]) => h("tr", h("th", k), h("td", v)))),
    h("div.gd-actions",
      h("button.btn.primary", { type: "button", onclick: (e) => copy(JSON.stringify(s), e.currentTarget) }, "Copy for replay"),
      h("button.btn", { type: "button", disabled: !d.text, onclick: (e) => copy(d.text, e.currentTarget) }, "Copy for Claude")),
    h("p.gd-note", "Copy for replay: open the fourgames_data project's replay viewer and press Paste session. Copy for Claude: the viewer's own summary of the session, for a chat."));
}

// A session in a list (a row of GET /v1/admin/sessions), opened or not.
function sessionRow(s, open, onPick) {
  const meta = metaOf(s.app_id);
  return h("button.att-row", { type: "button", "aria-current": String(open), "aria-expanded": String(open), onclick: onPick },
    meta?.capsule ? h("img.att-thumb", { src: meta.capsule, alt: "", loading: "lazy" }) : h("span.att-thumb"),
    h("span.att-text",
      h("span.att-title", `${fmtDateTime(s.started)} · ${fmtPlay(s.length_s)}`, s.test ? h("span.pill", "Test") : null),
      h("span.att-meta", [appName(s.app_id), s.game_version ? `v${s.game_version}` : null, plural(s.events, "event"),
        s.country ? country(s.country) : null, s.ended ? null : "no end", `player ${s.pid}`].filter(Boolean).join(" · "))),
    h("span.att-go", open ? "▾" : "▸"));
}

function gameDataView() {
  const filters = h("div.filters",
    chips([["all", "All games"], ...gd.apps.map((a) => [String(a.app_id), appName(a.app_id)])], gd.app, (v) => { gd.app = v; loadSessions(); }, "Game"),
    chips([["all", "Real and test"], ["real", "Real"], ["test", "Test"]], gd.test, (v) => { gd.test = v; loadSessions(); }, "Real or test sessions"));
  const row = (s) => sessionRow(s, gd.picked === s.id, () => pickSession(s.id));
  const list = gd.error ? h("p.empty", gd.error)
    : !gd.list ? h("p.empty", "Loading…")
    : !gd.list.length ? h("p.empty", "No sessions here yet.")
    : h("div",
      h("div.card.att-list", ...gd.list.flatMap((s) => [row(s), gd.picked === s.id ? sessionDetail() : null])),
      gd.next ? h("button.btn.more", { type: "button", disabled: !!gd.loading, onclick: () => loadSessions(true) }, gd.loading ? "Loading…" : "Show more") : null);
  return h("div",
    about("Every play session the games send to the game-data server (server/gamedata), newest first. A test session is one of our own test accounts trying a game out (GAMEDATA_TEST_STEAMIDS); the rest are players'. ",
      "A player shows as the start of their pseudonym, never a Steam ID. Pick a session for its numbers: Copy for replay puts it on the clipboard as JSON, for the fourgames_data project's replay viewer (Paste session); Copy for Claude puts the same summary as the viewer's Copy for Claude."),
    filters,
    list);
}


// ---------------------------------------------------------------------------
// Game data on the post cards: a review's or discussion post's author who has played (sessions on
// the game-data server) gets a chip under their name, "🎮 3 sessions · 1 h 20 min"; clicking it
// opens their newest sessions in the card, with the same Copy for replay / Copy for Claude as Game
// data. Asked for in the background, once per game for all its posts' authors (POST
// /v1/admin/players), and kept for the page's lifetime (a reload asks again); posts whose author
// has no data show nothing, and a failure only goes to the console.
// ---------------------------------------------------------------------------

// A discussion post's author is a 32-bit Steam account id, a review's a SteamID64.
const STEAM64 = 76561197960265728n;
function steam64(id) {
  const text = String(id ?? "").trim();
  if (!/^\d{1,20}$/.test(text)) return null;
  const n = BigInt(text);
  const full = n >= STEAM64 ? n : STEAM64 + n;
  return full > STEAM64 && full <= STEAM64 + 0xFFFFFFFFn ? String(full) : null;
}
const POSTED_ON_STEAM = new Set(["review", "topic", "reply"]);
const authorId = (item) => POSTED_ON_STEAM.has(item.kind) ? steam64(item.author?.id) : null;

// "<app id>:<steamid>" -> the server's entry, or null for no data; and the ones being asked for.
const gdPlayers = new Map();
const gdAsking = new Set();
const gdWanted = new Map(); // app id -> the game, until the next flush
let gdFailedAt = 0;
const PLAYERS_BATCH = 200;
const playerKey = (appId, steamid) => `${appId}:${steamid}`;

// Under a post's author: the chip (now, when known; else once the answer comes), or nothing.
function gameDataSlot(item) {
  const game = state.game;
  const steamid = authorId(item);
  if (!steamid || !game?.appId || game.meta?.research) return null;
  const key = playerKey(game.appId, steamid);
  const slot = h("div.gd-slot", { "data-key": key, onclick: (e) => e.stopPropagation() });
  if (gdPlayers.has(key)) fillSlot(slot, gdPlayers.get(key));
  else wantPlayers(game);
  return slot;
}

function wantPlayers(game) {
  if (gdWanted.has(game.appId)) return;
  gdWanted.set(game.appId, game);
  setTimeout(askPlayers, 0); // after the render
}

// Every author of the wanted games' posts not asked for yet, 200 at a time.
async function askPlayers() {
  const games = [...gdWanted.values()];
  gdWanted.clear();
  if (Date.now() - gdFailedAt < 60000) return; // the server just failed; the next redraw tries again
  for (const game of games) {
    const steamids = [...new Set(Object.values(game.items || {}).map(authorId).filter(Boolean))]
      .filter((id) => { const key = playerKey(game.appId, id); return !gdPlayers.has(key) && !gdAsking.has(key); });
    for (let i = 0; i < steamids.length; i += PLAYERS_BATCH) {
      const batch = steamids.slice(i, i + PLAYERS_BATCH);
      const keys = batch.map((id) => playerKey(game.appId, id));
      keys.forEach((key) => gdAsking.add(key));
      try {
        const res = await fetch(`${ADMIN}/players`, { method: "POST", credentials: "include", cache: "no-store", signal: AbortSignal.timeout(20000),
          headers: asHeaders({ "Content-Type": "application/json" }), body: JSON.stringify({ steamids: batch, app_id: game.appId }) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const found = (await res.json()).players || {};
        batch.forEach((id) => gdPlayers.set(playerKey(game.appId, id), found[id] || null));
      } catch (e) {
        gdFailedAt = Date.now();
        console.warn("Game data for the posts' players:", e.message);
        return;
      } finally {
        keys.forEach((key) => gdAsking.delete(key));
      }
      const wanted = new Set(keys);
      document.querySelectorAll(".fb .gd-slot[data-key]").forEach((slot) => {
        if (wanted.has(slot.dataset.key) && !slot.childNodes.length) fillSlot(slot, gdPlayers.get(slot.dataset.key));
      });
    }
  }
}

// Seconds played: "25 s" under a minute, else as fmtSpan ("12 min", "1 h 20 min").
const fmtPlayed = (s) => s < 60 ? `${Math.round(s)} s` : fmtSpan(s);
function sessionCount(p) {
  const tests = p.test_sessions || 0;
  if (tests && tests === p.sessions) return plural(tests, "test session");
  return `${plural(p.sessions, "session")}${tests ? ` (${tests} test)` : ""}`;
}

function fillSlot(slot, p) {
  if (!p) return;
  if (p.opted_out) {
    slot.append(h("span.gd-chip.gd-off", { title: "This player opted out of game data (fourgames.se/privacy), so nothing of theirs is shown" }, "opted out"));
    return;
  }
  if (!p.sessions) {
    if (p.other_games_sessions) slot.append(h("span.gd-chip.gd-off", { title: "No sessions of this game; sessions of our other games" }, `🎮 ${plural(p.other_games_sessions, "session")} in other games`));
    return;
  }
  const panel = h("div.gd-player", { hidden: true });
  const view = { picked: null, session: null, text: null, detailError: null };
  const chip = h("button.gd-chip", { type: "button", "aria-expanded": "false", title: "This player's game data", onclick: () => {
    panel.hidden = !panel.hidden;
    chip.setAttribute("aria-expanded", String(!panel.hidden));
    if (!panel.hidden && !panel.childNodes.length) draw();
  } }, `🎮 ${sessionCount(p)} · ${fmtPlayed(p.playtime_s)}`);
  const pick = async (id) => {
    if (view.picked === id) { view.picked = null; return draw(); }
    Object.assign(view, { picked: id, session: null, text: null, detailError: null });
    draw();
    try {
      const found = await fetchSession(id);
      if (view.picked === id) Object.assign(view, found);
    } catch (e) {
      if (e.signedOut || view.picked !== id) return;
      view.detailError = serverError(e);
    }
    if (view.picked === id) draw();
  };
  const draw = () => panel.replaceChildren(
    h("div.gd-player-sum", [sessionCount(p), `${fmtPlayed(p.playtime_s)} played`,
      p.first_seen ? `first ${fmtDate(p.first_seen)}` : null, p.last_seen ? `last ${ago(p.last_seen)}` : null].filter(Boolean).join(" · ")),
    h("div.att-list", ...p.recent.flatMap((s) => [sessionRow(s, view.picked === s.id, () => pick(s.id)), view.picked === s.id ? sessionDetail(view) : null])),
    p.sessions > p.recent.length ? h("p.gd-note", `The newest ${p.recent.length} of ${p.sessions} sessions.`) : null);
  slot.append(chip, panel);
}

// ---------------------------------------------------------------------------
// Mount (called by src/views/FeedbackView.vue once the page is in the browser)
// ---------------------------------------------------------------------------

const SHELL = `
<div class="fb-layout">
  <aside class="fb-side" aria-label="Games and views">
    <div class="side-card" id="fb-studio-side"></div>
    <div class="side-card" id="fb-games-side"></div>
    <div class="side-card side-views">
      <div class="side-label">Views</div>
      <nav class="nav-side" id="fb-nav-side" aria-label="Views"></nav>
    </div>
    <div class="side-card" id="fb-research-side"></div>
  </aside>
  <div class="fb-main">
    <div class="strip" id="fb-games-strip" aria-label="Games"></div>
    <header class="top">
      <img id="fb-capsule" alt="" hidden>
      <div class="top-text"><h2 id="fb-title">Loading…</h2><div class="updated" id="fb-updated"></div></div>
      <div class="steam-links" id="fb-links"></div>
    </header>
    <section class="kpis" id="fb-stats" aria-label="Summary"></section>
    <div id="fb-expand"></div>
    <nav class="nav-top" id="fb-nav-top" aria-label="Views"></nav>
    <div id="fb-view"></div>
    <div id="fb-uptime" hidden></div>
  </div>
</div>
<div class="toast" id="fb-toast" role="status"></div>`;

// The Steam menu is a <details>; close it when clicking elsewhere or pressing Escape.
document.addEventListener("click", (e) => {
  document.querySelectorAll(".fb .steam-menu[open]").forEach((m) => { if (!m.contains(e.target)) m.open = false; });
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") document.querySelectorAll(".fb .steam-menu[open]").forEach((m) => { m.open = false; });
});

// Left open (on a TV, say), the page keeps itself current: every 5 minutes it asks GitHub for the
// newest data commit and, when there is one, reloads the data and redraws in place, keeping the
// game, view, filters, open chart and scroll position. Every 12 hours it reloads the whole page,
// to pick up changes to the dashboard itself.
const REFRESH_MS = 5 * 60 * 1000;
const FULL_RELOAD_MS = 12 * 3600 * 1000;
let refreshTimer = null;
let clockTimer = null;
const loadedAt = Date.now();

async function refresh() {
  if (!document.getElementById("fb-view")) return clearInterval(refreshTimer); // left the page
  lastRefresh = Date.now();
  // Other views (Market, Status, Game data…) show the service cards too: keep the server's state
  // current there, or its last run looks older every minute and the card says it stopped.
  if (!state.game && !state.home) {
    // The credit left and each service's state come with the data; the games stay on the commit they were read from.
    const was = DATA;
    await dataBase();
    if (DATA !== was || DATA === "main") {
      try { const { claudeBilling, status } = await fetchJson("index.json"); state.index = { ...state.index, claudeBilling, status }; } catch {}   // next round
      DATA = was;
    }
    return renderStatus();
  }
  if (Date.now() - loadedAt > FULL_RELOAD_MS && !window.getSelection().toString()) return location.reload();
  const loaded = DATA;
  await dataBase();
  // A new data commit, or (when GitHub's API is skipped and the data comes straight from main)
  // every round, since main may have moved on.
  if (DATA !== loaded || DATA === "main") {
    try {
      const index = await getIndex();
      // The game on screen, or every game on All games; the others reload when picked.
      const ids = state.home ? index.games.map((g) => g.appId) : [state.game.appId];
      // A research game's file can be many MB: read again only when its summary changed.
      const same = (id) => { const was = (state.index.research || []).find((g) => g.appId === id); return was && JSON.stringify(was) === JSON.stringify((index.research || []).find((g) => g.appId === id)); };
      const games = Object.fromEntries(await Promise.all(ids.map(async (id) => [id, isResearch() && same(id) ? state.games[id] : await getGame(id)])));
      await loadCleared();
      await loadSales();
      state.index = index;
      state.games = games;
      if (!state.home) state.game = { ...games[ids[0]], meta: metaOf(ids[0]) };
    } catch {
      DATA = loaded;
      return; // try again next time
    }
  }
  // Nothing new since the last redraw: only the header's times and check status change, so open
  // posts stay open. Not while typing in a search box either (a redraw would wipe it); next round.
  if (drawnKey() === state.drawn || document.activeElement?.matches?.(".fb input")) {
    renderStatus();
    if (!state.home) renderHeader();
    return;
  }
  // New data: redraw, keeping the reader's place.
  const y = window.scrollY;
  renderStatus();
  render();
  window.scrollTo(0, y);
}

let lastRefresh = Date.now();
function onVisible() {
  if (!document.getElementById("fb-view")) return document.removeEventListener("visibilitychange", onVisible);
  if (document.visibilityState === "visible" && Date.now() - lastRefresh > 60 * 1000) refresh();
}

export function mount(root) {
  if (!document.getElementById("fb-dash-css")) {
    document.head.append(h("style", { id: "fb-dash-css" }, CSS));
  }
  root.innerHTML = SHELL;
  // Lets the site's header show a "Feedback" link in this browser from now on (SiteHeader.vue).
  store.set("visited", "1");
  init();
  clearInterval(refreshTimer);
  refreshTimer = setInterval(refresh, REFRESH_MS);
  // The header's "x min ago" counts up every minute on its own; only new data needs the network.
  // Back to the tab (or the Mac woke up): refresh right away rather than at the next 5-minute tick,
  // which the browser held back meanwhile.
  document.removeEventListener("visibilitychange", onVisible);
  document.addEventListener("visibilitychange", onVisible);
  clearInterval(clockTimer);
  clockTimer = setInterval(() => {
    if (!document.getElementById("fb-view")) return clearInterval(clockTimer);
    renderStatus();
    if (state.game) renderHeader();
  }, 60 * 1000);
}
