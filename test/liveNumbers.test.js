"use strict";

// Live player numbers on the home page (2 Nov 2026).

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadClientScript } = require("../test-utils/loadClientScript");

for (const key of ["WHITELIST_DB_HOST", "WHITELIST_DB_USER", "WHITELIST_DB_NAME", "DB_MODE"]) process.env[key] = "";

const liveNumbersDb = require("../server/lib/liveNumbersDb");

const HTML =
  "<div data-live-numbers hidden>" +
  ["players", "online", "searching", "inMatch"]
    .map((k) => `<div data-live="${k}"><span data-live-value>0</span></div>`)
    .join("") +
  "</div>";

const tick = () => new Promise((r) => setTimeout(r, 20));

function fakeFetch(body) {
  return async () => ({ ok: true, status: 200, json: async () => body });
}

test("with no database the numbers are empty, not an error", async () => {
  const out = await liveNumbersDb.getLiveNumbers();
  assert.deepEqual(out, { players: null, online: null, searching: null, inMatch: null, minuteAt: null, fresh: false });
});

test("the home page shows all four numbers when the host is counting", async () => {
  const window = await loadClientScript("live-numbers.js", {
    html: HTML,
    fetch: fakeFetch({ players: 1234, online: 37, searching: 6, inMatch: 20, fresh: true })
  });
  await tick();
  const doc = window.document;
  assert.equal(doc.querySelector("[data-live-numbers]").hidden, false);
  const value = (k) => doc.querySelector(`[data-live="${k}"] [data-live-value]`).textContent;
  assert.equal(value("players"), "1,234");
  assert.equal(value("online"), "37");
  assert.equal(value("searching"), "6");
  assert.equal(value("inMatch"), "20");
  window.CSLiveNumbers.stop();
});

test("when the host has stopped counting only the total shows", async () => {
  const window = await loadClientScript("live-numbers.js", {
    html: HTML,
    fetch: fakeFetch({ players: 50, online: null, searching: null, inMatch: null, fresh: false })
  });
  await tick();
  const doc = window.document;
  assert.equal(doc.querySelector("[data-live-numbers]").hidden, false);
  assert.equal(doc.querySelector('[data-live="players"]').hidden, false);
  for (const k of ["online", "searching", "inMatch"]) assert.equal(doc.querySelector(`[data-live="${k}"]`).hidden, true, k);
  window.CSLiveNumbers.stop();
});

test("nothing shows when nothing could be read", async () => {
  const window = await loadClientScript("live-numbers.js", {
    html: HTML,
    fetch: fakeFetch({ players: null, online: null, searching: null, inMatch: null, fresh: false })
  });
  await tick();
  assert.equal(window.document.querySelector("[data-live-numbers]").hidden, true);
  window.CSLiveNumbers.stop();
});

test("searching and in a match are hidden when they are 0", async () => {
  const window = await loadClientScript("live-numbers.js", {
    html: HTML,
    fetch: fakeFetch({ players: 700, online: 3, searching: 0, inMatch: 0, fresh: true })
  });
  await tick();
  const doc = window.document;
  assert.equal(doc.querySelector('[data-live="players"]').hidden, false);
  assert.equal(doc.querySelector('[data-live="online"]').hidden, false);
  assert.equal(doc.querySelector('[data-live="searching"]').hidden, true);
  assert.equal(doc.querySelector('[data-live="inMatch"]').hidden, true);
  window.CSLiveNumbers.stop();
});

test("the space is given back when the numbers can't be loaded at all", async () => {
  const window = await loadClientScript("live-numbers.js", {
    html: HTML.replace("data-live-numbers hidden", 'data-live-numbers class="is-loading"'),
    fetch: async () => ({ ok: false, status: 500, json: async () => ({}) })
  });
  await tick();
  const box = window.document.querySelector("[data-live-numbers]");
  assert.equal(box.hidden, true);
  assert.equal(box.classList.contains("is-loading"), false);
  window.CSLiveNumbers.stop();
});
