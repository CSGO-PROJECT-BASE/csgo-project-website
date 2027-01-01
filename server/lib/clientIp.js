// The visitor's real internet address behind Cloudflare, for the limits.

"use strict";

const net = require("net");
const { ipKeyGenerator } = require("express-rate-limit");

// The player's real internet address, for the rate limits.
//
// When the site runs behind Cloudflare, every request reaches us from one of
// Cloudflare's own addresses, so req.ip is Cloudflare's address and not the
// player's. Every player coming through the same Cloudflare server then
// shared one rate limit: 30 sign-in attempts per 15 minutes between all of
// them, which is how people ended up "not able to log in at all" at busy
// times. Cloudflare puts the player's real address in CF-Connecting-IP, so
// that is used when it is there and looks like an address.
//
// 10 Nov 2026: the header is only believed when the request really came
// through Cloudflare, that is when the address that connected (req.ip, as
// the hosting's own proxy reports it - "trust proxy" in server/index.js) is
// one of Cloudflare's published addresses below. Before this, someone going
// around Cloudflare could put a different made-up address in the header on
// every request and never be rate limited.
//
// When the connecting address is a local or private one (the hosting's own
// proxy did not pass the real one on), there is no way to tell, so the
// header is still believed there, exactly as before. That keeps every player
// from sharing one rate limit if the hosting ever hides the address.
// The header is never used for anything else (not for logs of who did what,
// not for bans).
//
// Cloudflare's address list, from https://www.cloudflare.com/ips/ (checked
// 10 Nov 2026). It rarely changes; if Cloudflare ever adds a range, add it
// here.
const CLOUDFLARE_RANGES = [
  ["173.245.48.0", 20, "ipv4"],
  ["103.21.244.0", 22, "ipv4"],
  ["103.22.200.0", 22, "ipv4"],
  ["103.31.4.0", 22, "ipv4"],
  ["141.101.64.0", 18, "ipv4"],
  ["108.162.192.0", 18, "ipv4"],
  ["190.93.240.0", 20, "ipv4"],
  ["188.114.96.0", 20, "ipv4"],
  ["197.234.240.0", 22, "ipv4"],
  ["198.41.128.0", 17, "ipv4"],
  ["162.158.0.0", 15, "ipv4"],
  ["104.16.0.0", 13, "ipv4"],
  ["104.24.0.0", 14, "ipv4"],
  ["172.64.0.0", 13, "ipv4"],
  ["131.0.72.0", 22, "ipv4"],
  ["2400:cb00::", 32, "ipv6"],
  ["2606:4700::", 32, "ipv6"],
  ["2803:f800::", 32, "ipv6"],
  ["2405:b500::", 32, "ipv6"],
  ["2405:8100::", 32, "ipv6"],
  ["2a06:98c0::", 29, "ipv6"],
  ["2c0f:f248::", 32, "ipv6"]
];

// Addresses that mean "the request came from the hosting's own machine or
// network", where the real connecting address cannot be seen.
const LOCAL_RANGES = [
  ["127.0.0.0", 8, "ipv4"],
  ["10.0.0.0", 8, "ipv4"],
  ["172.16.0.0", 12, "ipv4"],
  ["192.168.0.0", 16, "ipv4"],
  ["::1", 128, "ipv6"],
  ["fc00::", 7, "ipv6"]
];

function makeList(ranges) {
  const list = new net.BlockList();
  for (const [address, prefix, type] of ranges) list.addSubnet(address, prefix, type);
  return list;
}
const cloudflareList = makeList(CLOUDFLARE_RANGES);
const localList = makeList(LOCAL_RANGES);

// "::ffff:1.2.3.4" (an IPv4 address written the IPv6 way) -> "1.2.3.4".
function plainAddress(ip) {
  const text = String(ip || "").trim();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(text);
  return mapped ? mapped[1] : text;
}

function inList(list, ip) {
  const type = net.isIP(ip);
  if (!type) return false;
  return list.check(ip, type === 6 ? "ipv6" : "ipv4");
}

// Did this request reach us through Cloudflare (or can we not tell)?
function cameThroughCloudflare(connectingIp) {
  const ip = plainAddress(connectingIp);
  if (!ip) return true; // nothing to check against: same as before
  return inList(cloudflareList, ip) || inList(localList, ip);
}

function clientIp(req) {
  const fromCloudflare = String(req.get("cf-connecting-ip") || "").trim();
  if (fromCloudflare && net.isIP(fromCloudflare) && cameThroughCloudflare(req.ip)) {
    return fromCloudflare;
  }
  return req.ip || "";
}

// The key for express-rate-limit. ipKeyGenerator groups an IPv6 address by
// its network, so one person cannot dodge the limit by changing the last part
// of their address.
function rateLimitKey(req) {
  return ipKeyGenerator(clientIp(req));
}

module.exports = { clientIp, rateLimitKey, cameThroughCloudflare };
