// Site map, own addresses, robots.

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const fs = require("node:fs");
const path = require("node:path");

process.env.NODE_ENV = process.env.NODE_ENV || "test";
for (const key of ["WHITELIST_DB_HOST", "WRITE_DB_HOST", "SESSION_DB_HOST", "SESSION_STORE"]) process.env[key] = "";
const { PUBLIC_PAGES, oneAddress, siteFacts } = require("../server/lib/searchEngines");
const app = require("../server/index.js");

let server;
let baseUrl;
test.before(async () => {
  server = http.createServer(app);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server.close());

const pick = (html, pattern) => (html.match(pattern) || [])[1];

test("every public page has its own title, description, one heading and one address", async () => {
  const titles = new Set();
  const descriptions = new Set();
  for (const page of Object.keys(PUBLIC_PAGES)) {
    const res = await fetch(baseUrl + page);
    assert.equal(res.status, 200, page);
    const html = await res.text();
    const title = pick(html, /<title>([^<]+)<\/title>/);
    const description = pick(html, /<meta name="description" content="([^"]+)"/);
    assert.ok(title.includes("CS:GO Project") && title.length <= 65, `${page}: ${title}`);
    assert.ok(description.length >= 50 && description.length <= 170, `${page}: ${description.length}`);
    titles.add(title);
    descriptions.add(description);
    assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, page);
    assert.ok(pick(html, /<link rel="canonical" href="([^"]+)"/).endsWith(page), page);
    assert.doesNotMatch(html, /name="robots" content="noindex/, page);
    assert.doesNotMatch(html, /\bvalve\b/i, page);
  }
  assert.equal(titles.size, Object.keys(PUBLIC_PAGES).length);
  assert.equal(descriptions.size, Object.keys(PUBLIC_PAGES).length);
});

test("the home page says what we are in the words people search for, with no zeros and no building notes", async () => {
  const html = await (await fetch(`${baseUrl}/`)).text();
  assert.match(pick(html, /<title>([^<]+)<\/title>/), /Free CSGO matchmaking/);
  assert.match(html, /CS:GO/);
  assert.match(html, /128 tick/);
  assert.match(html, /What is CS:GO Project\?/);
  assert.doesNotMatch(html, /data-live-value>0</);
  for (const page of [...Object.keys(PUBLIC_PAGES)]) {
    const text = await (await fetch(baseUrl + page)).text();
    assert.doesNotMatch(text, /<!--/, page);
  }
  const howTo = await (await fetch(`${baseUrl}/how-to-play-csgo.html`)).text();
  assert.match(howTo, /store\.steampowered\.com\/app\/4465480/);
});

test("no page says the join check looks at rank, and the hours are right", async () => {
  for (const page of ["/guides.html", "/features.html", "/how-to-play-csgo.html"]) {
    const html = await (await fetch(baseUrl + page)).text();
    assert.match(html, /at least 50 hours/, page);
    assert.doesNotMatch(html, /Steam profile and (your )?rank/, page);
  }
});

test("short addresses work for every public page", async () => {
  for (const name of ["guides", "news", "terms", "privacy", "eula", "help", "features", "reviews"]) {
    const res = await fetch(`${baseUrl}/${name}`, { redirect: "manual" });
    assert.equal(res.status, 301, name);
    assert.equal(res.headers.get("location"), `/${name}.html`, name);
  }
});

test("pages still being written say not found, and appear by themselves once their file is there", async () => {
  assert.equal((await fetch(`${baseUrl}/is-it-safe.html`)).status, 404);
  let map = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
  assert.ok(!map.includes("is-it-safe"));
  const views = path.join(__dirname, "..", "views");
  const safe = path.join(views, "is-it-safe.ejs");
  fs.writeFileSync(
    safe,
    `<!doctype html><html lang="en"><head><%- include('partials/head', { title: 'Is it safe? | CS:GO Project', description: 'A test page that only lives for this test and is removed again at once.' }) %></head><body><h1>x</h1></body></html>`
  );
  try {
    assert.equal((await fetch(`${baseUrl}/is-it-safe.html`)).status, 200);
    const short = await fetch(`${baseUrl}/is-it-safe`, { redirect: "manual" });
    assert.equal(short.headers.get("location"), "/is-it-safe.html");
    map = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
    assert.ok(map.includes("/is-it-safe.html</loc>"));
  } finally {
    fs.rmSync(safe, { force: true });
  }
});

test("the site map holds every public page with the day it changed", async () => {
  const text = await (await fetch(`${baseUrl}/sitemap.xml`)).text();
  for (const page of Object.keys(PUBLIC_PAGES)) assert.ok(text.includes(`${page}</loc><lastmod>20`), page);
  // Plus each page in every other language it is offered in (server/lib/i18n.js, 23 Dec 2026).
  const translated = require("../server/lib/i18n").translatedAddresses(Object.values(PUBLIC_PAGES));
  assert.equal((text.match(/<url>/g) || []).length, Object.keys(PUBLIC_PAGES).length + translated.length);
});

test("the home page has one address and facts a search engine can read", async () => {
  const html = await (await fetch(`${baseUrl}/index.html`)).text();
  assert.match(html, /rel="canonical" href="[^"]+:\d+\/"/);
  const facts = JSON.parse(pick(html, /<script type="application\/ld\+json">([^<]+)<\/script>/));
  assert.deepEqual(facts["@graph"].map((x) => x["@type"]), ["Organization", "WebSite"]);
  assert.ok(!siteFacts("https://x/</script>").includes("<"));
  const other = await (await fetch(`${baseUrl}/features.html`)).text();
  assert.ok(!other.includes("ld+json"));
});

test("the short address goes to the page, and the new pages say how to get in", async () => {
  const res = await fetch(`${baseUrl}/csgo-matchmaking`, { redirect: "manual" });
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("location"), "/csgo-matchmaking.html");
  for (const page of ["csgo-matchmaking", "how-to-play-csgo", "csgo-revival-project"]) {
    const html = await (await fetch(`${baseUrl}/${page}.html`)).text();
    assert.match(html, /invite/);
    assert.match(html, /Apply in Discord/);
  }
  assert.equal((await fetch(`${baseUrl}/counter-strike-2026.html`)).status, 404);
});

test("www goes to the main address for pages only", async () => {
  const small = express();
  small.use(oneAddress("https://example.com"));
  small.use((req, res) => res.send("here"));
  const own = http.createServer(small);
  await new Promise((done) => own.listen(0, "127.0.0.1", done));
  const ask = (path, host, method = "GET") =>
    new Promise((done, fail) => {
      const req = http.request({ port: own.address().port, host: "127.0.0.1", path, method, headers: { host } }, (res) => {
        res.resume();
        done([res.statusCode, res.headers.location]);
      });
      req.on("error", fail);
      req.end();
    });
  try {
    assert.deepEqual(await ask("/news.html?a=1", "www.example.com"), [301, "https://example.com/news.html?a=1"]);
    assert.deepEqual(await ask("/", "www.example.com"), [301, "https://example.com/"]);
    for (const path of ["/api/me", "/auth/steam", "/news.json", "/assets/downloads/x.exe"]) {
      assert.deepEqual(await ask(path, "www.example.com"), [200, undefined], path);
    }
    assert.equal((await ask("/", "example.com"))[0], 200);
    assert.equal((await ask("/", "www.other.com"))[0], 200);
    assert.equal((await ask("/", "www.example.com", "POST"))[0], 200);
    assert.equal((await ask("//evil.com/x.html", "www.example.com"))[1], "https://example.com//evil.com/x.html");
  } finally {
    own.close();
  }
  for (const wrong of ["", undefined, "not an address"]) {
    let passed = false;
    oneAddress(wrong)({ path: "/", method: "GET", hostname: "www.example.com" }, {}, () => { passed = true; });
    assert.ok(passed);
  }
});
