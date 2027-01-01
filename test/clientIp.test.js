// The visitor's real address.

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { clientIp, rateLimitKey } = require("../server/lib/clientIp");

function fakeReq(ip, headers = {}) {
  const lower = {};
  for (const [k, v] of Object.entries(headers)) lower[k.toLowerCase()] = v;
  return { ip, get: (name) => lower[name.toLowerCase()] };
}

test("clientIp uses Cloudflare's CF-Connecting-IP when it is a real address", () => {
  assert.equal(clientIp(fakeReq("172.70.1.1", { "CF-Connecting-IP": "81.2.3.4" })), "81.2.3.4");
  assert.equal(clientIp(fakeReq("172.70.1.1", { "CF-Connecting-IP": "2a00:23c5::1" })), "2a00:23c5::1");
});

test("clientIp falls back to req.ip without the header, or with a junk one", () => {
  assert.equal(clientIp(fakeReq("81.2.3.4")), "81.2.3.4");
  assert.equal(clientIp(fakeReq("81.2.3.4", { "CF-Connecting-IP": "not an address" })), "81.2.3.4");
  assert.equal(clientIp(fakeReq("81.2.3.4", { "CF-Connecting-IP": "" })), "81.2.3.4");
});

test("two players behind the same Cloudflare server get different rate limit keys", () => {
  const a = rateLimitKey(fakeReq("172.70.1.1", { "CF-Connecting-IP": "81.2.3.4" }));
  const b = rateLimitKey(fakeReq("172.70.1.1", { "CF-Connecting-IP": "86.5.6.7" }));
  assert.notEqual(a, b);
});

test("one IPv6 network shares a key, so changing the last part does not dodge the limit", () => {
  const a = rateLimitKey(fakeReq("::1", { "CF-Connecting-IP": "2a00:23c5:1234:5678::1" }));
  const b = rateLimitKey(fakeReq("::1", { "CF-Connecting-IP": "2a00:23c5:1234:5678::99" }));
  assert.equal(a, b);
});

// 10 Nov 2026: the Cloudflare header is only believed when the request really
// came through Cloudflare.
test("clientIp ignores CF-Connecting-IP from an address that is not Cloudflare's", () => {
  assert.equal(clientIp(fakeReq("81.2.3.4", { "CF-Connecting-IP": "9.9.9.9" })), "81.2.3.4");
  assert.equal(clientIp(fakeReq("2a00:23c5::1", { "CF-Connecting-IP": "9.9.9.9" })), "2a00:23c5::1");
  // Just outside Cloudflare's 104.16.0.0/13 and 104.24.0.0/14.
  assert.equal(clientIp(fakeReq("104.28.0.1", { "CF-Connecting-IP": "9.9.9.9" })), "104.28.0.1");
});

test("someone going around Cloudflare cannot dodge the limit by changing the header", () => {
  const a = rateLimitKey(fakeReq("81.2.3.4", { "CF-Connecting-IP": "1.1.1.1" }));
  const b = rateLimitKey(fakeReq("81.2.3.4", { "CF-Connecting-IP": "2.2.2.2" }));
  assert.equal(a, b);
});

test("clientIp believes the header from Cloudflare's IPv4, IPv6 and IPv4-written-as-IPv6 addresses", () => {
  assert.equal(clientIp(fakeReq("162.158.10.20", { "CF-Connecting-IP": "81.2.3.4" })), "81.2.3.4");
  assert.equal(clientIp(fakeReq("2606:4700:10::1", { "CF-Connecting-IP": "81.2.3.4" })), "81.2.3.4");
  assert.equal(clientIp(fakeReq("::ffff:104.16.5.6", { "CF-Connecting-IP": "81.2.3.4" })), "81.2.3.4");
});

test("when the hosting hides the connecting address (local or private), the header is believed as before", () => {
  assert.equal(clientIp(fakeReq("127.0.0.1", { "CF-Connecting-IP": "81.2.3.4" })), "81.2.3.4");
  assert.equal(clientIp(fakeReq("10.0.0.5", { "CF-Connecting-IP": "81.2.3.4" })), "81.2.3.4");
  assert.equal(clientIp(fakeReq("", { "CF-Connecting-IP": "81.2.3.4" })), "81.2.3.4");
});
