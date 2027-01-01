"use strict";

// server/lib/patreon.js: the parts that decide who gets a membership.
// Nothing here talks to Patreon. The documents below are shaped the way
// Patreon's API version 2 sends them (JSON:API: "data", "relationships",
// "included").

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");

const patreon = require("../server/lib/patreon");

const TIER_FREE = { type: "tier", id: "100", attributes: { title: "Free", amount_cents: 0 } };
const TIER_SUPPORTER = { type: "tier", id: "101", attributes: { title: "Supporter", amount_cents: 400 } };
const TIER_PLUS = { type: "tier", id: "102", attributes: { title: "Supporter+", amount_cents: 800 } };

function memberDoc({ tiers = [], status = "active_patron", cents = 0, userId = "55501234", campaignId = "9001", name = "Sam Example" } = {}) {
  return {
    data: {
      type: "member",
      id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      attributes: {
        full_name: name,
        patron_status: status,
        currently_entitled_amount_cents: cents,
        last_charge_status: "Paid",
        next_charge_date: "2026-12-18T00:00:00.000+00:00"
      },
      relationships: {
        user: { data: { type: "user", id: userId } },
        campaign: { data: { type: "campaign", id: campaignId } },
        currently_entitled_tiers: { data: tiers.map((t) => ({ type: "tier", id: t.id })) }
      }
    },
    included: [{ type: "user", id: userId, attributes: { full_name: name } }, { type: "campaign", id: campaignId, attributes: {} }, ...tiers]
  };
}

// ---- the webhook signature -------------------------------------------------

test("a webhook signed with the right secret is accepted", () => {
  const body = Buffer.from(JSON.stringify(memberDoc({ tiers: [TIER_SUPPORTER], cents: 400 })));
  const signature = crypto.createHmac("md5", "the-secret").update(body).digest("hex");
  assert.equal(patreon.verifyWebhookSignature(body, signature, "the-secret"), true);
  assert.equal(patreon.verifyWebhookSignature(body, signature.toUpperCase(), "the-secret"), true);
});

test("a webhook is refused when the body was changed, the secret is wrong, or the signature is missing or malformed", () => {
  const body = Buffer.from('{"data":{"type":"member"}}');
  const signature = crypto.createHmac("md5", "the-secret").update(body).digest("hex");
  assert.equal(patreon.verifyWebhookSignature(Buffer.from('{"data":{"type":"member" }}'), signature, "the-secret"), false);
  assert.equal(patreon.verifyWebhookSignature(body, signature, "another-secret"), false);
  assert.equal(patreon.verifyWebhookSignature(body, "", "the-secret"), false);
  assert.equal(patreon.verifyWebhookSignature(body, undefined, "the-secret"), false);
  assert.equal(patreon.verifyWebhookSignature(body, "not-hex-at-all-not-hex-at-all-xx", "the-secret"), false);
  assert.equal(patreon.verifyWebhookSignature(body, signature.slice(0, 20), "the-secret"), false);
});

test("an unset secret never makes a webhook valid", () => {
  const body = Buffer.from("{}");
  const signedWithNothing = crypto.createHmac("md5", "").update(body).digest("hex");
  assert.equal(patreon.verifyWebhookSignature(body, signedWithNothing, ""), false);
  assert.equal(patreon.verifyWebhookSignature(body, signedWithNothing, undefined), false);
});

test("the signature is checked against the raw bytes, so a parsed body is refused", () => {
  assert.equal(patreon.verifyWebhookSignature({ data: {} }, "abc", "the-secret"), false);
  assert.equal(patreon.verifyWebhookSignature("{}", "abc", "the-secret"), false);
});

// ---- which tier is which ---------------------------------------------------

test("tier names decide the membership: Supporter+ is the higher one and wins when both are held", () => {
  assert.equal(patreon.roleForEntitlement(["Supporter"], 400), "donator");
  assert.equal(patreon.roleForEntitlement(["Supporter+"], 800), "supporter");
  assert.equal(patreon.roleForEntitlement(["Supporter", "Supporter+"], 800), "supporter");
  assert.equal(patreon.roleForEntitlement([" supporter + "], 800), "supporter");
});

test("the name wins over the amount (a Supporter paying extra is still a Supporter)", () => {
  assert.equal(patreon.roleForEntitlement(["Supporter"], 2000), "donator");
});

test("a tier with a name we do not know falls back to the amount, and a free tier gives nothing", () => {
  assert.equal(patreon.roleForEntitlement(["Renamed tier"], 800), "supporter");
  assert.equal(patreon.roleForEntitlement(["Renamed tier"], 400), "donator");
  assert.equal(patreon.roleForEntitlement(["Free"], 0), null);
  assert.equal(patreon.roleForEntitlement([], 399), null);
});

// ---- reading a webhook -----------------------------------------------------

test("a webhook for a paying Supporter+ gives the patron, the tier, the next payment date and the campaign", () => {
  const facts = patreon.parseWebhookMember(memberDoc({ tiers: [TIER_PLUS], cents: 800 }));
  assert.deepEqual(facts, {
    patreonUserId: "55501234",
    memberId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
    fullName: "Sam Example",
    role: "supporter",
    patronStatus: "active_patron",
    lastChargeStatus: "Paid",
    nextChargeDate: "2026-12-18",
    amountCents: 800,
    campaignId: "9001"
  });
});

test("a member who holds no tier has no membership, however much the body says they once paid", () => {
  const facts = patreon.parseWebhookMember(memberDoc({ tiers: [], status: "former_patron", cents: 800 }));
  assert.equal(facts.role, null);
});

test("a former patron has no membership even if a tier is still listed", () => {
  const facts = patreon.parseWebhookMember(memberDoc({ tiers: [TIER_PLUS], status: "former_patron", cents: 800 }));
  assert.equal(facts.role, null);
});

test("a free member (Patreon's free tier) has no membership", () => {
  const facts = patreon.parseWebhookMember(memberDoc({ tiers: [TIER_FREE], status: null, cents: 0 }));
  assert.equal(facts.role, null);
});

test("a body that is not a member, or names no patron, is not read as one", () => {
  assert.equal(patreon.parseWebhookMember(null), null);
  assert.equal(patreon.parseWebhookMember({ data: { type: "post", id: "1" } }), null);
  const noUser = memberDoc({ tiers: [TIER_SUPPORTER], cents: 400 });
  delete noUser.data.relationships.user;
  assert.equal(patreon.parseWebhookMember(noUser), null);
  assert.equal(patreon.parseWebhookMember(memberDoc({ tiers: [TIER_SUPPORTER], userId: "12; DROP TABLE" })), null);
});

// ---- reading "who is signing in" -------------------------------------------

function identityDoc(members) {
  const included = [];
  const refs = [];
  members.forEach((m, i) => {
    const id = `member-${i}`;
    refs.push({ type: "member", id });
    included.push({
      type: "member",
      id,
      attributes: { patron_status: m.status || "active_patron", currently_entitled_amount_cents: m.cents || 0, last_charge_status: "Paid", next_charge_date: "2026-12-01T00:00:00.000+00:00" },
      relationships: {
        campaign: { data: { type: "campaign", id: m.campaignId } },
        currently_entitled_tiers: { data: (m.tiers || []).map((t) => ({ type: "tier", id: t.id })) }
      }
    });
    for (const t of m.tiers || []) included.push(t);
  });
  return { data: { type: "user", id: "55501234", attributes: { full_name: "Sam Example" }, relationships: { memberships: { data: refs } } }, included };
}

test("signing in as a Supporter names the patron and the tier", () => {
  const who = patreon.parseIdentity(identityDoc([{ campaignId: "9001", tiers: [TIER_SUPPORTER], cents: 400 }]), "9001");
  assert.equal(who.patreonUserId, "55501234");
  assert.equal(who.fullName, "Sam Example");
  assert.equal(who.member.role, "donator");
  assert.equal(who.member.nextChargeDate, "2026-12-01");
});

test("signing in with no membership still names the patron, with nothing to switch on", () => {
  const who = patreon.parseIdentity(identityDoc([]), "9001");
  assert.equal(who.patreonUserId, "55501234");
  assert.equal(who.member, null);
});

test("a membership of somebody else's Patreon page never counts when our campaign number is set", () => {
  const other = { type: "tier", id: "900", attributes: { title: "Supporter+", amount_cents: 5000 } };
  const who = patreon.parseIdentity(identityDoc([{ campaignId: "4242", tiers: [other], cents: 5000 }]), "9001");
  assert.equal(who.member, null);
});

test("an answer that names no user is an error, not an empty patron", () => {
  assert.throws(() => patreon.parseIdentity({ data: { type: "member", id: "1" } }, ""));
  assert.throws(() => patreon.parseIdentity({}, ""));
});

// ---- the sign-in address ---------------------------------------------------

test("the Patreon sign-in address carries our client, where to come back to, the two permissions and the state", () => {
  const before = { ...process.env };
  process.env.PATREON_CLIENT_ID = "client-abc";
  process.env.PATREON_CLIENT_SECRET = "secret-abc";
  process.env.PATREON_REDIRECT_URI = "https://example.com/api/patreon/link/callback";
  try {
    assert.equal(patreon.isLinkConfigured(), true);
    const url = new URL(patreon.buildAuthorizeUrl("state-123"));
    assert.equal(url.origin + url.pathname, "https://www.patreon.com/oauth2/authorize");
    assert.equal(url.searchParams.get("response_type"), "code");
    assert.equal(url.searchParams.get("client_id"), "client-abc");
    assert.equal(url.searchParams.get("redirect_uri"), "https://example.com/api/patreon/link/callback");
    assert.equal(url.searchParams.get("scope"), "identity identity.memberships");
    assert.equal(url.searchParams.get("state"), "state-123");
    assert.doesNotMatch(url.toString(), /secret-abc/);
  } finally {
    for (const key of ["PATREON_CLIENT_ID", "PATREON_CLIENT_SECRET", "PATREON_REDIRECT_URI"]) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  }
});

test("linking is off until all three settings are there", () => {
  const before = { ...process.env };
  delete process.env.PATREON_CLIENT_ID;
  delete process.env.PATREON_CLIENT_SECRET;
  delete process.env.PATREON_REDIRECT_URI;
  try {
    assert.equal(patreon.isLinkConfigured(), false);
    process.env.PATREON_CLIENT_ID = "a";
    process.env.PATREON_CLIENT_SECRET = "b";
    assert.equal(patreon.isLinkConfigured(), false);
  } finally {
    for (const key of ["PATREON_CLIENT_ID", "PATREON_CLIENT_SECRET", "PATREON_REDIRECT_URI"]) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  }
});

// ---- pulling the whole member list -----------------------------------------

function listDoc(members, next) {
  const included = [];
  const data = members.map((m, i) => {
    const rel = { user: { data: { type: "user", id: m.userId } } };
    if (m.tiers !== undefined) rel.currently_entitled_tiers = { data: m.tiers.map((t) => ({ type: "tier", id: t.id })) };
    for (const t of m.tiers || []) included.push(t);
    included.push({ type: "user", id: m.userId, attributes: { full_name: m.name || "Somebody" } });
    return {
      type: "member",
      id: `member-${i}`,
      attributes: { full_name: m.name || "Somebody", patron_status: m.status === undefined ? "active_patron" : m.status, currently_entitled_amount_cents: m.cents || 0, last_charge_status: "Paid", next_charge_date: "2026-12-01T00:00:00.000+00:00" },
      relationships: rel
    };
  });
  const doc = { data, included, meta: { pagination: { total: members.length, cursors: { next: next || null } } } };
  return doc;
}

test("a page of the member list gives each patron, their tier, and where the next page starts", () => {
  const page = patreon.parseMemberList(
    listDoc(
      [
        { userId: "111", tiers: [TIER_SUPPORTER], cents: 400, name: "A" },
        { userId: "222", tiers: [TIER_PLUS], cents: 800, name: "B" },
        { userId: "333", tiers: [], status: "former_patron", name: "C" },
        { userId: "444", tiers: [TIER_FREE], status: null, name: "D" }
      ],
      "cursor-2"
    ),
    "9001"
  );
  assert.equal(page.next, "cursor-2");
  assert.deepEqual(page.members.map((m) => [m.patreonUserId, m.role, m.known, m.campaignId]), [
    ["111", "donator", true, "9001"],
    ["222", "supporter", true, "9001"],
    ["333", null, true, "9001"],
    ["444", null, true, "9001"]
  ]);
});

test("the last page of the member list has no next page", () => {
  assert.equal(patreon.parseMemberList(listDoc([{ userId: "111", tiers: [TIER_SUPPORTER], cents: 400 }]), "9001").next, null);
  assert.equal(patreon.parseMemberList({ data: [] }, "9001").next, null);
});

test("an answer that is not a member list is an error, never an empty list", () => {
  assert.throws(() => patreon.parseMemberList({ errors: [{ status: "500" }] }, "9001"));
  assert.throws(() => patreon.parseMemberList(null, "9001"));
});

test("a member whose tiers the list does not state is marked as not known", () => {
  const page = patreon.parseMemberList(listDoc([{ userId: "111", cents: 0 }]), "9001");
  assert.equal(page.members[0].known, false);
  assert.equal(page.members[0].role, null);
});

const kept = (id, role) => ({ patreonUserId: id, role, patronStatus: "active_patron", lastChargeStatus: "Paid", nextChargeDate: "2026-12-01", amountCents: role === "supporter" ? 800 : role ? 400 : 0 });
const seen = (id, role, extra) => Object.assign({ ...kept(id, role), known: true }, extra);

test("a pull saves a new member, a changed tier and a member who left, and leaves the unchanged alone", () => {
  const plan = patreon.planReconcile({
    current: [kept("1", "donator"), kept("2", "donator"), kept("3", "supporter")],
    listed: [
      seen("1", "donator"),
      seen("2", "supporter"),
      seen("3", null, { patronStatus: "former_patron", amountCents: 0 }),
      seen("4", "donator")
    ]
  });
  assert.deepEqual(plan.save.map((m) => m.patreonUserId), ["2", "3", "4"]);
  assert.equal(plan.skipped, 0);
});

test("a pull never takes a membership away on an unclear answer", () => {
  const plan = patreon.planReconcile({
    current: [kept("1", "supporter")],
    listed: [seen("1", null, { known: false })]
  });
  assert.deepEqual(plan.save, []);
  assert.equal(plan.skipped, 1);
});

test("a pull still grants a tier that is named even if the rest of the answer is thin", () => {
  const plan = patreon.planReconcile({ current: [], listed: [seen("9", "donator", { known: false })] });
  assert.deepEqual(plan.save.map((m) => m.patreonUserId), ["9"]);
});

test("a patron listed twice is only handled once", () => {
  const plan = patreon.planReconcile({ current: [], listed: [seen("9", "donator"), seen("9", "supporter")] });
  assert.equal(plan.save.length, 1);
});

test("the member list address asks for the tiers and the patron, 200 at a time, and carries the page marker", () => {
  const url = new URL(patreon.membersUrl("9001", "abc"));
  assert.equal(url.origin + url.pathname, "https://www.patreon.com/api/oauth2/v2/campaigns/9001/members");
  assert.equal(url.searchParams.get("include"), "currently_entitled_tiers,user");
  assert.equal(url.searchParams.get("page[cursor]"), "abc");
  assert.equal(new URL(patreon.membersUrl("9001")).searchParams.get("page[cursor]"), null);
});

// ---- since when, and whether it costs anything (24 Dec 2026) ---------------

test("the member list says since when somebody pays and whether it is free, and silence changes nothing", () => {
  const doc = memberDoc({ tiers: [TIER_PLUS], cents: 800 });
  const list = (extra) => patreon.parseMemberList(
    { data: [{ ...doc.data, attributes: { ...doc.data.attributes, ...extra } }], included: doc.included, meta: {} }, "9001").members[0];
  const paying = list({ pledge_relationship_start: "2026-12-01T10:00:00.000+00:00", is_gifted: false, is_free_trial: false });
  assert.equal(paying.pledgeStart, Date.parse("2026-12-01T10:00:00Z") / 1000);
  assert.equal(paying.notPaying, false);
  assert.equal(list({ is_gifted: true }).notPaying, true);
  assert.equal(list({ is_free_trial: true }).notPaying, true);
  const silent = list({});
  assert.equal("pledgeStart" in silent, false);
  assert.equal("notPaying" in silent, false);

  const fields = new URL(patreon.membersUrl("9001")).searchParams.get("fields[member]").split(",");
  for (const name of ["pledge_relationship_start", "is_gifted", "is_free_trial"]) assert.ok(fields.includes(name), name);

  // Without the new columns the database does not know them: no endless saving.
  const old = { patreonUserId: silent.patreonUserId, role: silent.role, patronStatus: silent.patronStatus,
    lastChargeStatus: silent.lastChargeStatus, nextChargeDate: silent.nextChargeDate, amountCents: silent.amountCents };
  assert.equal(patreon.planReconcile({ current: [old], listed: [paying] }).save.length, 0);
  assert.equal(patreon.planReconcile({ current: [{ ...old, pledgeStart: null, notPaying: null }], listed: [paying] }).save.length, 1);
  assert.equal(patreon.planReconcile({ current: [{ ...old, pledgeStart: paying.pledgeStart, notPaying: false }], listed: [silent] }).save.length, 0);
});
