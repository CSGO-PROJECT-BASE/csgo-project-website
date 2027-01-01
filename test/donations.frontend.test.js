"use strict";

// Frontend coverage for js/shop.js (18 Nov 2026). The Shop page takes no
// payment: it shows whether the player's Patreon account is linked, which
// membership they hold, and the result of a link they just made.

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadClientScript } = require("../test-utils/loadClientScript");

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0)).then(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

const SHOP_HTML = `<!doctype html><html><body>
  <p id="patreonNotice" hidden></p>
  <p id="patreonLinkBody">Checking</p>
  <a id="patreonLinkBtn" href="/api/patreon/link/start" hidden>Link Patreon</a>
  <button type="button" id="patreonUnlinkBtn" hidden>Unlink Patreon</button>
  <p id="membershipNow">Checking</p>
</body></html>`;

function makeFetch(scenario, calls) {
  return async function fetchMock(url, options) {
    const method = (options && options.method) || "GET";
    calls.push({ url: String(url), method });
    if (url === "/api/patreon/status") {
      if (scenario.statusFails) return { ok: false, json: async () => ({ ok: false }) };
      return { ok: true, json: async () => Object.assign({ ok: true, ready: true }, scenario.status) };
    }
    if (url === "/api/donations/my-roles") {
      return { ok: true, json: async () => Object.assign({ ok: true, role: null, lifetimeRole: null, chargeback: false }, scenario.roles) };
    }
    if (url === "/api/patreon/unlink" && method === "POST") {
      scenario.status = { linked: false };
      scenario.roles = { role: null };
      return { ok: true, json: async () => ({ ok: true }) };
    }
    throw new Error("unmocked fetch: " + method + " " + url);
  };
}

async function loadShop(scenario, url) {
  const calls = [];
  const window = await loadClientScript("shop.js", { html: SHOP_HTML, url: url || "http://localhost/pages/shop.html", fetch: makeFetch(scenario, calls) });
  await flush();
  const byId = (id) => window.document.getElementById(id);
  return { window, calls, byId };
}

test("a player who has not linked sees the Link Patreon button and no Unlink button", async () => {
  const { byId } = await loadShop({ status: { linked: false } });
  assert.equal(byId("patreonLinkBtn").hidden, false);
  assert.equal(byId("patreonUnlinkBtn").hidden, true);
  assert.match(byId("patreonLinkBody").textContent, /Not linked yet/);
  assert.match(byId("membershipNow").textContent, /do not have a membership/);
});

test("when linking is not switched on yet, the button stays hidden and the page says so", async () => {
  const { byId } = await loadShop({ status: { linked: false, ready: false } });
  assert.equal(byId("patreonLinkBtn").hidden, true);
  assert.match(byId("patreonLinkBody").textContent, /not switched on yet/);
});

test("a linked Supporter+ sees their Patreon name, the tier and the next payment date in plain words", async () => {
  const { byId } = await loadShop({
    status: { linked: true, fullName: "Sam Example", role: "supporter", patronStatus: "active_patron", nextChargeDate: "2026-12-18" },
    roles: { role: "supporter" }
  });
  const text = byId("patreonLinkBody").textContent;
  assert.match(text, /Sam Example/);
  assert.match(text, /Supporter\+/);
  assert.match(text, /18 December 2026|December 18, 2026/);  // the PC decides the order
  assert.equal(byId("patreonLinkBtn").hidden, true);
  assert.equal(byId("patreonUnlinkBtn").hidden, false);
  assert.equal(byId("membershipNow").textContent, "You have Supporter+.");
});

test("a linked patron whose payment failed is told why the membership is off", async () => {
  const { byId } = await loadShop({ status: { linked: true, fullName: "Sam Example", role: null, patronStatus: "declined_patron" } });
  assert.match(byId("patreonLinkBody").textContent, /last payment did not go through/);
});

test("a linked account with no membership of ours says so", async () => {
  const { byId } = await loadShop({ status: { linked: true, fullName: null, role: null, patronStatus: null } });
  assert.match(byId("patreonLinkBody").textContent, /do not hold one of our memberships/);
});

test("a lifetime membership bought before Patreon still shows, and says it is for the lifetime of the project", async () => {
  const { byId } = await loadShop({ status: { linked: false }, roles: { role: "donator", lifetimeRole: "donator" } });
  assert.equal(byId("membershipNow").textContent, "You have Supporter for the lifetime of the project.");
});

test("a player with a chargeback is told why they have no membership", async () => {
  const { byId } = await loadShop({ status: { linked: false }, roles: { role: null, chargeback: true } });
  assert.match(byId("membershipNow").textContent, /chargeback/);
});

test("coming back from Patreon shows the result once and tidies the address", async () => {
  const { byId, window } = await loadShop({ status: { linked: true, role: "donator" }, roles: { role: "donator" } }, "http://localhost/pages/shop.html?patreon=linked");
  assert.equal(byId("patreonNotice").hidden, false);
  assert.match(byId("patreonNotice").textContent, /is linked/);
  assert.equal(window.location.search, "");
});

test("an unknown result in the address shows nothing (it is never written into the page)", async () => {
  const { byId } = await loadShop({ status: { linked: false } }, "http://localhost/pages/shop.html?patreon=%3Cscript%3E");
  assert.equal(byId("patreonNotice").hidden, true);
  assert.equal(byId("patreonNotice").textContent, "");
});

test("Unlink asks first; saying no changes nothing", async () => {
  const { byId, window, calls } = await loadShop({ status: { linked: true, role: "donator" }, roles: { role: "donator" } });
  window.confirm = () => false;
  byId("patreonUnlinkBtn").click();
  await flush();
  assert.equal(calls.some((c) => c.url === "/api/patreon/unlink"), false);
});

test("Unlink, once agreed, tells the server and the page goes back to not linked", async () => {
  const { byId, window, calls } = await loadShop({ status: { linked: true, role: "donator" }, roles: { role: "donator" } });
  window.confirm = () => true;
  byId("patreonUnlinkBtn").click();
  await flush();
  await flush();
  assert.equal(calls.filter((c) => c.url === "/api/patreon/unlink" && c.method === "POST").length, 1);
  assert.equal(byId("patreonLinkBtn").hidden, false);
  assert.equal(byId("patreonUnlinkBtn").hidden, true);
  assert.match(byId("membershipNow").textContent, /do not have a membership/);
});

test("if the server cannot be asked, the page says so instead of showing a button that may be wrong", async () => {
  const { byId } = await loadShop({ statusFails: true });
  assert.match(byId("patreonLinkBody").textContent, /could not check/);
  assert.equal(byId("patreonLinkBtn").hidden, true);
  assert.equal(byId("patreonUnlinkBtn").hidden, true);
});
