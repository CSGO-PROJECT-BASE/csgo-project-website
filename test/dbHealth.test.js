"use strict";

// Coverage for server/lib/dbHealth.js's getIntegrationStatus() - pure env-var
// reads, no DB/network needed. Locks in the two token rows the internal DB
// API reports (Discord bot access and game server access, added with the
// supporter roles on 23 Sep 2026 - they replaced the old Discord donations
// webhook row) and confirms neither ever leaks the token itself.

const test = require("node:test");
const assert = require("node:assert/strict");
const dbHealth = require("../server/lib/dbHealth");

function findStatus(label) {
  const statuses = dbHealth.getIntegrationStatus();
  return statuses.find((s) => s.label === label);
}

const ROWS = [
  ["Discord bot access (roles and thank-yous)", "BOT_API_TOKEN"],
  ["Game server access (role drops and daily limit)", "GAME_API_TOKEN"]
];

for (const [label, envName] of ROWS) {
  test(`${label} reports unconfigured when ${envName} is unset`, () => {
    const previous = process.env[envName];
    delete process.env[envName];
    try {
      const status = findStatus(label);
      assert.ok(status, `expected a "${label}" entry in the integration list`);
      assert.equal(status.configured, false);
    } finally {
      if (previous !== undefined) process.env[envName] = previous;
    }
  });

  test(`${label} reports configured when set, without ever exposing the token`, () => {
    const previous = process.env[envName];
    process.env[envName] = "some-secret-token-value";
    try {
      const status = findStatus(label);
      assert.equal(status.configured, true);
      assert.deepEqual(Object.keys(status).sort(), ["configured", "label"]);
    } finally {
      if (previous === undefined) delete process.env[envName];
      else process.env[envName] = previous;
    }
  });
}
