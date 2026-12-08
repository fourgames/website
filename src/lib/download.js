// Saving a file the page doesn't host.
//
// The `download` attribute is same-origin only: on a cross-origin href browsers ignore it and
// navigate instead, which is why cut-outs (our files) saved on click while screenshots and store art
// (Steam's files) opened in a tab for the reader to save by hand. Steam's CDN sends
// `access-control-allow-origin: *`, so we can read the bytes and hand the browser a same-origin blob
// to save under a name we choose.
//
// The anchor keeps its href, so this is an enhancement: without JavaScript, or if the fetch fails,
// the link still opens the file the old way.
export async function saveAs(url, filename) {
	try {
		const response = await fetch(url, { mode: "cors" });
		if (!response.ok) return false;
		const blobUrl = URL.createObjectURL(await response.blob());
		const link = document.createElement("a");
		link.href = blobUrl;
		link.download = filename;
		document.body.append(link);
		link.click();
		link.remove();
		// Revoked on the next frame: Safari drops the download if the URL goes away too soon.
		requestAnimationFrame(() => URL.revokeObjectURL(blobUrl));
		return true;
	} catch {
		return false;
	}
}

// "…/foo/bar.jpg?t=1" → "jpg", falling back to the type we expect from that corner of Steam.
export function extensionOf(url, fallback = "jpg") {
	const match = /\.([a-z0-9]{3,4})(?:[?#]|$)/i.exec(url ?? "");
	return match ? match[1].toLowerCase() : fallback;
}
