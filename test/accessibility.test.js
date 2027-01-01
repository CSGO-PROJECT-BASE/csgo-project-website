"use strict";

// Automated accessibility regression coverage - axe-core run against every
// real views/**/*.ejs page, rendered exactly as server/index.js renders it
// (same ejs.renderFile call), via test-utils/renderViewWithAxe.js.
//
// Known, accepted limitation (see that file's header): jsdom has no CSS
// layout engine, so color-contrast and a few other visibility-dependent
// checks can't be reliably evaluated here and come back "incomplete" rather
// than pass/fail - this suite only asserts on genuine, structural
// VIOLATIONS (missing alt text/labels, invalid ARIA, landmark/heading
// issues, duplicate ids, etc.), which axe CAN determine from static markup
// alone. It is real coverage, not a substitute for an occasional manual/
// real-browser contrast check.
//
// The "incomplete" results this suite doesn't fail on are still printed
// per page (not silently discarded) so a genuinely new one is visible in
// CI output rather than invisibly accumulating - three specific ones recur
// across pages and are expected, not bugs: aria-required-children/
// th-has-data-cells on containers/tables JS populates after load (empty at
// server-render time, so axe can't see the list/row structure yet), and
// aria-valid-attr-value on a couple of aria-controls references that DO
// exist elsewhere in the same page but that axe can't fully confirm without
// real layout.

const test = require("node:test");
const assert = require("node:assert/strict");
const { renderViewWithAxe } = require("../test-utils/renderViewWithAxe");

const PUBLIC_PAGES = [
  ["index", {}],
  ["login", {}],
  ["access-denied", {}],
  ["access-denied", { banned: true }],
  ["privacy", {}],
  ["terms", {}],
  ["eula", {}],
  ["news", {}],
  ["guides", {}],
  ["reviews", {}],
  ["features", {}],
  ["help", {}],
  ["not-found", {}],
  ...appealPageStates()
];

// The ban appeal page (11 Dec 2026) in each of the ways it can look.
function appealPageStates() {
  const base = {
    noindex: true,
    discordInvite: "https://discord.gg/your-invite",
    signInUrl: "/auth/steam?redirect=%2Fappeal.html",
    sent: false,
    error: null,
    values: { discordName: "", answer: "", extra: "" },
    maxAnswer: 2000,
    maxExtra: 1000,
    maxDiscord: 40,
    bans: [],
    latest: null,
    nextAllowed: "",
    token: "t0k3n",
    steamId: "76561198000000302",
    steamName: "Player",
    appealSignIn: true
  };
  const ban = { reason: "Cheating", scope: "Everything: the launcher, matches and this website", since: "1 December 2026", ends: "Never (permanent)" };
  const denied = { status: "denied", sentOn: "1 December 2026", decidedOn: "2 December 2026", staffReply: "The demo shows a wallhack." };
  return [
    ["appeal", { ...base, mode: "signin", steamId: "", steamName: "", token: "", appealSignIn: false }],
    ["appeal", { ...base, mode: "form", bans: [ban], error: "Please tell staff a bit more." }],
    ["appeal", { ...base, mode: "waiting", bans: [ban], sent: true, latest: { status: "new", sentOn: "11 December 2026", decidedOn: "", staffReply: "" } }],
    ["appeal", { ...base, mode: "decided", bans: [ban], latest: denied, nextAllowed: "1 January 2027" }],
    ["appeal", { ...base, mode: "notbanned", appealSignIn: false, latest: { ...denied, status: "accepted" } }],
    ["appeal", { ...base, mode: "error" }]
  ];
}

const APP_PAGES = [
  ["pages/app", { active: "app" }],
  ["pages/profile", { active: "profile" }],
  ["pages/friends", { active: "friends" }],
  ["pages/chat", { active: "chat" }],
  ["pages/csdb", { active: "csdb" }],
  ["pages/exchange", { active: "exchange" }],
  ["pages/leaderboard", { active: "leaderboard" }],
  ["pages/matches", { active: "matches" }],
  ["pages/inventory", { active: "inventory" }],
  ["pages/project", { active: "project" }],
  ["pages/admin", { active: "admin", isAdmin: true }],
  [
    "pages/shop",
    {
      active: "shop",
      patreonPageUrl: "https://www.patreon.com/c/your-page/membership",
      cspNonce: "test-nonce"
    }
  ]
];

for (const [viewName, locals] of [...PUBLIC_PAGES, ...APP_PAGES]) {
  test(`${viewName}.ejs has no automated accessibility violations`, async () => {
    const { results } = await renderViewWithAxe(viewName, locals);
    if (results.incomplete.length) {
      console.log(`  (${viewName}: ${results.incomplete.length} incomplete check(s), not asserted on: ${results.incomplete.map((i) => i.id).join(", ")})`);
    }
    if (results.violations.length) {
      const summary = results.violations
        .map((v) => `${v.id} (${v.impact}, ${v.nodes.length} node(s)): ${v.help} - ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`)
        .join("\n  ");
      assert.fail(`${results.violations.length} accessibility violation(s) in ${viewName}.ejs:\n  ${summary}`);
    }
  });
}
