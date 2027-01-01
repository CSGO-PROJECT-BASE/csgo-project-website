"use strict";

// Coverage for server/lib/profileDb.js's upsertAbout sanitization - the
// self-reported age/favoriteMap/playStyle fields are public (shown on a
// player's profile to anyone), so the boundary checks here are the only
// thing stopping a garbage or out-of-range value (a negative age, a
// thousand-character "favorite map") from being stored and displayed.
// Tested through the real upsertAbout() (black-box, same mocked-pool
// technique as the other *Db.test.js files), not by exporting the
// internal sanitize helpers.

const test = require("node:test");
const assert = require("node:assert/strict");

const writeDbPath = require.resolve("../server/lib/writeDb");

/** @type {{sql: string, params: unknown[]}[]} */
let calls;

require.cache[writeDbPath] = {
  id: writeDbPath,
  filename: writeDbPath,
  loaded: true,
  exports: {
    isConfigured: () => true,
    getPool: () => ({
      query: async (sql, params) => {
        calls.push({ sql, params });
        return [{ affectedRows: 1 }];
      }
    })
  }
};

const profileDb = require("../server/lib/profileDb");

test.beforeEach(() => {
  calls = [];
});

test("an age is never stored, whatever is sent (22 Dec 2026: the profile no longer asks)", async () => {
  await profileDb.upsertAbout("76561198000000001", { age: 25, favoriteMap: "de_mirage", playStyle: "Rifler" });
  assert.doesNotMatch(calls[0].sql, /\bage\b/);
  assert.deepEqual(calls[0].params.slice(0, 3), ["76561198000000001", "de_mirage", "Rifler"]);
});

test("free-text fields are trimmed and capped at 32 characters, never stored longer", async () => {
  const longText = "x".repeat(500);
  await profileDb.upsertAbout("76561198000000001", { favoriteMap: "  de_dust2  ", playStyle: longText });
  assert.equal(calls[0].params[1], "de_dust2");
  assert.equal(calls[0].params[2].length, 32);
});
