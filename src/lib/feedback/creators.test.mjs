// Tests for creators.js. Run: node --test src/lib/feedback/creators.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { companyRoute, rosterDomains, noteFlags, pitchNote } from "./creators.js";

// A list where one domain answers for several channels, one creator has two channels on their own
// domain, and the rest are free mail.
const data = {
  creators: [
    { id: "UC1", t: "Big One", e: [["a@screenwavemedia.com", "about", "gold"]] },
    { id: "UC2", t: "Big Two", e: [["b@screenwavemedia.com", "about", "gold"]] },
    { id: "UC3", t: "Big Three", e: [["c@screenwavemedia.com", "about", "gold"]] },
    { id: "UC4", t: "Solo", e: [["hi@gmail.com", "about", "gold"]] },
    { id: "UC5", t: "Brand", e: [["hi@brandofmine.com", "about", "gold"]] },
    { id: "UC6", t: "Brand Clips", e: [["clips@brandofmine.com", "about", "gold"]] },
  ],
};

test("a domain several channels answer at is a company, one or two channels is not", () => {
  const by = rosterDomains(data);
  assert.equal(by.get("screenwavemedia.com"), 3);
  assert.equal(by.get("brandofmine.com"), 2);
  assert.equal(by.get("gmail.com"), undefined);   // free mail is never a roster, however common

  const flagged = data.creators.filter((c) => companyRoute(c, data)).map((c) => c.id);
  assert.deepEqual(flagged, ["UC1", "UC2", "UC3"]);
  assert.equal(companyRoute(data.creators[0], data).channels, 3);
  // the creator with two channels on their own domain is left alone: three is the threshold because
  // two is what a second channel looks like (maxpalaro.com.br and arhn.eu both did)
  assert.equal(companyRoute(data.creators[4], data), null);
  assert.equal(companyRoute(data.creators[3], data), null);
  assert.equal(companyRoute({ id: "UC9", t: "No address", e: [] }, data), null);
});

test("a channel's note is read for the conditions that change where the email goes", () => {
  const d2 = { ...data, notes: {
    UC1: { note: "DO NOT CONTACT ME IF YOUR GAME WAS MADE WITH GENERATIVE AI" },
    UC2: { note: "Sponsored coverage starts at $100." },
    UC3: { note: "Send one key, no embargo." },
  } };
  assert.equal(pitchNote(data.creators[0], d2), "DO NOT CONTACT ME IF YOUR GAME WAS MADE WITH GENERATIVE AI");
  assert.deepEqual(noteFlags(pitchNote(data.creators[0], d2)).map((f) => f.label), ["AI"]);
  assert.deepEqual(noteFlags(pitchNote(data.creators[1], d2)).map((f) => f.label), ["paid only"]);
  assert.deepEqual(noteFlags(pitchNote(data.creators[2], d2)), []);
  assert.equal(pitchNote(data.creators[3], d2), null);
  assert.deepEqual(noteFlags(null), []);
});
