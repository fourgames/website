# The creator collector

Builds a big list of YouTube creators who make videos of Steam games, so we can later pick the best
few hundred for each of our games and email them. Step 1 of the creator outreach plan: it only
collects (plus the hidden emails, below). Matching, the dashboard tab, Twitch and sending come next.

Every hour (`creators.timer` → `creators.service`, `python -m creators`) it:

1. Reads the games from the Steam data collector's `steam.db` (read only): **our own games** first
   (every 7 days: those in the website's game list and every game whose developer or publisher is "Four Games"), then every game with 30 to 50,000 reviews (bigger ones like Counter-Strike 2 would spend the quota on esports and huge channels) and at most $30 full price (so a new AAA release without many reviews yet stays out), ordered by reviews gained in the last 28 days,
   with games like ours lifted up to 3× (shared Steam tags, first tags weigh most, generic ones like Indie,
   Singleplayer or 2D left out). Games like ours (similarity 0.5+) are searched up to 1,000,000 reviews
   (`LOOKALIKE_MAX_REVIEWS`): their creators fit, and typical views sort out channels too big to answer. Names under 4 letters or only digits are
   skipped (they find videos about something else).
2. Searches YouTube for each game's name in quotes, videos from the last 180 days (after that, since
   the last search), every 30 days.
3. Keeps only videos that really name the game: as whole words in the title or tags, or in the
   description of a Gaming-category video.
4. Reads each new channel's details: subscribers, videos, country, language, handle, and the
   description, where it finds **email addresses** (also "name [at] gmail [dot] com" and the like)
   and **links** to Twitch, X, Instagram, TikTok and Discord. Channels are read again every 30 days.
5. Reads each video's views once more when it's a week old (50 videos per unit), since most are
   found in their first days. The Creators page ranks channels by **typical views**: the median views
   of their game videos of 3+ minutes (Shorts count people scrolling past) a week old or more.
   Subscribers say little: an 85k channel whose videos get 500 views sells nothing.
   Twitch streamers are ranked the same way by typical viewers: the median viewer count seen while
   they were live in a searched game (or their past broadcasts' views when never seen live).
6. Reads the press list's YouTube trailer channels every 30 days (about 3 units each): subscribers
   and typical views of their newest videos, so the Press & trailers page lists them by who still
   watches. Links of the old /c/name kind can't be looked up; use the /@handle or /channel/ link.

## The budget

YouTube's free quota is 10,000 units a day **per Google Cloud project**, reset at midnight Pacific.
A search costs 100; video and channel details 1 per 50. `DAILY_UNITS=9500` is about 90 game searches
a day, roughly 2,000–4,000 kept videos and several hundred new channels a day, more at the start.
Each hourly run spends about 1/24th, so a missed hour is made up later. If YouTube says the quota is
used up (403), nothing more is asked until the next Pacific day.

The feedback loop's key (`/etc/fourgames/feedback.env`) already spends ~7,500 units of its own project
a day on media searches, so this collector needs **a key from a new project**. More quota can be
requested from Google (the YouTube API audit form) once the list proves useful.

## Setup on the server

1. **The key** (your part, free): [console.cloud.google.com](https://console.cloud.google.com) →
   new project "fourgames-creators" → *APIs & Services → Library* → **YouTube Data API v3** → Enable
   → *Credentials → Create credentials → API key*. Restrict it to the YouTube Data API v3, and under
   application restrictions to the server's IP address.
2. Settings and the database folder:

   ```bash
   sudo install -d -m 750 -o fourgames -g fourgames /srv/fourgames/creators
   sudo install -m 640 -o root -g fourgames /srv/fourgames/own/server/creators/creators.env.example /etc/fourgames/creators.env
   sudo nano /etc/fourgames/creators.env     # paste the key after YOUTUBE_API_KEY=
   ```

3. A trial run of 2 searches, then the numbers:

   ```bash
   cd /srv/fourgames/own/server && sudo -u fourgames env $(sudo cat /etc/fourgames/creators.env | grep -v '^#' | xargs) /srv/fourgames/steamdata-venv/bin/python -m creators --searches 2
   sudo -u fourgames env $(sudo cat /etc/fourgames/creators.env | grep -v '^#' | xargs) /srv/fourgames/steamdata-venv/bin/python -m creators.stats
   ```

4. Start the hourly runs:

   ```bash
   sudo cp /srv/fourgames/own/server/creators.service /srv/fourgames/own/server/creators.timer /etc/systemd/system/
   sudo systemctl daemon-reload && sudo systemctl enable --now creators.timer
   ```

Logs: `journalctl -u creators`. Numbers: `python -m creators.stats` (as above).

### Who counts as a creator

A video counts for a game when its title, tags or (Gaming videos only) description names the game as
whole words. Two guards keep the everyday meaning of a name out:

* A game whose name is one ordinary word, or ordinary words only ("RAGE", "EMERGENCY", "Front Line"),
  and a long name cut down to what people actually say ("Deadstop", from a name with a long subtitle),
  is searched in YouTube's Gaming category only — nothing else counts for it (`games.weak_name`,
  `games.search_name`, `youtube.mentions`).
* A video outside the Gaming category counts only from a channel that already has a Gaming video on
  the list. A fifth of the real coverage of games here sits under People & Blogs or Entertainment, so
  the category alone can't decide; the channel can.

`python -m creators.prune` applies the second rule to what was saved before it existed: it reads the
category of every video that hasn't got one (1 unit per 50, no searches) and drops the channels with
no Gaming video at all. Add `--apply` to really drop them; without it, it only says what it would do.

## The dashboard page

After every hourly run `export.py` writes `/srv/fourgames/creators/export/creators.json.gz`, which the
dashboard's **Creators** page (fourgames.se/fb-dash, `src/lib/feedback/creators.js`) reads through the
game-data server, signed in as the owner only (`GET /gamedata/v1/admin/creators`). It holds each
channel's emails and where they came from, numbers, the games it covered, a type (indie variety,
variety, one game, a few games) and a genre profile from those games' Steam tags. The page works out
activity (the newest 50 uploads, read for every channel every 14 days at 1 unit each: the newest one
and how many in 90 days; active = an upload in 30 days and 3+ in 90), filters, views badges (Bronze 1k+,
Silver 5k+, Gold 25k+, Diamond 100k+ typical views; Twitch: 10+, 50+, 200+, 1,000+ live viewers), and the
best creators for each of our games. A creator's language is what most of their videos are in (the
channel's own setting when none says). Genre fit counts more surely with more games behind it
(× n/(n+2)), and a game whose videos did well for them weighs more. A soft flag marks big channels
with very few likes and comments per view (not a score). The ranking itself is in `score.py`, which
the server uses the same way for the Email hunt and the link follower.

## The press list

Games press, aggregators (sites and newsletters that repost trailers and press releases) and YouTube
trailer channels worldwide, for launch announcements: the `press` table, shown on the Creators
page under **Press & trailers**. Each contact comes from the outlet's own contact page (kept as
`source`). The list isn't in this public repository; it's imported on the server from a JSON array
(`python -m creators.press import < press.json`, format in `press.py`); importing again updates by
address. `python -m creators.press stats` counts it.

## Outreach (sending)

Short one-to-one emails to the creators and press on the lists, in small daily drips:

1. **Draft** on the dashboard (Creators page, **Outreach**): a game, recipients (the best creators
   for it, or press filtered by country/language), a from name and address, a subject and a short
   body with `{name}`, `{game}`, `{steam}`, `{their_game}`, `{pitch}`. Each recipient gets their own
   filled-in message (`outreach.py`); addresses that opted out, bounced or were emailed in the last 90
   days are left out. `{pitch}` is the game's Steam short description, so no bracket is left in the
   template for a human to fill in; a body that asks for it when the game has none is refused rather
   than sent with a gap. There is no opt-out sentence in the body: the `List-Unsubscribe` header (step
   3) is what mailbox providers read, and a sentence only makes a one-to-one email read like a mailing
   list - a campaign that wants one can still set `opt_out`. `{their_game}` is the game they
   covered that's most like this one (Steam tags), then the one with most videos. `{steam}` carries
   UTM tags (`?utm_source=creators|streamers|press&utm_campaign=outreach-<id>`), so Steamworks' UTM
   report (Marketing & Visibility → UTM Analytics) shows each campaign's visits and wishlists. UTM
   doesn't change the store's language.
2. **Approve** after reading the previews. Nothing is sent before that.
3. **Sending** (`send.py`, `creators-send.timer` every 15 minutes): weekdays in `SEND_HOURS` in the
   recipient's own time zone (`zones.py`: their channel's or outlet's country, else their language,
   else `TIMEZONE`), at most `DAILY_MAX` a day across campaigns (and each campaign's own limit),
   spread over the day, through the Strato mailbox with SMTP. Every email carries a `List-Unsubscribe`
   header (`mailto:` the sender, subject `unsubscribe`): the way to say no, and part of what keeps the
   domain out of the spam folders, along with SPF, DKIM and DMARC.
4. **Replies** (same run, IMAP, read only): a reply marks the message replied; "no", "not
   interested", "unsubscribe"... mark it opted out and the address is never emailed again; bounces
   too. The dashboard shows each campaign's counts and every message's status.
5. **Did it work** (`coverage.py`): for 60 days after an email the collector reads the creator's new
   uploads every 3 days for videos of the game; Twitch streamers count when the weekly read of our
   games' streams sees them. **New** coverage = no video or stream of the game before the email (the
   email's real result); **repeat** = they had covered it before. The Outreach tab shows both.

Each email has a plain-text part and an HTML part that looks like a normal email from a person
(no card, buttons or logo: designed cold emails read like marketing and land in spam more often),
with the game's gameplay GIF dropped in after the second paragraph:
`public/images/outreach/<game-name-slug>.gif`, served from fourgames.se, as small as it can be
(about 360 px, 8 fps, 32 colors, 3 s: ~350 KB), with a good first frame since Outlook shows only that. Without one, the Steam header image. No tracking pixels.
To make a GIF from a Steam trailer, on the server: get the trailer with
`ffmpeg -i <the hls_h264 address from Steam's appdetails movies> -c copy trailer.mp4`, then
`ffmpeg -ss 7.8 -t 3 -i trailer.mp4 -vf "fps=8,scale=360:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=32:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=5:diff_mode=rectangle" -loop 0 out.gif`.

**Audiences and languages:** a campaign goes to YouTubers (best fit for the game), streamers (the
same, only creators with a Twitch channel) or press (the Press tab's filters), each with its own short
template. On the dashboard, Localize asks Claude (`POST /admin/outreach/translate`, Sonnet) to write the
English email for each recipient language the way a native would, short and plain, keeping every
placeholder and link (one that changes them is refused). It uses the game's Steam name in that
language (fills {game}) and says the game is in their language when Steam lists it. The Steam link
stays plain: Steam already shows the store in the reader's language, and `?l=` would override their choice. The owner reads and can edit each; each person gets
the language most of their videos are in (else their channel's setting) or their outlet's, English otherwise. Replies saying no are recognized in those
languages too.

**Safety brake:** a campaign pauses itself (with the reason on the dashboard) once 10+ of its emails
are sent and more than 5% bounce or more than 8% say no, counted since it was last resumed.

**DMARC reports** (`dmarc.py`): with `_dmarc.fourgames.se` TXT `v=DMARC1;p=reject;rua=mailto:dmarc@fourgames.se`
and dmarc@ as an alias of the sending mailbox, receivers (Gmail, Outlook, Yahoo...) send a daily report of
mail they got from the domain and whether it passed. `send.py` saves them (`dmarc_reports`), moves those
emails (only mail to dmarc@) into a DMARC folder, and the Outreach tab's Mail health box shows 30 days.

Campaigns come from "Danny" <danny@fourgames.se> by default: a person creators get to
know across all our games, with the game in the subject. Just the first name - the address already
says the studio, and a From line that introduces itself reads like a company writing. The form can still take another address, e.g. a
game's (pomovalley@fourgames.se): add it
in Strato as an **alias** of the sending mailbox, so Strato lets the mailbox send as it and replies land
in the same inbox. If Strato refuses the from address, sending stops and the log says so.

Setup on the server:

```bash
sudo install -m 640 -o root -g fourgames /srv/fourgames/own/server/creators/outreach.env.example /etc/fourgames/outreach.env
sudo nano /etc/fourgames/outreach.env      # MAIL_USER and MAIL_PASSWORD (yours to type in)
sudo cp /srv/fourgames/own/server/creators-send.service /srv/fourgames/own/server/creators-send.timer /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now creators-send.timer
```

Logs: `journalctl -u creators-send`.

## The launch checklist

The Creators page's Launch checklist tab: one list per game, from six weeks before release to the
week after (store page, press kit, keys, creators, streamers, press, trailer channels, short videos,
Discord, the fan list, replies, reviews, the first patch). The steps are in
`src/lib/feedback/launch.js`; the server keeps only each game's launch date and the ticks
(`launch.py`, tables `launch_games` and `launch_checks` in the creators database), through
`GET/POST /gamedata/v1/admin/launch`. The emailing steps tick themselves from an approved Outreach
campaign for the game to that audience.

## Events & awards

The Creators page's Events & awards tab: Steam Next Fest and themed fests, third-party Steam
festivals (Tiny Teams and the like), online showcases, and awards and expos a game can enter, next
deadline first, with what each costs and what you get. Each game (and "Studio", appid 0) has a shelf of
what it got into, was nominated for or won, and a click copies the line for a store-page laurel. The
researched list is `src/lib/feedback/events-list.js` (dates marked est. are last year's); the server
keeps only each game's status and note per event, and events added by hand on the tab (`events.py`,
tables `event_entries` and `event_custom`), through `GET/POST /gamedata/v1/admin/events`.

## Key supply

The Creators page's Keys tab: how many Steam keys are left for each game, how many went out and why
(members, creators, press, by hand), how many requests are waiting, and when the last batch was
added, and a chip per key type when a game holds more than one kind (release, press-ready
override, dev). A public game left with no release keys is flagged *Nothing left to claim*, because
`/claim` won't hand out the override ones. The counts come from the key bot's own database (`server/keybot`, a separate SQLite file)
through `GET /gamedata/v1/admin/keys`, which reads it read-only and counts rows: no key value
reaches the browser. Games that are out of keys come first, then the ones at 10% or less of
everything imported (the same cut as the bot's own low-stock warning). Adding keys is still
Steamworks (*Request Steam Product Keys*) and `/keys add` on Discord; the tab only shows the stock.
The view is `src/lib/feedback/keys.js`.
Which kind goes where: `/keys grant role:` hands out release keys only; emailed keys (creators,
press) are override first, then release, never dev; `/claim` counts release keys only.

## The tables

One SQLite file, `/srv/fourgames/creators/creators.db`:

| Table | What's in it |
| --- | --- |
| `youtube_channels` | One row per channel: title, handle, description, country, language, subscribers (NULL when hidden), videos, views, when it was made, `last_upload` and `uploads_90d` (from the newest 50 uploads), `emails` and `links` (JSON) from the description, and `revealed_email` / `revealed_at` for the email behind YouTube's "View email address" button, saved by the yt-email-unlock skill, and `email_button` (1/0, NULL not checked) / `button_checked_at` |
| `youtube_videos` | Every kept video, per game it names: channel, title, published, views, likes, comments, length, language |
| `channel_games` (view) | Per channel and game: videos, the latest, total views. What matching will score on |
| `channel_links` | The web pages each channel links to, from its description or About panel |
| `sites` | Each followed link: when, status, emails found. View `site_emails`: per channel |
| `press` | The press list: outlet, kind, country, language, email or contact page, reach, focus, notes, source |
| `outreach_campaigns`, `outreach_messages`, `outreach_suppress` | Outreach: each campaign, each filled-in message and its status, and addresses never to email again |
| `searches` | Each game searched: when, when it's due again, results and kept |
| `quota` | Units spent per Pacific day |

## Hidden emails

Many channels keep their business email behind YouTube's **View email address** button (signed in,
plus a captcha). The `yt-email-unlock` Claude skill gets them in the user's own Chrome, with
`python -m creators.reveal` as its server side:

- `check N`: channels without a public email whose button isn't checked yet, best first. The skill
  fetches each About page (no captcha) and saves whether the button is there (`email_button`).
- `reveal N`: channels with the button and no email yet, best first. The skill opens them 10 tabs
  at a time, the user clicks the button, ticks the captcha and presses Submit, and the email goes to `revealed_email`.
- `save`: JSON lines on stdin (see `reveal.py`).

Best first: a video of one of our games, then `reveal.priority()`: size (subscribers and typical
views, no cap, so 1M+ channels come first) × proof it's a gaming channel (how many different games
we've seen them cover: one video is weak proof, it can be a reaction or a news piece) × how indie those
games are (≤ 20,000 Steam reviews) × how active they are, with genre fit to our games only as a lift
(0.7 to 1, never 0, so big indie horror and party channels aren't buried). The same order picks which
links the link follower tries first. The dashboard's Email hunt keeps its expected-value order
(`score.py`). Nobody but the user solves the captcha, so revealing is kept for the best few.

## Emails from creators' links

Many creators without a public email on YouTube have one on their Linktree, Beacons or Carrd page or
their own website. After the YouTube part, every hourly run follows up to 150 links
(`python -m creators --links N`, or `python -m creators.sites N` alone), best channels first (the Email hunt's order), from
channels without an email yet:

- links in the description (any `https://` address, and bare link-in-bio addresses like `linktr.ee/name`),
- the About panel's link list, which the API doesn't give; the skill's check reads it and saves it.

Big platforms (YouTube, Twitch, X, Instagram, Discord, Patreon, Ko-fi, shops...) are skipped: they
don't show emails to visitors. On their own website, if the first page has no email, up to two
contact/about pages on the same site are tried. Emails of the host or web tools (privacy@,
wixpress...) are dropped. Each link is followed again after 90 days. Results: `sites` (per link) and
the `site_emails` view (per channel); channels with one are left out of the captcha queue.

Two kinds need no page at all and land in `site_emails` the same way:

- an About link where the creator typed their email instead of a web address (saved as
  `https://name@gmail.com`): taken as the email;
- an email under one of their videos ("Business inquiries: ..."), read from the descriptions the
  collector already gets, kept as a link with source `video` (at most 3 emails per video). Videos saved
  before this were read once with `python -m creators.sites videos [max units]` (1 unit per 50 videos).

## About the emails

Only addresses the creator published in their own channel description are collected, the ones they
put there for business contact. Under GDPR, writing to a published business address one at a
time about something relevant to their channel, with an easy way to say no, is generally fine
(legitimate interest). Adding them to a newsletter without consent is not. The data stays on our
server and isn't shared.

## No way in

`dead_ends.py` keeps the creators there is no address for after everything was checked (About page,
links, video descriptions, a web search), or who asked not to be emailed, with the reason. One with a
`url` can be written to through a form or a message instead, and is counted apart. The Creators page
shows both beside "no way in yet", which is only for the ones still to look at. A mark lasts half a
year (a "please don't" stays) and never hides an address that turns up later.

    python -m creators.dead_ends import < list.json   # [{creator, why, url?, asked?, clear?}]
