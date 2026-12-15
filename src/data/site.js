// Site-wide constants. Plain ESM (no "@/" imports): scripts/fetch-data.mjs imports this too.

export const SITE = {
	name: "Four Games",
	url: "https://fourgames.se",
	// The tagline and hero copy are translated, so they live in src/i18n/messages (site, hero).
	links: {
		// The short link (the server's Caddy redirects it to the invite, server/Caddyfile).
		discord: "https://discord.fourgames.se",
		// The invite itself: feedback/community.py reads member counts from its code.
		discordInvite: "https://discord.gg/bQTPTc5Qrt",
		youtube: "https://www.youtube.com/@FourGamesAB",
		youtubeJoin: "https://www.youtube.com/@FourGamesAB/join",
		youtubeSubscribe: "https://www.youtube.com/@FourGamesAB?sub_confirmation=1",
		github: "https://github.com/fourgames",
		steam: "https://store.steampowered.com/publisher/fourgamesab",
		x: "https://x.com/FourGamesAB",
		instagram: "https://www.instagram.com/fourgamesab/",
		tiktok: "https://www.tiktok.com/@fourgamesab",
		bluesky: "https://bsky.app/profile/fourgamesab.bsky.social",
		twitch: "https://www.twitch.tv/fourgamesab",
		itchio: "https://fourgamesab.itch.io",
		mastodon: "https://mastodon.gamedev.place/@fourgamesab",
		issues: "https://github.com/fourgames/website/issues/new",
	},
	youtube: {
		handle: "@FourGamesAB",
		channelId: "UCGf6yX8yYzo1FBzhmKhFduA",
		// Featured "Most popular" video when there's no YOUTUBE_API_KEY (the keyless feed only sees the
		// 15 newest uploads). With a key, the build finds the true most popular video by itself.
		popularFallbackId: "bR0v-yoZYZA",
	},
	steam: {
		// The build discovers our app IDs from the public store search, filtered by these names.
		// Both are queried and the results merged, so co-published titles are picked up too.
		publisher: "Four Games",
		developer: "Four Games",
	},
	discord: {
		guildId: "1084592623819444365",
	},
	github: {
		org: "fourgames",
		// Repos to hide from the Open Source page (dot-repos like .github are always hidden).
		exclude: [],
	},
	// The contact form's backend on our server (server/contact): it mails each message to support@.
	contact: "https://api.fourgames.se/contact",
	// The fan mailing list's signup in the footer (server/news): double opt-in by email.
	news: "https://api.fourgames.se/news",
	// The privacy page (/privacy): who to write to, and the player-data API it signs in to with Steam
	// (server/gamedata, see server/gamedata/SPEC.md). The page calls it from the browser, with a cookie.
	// The address is kept in two parts and only joined in the browser (PolicyText.vue), so it's never
	// whole in the prerendered HTML or the bundle, where scrapers look. Everything else goes through
	// the contact form, so no other address is shown anywhere.
	privacy: {
		emailUser: "privacy",
		emailDomain: "fourgames.se",
		// The data controller, named in the privacy policy wherever a translation puts {controller}.
		// All three are deliberately empty, and meant to stay that way: the policy then names the firma
		// ("Four Games, a sole trader (enskild firma) in Sweden") with the e-mail and Discord as contact,
		// which is what the GDPR asks for — art. 13(1)(a) wants the controller's identity and contact
		// details, not a postal address. "Four Games" is a registered firma name, so Bolagsverket's
		// public register maps it to a person for anyone who needs that.
		// Only lag om elektronisk handel wants a geographic address and an organisationsnummer, and for
		// an enskild firma that number IS the owner's personnummer, so neither is published here.
		// If they ever are: a box or c/o address, never a home address. This page is public and scraped.
		controller: {
			legalName: "",
			orgNumber: "",
			address: "",
		},
	},
	gamedata: "https://api.fourgames.se/gamedata/v1",
	// The server's public status page; the privacy page links it when the API doesn't answer.
	status: "https://status.fourgames.se",
};

export const SOCIALS = [
	{ label: "YouTube", icon: "youtube", href: SITE.links.youtube },
	{ label: "Discord", icon: "discord", href: SITE.links.discord },
	{ label: "GitHub", icon: "github", href: SITE.links.github },
	{ label: "Steam", icon: "steam", href: SITE.links.steam },
	{ label: "itch.io", icon: "itchio", href: SITE.links.itchio },
	{ label: "X", icon: "x", href: SITE.links.x },
	{ label: "Bluesky", icon: "bluesky", href: SITE.links.bluesky },
	{ label: "Mastodon", icon: "mastodon", href: SITE.links.mastodon },
	{ label: "Instagram", icon: "instagram", href: SITE.links.instagram },
	{ label: "TikTok", icon: "tiktok", href: SITE.links.tiktok },
	{ label: "Twitch", icon: "twitch", href: SITE.links.twitch },
];
