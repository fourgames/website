<script setup>
import { onMounted, ref } from "vue";
import I18nT from "@/components/ui/I18nT.vue";
import { SITE } from "@/data/site.js";
import { useI18n } from "@/i18n/index.js";

// One sentence of the privacy policy, with its links: {email}, {imy}, {discord}, {dbip} and {yourData}
// render as links wherever a translation puts them. {controller} is the one piece that isn't a link:
// the firma's legal name, organisationsnummer and address from SITE.privacy.controller, so the
// details are written once instead of in every translation.
defineProps({ keypath: { type: String, required: true } });

const { t, path } = useI18n();
// Joined only in the browser, after hydration: the prerendered HTML (what scrapers read) has a
// plain "our email address" instead, and people see the real link a moment later.
const email = ref(null);
onMounted(() => (email.value = `${SITE.privacy.emailUser}@${SITE.privacy.emailDomain}`));

// The trading name alone until the details are filled in, so the page never shows a blank or a
// half-written address.
const { legalName, orgNumber, address } = SITE.privacy.controller;
const controller = [legalName, orgNumber && `org.nr ${orgNumber}`, address].filter(Boolean).join(", ") || SITE.name;
</script>

<template>
	<I18nT :keypath="keypath">
		<template #email>
			<a v-if="email" :href="`mailto:${email}`" class="link">{{ email }}</a>
			<span v-else>{{ t("privacy.emailHidden") }}</span>
		</template>
		<template #imy>
			<a href="https://www.imy.se/en/" target="_blank" rel="noopener noreferrer" class="link"
				>{{ t("privacy.imy") }}<span class="sr-only"> {{ t("a11y.newTab") }}</span></a
			>
		</template>
		<template #discord>
			<a :href="SITE.links.discord" target="_blank" rel="noopener noreferrer" class="link"
				>{{ SITE.links.discord.replace(/^https:\/\//, "") }}<span class="sr-only"> {{ t("a11y.newTab") }}</span></a
			>
		</template>
		<template #dbip>
			<a href="https://db-ip.com" target="_blank" rel="noopener noreferrer" class="link"
				>db-ip.com<span class="sr-only"> {{ t("a11y.newTab") }}</span></a
			>
		</template>
		<template #controller>{{ controller }}</template>
		<template #yourData>
			<a :href="path('/privacy#your-data')" class="link">{{ t("privacy.data.title") }}</a>
		</template>
	</I18nT>
</template>
