# Press cut-outs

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

Anything here is published as free to use in coverage, so keep licensed or third-party art out.
