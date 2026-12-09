// Tests for creators.js. Run: node --test src/lib/feedback/creators.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { companyDesk, companyRoute, rosterDomains, noteFlags, pitchNote } from "./creators.js";

// A list where one domain answers for several channels, one creator has two channels on their own
// domain, and the rest are free mail.
const data = {
  creators: [
    { id: "UC1", t: "Big One", e: [["a@roster.example", "about", "gold"]] },
    { id: "UC2", t: "Big Two", e: [["b@roster.example", "about", "gold"]] },
    { id: "UC3", t: "Big Three", e: [["c@roster.example", "about", "gold"]] },
    { id: "UC4", t: "Solo", e: [["hi@gmail.com", "about", "gold"]] },
    { id: "UC5", t: "Brand", e: [["hi@brandofmine.example", "about", "gold"]] },
    { id: "UC6", t: "Brand Clips", e: [["clips@brandofmine.example", "about", "gold"]] },
  ],
};

test("a domain several channels answer at is a company, one or two channels is not", () => {
  const by = rosterDomains(data);
  assert.equal(by.get("roster.example"), 3);
  assert.equal(by.get("brandofmine.example"), 2);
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

// The flag warns about a general desk, not about a company being involved at all.
const roster = {
  creators: [
    // A mailbox named after the channel, one named after the creator's main channel, and two desks.
    { id: "UC1", t: "PlaysEverything", h: "@playseverything", e: [["playseverything@roster.example", "revealed", "platinum"]] },
    { id: "UC2", t: "PlaysEverything Uncut", h: "@playseverythinguncut", e: [["playseverything@mgmt.example", "revealed", "platinum"]] },
    { id: "UC3", t: "Second Channel", h: "@secondchannel", e: [["info@mgmt.example", "links", "gold"]] },
    { id: "UC4", t: "Third Channel", h: "@thirdchannel", e: [["support@merch.example", "links", "gold"]] },
    { id: "UC5", t: "Filler A", e: [["a@roster.example", "links", "gold"]] },
    { id: "UC6", t: "Filler B", e: [["b@roster.example", "links", "gold"]] },
    { id: "UC7", t: "Filler C", e: [["c@mgmt.example", "links", "gold"]] },
    { id: "UC8", t: "Filler D", e: [["d@mgmt.example", "links", "gold"]] },
    { id: "UC9", t: "Filler E", e: [["e@merch.example", "links", "gold"]] },
    { id: "UCA", t: "Filler F", e: [["f@merch.example", "links", "gold"]] },
  ],
};

test("a mailbox naming the creator is not a desk, however shared the domain", () => {
  const by = (id) => roster.creators.find((c) => c.id === id);
  // all four sit on a company domain
  for (const id of ["UC1", "UC2", "UC3", "UC4"]) assert.ok(companyRoute(by(id), roster), id);
  // only the two general desks are flagged
  assert.equal(companyDesk(by("UC1"), roster), null);              // the mailbox names the channel
  assert.equal(companyDesk(by("UC2"), roster), null);              // their main channel's name, on their side channel
  assert.equal(companyDesk(by("UC3"), roster).mailbox, "info");
  assert.equal(companyDesk(by("UC4"), roster).mailbox, "support");
  assert.equal(companyDesk(by("UC3"), roster).channels, 4);   // UC2, UC3, UC7, UC8 share that domain
});
