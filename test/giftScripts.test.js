"use strict";

// The two gift programs run by hand on the VPS: giving a membership as a
// prize, and making the host's key.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { run } = require("../server/scripts/gift-tool");
const { setKey, setLine } = require("../server/scripts/gift-key");

const ME = "76561198000000001";

async function session(typed, over = {}) {
  const said = [];
  const calls = [];
  const logged = [];
  const giftsDb = {
    listGifts: async () => over.gifts || [],
    paidLevels: async () => ({ [ME]: over.paid || "none" }),
    grantGift: async (...a) => {
      calls.push(["give", ...a]);
      if (over.refuse) throw Object.assign(new Error(over.refuse), { giftError: over.refuse });
      return { role: a[1].role, already: Boolean(over.already), state: "running", until: "2027-01-23" };
    },
    revokeGift: async (...a) => {
      calls.push(["back", ...a]);
      return { role: "supporter", already: false, state: "ended" };
    }
  };
  const lines = [...typed];
  await run({
    ask: async () => lines.shift() || "", say: (l) => said.push(l), giftsDb,
    findName: async (id) => (id === ME ? "Test player" : null), log: (l) => logged.push(l)
  });
  return { said: said.join("\n"), calls, logged };
}

test("a gift is given only after YES, in small letters, by staff", async () => {
  const yes = await session(["1", ME, "1", "Christmas-2026", "30", "yes"]);
  assert.deepEqual(yes.calls, [["give", "staff", { ref: "christmas-2026", steamId: ME, role: "supporter", days: 30 }]]);
  assert.equal(yes.logged.length, 1);
  assert.equal((await session(["1", ME, "1", "christmas-2026", "30", "y"])).calls.length, 0);
  assert.equal((await session(["1", ME, "1", "christmas-2026", "400", "YES"])).calls.length, 0);
  assert.equal((await session(["1", "76561198000000009", "", "1"])).calls.length, 0);
});

test("somebody who already pays needs ANYWAY, and a refusal is said in words", async () => {
  assert.equal((await session(["1", ME, "1", "x", "30", "YES"], { paid: "supporter" })).calls.length, 0);
  assert.equal((await session(["1", ME, "1", "x", "30", "ANYWAY", "YES"], { paid: "supporter" })).calls.length, 1);
  assert.equal((await session(["1", ME, "1", "x", "30", "YES"], { paid: "donator" })).calls.length, 1, "a higher gift is worth having");
  const refused = await session(["1", ME, "1", "x", "30", "YES"], { refuse: "chargeback" });
  assert.match(refused.said, /charged back.*Nothing changed/);
  assert.equal(refused.logged.length, 0);
});

test("taking back needs YES too", async () => {
  assert.equal((await session(["2", ME, "x", "no"])).calls.length, 0);
  assert.deepEqual((await session(["2", ME, "x", "YES"])).calls, [["back", "staff", { ref: "x", steamId: ME }]]);
});

test("the key goes in both files, once, and nothing else in them changes", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-gift-key-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = path.join(dir, "env");
  const cfg = path.join(dir, "roles.cfg");
  fs.writeFileSync(env, "DB_API_PORT=3001\r\nGAME_API_TOKEN=pretend\r\nLAST=1");
  fs.writeFileSync(cfg, "# notes\napi_url=x\nhost_api_token=\napi_token=y\n");
  assert.equal(setKey(env, cfg), "made");
  const key = fs.readFileSync(env, "utf8").match(/^HOST_API_TOKEN=([0-9a-f]{64})\r\n$/m)[1];
  assert.equal(fs.readFileSync(env, "utf8"), `DB_API_PORT=3001\r\nGAME_API_TOKEN=pretend\r\nLAST=1\r\nHOST_API_TOKEN=${key}\r\n`);
  assert.equal(fs.readFileSync(cfg, "utf8"), `# notes\napi_url=x\nhost_api_token=${key}\napi_token=y\n`);
  assert.equal(setKey(env, cfg), "same");
  fs.writeFileSync(cfg, "api_url=x\n");
  assert.equal(setKey(env, cfg), "copied");
  assert.match(fs.readFileSync(cfg, "utf8"), new RegExp(`^host_api_token=${key}$`, "m"));
  assert.deepEqual(fs.readdirSync(dir).sort(), ["env", "roles.cfg"]);
});

test("a game server's key is never used as the host's key", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-gift-key-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const same = "a".repeat(40);
  fs.writeFileSync(path.join(dir, "env"), `GAME_API_TOKEN=${same}\nHOST_API_TOKEN=${same}\n`);
  fs.writeFileSync(path.join(dir, "cfg"), "");
  assert.equal(setKey(path.join(dir, "env"), path.join(dir, "cfg")), "made");
  assert.doesNotMatch(fs.readFileSync(path.join(dir, "cfg"), "utf8"), new RegExp(same));
  assert.equal(setLine("A=1", "B", "$&"), "A=1\nB=$&\n");
});
