// A copy in this browser of every file the dashboard reads, so a page opens at once with what it
// showed last time and the new data comes in behind it. The line from the server to the owner's
// home can be slow (a 5 MB file took half a minute), and most opens would otherwise wait on
// files that haven't changed.
//
// saved(key, fetchText, { version, onFresh }): fetchText gives the file as text, the value is that
// text parsed. The copy is kept as the text, not the parsed object: storing an object makes the
// browser copy all of it on the page's own thread there and then (the 127,000 Twitch streamers
// froze the page for a moment each time), while text is copied whole and cheaply.
//   - read this page visit already (and under MEM_MS old): that, no network;
//   - a saved copy of the same version (a data commit's files never change): that, no network;
//   - an older saved copy: returned at once, and the file fetched behind it; onFresh(value) gets
//     the new one, and the "Updating…" note shows meanwhile;
//   - nothing saved: fetched and waited for, as before (with onlySaved: an error instead).
// The copies live in IndexedDB (only in this browser, cleared on Sign out). They include the
// creator list's emails, which the owner chose for speed (2026-12-19).

const DB = "fb-dash-saved";
const STORE = "files";
const MEM_MS = 5 * 60 * 1000;
const mem = new Map();      // key -> { at, version, value }: what this page visit read
const behind = new Map();   // key -> promise of a fetch running behind a saved copy

let dbp = null;
let opened = null;  // the open database, once it is, for writing without a wait (see write)
function db() {
  dbp ??= new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(opened = req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch { resolve(null); }
  });
  return dbp;
}
async function tx(mode, fn) {
  const d = await db();
  if (!d) return undefined;
  return new Promise((resolve) => {
    try {
      const t = d.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req?.result);
      t.onerror = t.onabort = () => resolve(undefined);
    } catch { resolve(undefined); }
  });
}
const read = (key) => tx("readonly", (s) => s.get(key));
// Only text is stored, so the caller may change the parsed value freely afterwards.
function write(key, entry) {
  try { opened?.transaction(STORE, "readwrite").objectStore(STORE).put(entry, key); } catch {}
}

export async function clearSaved() {
  mem.clear();
  await tx("readwrite", (s) => s.clear());
}

// The note in the page's corner while files come in behind saved copies.
let note = null;
function showNote() {
  if (typeof document === "undefined") return;
  if (!behind.size) { note?.remove(); note = null; return; }
  if (!note) {
    note = document.createElement("div");
    note.className = "fb-saved-note";
    note.setAttribute("role", "status");
    note.style.cssText = "position:fixed;right:16px;bottom:16px;z-index:50;padding:6px 12px;border-radius:999px;font:13px/1.4 system-ui,sans-serif;background:var(--card,#222);color:var(--muted,#aaa);border:1px solid var(--line,#444);box-shadow:0 2px 8px rgba(0,0,0,.25)";
    document.body.append(note);
  }
  note.textContent = `Showing your saved copy · updating ${behind.size === 1 ? "1 file" : `${behind.size} files`}…`;
}

export async function saved(key, fetcher, { version = null, onFresh = null, onlySaved = false } = {}) {
  const m = mem.get(key);
  if (m && (version == null ? Date.now() - m.at < MEM_MS : m.version === version)) return m.value;
  let entry = await read(key);
  if (typeof entry?.text !== "string") entry = null;  // a copy kept the older way: as good as none
  let parsed;
  try { parsed = entry && JSON.parse(entry.text); } catch { entry = null; }
  if (entry && version != null && entry.version === version) {
    mem.set(key, { at: entry.at, version, value: parsed });
    return parsed;
  }
  const get = async () => {
    const [text] = await Promise.all([fetcher(), db()]);
    const value = JSON.parse(text);
    const at = Date.now();
    mem.set(key, { at, version, value });
    write(key, { at, version, text });
    return value;
  };
  if (!entry) {
    // onlySaved: a quick first draw that mustn't wait on the network; the caller treats it as missing.
    if (onlySaved) throw Object.assign(new Error(`${key}: not saved`), { notSaved: true });
    return get();
  }
  if (!behind.has(key)) {
    const p = get().then((value) => { onFresh?.(value); }, () => {}).finally(() => { behind.delete(key); showNote(); });
    behind.set(key, p);
    showNote();
  }
  return parsed;
}

// How old a saved copy is, for a page that says so (null: none).
export async function savedAt(key) {
  return (mem.get(key) || await read(key))?.at ?? null;
}
