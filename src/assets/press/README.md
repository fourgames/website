# Press cut-outs and GIFs

Characters, vehicles and props on a transparent background, offered on each game's press kit page
(`/press/<slug>`). They exist so a creator can build their own thumbnail out of our art instead of
being handed one: they scale, crop and flip them to suit their channel.

## Adding some

Drop files in a folder named after the game's press slug — the same slug as the URL:

    src/assets/press/pomo-valley/01-hero.png
    src/assets/press/pomo-valley/02-chicken.png

That is the whole step. The page picks them up at build time, so there is no list to keep in step,
and the section stays hidden for a game with no files.

- **PNG with real alpha**, no matte, no white fringe. WEBP and AVIF work too.
- **Big**: about 2048px on the long side. A creator scales down, never up.
- **One subject per file**, trimmed to its edges — no empty margin around it.
- **The file name is the label.** `01-hero.png` shows as "Hero"; a leading number only sets the
  order and is dropped from the label. Hyphens and underscores become spaces.

## Wallpapers

16:9 key art with no text or logo on it, in a `wallpapers` folder inside the game's:

    src/assets/press/deadstop/wallpapers/01-hot-rod-through-the-horde.webp
    src/assets/press/deadstop/wallpapers/01-hot-rod-through-the-horde.sm.webp

This is the one thing Steam's store art cannot give a YouTuber: a header is 920x430 and a library
hero 3840x1240, so neither is a frame to build a thumbnail on. SplatterCat, asked what he wants from
a developer, said a press kit "with all the materials needed for making thumbnails" and that he
usually doesn't use screenshots at all. This is that material.

- **2560x1440**, the frame a 1280x720 thumbnail is cut from with room to crop.
- **No logo, no text, nothing in the safe areas.** They put their own on top.
- **WEBP at quality 90** (about 1 MB). No alpha here, so PNG only triples the size.
- **A `.sm.webp` twin beside each one**, 800x450: the card on the page shows that, the link
  downloads the full file. Six full-size previews is a page nobody waits for.
- The file name is the label, same rule as the cut-outs.

Generate both from a 2560x1440 source with `sharp`, or whatever makes the same two files.

## GIFs

**The GIFs on each store page are already on the kit page — you do not have to add them here.**
Steam re-encodes an uploaded GIF to WebM and MP4, so there is no `.gif` left to link to;
`scripts/fetch-trailers.mjs` pulls each loop back down at build time and rebuilds a real GIF from it,
alongside a small MP4 the page animates with. Put a GIF on a store page and it appears on that game's
kit page on the next build.

Only add one here for a loop that is *not* on the store page. A `.gif` in the same folder gets its own
band on the page instead of appearing among the cut-outs — the only difference is the extension — and
it is listed after the store's own loops.

    src/assets/press/pomo-valley/01-harvest.gif

- **Keep the count low.** A games journalist on being sent them: "if you send a lot of GIFs in an
  email my browser will crash - please don't do that. Include one or two, that's fine." One to five
  per game, not fifteen.
- **Short loops of one readable moment.** They autoplay on the page and in a journalist's article.
- **Watch the file size.** Every GIF here is downloaded by anyone opening the page.

Anything here is published as free to use in coverage, so keep licensed or third-party art out.
