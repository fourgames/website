/**
 * Steam's trailers, muxed into MP4 files the press kits can hand out.
 *
 *   node scripts/fetch-trailers.mjs            download anything new or changed
 *   node scripts/fetch-trailers.mjs --ensure   no network: only make sure the manifest exists
 *
 * Steam stopped putting MP4s in appdetails: a trailer uploaded now comes back as HLS and DASH only
 * (dash_av1, dash_h264, hls_h264 — no mp4.max, no webm.max). All three of our games are in that
 * group, so the "MP4" link on a kit page had nothing to point at and the "HLS" link handed a
 * creator an .m3u8 manifest, which is a text file listing segments. No editor opens one, and that
 * was the only way off the page with the footage.
 *
 * The HLS variants are plain H.264 with AAC beside them, so ffmpeg stream-copies the 1080p one into
 * an MP4 without re-encoding: same bytes Steam serves, in a container a human can download and drop
 * on a timeline. Output goes to public/press/trailers/, which Vite copies into dist verbatim —
 * same-origin, so the download attribute on the link actually saves instead of opening a tab.
 *
 * Gitignored and kept in the Actions cache like the rest of the build-time data, keyed on the
 * content hash already in Steam's URL, so the daily rebuild only re-pulls a trailer Steam changed.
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
const MANIFEST = path.join(root, "src/data/generated/trailers.json");
const OUT_DIR = path.join(root, "public/press/trailers");
const PUBLIC_BASE = "/press/trailers";
const ENSURE = process.argv.slice(2).includes("--ensure");

// The widest variant we are willing to ship. Steam's top rung is 1080p today; if it ever offers 4K,
// a press kit still wants the 1080p file — it is what a creator edits with, at a third of the bytes.
const MAX_HEIGHT = 1080;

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

const steam = await readJson(STEAM, null);
const manifest = await readJson(MANIFEST, {});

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

await fs.mkdir(OUT_DIR, { recursive: true });

const next = {};
const keep = new Set();
let made = 0;
let reused = 0;

for (const appId of steam.appIds ?? []) {
	const app = steam.apps[appId];
	if (!app?.movies?.length) continue;
	// Only the apps that get a press kit (see src/lib/press.js).
	if (app.status !== "released" && app.status !== "upcoming") continue;

	const entries = [];
	for (const [i, movie] of app.movies.entries()) {
		if (!movie.hls) continue;
		const name = `${appId}-${i + 1}.mp4`;
		const outFile = path.join(OUT_DIR, name);
		const key = sourceKey(movie.hls);
		const already = (manifest[appId] ?? []).find((m) => m.source === key && m.file.endsWith(name));

		let stat = await fs.stat(outFile).catch(() => null);
		let entry = already && stat ? { ...already, bytes: stat.size } : null;

		if (entry) {
			reused++;
		} else {
			let variant;
			try {
				variant = await pickVariant(movie.hls);
			} catch (error) {
				console.log(`fetch-trailers: ${app.name} #${i + 1} — could not read the playlist (${error.message})`);
				continue;
			}
			if (!variant) {
				console.log(`fetch-trailers: ${app.name} #${i + 1} — no variants in the playlist`);
				continue;
			}
			try {
				await mux(movie.hls, variant.index, outFile);
			} catch (error) {
				console.log(`fetch-trailers: ${app.name} #${i + 1} — ffmpeg failed (${String(error.message).trim().split("\n").pop()})`);
				continue;
			}
			stat = await fs.stat(outFile);
			entry = {
				file: `${PUBLIC_BASE}/${name}`,
				source: key,
				bytes: stat.size,
				width: variant.width,
				height: variant.height,
				seconds: variant.seconds,
			};
			made++;
			console.log(`fetch-trailers: ${app.name} #${i + 1} → ${name} (${variant.width}x${variant.height}, ${(stat.size / 1e6).toFixed(1)} MB)`);
		}

		keep.add(name);
		entries.push(entry);
	}
	if (entries.length) next[appId] = entries;
}

// Drop files for trailers Steam replaced or pulled, so the folder doesn't grow a copy per re-upload.
for (const file of await fs.readdir(OUT_DIR).catch(() => [])) {
	if (file.endsWith(".mp4") && !keep.has(file)) {
		await fs.rm(path.join(OUT_DIR, file), { force: true });
		console.log(`fetch-trailers: removed ${file} (no longer on the store page)`);
	}
}

await writeManifest(next);
console.log(`fetch-trailers: ${made} downloaded, ${reused} already current`);
