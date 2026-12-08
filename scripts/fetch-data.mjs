#!/usr/bin/env node
/**
 * Build-time data fetcher. Writes src/data/generated/{steam,youtube,github,discord}.json.
 *
 *   node scripts/fetch-data.mjs            fetch every source
 *   node scripts/fetch-data.mjs youtube    fetch only the named source(s)
 *   node scripts/fetch-data.mjs --ensure   no network: create empty defaults for missing/invalid files
 *
 * The hero game's screenshots (the "Play latest" one) are also mirrored into public/images/hero as
 * AVIF, so the home page's LCP image comes off our own origin in a third of the bytes instead of
 * Steam's CDN.
 *   node scripts/fetch-data.mjs --strict   exit non-zero if any source fails (debugging)
 *
 * Each source falls back to: fresh data → the existing file (if valid and not too old) → empty
 * defaults. The script always exits 0 (unless --strict), so a third-party outage never blocks a deploy.
 *
 * Env: YOUTUBE_API_KEY (required for videos), GITHUB_TOKEN (optional, avoids rate limits).
 * For local runs you can put them in .env.local (gitignored). Keys are never logged or written out.
 */
import { mkdir, readdir, readFile, rename, rm, stat, writeFile, appendFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import path from "node:path";
import { SITE } from "../src/data/site.js";
import { GAMES } from "../src/data/games.js";
import { heroGame } from "../src/lib/recency.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT_DIR = path.join(ROOT, "src/data/generated");
// Hero screenshots, re-encoded from Steam's JPEGs (see mirrorHeroShots). Generated, gitignored,
// and cached by the daily workflow alongside OUT_DIR.
const HERO_DIR = path.join(ROOT, "public/images/hero");
const HERO_URL = "/images/hero";
// What HeroBanner.vue asks for either side of HERO_MOBILE_QUERY. 960 covers a phone at 2x and is
// still smaller than the 600px JPEG Steam serves, because AVIF.
const HERO_SIZES = { thumb: 960, full: 1920 };
const SCHEMA_VERSION = 3;
const DAY = 86_400_000;
const IN_ACTIONS = process.env.GITHUB_ACTIONS === "true";
// Every top-level const must sit above the main block below: that block runs the fetches, so a
// const declared after it is still in the temporal dead zone when a fetch function reads it.
const PLAYLIST_PAGES = 20; // 50 uploads per page — 1000 videos before we start truncating.
// Steam's own store translations, fetched per site language (src/i18n/locales.js codes → Steam's
// `l=` names). Name, capsule, screenshots, blurb, genres and release date; prices stay USD.
const STEAM_LANGUAGES = { ja: "japanese", ko: "koreana", "zh-cn": "schinese", "zh-tw": "tchinese" };
// Every language Steam has, for the press kit's art: a store asset can be localized into any of them.
const STEAM_ART_LANGUAGES = [
	"english", "schinese", "tchinese", "japanese", "koreana", "thai", "bulgarian", "czech", "danish", "german",
	"spanish", "latam", "greek", "french", "italian", "indonesian", "hungarian", "dutch", "norwegian", "polish",
	"portuguese", "brazilian", "romanian", "russian", "finnish", "swedish", "turkish", "vietnamese", "ukrainian", "arabic",
];
// The store assets the press kit offers, by IStoreBrowseService's key, at their largest (2x) size.
const STEAM_ART_KEYS = {
	header: "header_2x",
	capsule: "main_capsule_2x",
	smallCapsule: "small_capsule_2x",
	heroCapsule: "hero_capsule_2x",
	libraryCapsule: "library_capsule_2x",
	libraryHero: "library_hero_2x",
	background: "raw_page_background",
};

try {
	process.loadEnvFile(path.join(ROOT, ".env.local"));
} catch {
	// No .env.local — fine.
}

const args = process.argv.slice(2);
const ENSURE = args.includes("--ensure");
const STRICT = args.includes("--strict");
const selected = args.filter((a) => !a.startsWith("--"));

class SkipError extends Error {}
class HttpError extends Error {
	constructor(status, url) {
		super(`HTTP ${status} from ${new URL(url).host}`);
		this.status = status;
	}
}

const SOURCES = {
	steam: { maxAge: 90 * DAY, empty: () => ({ appIds: [], apps: {} }), fetch: fetchSteam },
	youtube: {
		// YouTube API policy: don't keep API data longer than 30 days.
		maxAge: 30 * DAY,
		empty: () => ({ channel: null, popular: null, latest: [], videos: [] }),
		fetch: fetchYouTube,
		// The full catalogue is written to its own file. Only /videos imports it, so the home page's
		// bundle keeps carrying just `channel`/`popular`/`latest` however large the channel grows.
		split: { key: "videos", file: "youtube-videos" },
	},
	github: { maxAge: 90 * DAY, empty: () => ({ repos: [] }), fetch: fetchGitHub },
	discord: {
		maxAge: 7 * DAY,
		empty: () => ({ name: null, presenceCount: null, members: [] }),
		fetch: fetchDiscord,
	},
};

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

await mkdir(OUT_DIR, { recursive: true });

const names = selected.length ? selected : Object.keys(SOURCES);
for (const name of names) {
	if (!SOURCES[name]) {
		console.error(`Unknown source "${name}". Known: ${Object.keys(SOURCES).join(", ")}`);
		process.exit(1);
	}
}

const results = [];
if (ENSURE) {
	for (const name of Object.keys(SOURCES)) {
		const existing = await readExisting(name);
		if (!existing || existing.age > SOURCES[name].maxAge) {
			await write(name, SOURCES[name].empty(), null);
			results.push({ name, outcome: existing ? "expired → default" : "default" });
		}
	}
	if (results.length) console.log(`fetch-data --ensure: wrote defaults for ${results.map((r) => r.name).join(", ")}`);
	await dropMissingHeroShots();
} else {
	const settled = await Promise.allSettled(names.map((name) => runSource(name)));
	settled.forEach((s, i) => results.push(s.status === "fulfilled" ? s.value : { name: names[i], outcome: "error", note: String(s.reason) }));
	printSummary(results);
	await writeStepSummary(results);
	if (STRICT && results.some((r) => r.outcome !== "live")) process.exit(1);
}

// The mirrored images live outside OUT_DIR, so they can go missing while steam.json still points at
// them (a cleared workflow cache, a cleaned checkout). Point those screenshots back at Steam rather
// than shipping a hero that 404s.
// Every screenshot an app has: the English set plus any language's own set (see fetchSteamTranslations).
function allScreenshots(app) {
	return [...(app.screenshots ?? []), ...Object.values(app.i18n ?? {}).flatMap((l) => l?.screenshots ?? [])];
}

async function dropMissingHeroShots() {
	const steam = await readFileJson("steam");
	const shots = Object.values(steam?.apps ?? {}).flatMap(allScreenshots);
	let dropped = 0;
	for (const shot of shots) {
		if (!shot.localFull) continue;
		const files = [shot.localFull, shot.localThumb].map((url) => path.join(ROOT, "public", url ?? ""));
		if ((await Promise.all(files.map(exists))).every(Boolean)) continue;
		delete shot.localFull;
		delete shot.localThumb;
		dropped++;
	}
	if (!dropped) return;
	await writeJson("steam", { appIds: steam.appIds, apps: steam.apps }, steam.fetchedAt);
	console.log(`fetch-data --ensure: ${dropped} hero image(s) missing — those slides fall back to Steam's CDN`);
}

// ---------------------------------------------------------------------------
// Source runner with fallback chain
// ---------------------------------------------------------------------------

async function runSource(name) {
	const source = SOURCES[name];
	const existing = await readExisting(name);
	try {
		const data = await source.fetch(existing?.data);
		const notes = [];
		if (data.source === "rss") notes.push("RSS fallback — add YOUTUBE_API_KEY for the full catalogue");
		if (data.videos) notes.push(`${data.videos.length} videos`);
		const bytes = await write(name, data, new Date().toISOString());
		notes.push(`${Math.round(bytes / 1024)} KB`);
		return { name, outcome: "live", note: notes.join(", ") };
	} catch (error) {
		const reason = error instanceof SkipError ? `skipped: ${error.message}` : error.message;
		if (existing && existing.age <= source.maxAge) {
			warn(name, `${reason} — keeping previous data (${formatAge(existing.age)} old)`);
			return { name, outcome: "kept", note: `${reason}; ${formatAge(existing.age)} old` };
		}
		if (!(error instanceof SkipError)) warn(name, `${reason} — using empty defaults`);
		else console.log(`[${name}] ${reason} — using empty defaults`);
		await write(name, source.empty(), null);
		return { name, outcome: "default", note: reason };
	}
}

async function readExisting(name) {
	const { split } = SOURCES[name];
	// A half-written pair counts as absent, so the two files can never drift apart.
	if (split && !(await readFileJson(split.file))) return null;
	const json = await readFileJson(name);
	if (!json || json.schemaVersion !== SCHEMA_VERSION || !json.fetchedAt) return null;
	return { data: json, age: Date.now() - Date.parse(json.fetchedAt) };
}

async function readFileJson(file) {
	try {
		return JSON.parse(await readFile(path.join(OUT_DIR, `${file}.json`), "utf8"));
	} catch {
		return null;
	}
}

async function write(name, data, fetchedAt) {
	const { split } = SOURCES[name];
	let bytes = 0;
	if (split) {
		const { [split.key]: extracted, ...rest } = data;
		bytes += await writeJson(split.file, { [split.key]: extracted ?? [] }, fetchedAt);
		data = rest;
	}
	return bytes + (await writeJson(name, data, fetchedAt));
}

async function writeJson(file, data, fetchedAt) {
	const target = path.join(OUT_DIR, `${file}.json`);
	const tmp = `${target}.${process.pid}.tmp`;
	const json = JSON.stringify({ schemaVersion: SCHEMA_VERSION, fetchedAt, ...data }, null, 2) + "\n";
	await writeFile(tmp, json);
	await rename(tmp, target);
	return Buffer.byteLength(json);
}

// ---------------------------------------------------------------------------
// Steam
// ---------------------------------------------------------------------------

// Our app IDs, straight from the public store search — no API key, no login. Only apps with a
// public store page show up here; unannounced ones stay hand-listed in src/data/games.js.
async function discoverAppIds() {
	const filters = [
		["publisher", SITE.steam?.publisher],
		["developer", SITE.steam?.developer],
	].filter(([, name]) => name);
	if (!filters.length) throw new SkipError("no SITE.steam publisher/developer configured");

	const ids = new Set();
	let requests = 0;
	for (const [filter, name] of filters) {
		for (let start = 0; start < 200; start += 50) {
			if (requests++ > 0) await sleep(300);
			const url =
				`https://store.steampowered.com/search/results/?term=&${filter}=${encodeURIComponent(name)}` +
				`&infinite=1&start=${start}&count=50&cc=us&l=english`;
			const page = await fetchJson(url);
			// Bundles and packages carry a comma-separated list of app IDs — skip those.
			for (const [, id] of String(page.results_html ?? "").matchAll(/data-ds-appid="(\d+)"/g)) ids.add(Number(id));
			if (start + 50 >= Number(page.total_count ?? 0)) break;
		}
	}
	return [...ids];
}

async function fetchSteam(previous) {
	const manual = GAMES.map((g) => g.appId);
	let discovered = [];
	try {
		discovered = await discoverAppIds();
	} catch (error) {
		// Discovery is a bonus: never let it shrink the games list.
		discovered = previous?.appIds ?? [];
		warn("steam", `app discovery failed (${error.message}) — falling back to ${discovered.length} known app IDs`);
	}

	// Hand-authored order first, then anything newly discovered, newest app ID first.
	const extra = discovered.filter((id) => !manual.includes(id)).sort((a, b) => b - a);
	const appIds = [...new Set([...manual, ...extra])];

	const apps = {};
	let failures = 0;
	for (const [index, appId] of appIds.entries()) {
		if (index > 0) await sleep(300);
		try {
			const json = await fetchJson(`https://store.steampowered.com/api/appdetails?appids=${appId}&cc=us&l=english`);
			const entry = json?.[appId];
			if (!entry) throw new Error("empty response");
			if (!entry.success) {
				if (previous?.apps?.[appId]?.status === "released") warn("steam", `app ${appId} was released but is now unlisted`);
				apps[appId] = { status: "unlisted" };
				continue;
			}
			const d = entry.data;
			apps[appId] = {
				// Once released, stays released: around a launch Steam's edge caches still answer
				// coming_soon to some regions, which would hand the hero back to the previous game.
				status: d.release_date?.coming_soon && previous?.apps?.[appId]?.status !== "released" ? "upcoming" : "released",
				type: d.type ?? "game",
				name: d.name,
				shortDescription: decodeEntities(d.short_description ?? ""),
				headerImage: d.header_image ?? null,
				storeUrl: `https://store.steampowered.com/app/${appId}/`,
				isFree: Boolean(d.is_free),
				price: d.price_overview
					? {
							final: d.price_overview.final_formatted,
							initial: d.price_overview.initial_formatted,
							discountPercent: d.price_overview.discount_percent ?? 0,
						}
					: null,
				releaseDate: d.release_date?.date || null,
				platforms: Object.entries(d.platforms ?? {})
					.filter(([, supported]) => supported)
					.map(([platform]) => platform),
				genres: (d.genres ?? []).map((g) => g.description).slice(0, 3),
				// All of them: the hero shuffles across every screenshot of the latest game, and only one
				// is ever put in the DOM (see HeroBanner.vue), so a long list costs nothing.
				screenshots: (d.screenshots ?? []).map((s) => ({ thumb: s.path_thumbnail, full: s.path_full })),
				// For the press kit (/press/<game>): the factsheet, description, trailers and art files.
				// All from this same response, so they cost no extra request.
				developers: d.developers ?? [],
				publishers: d.publishers ?? [],
				website: d.website || null,
				languages: steamLanguages(d.supported_languages),
				about: steamAbout(d.about_the_game),
				capsuleImage: d.capsule_image ?? null,
				backgroundImage: d.background_raw ?? null,
				movies: (d.movies ?? []).map(steamMovie),
				loops: steamLoops(d.about_the_game),
				i18n: await fetchSteamTranslations(appId, d, previous?.apps?.[appId]?.i18n),
			};
		} catch (error) {
			failures++;
			if (previous?.apps?.[appId]) apps[appId] = previous.apps[appId];
			warn("steam", `app ${appId}: ${error.message}`);
		}
	}
	if (failures === appIds.length) throw new Error("every Steam request failed");

	// A discovered DLC or demo has its own store page but isn't a game of ours — drop it.
	// Anything hand-listed in games.js is kept whatever Steam calls it.
	const kept = appIds.filter((id) => manual.includes(id) || !apps[id]?.type || apps[id].type === "game");
	for (const id of appIds) if (!kept.includes(id)) delete apps[id];

	await fetchSteamArt(kept, apps, previous);
	await mirrorHeroShots(apps);
	const fileSizes = await fetchFileSizes(kept, apps, previous);
	return { appIds: kept, apps, fileSizes };
}

// How big each art file and screenshot is, so a press kit page can say "JPG · 456 KB" next to a
// download instead of leaving a creator to find out by clicking. Steam's CDN answers HEAD with a
// content-length, and every one of these URLs carries a content hash, so a size only has to be
// asked for once: the daily rebuild re-uses the rest from the previous run.
async function fetchFileSizes(appIds, apps, previous) {
	const known = previous?.fileSizes ?? {};
	const urls = new Set();
	for (const id of appIds) {
		const app = apps[id];
		if (!app || (app.status !== "released" && app.status !== "upcoming")) continue;
		for (const shot of app.screenshots ?? []) if (shot.full) urls.add(shot.full);
		for (const local of Object.values(app.i18n ?? {})) {
			for (const shot of local.screenshots ?? []) if (shot.full) urls.add(shot.full);
		}
		for (const language of Object.values(app.art ?? {})) {
			for (const url of Object.values(language)) if (url) urls.add(url);
		}
	}

	const sizes = {};
	const missing = [];
	for (const url of urls) {
		if (known[url]) sizes[url] = known[url];
		else missing.push(url);
	}

	// Twelve at a time: enough to keep a few hundred HEADs to a couple of seconds, gentle enough
	// that Akamai doesn't start refusing them.
	let failed = 0;
	const queue = [...missing];
	await Promise.all(
		Array.from({ length: Math.min(12, queue.length) }, async () => {
			while (queue.length) {
				const url = queue.shift();
				try {
					const res = await fetch(url, { method: "HEAD" });
					const length = Number(res.headers.get("content-length"));
					if (res.ok && length > 0) sizes[url] = length;
					else failed++;
				} catch {
					// A size is a label on a link; the link works without it.
					failed++;
				}
			}
		}),
	);

	if (missing.length) {
		console.log(`fetch-data: steam    sized ${missing.length - failed} new file(s)${failed ? `, ${failed} unknown` : ""}`);
	}
	return sizes;
}

// The press kit's logos and key art in every language, like SteamDB's assets tab. appdetails only
// has the header and small capsule, so this asks IStoreBrowseService (public, no key) once per
// language for all apps at once. English is stored whole; another language only keeps the assets
// that are its own file, so { english: {...}, japanese: { header } } means just a Japanese header.
// The library logo isn't in that API, so it comes from Steam's PICS data (see below).
async function fetchSteamArt(appIds, apps, previous) {
	const ids = appIds.filter((id) => apps[id]?.status === "released" || apps[id]?.status === "upcoming");
	if (!ids.length) return;
	const art = Object.fromEntries(ids.map((id) => [id, {}]));
	for (const [index, language] of STEAM_ART_LANGUAGES.entries()) {
		if (index > 0) await sleep(300);
		const input = {
			ids: ids.map((appid) => ({ appid })),
			context: { language, country_code: "US" },
			data_request: { include_assets: true },
		};
		try {
			const json = await fetchJson(
				`https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=${encodeURIComponent(JSON.stringify(input))}`,
			);
			for (const item of json?.response?.store_items ?? []) {
				const assets = item.assets;
				if (!assets?.asset_url_format || !art[item.id]) continue;
				const urls = {};
				for (const [key, field] of Object.entries(STEAM_ART_KEYS)) {
					if (assets[field]) {
						urls[key] = `https://shared.akamai.steamstatic.com/store_item_assets/${assets.asset_url_format.replace("${FILENAME}", assets[field])}`;
					}
				}
				art[item.id][language] = urls;
			}
		} catch (error) {
			warn("steam", `art (${language}): ${error.message}`);
		}
	}

	for (const id of ids) {
		const english = art[id].english;
		if (!english) {
			// The English call failed: keep the last build's art rather than none.
			if (previous?.apps?.[id]?.art) apps[id].art = previous.apps[id].art;
			continue;
		}
		const localized = {};
		for (const language of STEAM_ART_LANGUAGES.slice(1)) {
			const own = Object.fromEntries(
				Object.entries(art[id][language] ?? {}).filter(([key, url]) => url.split("?")[0] !== english[key]?.split("?")[0]),
			);
			if (Object.keys(own).length) localized[language] = own;
		}
		// The library logo per language, from Steam's PICS data (steamcmd.net mirrors it, no key).
		try {
			const info = await fetchJson(`https://api.steamcmd.net/v1/info/${id}`);
			const logo = info?.data?.[id]?.common?.library_assets_full?.library_logo;
			for (const [language, file] of Object.entries(logo?.image2x ?? logo?.image ?? {})) {
				const url = `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${id}/${file}`;
				if (language === "english") english.logo = url;
				else if (STEAM_ART_LANGUAGES.includes(language)) (localized[language] ??= {}).logo = url;
			}
		} catch (error) {
			warn("steam", `app ${id} logo: ${error.message}`);
			const old = previous?.apps?.[id]?.art ?? {};
			for (const [language, urls] of Object.entries(old)) {
				if (!urls.logo) continue;
				if (language === "english") english.logo = urls.logo;
				else (localized[language] ??= {}).logo = urls.logo;
			}
		}
		apps[id].art = { english: { ...(english.logo && { logo: english.logo }), ...english }, ...localized };
	}
}

// The store page in each of the site's other languages. Steam falls back to English for anything a
// developer hasn't translated, so a name, capsule or blurb identical to the English one is dropped
// rather than stored as a "translation". A failed language keeps what the last build had, so a blip
// never un-translates.
async function fetchSteamTranslations(appId, en, previous = {}) {
	const english = decodeEntities(en.short_description ?? "");
	const shotsOf = (d) => (d.screenshots ?? []).map((s) => ({ thumb: s.path_thumbnail, full: s.path_full }));
	// Compared by file, not URL: the ?t= cache-buster changes on every store edit.
	const shotKey = (shots) => shots.map((s) => s.full.split("?")[0]).join();
	const englishShots = shotKey(shotsOf(en));
	const englishAbout = JSON.stringify(steamAbout(en.about_the_game));
	const englishLanguages = steamLanguages(en.supported_languages).join();
	const out = {};
	for (const [code, language] of Object.entries(STEAM_LANGUAGES)) {
		await sleep(300);
		try {
			const json = await fetchJson(`https://store.steampowered.com/api/appdetails?appids=${appId}&cc=us&l=${language}`);
			const d = json?.[appId]?.data;
			if (!d) throw new Error("empty response");
			const blurb = decodeEntities(d.short_description ?? "");
			const shots = shotsOf(d);
			const about = steamAbout(d.about_the_game);
			const languages = steamLanguages(d.supported_languages);
			out[code] = {
				name: d.name && d.name !== en.name ? d.name : null,
				// A localized capsule has its own file (header_japanese.jpg), so compare the path, not the
				// ?t= cache-buster.
				headerImage: d.header_image && d.header_image.split("?")[0] !== en.header_image?.split("?")[0] ? d.header_image : null,
				// Only when this language has its own set (screenshots with translated UI); otherwise the
				// English ones are used, and mirrorHeroShots doesn't encode the same images twice.
				screenshots: shots.length && shotKey(shots) !== englishShots ? shots : null,
				shortDescription: blurb && blurb !== english ? blurb : null,
				genres: (d.genres ?? []).map((g) => g.description).slice(0, 3),
				releaseDate: d.release_date?.date || null,
				// Press kit text, kept only where this language really differs from the English page.
				about: JSON.stringify(about) !== englishAbout ? about : null,
				languages: languages.join() !== englishLanguages ? languages : null,
			};
		} catch (error) {
			if (previous[code]) out[code] = previous[code];
			warn("steam", `app ${appId} (${language}): ${error.message}`);
		}
	}
	return out;
}

// supported_languages is an HTML string: "English<strong>*</strong>, French, …<br><strong>*</strong>languages
// with full audio support". Just the names, in Steam's order.
function steamLanguages(html = "") {
	const list = String(html ?? "").split(/<br\s*\/?>/i)[0];
	return decodeEntities(list.replace(/<[^>]+>/g, ""))
		.replace(/\*/g, "")
		.split(",")
		.map((name) => name.trim())
		.filter(Boolean);
}

// The store page's "About this game" as plain text, for the press kit: sections of
// { heading, paragraphs, items }, split at each heading. Images and videos are dropped, and no
// markup survives, so the site renders it as text and never has to trust Steam's HTML.
function steamAbout(html = "") {
	const sections = [];
	let section = { heading: null, paragraphs: [], items: [] };
	let buffer = "";
	let target = null; // "heading" | "item" while inside <h*> or <li>
	const text = () => decodeEntities(buffer.replace(/\s+/g, " "));
	const flush = () => {
		const value = text();
		buffer = "";
		if (value) section.paragraphs.push(value);
	};
	const cleaned = String(html ?? "")
		.replace(/<(video|script|style)\b[\s\S]*?<\/\1>/gi, "")
		.replace(/<img\b[^>]*>/gi, "");
	for (const [, close, rawTag, rawText] of cleaned.matchAll(/<(\/?)([a-z0-9]+)\b[^>]*>|([^<]+)/gi)) {
		const tag = rawTag?.toLowerCase();
		if (rawText !== undefined) {
			buffer += rawText;
			continue;
		}
		if (/^h[1-6]$/.test(tag)) {
			if (!close) {
				if (target !== "item") flush();
				target = "heading";
			} else if (target === "heading") {
				const heading = text();
				buffer = "";
				target = null;
				if (heading) {
					sections.push(section);
					section = { heading, paragraphs: [], items: [] };
				}
			}
		} else if (tag === "li") {
			if (!close) {
				flush();
				target = "item";
			} else if (target === "item") {
				const item = text();
				buffer = "";
				target = null;
				if (item) section.items.push(item);
			}
		} else if (["p", "br", "ul", "ol", "div"].includes(tag)) {
			// Inside a list item these only break lines; elsewhere they end a paragraph.
			if (target === "item" || target === "heading") buffer += " ";
			else flush();
		}
	}
	flush();
	sections.push(section);
	return sections.filter((s) => s.paragraphs.length || s.items.length);
}

// The looping clips in the store description — the GIFs we uploaded. Steam re-encodes an uploaded
// GIF to WebM (VP9) and MP4 (HEVC) and plays it in a muted autoplaying <video>, so nothing in the
// response is a .gif and none of it is an <img>; the only way to find them is to read the tags.
// Order matters: it is the order they appear on the store page.
function steamLoops(html) {
	const loops = [];
	for (const tag of String(html ?? "").match(/<video[^>]*>[\s\S]*?<\/video>/g) ?? []) {
		const sources = [...tag.matchAll(/src="([^"]+)"/g)].map((m) => m[1]);
		const webm = sources.find((u) => u.includes(".webm")) ?? null;
		const mp4 = sources.find((u) => u.includes(".mp4")) ?? null;
		const poster = /poster="([^"]+)"/.exec(tag)?.[1] ?? null;
		if (webm || mp4) loops.push({ webm, mp4, poster });
	}
	return loops;
}

// A trailer. Newer uploads only come as adaptive streams (HLS/DASH); older ones also have MP4/WebM files.
function steamMovie(m) {
	return {
		name: m.name ?? null,
		thumbnail: m.thumbnail ?? null,
		mp4: m.mp4?.max ?? null,
		webm: m.webm?.max ?? null,
		hls: m.hls_h264 ?? null,
	};
}

// Pull the hero game's screenshots down and re-encode them as AVIF at both the sizes the hero asks
// for. Only that one game (heroGame — the same pick getHeroSlides makes), so the site carries a
// handful of images rather than every screenshot of every game; the rest are pruned below.
// The home page's LCP is one of these, and serving it ourselves drops a cross-origin DNS + TLS
// handshake off the critical path on top of the bytes saved (206 KB JPEG → ~69 KB AVIF).
//
// Each file is named after the content hash already in Steam's URL, so the daily rebuild re-uses
// whatever the workflow cache restored and only pays for screenshots that are actually new. Any
// failure here is survivable: the Steam URLs stay in the data and the hero falls back to the CDN.
async function mirrorHeroShots(apps) {
	const hero = heroGame(Object.values(apps));
	// Local copies only mean anything for the hero game; an app carried over from the last build
	// could still point at files that are about to be pruned.
	for (const app of Object.values(apps)) {
		if (app === hero) continue;
		for (const shot of allScreenshots(app)) {
			delete shot.localFull;
			delete shot.localThumb;
		}
	}
	const shots = hero ? allScreenshots(hero) : [];

	let sharp;
	try {
		({ default: sharp } = await import("sharp"));
	} catch {
		warn("steam", "sharp is not installed — hero screenshots will load from Steam's CDN");
		return;
	}
	await mkdir(HERO_DIR, { recursive: true });

	const keep = new Set();
	let encoded = 0;
	let reused = 0;
	let failed = 0;
	for (const shot of shots) {
		if (!shot.full) continue;
		const id = shotId(shot.full);
		const files = Object.fromEntries(Object.entries(HERO_SIZES).map(([key, w]) => [key, `${id}-${w}.avif`]));
		Object.values(files).forEach((file) => keep.add(file));

		const present = await Promise.all(Object.values(files).map((file) => exists(path.join(HERO_DIR, file))));
		const missing = Object.entries(files).filter((_, i) => !present[i]);
		try {
			if (missing.length) {
				const source = Buffer.from(await (await request(shot.full)).arrayBuffer());
				for (const [key, file] of missing) {
					// Write via a temp name so an interrupted run can't leave a truncated image behind that
					// the next build would happily re-use.
					const target = path.join(HERO_DIR, file);
					const tmp = `${target}.${process.pid}.tmp`;
					await sharp(source)
						.resize({ width: HERO_SIZES[key], withoutEnlargement: true })
						.avif({ quality: 50, effort: 4 })
						.toFile(tmp);
					await rename(tmp, target);
					encoded++;
				}
			}
			reused += Object.keys(files).length - missing.length;
			shot.localThumb = `${HERO_URL}/${files.thumb}`;
			shot.localFull = `${HERO_URL}/${files.full}`;
		} catch (error) {
			failed++;
			warn("steam", `hero screenshot ${id}: ${error.message} — falling back to Steam's CDN for it`);
		}
	}

	// Screenshots come and go as store pages change; drop the images nothing points at any more.
	let pruned = 0;
	for (const file of await readdir(HERO_DIR).catch(() => [])) {
		if (!/^[0-9a-f]{16}-\d+\.avif$/.test(file) || keep.has(file)) continue;
		await rm(path.join(HERO_DIR, file), { force: true });
		pruned++;
	}
	console.log(
		`[steam] hero images: ${encoded} encoded, ${reused} cached, ${pruned} pruned` + (failed ? `, ${failed} failed` : ""),
	);
}

// Steam already puts a content hash in the path (…/<sha1>/ss_<sha1>.1920x1080.jpg?t=…); reuse it so
// the filename only changes when the screenshot itself does, not when the ?t= cache buster moves.
function shotId(url) {
	return createHash("sha1").update(new URL(url).pathname).digest("hex").slice(0, 16);
}

async function exists(file) {
	return (await stat(file).catch(() => null)) !== null;
}

// ---------------------------------------------------------------------------
// YouTube Data API v3 — ~1 + 2·⌈videos/50⌉ quota units per run
// ---------------------------------------------------------------------------

async function fetchYouTube() {
	const key = process.env.YOUTUBE_API_KEY;
	if (!key) {
		console.log("[youtube] YOUTUBE_API_KEY is not set — using the public RSS feed (latest 15 uploads only)");
		return fetchYouTubeRss();
	}
	try {
		return await fetchYouTubeApi(key);
	} catch (error) {
		warn("youtube", `Data API failed (${error.message}) — falling back to the RSS feed`);
		return fetchYouTubeRss();
	}
}

async function fetchYouTubeApi(key) {
	const api = (endpoint, params) =>
		fetchJson(`https://www.googleapis.com/youtube/v3/${endpoint}?${new URLSearchParams({ ...params, key })}`);

	const channelQuery = SITE.youtube.channelId ? { id: SITE.youtube.channelId } : { forHandle: SITE.youtube.handle };
	const channels = await api("channels", { part: "snippet,contentDetails,statistics", ...channelQuery });
	const channel = channels.items?.[0];
	if (!channel) throw new Error("channel not found");

	// "UULF…" is the long-form-only uploads playlist (no Shorts). Undocumented, so fall back to "UU…".
	let longFormOnly = true;
	let ids = [];
	try {
		ids = await listPlaylist(api, `UULF${channel.id.slice(2)}`);
	} catch (error) {
		if (error.status !== 404) throw error;
	}
	if (ids.length === 0) {
		longFormOnly = false;
		ids = await listPlaylist(api, channel.contentDetails.relatedPlaylists.uploads);
	}

	const items = [];
	for (let i = 0; i < ids.length; i += 50) {
		const res = await api("videos", {
			part: "snippet,contentDetails,statistics,status",
			id: ids.slice(i, i + 50).join(","),
		});
		items.push(...(res.items ?? []));
	}

	// The whole catalogue is kept, so the per-video shape stays small: no thumbnail URLs (src/lib/videos.js
	// derives them from the id) — just the largest size YouTube actually has for this upload.
	const videos = items
		.filter((v) => v.status?.privacyStatus === "public" && v.snippet?.liveBroadcastContent === "none")
		.map((v) => ({
			id: v.id,
			title: v.snippet.title,
			publishedAt: v.snippet.publishedAt,
			viewCount: Number(v.statistics?.viewCount ?? 0),
			durationSeconds: parseIsoDuration(v.contentDetails?.duration),
			thumbWidth: Math.max(320, ...Object.values(v.snippet.thumbnails ?? {}).map((t) => t.width ?? 0)),
		}))
		.filter((v) => longFormOnly || v.durationSeconds > 180)
		.sort((a, b) => b.publishedAt.localeCompare(a.publishedAt));

	if (videos.length === 0 && Number(channel.statistics?.videoCount) > 0) throw new Error("0 usable videos returned");

	const popular = [...videos].sort((a, b) => b.viewCount - a.viewCount)[0] ?? null;
	const latest = videos.filter((v) => v.id !== popular?.id).slice(0, 6);

	return {
		source: "api",
		channel: {
			id: channel.id,
			title: channel.snippet.title,
			subscriberCount: channel.statistics?.hiddenSubscriberCount ? null : Number(channel.statistics?.subscriberCount ?? 0),
			videoCount: Number(channel.statistics?.videoCount ?? 0),
		},
		popular,
		latest,
		videos,
	};
}

// Keyless fallback: the public feed has the 15 newest uploads (incl. view counts, no durations).
// "Popular" is the pinned SITE.youtube.popularFallbackId (title via oEmbed), else the most-viewed of those 15.
async function fetchYouTubeRss() {
	if (!SITE.youtube.channelId) throw new SkipError("no YOUTUBE_API_KEY and no SITE.youtube.channelId");
	const res = await request(`https://www.youtube.com/feeds/videos.xml?channel_id=${SITE.youtube.channelId}`);
	const xml = await res.text();
	const pick = (block, pattern) => pattern.exec(block)?.[1] ?? "";

	const videos = [...xml.matchAll(/<entry>([\s\S]*?)<\/entry>/g)]
		.map(([, entry]) => ({ entry, id: pick(entry, /<yt:videoId>([^<]+)<\/yt:videoId>/) }))
		// Shorts link to /shorts/ in the feed.
		.filter(({ entry, id }) => id && !/href="[^"]*\/shorts\//.test(entry))
		.map(({ entry, id }) => ({
			id,
			title: decodeEntities(pick(entry, /<title>([^<]*)<\/title>/)),
			publishedAt: new Date(pick(entry, /<published>([^<]+)<\/published>/)).toISOString(),
			viewCount: Number(pick(entry, /<media:statistics views="(\d+)"/) || 0),
			durationSeconds: 0,
			thumbWidth: 320,
		}));
	if (videos.length === 0) throw new Error("RSS feed had no videos");

	let popular = null;
	const pinnedId = SITE.youtube.popularFallbackId;
	if (pinnedId) {
		popular = videos.find((v) => v.id === pinnedId) ?? null;
		if (!popular) {
			try {
				const watchUrl = `https://www.youtube.com/watch?v=${pinnedId}`;
				const embed = await fetchJson(`https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`);
				popular = { id: pinnedId, title: embed.title, publishedAt: null, viewCount: null, durationSeconds: 0, thumbWidth: 320 };
			} catch (error) {
				warn("youtube", `pinned video ${pinnedId}: ${error.message} — using the most viewed recent upload`);
			}
		}
	}
	popular ??= [...videos].sort((a, b) => b.viewCount - a.viewCount)[0];
	const latest = videos.filter((v) => v.id !== popular.id).slice(0, 6);

	// The feed doesn't say which thumbnail sizes exist (older uploads often lack sd/maxres, and
	// YouTube serves a grey placeholder for them) — so probe the larger ones. mqdefault/hqdefault
	// always exist, so 320 is a safe floor.
	const exists = async (url) => (await fetch(url, { method: "HEAD", signal: AbortSignal.timeout(5000) }).catch(() => null))?.ok ?? false;
	await Promise.all(
		[popular, ...videos].map(async (video) => {
			const base = `https://i.ytimg.com/vi/${video.id}`;
			const [sd, maxres] = await Promise.all([exists(`${base}/sddefault.jpg`), exists(`${base}/maxresdefault.jpg`)]);
			video.thumbWidth = maxres ? 1280 : sd ? 640 : 480;
		}),
	);
	return {
		source: "rss",
		channel: { id: SITE.youtube.channelId, title: decodeEntities(pick(xml, /<title>([^<]*)<\/title>/)), subscriberCount: null, videoCount: null },
		popular,
		latest,
		videos,
	};
}

async function listPlaylist(api, playlistId) {
	const ids = [];
	let pageToken;
	for (let page = 0; page < PLAYLIST_PAGES; page++) {
		const res = await api("playlistItems", {
			part: "contentDetails",
			playlistId,
			maxResults: "50",
			...(pageToken ? { pageToken } : {}),
		});
		ids.push(...(res.items ?? []).map((item) => item.contentDetails.videoId));
		pageToken = res.nextPageToken;
		if (!pageToken) return ids;
	}
	warn("youtube", `playlist ${playlistId} has more than ${ids.length} videos — raise PLAYLIST_PAGES`);
	return ids;
}

// ---------------------------------------------------------------------------
// GitHub
// ---------------------------------------------------------------------------

async function fetchGitHub() {
	const headers = {
		Accept: "application/vnd.github+json",
		"X-GitHub-Api-Version": "2022-11-28",
		"User-Agent": "fourgames-website",
	};
	if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

	const all = [];
	let url = `https://api.github.com/orgs/${SITE.github.org}/repos?type=public&per_page=100`;
	for (let page = 0; url && page < 10; page++) {
		const res = await request(url, { headers });
		all.push(...(await res.json()));
		url = /<([^>]+)>;\s*rel="next"/.exec(res.headers.get("link") ?? "")?.[1];
	}

	const repos = all
		.filter((r) => !r.fork && !r.archived && !r.private && !r.name.startsWith(".") && !SITE.github.exclude.includes(r.name))
		.sort((a, b) => b.stargazers_count - a.stargazers_count || b.pushed_at.localeCompare(a.pushed_at))
		.map((r) => ({
			name: r.name,
			description: r.description,
			url: r.html_url,
			homepage: r.homepage || null,
			topics: r.topics ?? [],
			language: r.language,
			stars: r.stargazers_count,
			forks: r.forks_count,
			pushedAt: r.pushed_at,
		}));
	if (repos.length === 0) throw new Error("0 repos returned");
	return { repos };
}

// ---------------------------------------------------------------------------
// Discord widget (public)
// ---------------------------------------------------------------------------

async function fetchDiscord() {
	const widget = await fetchJson(`https://discord.com/api/guilds/${SITE.discord.guildId}/widget.json`);
	return {
		name: widget.name,
		presenceCount: widget.presence_count ?? 0,
		// Usernames/activities are intentionally dropped.
		members: (widget.members ?? [])
			.filter((m) => m.avatar_url)
			.slice(0, 12)
			.map((m) => ({ avatarUrl: m.avatar_url })),
	};
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function request(url, { headers = {}, retries = 2, timeout = 10_000 } = {}) {
	for (let attempt = 0; ; attempt++) {
		let res;
		try {
			res = await fetch(url, { headers, signal: AbortSignal.timeout(timeout) });
		} catch (error) {
			if (attempt >= retries) throw new Error(`network error (${new URL(url).host}): ${error.cause?.code ?? error.name}`);
			await sleep(1000 * 3 ** attempt);
			continue;
		}
		if (res.ok) return res;
		const retryable = res.status === 429 || res.status >= 500;
		if (!retryable || attempt >= retries) throw new HttpError(res.status, url);
		const retryAfter = Number(res.headers.get("retry-after"));
		await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 30) * 1000 : 1000 * 3 ** attempt);
	}
}

async function fetchJson(url, options) {
	return (await request(url, options)).json();
}

function parseIsoDuration(value = "") {
	const m = /P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(value);
	if (!m) return 0;
	const [, d = 0, h = 0, min = 0, s = 0] = m.map((n) => Number(n ?? 0));
	return d * 86400 + h * 3600 + min * 60 + s;
}

function decodeEntities(text) {
	const named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
	return text
		.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
		.replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
		.replace(/&([a-z]+);/gi, (match, name) => named[name.toLowerCase()] ?? match)
		.trim();
}

function sleep(ms) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}

function formatAge(ms) {
	const hours = Math.round(ms / 3_600_000);
	return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

function warn(name, message) {
	if (IN_ACTIONS) console.log(`::warning title=fetch-data (${name})::${message}`);
	else console.warn(`[${name}] ${message}`);
}

function printSummary(rows) {
	for (const row of rows) console.log(`fetch-data: ${row.name.padEnd(8)} ${row.outcome}${row.note ? ` (${row.note})` : ""}`);
}

async function writeStepSummary(rows) {
	if (!process.env.GITHUB_STEP_SUMMARY) return;
	const icon = { live: "🟢 live", kept: "🟡 kept previous", default: "⚪ default", error: "🔴 error" };
	const lines = ["### Build-time data", "", "| Source | Result | Note |", "|---|---|---|"];
	for (const row of rows) lines.push(`| ${row.name} | ${icon[row.outcome] ?? row.outcome} | ${row.note ?? ""} |`);
	await appendFile(process.env.GITHUB_STEP_SUMMARY, lines.join("\n") + "\n");
}
