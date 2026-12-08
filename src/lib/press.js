import { defaultI18n } from "@/i18n/index.js";
import steam from "@/data/generated/steam.json";
import media from "@/data/generated/media.json";
import { PLATFORM_NAMES, byRecency, getGames, upcomingDate } from "@/lib/games.js";

// Press kits (/press and /press/<slug>), modelled on presskit()'s section order. Everything comes
// from the build-time Steam data (scripts/fetch-data.mjs): a game gets a press kit once it has a
// public store page, "Coming soon" included. Unannounced and unlisted games are skipped.

// "Reforge Front" → "reforge-front". From the English Steam name, so the URL is the same in every
// language and only changes if the game is renamed.
function slugify(name) {
	return String(name)
		.normalize("NFKD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.replace(/&/g, " and ")
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
}

// Steam's name is whatever the store page is called, and "Deadstop: I Drove a Car Through a Zombie
// Apocalypse, Then Bought a Bigger Car" slugifies to 62 characters of URL. A press kit link gets
// pasted into emails and read out loud, so a game with a joke for a title gets a short one here.
const SLUG_OVERRIDES = { 5629700: "deadstop" };

const SLUGS = new Map();
// The slug Steam's name would have produced, for any game we renamed above. Those URLs were live
// and in the sitemap before the rename, so the router sends them on rather than 404ing.
const ALIASES = new Map();
for (const appId of steam.appIds ?? []) {
	const app = steam.apps?.[appId];
	if (!app?.name || (app.status !== "released" && app.status !== "upcoming")) continue;
	const fromName = slugify(app.name) || String(appId);
	let slug = SLUG_OVERRIDES[appId] ?? fromName;
	if ([...SLUGS.values()].includes(slug)) slug = `${slug}-${appId}`;
	SLUGS.set(appId, slug);
	if (slug !== fromName) ALIASES.set(fromName, slug);
}

const BY_SLUG = new Map([...SLUGS].map(([appId, slug]) => [slug, appId]));

// An old press kit slug → the one it moved to, or null. Used by the router (src/router/routes.js).
export function pressSlugAlias(slug) {
	return ALIASES.get(slug) ?? null;
}

// Prerendered once per language by scripts/prerender.mjs (see src/entry-server.js).
export function pressTargets() {
	return [...SLUGS.values()].map((slug) => ({ url: `/press/${slug}`, file: `press/${slug}.html`, sitemap: true }));
}

export function hasPressKit(slug) {
	return BY_SLUG.has(slug);
}

// The games the studio press kit lists, newest first: the /games list minus unannounced ones.
export function getPressGames(i18n = defaultI18n) {
	return getGames(i18n)
		.filter((g) => SLUGS.has(g.appId))
		.sort(byRecency)
		.map((g) => ({ ...g, slug: SLUGS.get(g.appId) }));
}

// Steam's "About this game", reduced to Features. A heading over a single item is that feature's
// title, as store pages often lay them out, and a heading over prose is the same thing written long,
// so it becomes a feature too. Loose paragraphs are the store pitch; the factsheet panel already
// carries the short description and the Steam page is linked, so they are dropped rather than
// restated in a band of their own. See steamAbout() in scripts/fetch-data.mjs for the shape.
function splitAbout(sections = []) {
	const features = [];
	for (const section of sections) {
		if (section.items.length === 1 && section.heading) features.push({ title: section.heading, text: section.items[0] });
		else features.push(...section.items.map((text) => ({ title: null, text })));
		// A headed block of prose with no list under it is a feature written out, e.g. "Focus, then
		// farm" over a sentence. Untitled prose is the pitch, and goes nowhere.
		if (!section.items.length && section.heading && section.paragraphs.length) {
			features.push({ title: section.heading, text: section.paragraphs.join(" ") });
		}
	}
	return features;
}


// Press assets that Steam has no slot for, kept in the repo rather than in a manifest: drop a file
// in src/assets/press/<slug>/ and it appears on that game's kit page. Sorted by file name, so a
// leading number orders them; that number is dropped from the label and the rest of the name is it.
// A letter after that number (01a) keeps another angle of a character next to the character,
// without renumbering every file after it.
//
// Cut-outs are characters, vehicles and props on a transparent background, so a creator can scale
// and crop them into a thumbnail of their own instead of being handed one. GIFs are short loops for
// posts and articles. They share the folder and are told apart by extension.
const CUTOUT_FILES = import.meta.glob("../assets/press/*/*.{png,webp,avif}", { eager: true, query: "?url", import: "default" });
// A folder deeper, so these never land among the cut-outs (which glob one level only).
const WALLPAPER_FILES = import.meta.glob("../assets/press/*/wallpapers/*.{png,jpg,webp,avif}", { eager: true, query: "?url", import: "default" });
const GIF_FILES = import.meta.glob("../assets/press/*/*.gif", { eager: true, query: "?url", import: "default" });

// 16:9 key art at full size, for building a thumbnail on: the one thing a YouTuber actually wants
// and the one thing Steam's own store art cannot give (a header is 920x430, a library hero
// 3840x1240 - neither is a 16:9 frame). Each file has a small ".sm" twin beside it that the card
// shows, because a page of six 1.2 MB previews is a page nobody waits for; the link is the full one.
function pressWallpapers(slug) {
  const prefix = `../assets/press/${slug}/wallpapers/`;
  const small = new Map(
    Object.entries(WALLPAPER_FILES)
      .filter(([path]) => path.startsWith(prefix) && path.endsWith(".sm.webp"))
      .map(([path, url]) => [path.slice(prefix.length, -".sm.webp".length), url]),
  );
  return Object.entries(WALLPAPER_FILES)
    .filter(([path]) => path.startsWith(prefix) && !path.endsWith(".sm.webp"))
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([path, url]) => {
      const file = path.slice(prefix.length);
      const stem = file.replace(/\.[^.]+$/, "");
      return {
        file,
        url,
        preview: small.get(stem) ?? url,
        label: stem.replace(/^\d+[a-z]?[-_]/, "").replace(/[-_]+/g, " ").replace(/^./, (c) => c.toUpperCase()),
        kind: file.split(".").pop().toUpperCase(),
        bytes: media.assets?.[`${slug}/wallpapers/${file}`] ?? null,
      };
    });
}

function pressFiles(files, slug) {
	const prefix = `../assets/press/${slug}/`;
	return Object.entries(files)
		.filter(([path]) => path.startsWith(prefix))
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([path, url]) => {
			const file = path.slice(prefix.length);
			const label = file
				.replace(/\.[^.]+$/, "")
				.replace(/^\d+[a-z]?[-_]/, "")
				.replace(/[-_]+/g, " ")
				.replace(/^./, (c) => c.toUpperCase());
			return { file, url, label, kind: file.split(".").pop().toUpperCase(), bytes: media.assets?.[`${slug}/${file}`] ?? null };
		});
}

// The looping clips from the store description, rebuilt as real GIFs by scripts/fetch-trailers.mjs.
// These are the ones we made and put on the store page, so they come before any file dropped into
// src/assets/press/<slug>/ by hand; both end up in the same band, shaped the same way.
function pressLoops(appId) {
	return (media.loops?.[appId] ?? []).map((loop, i) => ({
		file: `gif-${i + 1}.gif`,
		url: loop.file,
		label: null,
		kind: "GIF",
		bytes: loop.bytes,
		preview: loop.preview?.file ?? null,
		poster: loop.poster ?? null,
	}));
}

// Steam serves our trailers as adaptive streams only, so scripts/fetch-trailers.mjs stream-copies
// each one into an MP4 that we host ourselves. That file is what a creator wants: same-origin, so
// the link saves in one click, and it opens in an editor, which an .m3u8 manifest does not. Steam's
// own mp4/webm are kept for any older trailer that still has them.
function pressMovies(live, appId) {
	const ours = media.trailers?.[appId] ?? [];
	return (live.movies ?? [])
		.map((m, i) => ({ ...m, download: ours[i] ?? null }))
		.filter((m) => m.thumbnail || m.download || m.mp4 || m.webm || m.hls);
}

// One game's press kit, in the page's language. null for a slug without one.
export function getPressGame(slug, i18n = defaultI18n) {
	const appId = BY_SLUG.get(slug);
	if (!appId) return null;
	const { t, code } = i18n;
	const game = getGames(i18n).find((g) => g.appId === appId);
	const live = steam.apps[appId];
	const local = live.i18n?.[code] ?? {};
	const features = splitAbout(local.about ?? live.about ?? []);

	// A specific day (or quarter) when Steam has one, "Coming soon" otherwise.
	const releaseText =
		game.status === "released"
			? game.releaseDateLabel
			: upcomingDate(game.releaseDate)
				? game.releaseDateLabel
				: t("games.status.comingSoon");

	// The regular price, not a sale one: coverage outlives a discount.
	const price = game.isFree
		? t("games.free")
		: game.price?.final
			? game.price.discountPercent > 0 && game.price.initial
				? game.price.initial
				: game.price.final
			: null;

	const { artLanguages, artByLanguage } = pressArt(live, game);

	return {
		...game,
		slug,
		developers: live.developers ?? [],
		publishers: live.publishers ?? [],
		website: live.website ?? null,
		languages: local.languages ?? live.languages ?? [],
		platformNames: game.platforms.map((p) => PLATFORM_NAMES[p] ?? p),
		releaseText,
		priceText: price,
		features,
		wallpapers: pressWallpapers(slug),
		cutouts: pressFiles(CUTOUT_FILES, slug),
		gifs: [...pressLoops(appId), ...pressFiles(GIF_FILES, slug)],
		movies: pressMovies(live, appId),
		screenshots: (game.screenshots ?? []).map((shot) => ({ ...shot, bytes: steam.fileSizes?.[shot.full] ?? null })),
		artLanguages,
		artByLanguage,
		artDefault: artLanguages.find((l) => l.steam === STEAM_LANGUAGE[code])?.steam ?? "english",
	};
}

// Steam's language names → BCP 47, for each language's own name in the art picker.
const STEAM_TAGS = {
	english: "en", schinese: "zh-Hans", tchinese: "zh-Hant", japanese: "ja", koreana: "ko", thai: "th",
	bulgarian: "bg", czech: "cs", danish: "da", german: "de", spanish: "es-ES", latam: "es-419", greek: "el",
	french: "fr", italian: "it", indonesian: "id", hungarian: "hu", dutch: "nl", norwegian: "nb", polish: "pl",
	portuguese: "pt-PT", brazilian: "pt-BR", romanian: "ro", russian: "ru", finnish: "fi", swedish: "sv",
	turkish: "tr", vietnamese: "vi", ukrainian: "uk", arabic: "ar",
};
// The site's languages → Steam's, so a page opens the art picker on its own language.
const STEAM_LANGUAGE = { en: "english", ja: "japanese", ko: "koreana", "zh-cn": "schinese", "zh-tw": "tchinese" };

// The order and size (of the 2x file we link) of each piece of store art. Sizes are Steam's spec;
// the logo and background vary per game, so they have none.
const ART = [
	["logo", null],
	["header", "920×430"],
	["capsule", "1232×706"],
	["smallCapsule", "462×174"],
	["heroCapsule", "748×896"],
	["libraryCapsule", "600×900"],
	["libraryHero", "3840×1240"],
	["background", null],
];

function nativeName(steam) {
	const tag = STEAM_TAGS[steam] ?? "en";
	try {
		const name = new Intl.DisplayNames([tag], { type: "language" }).of(tag);
		return name.charAt(0).toLocaleUpperCase(tag) + name.slice(1);
	} catch {
		return steam;
	}
}

// Logos and key art per language, like SteamDB's assets tab. scripts/fetch-data.mjs stores English
// whole and only each language's own files, so a language here is English with its own files on
// top, and an item marks whether it is that language's own (`own`). Older data without `art` falls
// back to what appdetails had: the header and small capsule.
function pressArt(live, game) {
	const english = live.art?.english ?? {
		header: game.image,
		smallCapsule: live.capsuleImage,
		background: live.backgroundImage,
	};
	const languages = ["english", ...Object.keys(live.art ?? {}).filter((l) => l !== "english")];
	const artByLanguage = {};
	for (const language of languages) {
		const own = language === "english" ? {} : live.art[language];
		artByLanguage[language] = ART.map(([key, size]) => {
			const url = own[key] ?? english[key];
			return url && { key, url, size, own: Boolean(own[key]), bytes: steam.fileSizes?.[url] ?? null };
		}).filter(Boolean);
	}
	// English first, then the rest in Steam's order.
	const artLanguages = languages.map((steam) => ({ steam, label: nativeName(steam) }));
	return { artLanguages, artByLanguage };
}
