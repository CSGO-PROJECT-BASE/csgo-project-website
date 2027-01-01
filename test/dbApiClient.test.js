"use strict";

// Hermetic tests for server/lib/dbApiClient.js - the website-side half of
// the internal DB API (server/db-api/index.js, see deploy/DB-API-DEPLOY.md).
// No live MySQL or real db-api service needed: these run against a small
// stub HTTP server standing in for it, same "real http.createServer, no
// live backend" style test/server.test.js already uses.

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");

process.env.NODE_ENV = process.env.NODE_ENV || "test";

const { callRpc, getHealth, makeRemoteProxy } = require("../server/lib/dbApiClient.js");

function startStubServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, () => resolve(server));
  });
}

function baseUrlOf(server) {
  return `http://127.0.0.1:${server.address().port}`;
}

test("callRpc sends the expected request shape and returns the result on success", async () => {
  let received = null;
  const server = await startStubServer(async (req, res) => {
    received = { method: req.method, url: req.url, headers: req.headers, body: "" };
    for await (const chunk of req) received.body += chunk;
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ result: { ok: true } }));
  });
  try {
    process.env.DB_API_URL = baseUrlOf(server);
    process.env.DB_API_TOKEN = "test-token";

    const result = await callRpc("whitelistDb", "isWhitelisted", ["76561198000000000"]);

    assert.deepEqual(result, { ok: true });
    assert.equal(received.method, "POST");
    assert.equal(received.url, "/rpc");
    assert.equal(received.headers.authorization, "Bearer test-token");
    assert.equal(received.headers["content-type"], "application/json");
    assert.deepEqual(JSON.parse(received.body), {
      module: "whitelistDb",
      method: "isWhitelisted",
      args: ["76561198000000000"]
    });
  } finally {
    server.close();
    delete process.env.DB_API_URL;
    delete process.env.DB_API_TOKEN;
  }
});

test("callRpc throws with the server's error message on a non-2xx response", async () => {
  const server = await startStubServer((req, res) => {
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: "not_allowed" }));
  });
  try {
    process.env.DB_API_URL = baseUrlOf(server);
    process.env.DB_API_TOKEN = "test-token";

    await assert.rejects(() => callRpc("adminDb", "notARealMethod", []), /not_allowed/);
  } finally {
    server.close();
    delete process.env.DB_API_URL;
    delete process.env.DB_API_TOKEN;
  }
});

test("callRpc throws (not hangs) when the server never responds, within DB_API_TIMEOUT_MS", async () => {
  const server = await startStubServer(() => {
    // Deliberately never calls res.end() - simulates an unreachable/hung
    // db-api service, the scenario DB_API_TIMEOUT_MS exists to bound.
  });
  try {
    process.env.DB_API_URL = baseUrlOf(server);
    process.env.DB_API_TOKEN = "test-token";
    process.env.DB_API_TIMEOUT_MS = "150";

    await assert.rejects(() => callRpc("eloDb", "getLeaderboard", [200]));
  } finally {
    server.close();
    delete process.env.DB_API_URL;
    delete process.env.DB_API_TOKEN;
    delete process.env.DB_API_TIMEOUT_MS;
  }
});

test("callRpc throws a clear error when DB_API_URL/DB_API_TOKEN aren't set", async () => {
  delete process.env.DB_API_URL;
  delete process.env.DB_API_TOKEN;
  await assert.rejects(() => callRpc("adminDb", "isAdmin", ["1"]), /DB_API_URL/);
});

test("getHealth fetches GET /health with the bearer token and returns the parsed body", async () => {
  let received = null;
  const server = await startStubServer((req, res) => {
    received = { method: req.method, url: req.url, authorization: req.headers.authorization };
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ pools: [{ label: "Whitelist / Read DB", ok: true }] }));
  });
  try {
    process.env.DB_API_URL = baseUrlOf(server);
    process.env.DB_API_TOKEN = "test-token";

    const body = await getHealth();

    assert.equal(received.method, "GET");
    assert.equal(received.url, "/health");
    assert.equal(received.authorization, "Bearer test-token");
    assert.deepEqual(body.pools, [{ label: "Whitelist / Read DB", ok: true }]);
  } finally {
    server.close();
    delete process.env.DB_API_URL;
    delete process.env.DB_API_TOKEN;
  }
});

test("makeRemoteProxy proxies listed methods over RPC and passes pure exports through unchanged", async () => {
  const calls = [];
  const server = await startStubServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    calls.push(JSON.parse(body));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ result: "proxied" }));
  });
  try {
    process.env.DB_API_URL = baseUrlOf(server);
    process.env.DB_API_TOKEN = "test-token";

    const localExports = {
      listItems: () => "should never run in remote mode",
      RARITY_SLUGS: ["consumer", "industrial"],
      MAX_PER_PAGE: 60
    };
    const proxy = makeRemoteProxy("skinsDb", localExports, ["listItems"]);

    // Pure, non-listed exports pass through completely unchanged (same
    // reference even, not just an equal value) - no network call for these.
    assert.equal(proxy.RARITY_SLUGS, localExports.RARITY_SLUGS);
    assert.equal(proxy.MAX_PER_PAGE, 60);

    const result = await proxy.listItems({ page: 1 });
    assert.equal(result, "proxied");
    assert.deepEqual(calls[0], { module: "skinsDb", method: "listItems", args: [{ page: 1 }] });
  } finally {
    server.close();
    delete process.env.DB_API_URL;
    delete process.env.DB_API_TOKEN;
  }
});
