/**
 * Steam's video material for the press kits: the trailers, and the looping clips from the store
 * description.
 *
 *   node scripts/fetch-trailers.mjs            download anything new or changed
 *   node scripts/fetch-trailers.mjs --ensure   no network: only make sure the manifest exists
 *
 * Two different problems, both ending in "Steam does not hand you a file you can use":
 *
 * Trailers. Steam stopped putting MP4s in appdetails: one uploaded now comes back as HLS and DASH
 * only (dash_av1, dash_h264, hls_h264 — no mp4.max, no webm.max). All of our games are in that
 * group, so the "MP4" link on a kit page had nothing to point at and the "HLS" link handed a
 * creator an .m3u8 manifest, which is a text file listing segments. No editor opens one. The HLS
 * variants are plain H.264 with AAC beside them, so ffmpeg stream-copies the 1080p one into an MP4
 * without re-encoding: the same bytes Steam serves, in a container a human can use.
 *
 * Loops. The GIFs in a store description are not GIFs by the time they are on the page: Steam
 * re-encodes each upload to WebM (VP9) and MP4 (HEVC) and plays it in a muted autoplaying <video>.
 * Nothing in the store data is a .gif and none of it is an <img>, which is why the press kits shipped
 * hand-made placeholders instead. We pull the clip back down and make two files from it — a real GIF,
 * which is what an article or a social post wants, and a small H.264 MP4 for the band to animate with,
 * since the GIF of an 11-second loop is several megabytes and HEVC does not play everywhere. The GIF
 * is a generation further from the original than what was uploaded; it is still our own authored clip,
 * which is worth more to a creator than anything cut automatically out of a trailer.
 *
 * It also records the size of every file in src/assets/press/, so a kit page can print "PNG · 240 KB"
 * beside a cut-out. That part is a disk read, so it happens on --ensure too.
 *
 * Output goes to public/press/, which Vite copies into dist verbatim — same-origin, so the download
 * attribute on a link actually saves instead of opening a tab.
 *
 * Gitignored and kept in the Actions cache like the rest of the build-time data, keyed on the content
 * hash already in Steam's URL, so the daily rebuild only re-pulls something Steam changed.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const STEAM = path.join(root, "src/data/generated/steam.json");
const MANIFEST = path.join(root, "src/data/generated/media.json");
const TRAILER_DIR = path.join(root, "public/press/trailers");
const LOOP_DIR = path.join(root, "public/press/loops");
const ASSET_DIR = path.join(root, "src/assets/press");
const ENSURE = process.argv.slice(2).includes("--ensure");

// The widest variant we are willing to ship. Steam's top rung is 1080p today; if it ever offers 4K,
// a press kit still wants the 1080p file — it is what a creator edits with, at a third of the bytes.
const MAX_HEIGHT = 1080;

// A GIF is one frame-size step down and half the frame rate of the source clip, because the format
// stores whole palettised frames: at 640px and 15fps an 11-second loop is 6.5 MB, at these numbers
// it is 3.8 MB, and nobody reading an article can tell the two apart. The preview MP4 beside it is
// 580 KB at 720px, which is what the band actually animates with.
const GIF_WIDTH = 480;
const GIF_FPS = 12;
const PREVIEW_WIDTH = 720;
const PREVIEW_CRF = 24;

async function readJson(file, fallback) {
	try {
		return JSON.parse(await fs.readFile(file, "utf8"));
	} catch {
		return fallback;
	}
}

async function writeManifest(manifest) {
	await fs.mkdir(path.dirname(MANIFEST), { recursive: true });
	await fs.writeFile(MANIFEST, `${JSON.stringify(manifest, null, "\t")}\n`);
}

// src/assets/press/<slug>/<file> → bytes, for the files a person drops in by hand. One folder deep
// as well (<slug>/wallpapers/<file>), keyed by the path under the slug, the way the page asks for it:
// a wallpaper is over a megabyte, which is exactly the number a journalist on a train wants printed.
async function pressAssetSizes() {
	const sizes = {};
	for (const slug of await fs.readdir(ASSET_DIR).catch(() => [])) {
		const dir = path.join(ASSET_DIR, slug);
		if (!(await fs.stat(dir).catch(() => null))?.isDirectory()) continue;
		for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
			if (entry.isFile()) {
				const stat = await fs.stat(path.join(dir, entry.name)).catch(() => null);
				if (stat) sizes[`${slug}/${entry.name}`] = stat.size;
				continue;
			}
			if (!entry.isDirectory()) continue;
			for (const file of await fs.readdir(path.join(dir, entry.name)).catch(() => [])) {
				const stat = await fs.stat(path.join(dir, entry.name, file)).catch(() => null);
				if (stat?.isFile()) sizes[`${slug}/${entry.name}/${file}`] = stat.size;
			}
		}
	}
	return sizes;
}

async function hasFfmpeg() {
	try {
		await run("ffmpeg", ["-version"]);
		return true;
	} catch {
		return false;
	}
}

async function fetchText(url) {
	const res = await fetch(url);
	if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
	return res.text();
}

// Pick the variant to copy, and read its duration out of its own playlist. The master lists each
// rung's RESOLUTION, so neither needs ffprobe, which doesn't ship everywhere ffmpeg does.
async function pickVariant(masterUrl) {
	const master = await fetchText(masterUrl);
	const lines = master.split(/\r?\n/);
	const variants = [];
	for (let i = 0; i < lines.length; i++) {
		if (!lines[i].startsWith("#EXT-X-STREAM-INF:")) continue;
		const uri = lines[i + 1]?.trim();
		if (!uri || uri.startsWith("#")) continue;
		const size = /RESOLUTION=(\d+)x(\d+)/.exec(lines[i]);
		variants.push({
			uri,
			index: variants.length,
			width: size ? Number(size[1]) : 0,
			height: size ? Number(size[2]) : 0,
			bandwidth: Number(/BANDWIDTH=(\d+)/.exec(lines[i])?.[1] ?? 0),
		});
	}
	if (!variants.length) return null;

	const withinCap = variants.filter((v) => v.height && v.height <= MAX_HEIGHT);
	const pick = (withinCap.length ? withinCap : variants).reduce((best, v) => (v.bandwidth > best.bandwidth ? v : best));

	let seconds = 0;
	try {
		const media = await fetchText(new URL(pick.uri, masterUrl).href);
		for (const line of media.split(/\r?\n/)) {
			const extinf = /^#EXTINF:([\d.]+)/.exec(line);
			if (extinf) seconds += Number(extinf[1]);
		}
	} catch {
		// A duration is a nicety on the page; the file is the point.
	}
	return { ...pick, seconds: Math.round(seconds) };
}

// Steam's URL carries a content hash, so the path alone says whether the video changed. The ?t=
// query bumps on any store edit — a tag, a price — and would re-pull all of it for nothing.
function sourceKey(url) {
	try {
		return new URL(url).origin + new URL(url).pathname;
	} catch {
		return url;
	}
}

async function mux(masterUrl, variantIndex, outFile) {
	const tmp = `${outFile}.part-${createHash("sha1").update(outFile).digest("hex").slice(0, 8)}.mp4`;
	await fs.rm(tmp, { force: true });
	try {
		// -map p:N takes one program: that rung's video plus the audio group beside it. aac_adtstoasc
		// rewrites the ADTS frames HLS carries into the form an MP4 wants, and faststart moves the
		// index to the front so the file previews while it is still downloading.
		await run("ffmpeg", [
			"-nostdin",
			"-loglevel",
			"error",
			"-i",
			masterUrl,
			"-map",
			`p:${variantIndex}`,
			"-c",
			"copy",
			"-bsf:a",
			"aac_adtstoasc",
			"-movflags",
			"+faststart",
			"-y",
			tmp,
		]);
		await fs.rename(tmp, outFile);
	} catch (error) {
		await fs.rm(tmp, { force: true });
		throw error;
	}
}

function mb(bytes) {
	return `${(bytes / 1e6).toFixed(1)} MB`;
}

function lastLine(error) {
	return String(error.stderr || error.message).trim().split("\n").pop();
}

// Pull a file down to disk. Used for the store loops, which are ordinary files rather than streams.
async function download(url, outFile) {
	const res = await fetch(url);
	if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
	await fs.writeFile(outFile, Buffer.from(await res.arrayBuffer()));
}

// scale=W:-2 rather than -1: with lanczos and this source's sample aspect ratio, -1 computes a
// nonsense height (ffmpeg refuses with "Picture size 64015x36002 is invalid"). -2 asks for the same
// proportional height, rounded to something even, which every encoder here needs anyway.
const gifFilter = `fps=${GIF_FPS},scale=${GIF_WIDTH}:-2:flags=lanczos,split[a][b];[a]palettegen=stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=3`;

async function encode(args, outFile) {
	const tmp = `${outFile}.part-${createHash("sha1").update(outFile).digest("hex").slice(0, 8)}${path.extname(outFile)}`;
	await fs.rm(tmp, { force: true });
	try {
		await run("ffmpeg", ["-nostdin", "-loglevel", "error", ...args, "-y", tmp], { maxBuffer: 1 << 24 });
		await fs.rename(tmp, outFile);
	} catch (error) {
		await fs.rm(tmp, { force: true });
		throw error;
	}
}

// One frame of ffmpeg output tells us the size it settled on, which the page needs for the download
// label. Reading it back from the finished file beats predicting it from the source.
async function sizeOf(file) {
	try {
		const { stderr } = await run("ffmpeg", ["-nostdin", "-hide_banner", "-i", file], { maxBuffer: 1 << 24 }).catch((e) => e);
		const m = /,\s(\d{2,5})x(\d{2,5})/.exec(String(stderr));
		return m ? { width: Number(m[1]), height: Number(m[2]) } : { width: 0, height: 0 };
	} catch {
		return { width: 0, height: 0 };
	}
}

const steam = await readJson(STEAM, null);
const previous = await readJson(MANIFEST, {});
const assets = await pressAssetSizes();
const manifest = { trailers: previous.trailers ?? {}, loops: previous.loops ?? {}, assets };

if (ENSURE) {
	await writeManifest(manifest);
	process.exit(0);
}

if (!steam?.apps) {
	console.log("fetch-trailers: no steam.json yet — run npm run data first");
	await writeManifest(manifest);
	process.exit(0);
}

if (!(await hasFfmpeg())) {
	// Not fatal: the kit pages fall back to the Steam link, which is where they were before this.
	console.log("fetch-trailers: ffmpeg not on PATH — keeping whatever is already downloaded");
	await writeManifest(manifest);
	process.exit(0);
}

await fs.mkdir(TRAILER_DIR, { recursive: true });
await fs.mkdir(LOOP_DIR, { recursive: true });

const next = { trailers: {}, loops: {} };
const keep = { trailers: new Set(), loops: new Set() };
let made = 0;
let reused = 0;

for (const appId of steam.appIds ?? []) {
	const app = steam.apps[appId];
	if (!app) continue;
	// Only the apps that get a press kit (see src/lib/press.js).
	if (app.status !== "released" && app.status !== "upcoming") continue;

	// --- Trailers: the 1080p HLS rung, stream-copied into MP4 ---
	const trailers = [];
	for (const [i, movie] of (app.movies ?? []).entries()) {
		if (!movie.hls) continue;
		const name = `${appId}-${i + 1}.mp4`;
		const outFile = path.join(TRAILER_DIR, name);
		const key = sourceKey(movie.hls);
		const already = (manifest.trailers[appId] ?? []).find((m) => m.source === key && m.file.endsWith(name));
		let stat = await fs.stat(outFile).catch(() => null);

		if (already && stat) {
			trailers.push({ ...already, bytes: stat.size });
			keep.trailers.add(name);
			reused++;
			continue;
		}

		let variant;
		try {
			variant = await pickVariant(movie.hls);
		} catch (error) {
			console.log(`fetch-trailers: ${app.name} trailer ${i + 1} — could not read the playlist (${error.message})`);
			continue;
		}
		if (!variant) {
			console.log(`fetch-trailers: ${app.name} trailer ${i + 1} — no variants in the playlist`);
			continue;
		}
		try {
			await mux(movie.hls, variant.index, outFile);
		} catch (error) {
			console.log(`fetch-trailers: ${app.name} trailer ${i + 1} — ffmpeg failed (${lastLine(error)})`);
			continue;
		}
		stat = await fs.stat(outFile);
		trailers.push({
			file: `/press/trailers/${name}`,
			source: key,
			bytes: stat.size,
			width: variant.width,
			height: variant.height,
			seconds: variant.seconds,
		});
		keep.trailers.add(name);
		made++;
		console.log(`fetch-trailers: ${app.name} trailer ${i + 1} → ${name} (${variant.width}x${variant.height}, ${mb(stat.size)})`);
	}
	if (trailers.length) next.trailers[appId] = trailers;

	// --- Loops: the store description's clips, as a real GIF plus a small MP4 to animate with ---
	const loops = [];
	for (const [i, loop] of (app.loops ?? []).entries()) {
		const gifName = `${appId}-${i + 1}.gif`;
		const previewName = `${appId}-${i + 1}.mp4`;
		const gifFile = path.join(LOOP_DIR, gifName);
		const previewFile = path.join(LOOP_DIR, previewName);
		// VP9 first: the MP4 Steam serves beside it is HEVC, which not every ffmpeg build decodes.
		const source = loop.webm ?? loop.mp4;
		if (!source) continue;
		const key = sourceKey(source);
		const already = (manifest.loops[appId] ?? []).find((l) => l.source === key && l.file.endsWith(gifName));
		const gifStat = await fs.stat(gifFile).catch(() => null);
		const previewStat = await fs.stat(previewFile).catch(() => null);

		if (already && gifStat && previewStat) {
			loops.push({ ...already, bytes: gifStat.size, preview: { ...already.preview, bytes: previewStat.size } });
			keep.loops.add(gifName);
			keep.loops.add(previewName);
			reused++;
			continue;
		}

		const temp = path.join(LOOP_DIR, `${appId}-${i + 1}.src${path.extname(new URL(source).pathname) || ".webm"}`);
		try {
			await download(source, temp);
			await encode(["-i", temp, "-vf", gifFilter, "-loop", "0"], gifFile);
			await encode(
				// No audio track to carry: Steam strips it on upload, and a silent loop is what the
				// store plays. -an keeps ffmpeg from inventing an empty one.
				["-i", temp, "-vf", `scale=${PREVIEW_WIDTH}:-2:flags=lanczos`, "-c:v", "libx264", "-preset", "slow", "-crf", String(PREVIEW_CRF), "-pix_fmt", "yuv420p", "-movflags", "+faststart", "-an"],
				previewFile,
			);
		} catch (error) {
			console.log(`fetch-trailers: ${app.name} loop ${i + 1} — failed (${lastLine(error)})`);
			await fs.rm(temp, { force: true });
			continue;
		}
		await fs.rm(temp, { force: true });

		const { width, height } = await sizeOf(gifFile);
		const gifBytes = (await fs.stat(gifFile)).size;
		const previewBytes = (await fs.stat(previewFile)).size;
		loops.push({
			file: `/press/loops/${gifName}`,
			source: key,
			bytes: gifBytes,
			width,
			height,
			poster: loop.poster ?? null,
			preview: { file: `/press/loops/${previewName}`, bytes: previewBytes },
		});
		keep.loops.add(gifName);
		keep.loops.add(previewName);
		made++;
		console.log(`fetch-trailers: ${app.name} loop ${i + 1} → ${gifName} (${width}x${height}, ${mb(gifBytes)}) + ${previewName} (${mb(previewBytes)})`);
	}
	if (loops.length) next.loops[appId] = loops;
}

// Drop files for anything Steam replaced or pulled, so the folders don't grow a copy per re-upload.
for (const [dir, kept] of [
	[TRAILER_DIR, keep.trailers],
	[LOOP_DIR, keep.loops],
]) {
	for (const file of await fs.readdir(dir).catch(() => [])) {
		if (/\.(mp4|gif)$/.test(file) && !kept.has(file)) {
			await fs.rm(path.join(dir, file), { force: true });
			console.log(`fetch-trailers: removed ${file} (no longer on the store page)`);
		}
	}
}

await writeManifest({ ...next, assets });
console.log(`fetch-trailers: ${made} made, ${reused} already current`);
