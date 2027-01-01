"use strict";

// The website in 10 languages (23 Dec 2026): server/lib/i18n.js and locales/.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const i18n = require("../server/lib/i18n");
const express = require("express");

const LOCALES = path.join(__dirname, "..", "locales");

/** The HTML tags and {names} in a line, sorted, so a translation must keep them all. */
function shape(text) {
  const tags = (String(text).match(/<\/?[a-z]+(?:\s[^>]*)?>/gi) || []).map((t) => t.replace(/>([^<]*)$/, ">"));
  const names = String(text).match(/\{\w+\}/g) || [];
  return [...tags, ...names].sort();
}

test("every language file is valid and every key belongs to its file", () => {
  for (const code of i18n.CODES) {
    const folder = path.join(LOCALES, code);
    if (!fs.existsSync(folder)) continue;
    for (const file of fs.readdirSync(folder).filter((f) => f.endsWith(".json"))) {
      const lines = JSON.parse(fs.readFileSync(path.join(folder, file), "utf8"));
      for (const key of Object.keys(lines)) {
        if (!key.startsWith("_")) assert.ok(key.startsWith(file.slice(0, -5) + "."), `${code}/${file}: ${key}`);
        assert.equal(typeof lines[key], "string", `${code}/${file}: ${key}`);
      }
    }
  }
});

test("a page listed for a language has every line, with the same tags and {names} as the English", () => {
  const english = i18n.WORDS.en;
  for (const [page, codes] of Object.entries({ ...i18n.SETTINGS.pages, ...(i18n.SETTINGS.screens || {}) })) {
    if (!i18n.translatable(page)) continue;
    for (const code of codes) {
      assert.deepEqual(i18n.missing(code, page), [], `${code} ${page} misses lines`);
      for (const key of i18n.keysFor(page)) {
        assert.deepEqual(shape(i18n.WORDS[code][key]), shape(english[key]), `${code} ${key}`);
      }
    }
  }
});

test("no language has lines English does not have (old or misspelt keys)", () => {
  for (const code of i18n.CODES) {
    for (const key of Object.keys(i18n.WORDS[code])) assert.ok(key in i18n.WORDS.en, `${code}: ${key}`);
  }
});

test("translated words never carry a script, an event handler or a link to another site we did not write", () => {
  for (const code of i18n.CODES) {
    for (const [key, text] of Object.entries(i18n.WORDS[code])) {
      assert.doesNotMatch(text, /<script|javascript:|\son[a-z]+=/i, `${code} ${key}`);
      for (const href of text.match(/href="([^"]*)"/g) || []) {
        assert.ok(String(i18n.WORDS.en[key]).includes(href), `${code} ${key} has a link the English lacks: ${href}`);
      }
    }
  }
});

test("addresses: English where it always was, the rest under /<code>/", () => {
  assert.equal(i18n.addressOf("en", "index"), "/");
  assert.equal(i18n.addressOf("ru", "index"), "/ru/");
  assert.equal(i18n.addressOf("de", "csgo-matchmaking"), "/de/csgo-matchmaking.html");
  assert.equal(i18n.pageOf("/index.html"), "index");
  assert.equal(i18n.pageOf("/csgo-matchmaking.html"), "csgo-matchmaking");
  assert.equal(i18n.pageOf("/pages/app.html"), "");
});

test("the home page picks: saved choice, then the browser, then the country", () => {
  const req = (headers) => ({ get: (name) => headers[name.toLowerCase()] || "" });
  const ready = i18n.languagesFor("index");
  const other = ready.find((c) => c !== "en");
  assert.equal(i18n.pickForHome(req({})), "en");
  if (other) {
    assert.equal(i18n.pickForHome(req({ "accept-language": `${other}-XX,en;q=0.5` })), other);
    assert.equal(i18n.pickForHome(req({ cookie: "cs_lang=en", "accept-language": other })), "en");
  }
  assert.equal(i18n.pickForHome(req({ "accept-language": "nl-NL" })), "en", "a language we lack means English");
  assert.equal(i18n.pickForHome(req({ cookie: "cs_lang=xx" })), "en");
});

test("safeReturn only ever goes to our own pages", () => {
  assert.equal(i18n.safeReturn("/features.html#faq"), "/features.html#faq");
  for (const bad of ["//evil.com", "https://evil.com", "/\\evil.com", "javascript:alert(1)", "/a b"]) {
    assert.equal(i18n.safeReturn(bad), "/");
  }
});

test("the right-to-left language is marked so", () => {
  assert.equal(i18n.pageLocals("ar", "csgo-matchmaking").langDir, "rtl");
  assert.equal(i18n.pageLocals("de", "csgo-matchmaking").langDir, "ltr");
});

// ---- Through the real site -------------------------------------------------

process.env.NODE_ENV = process.env.NODE_ENV || "test";
for (const key of ["WHITELIST_DB_HOST", "WRITE_DB_HOST", "SESSION_DB_HOST", "SESSION_STORE"]) process.env[key] = "";

let server;
let base;
test.before(async () => {
  const http = require("node:http");
  const app = require("../server/index.js");
  server = http.createServer(app);
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => server && server.close());

test("a page in another language: its words, lang and dir, links to the others, and English links kept", async () => {
  const res = await fetch(`${base}/de/csgo-matchmaking.html`);
  assert.equal(res.status, 200);
  const html = await res.text();
  assert.match(html, /<html lang="de" dir="ltr">/);
  assert.match(html, /CSGO-Matchmaking geht weiter/);
  assert.match(html, /hreflang="ru" href="[^"]*\/ru\/csgo-matchmaking\.html"/);
  assert.match(html, /hreflang="x-default" href="[^"]*\/csgo-matchmaking\.html"/);
  assert.match(html, /<link rel="canonical" href="[^"]*\/de\/csgo-matchmaking\.html"/);
  assert.match(html, /Funktionen/, "the header is in German too");
  const ar = await (await fetch(`${base}/ar/csgo-matchmaking.html`)).text();
  assert.match(ar, /<html lang="ar" dir="rtl">/);
  const en = await (await fetch(`${base}/csgo-matchmaking.html`)).text();
  assert.match(en, /<html lang="en" dir="ltr">/);
  assert.match(en, /CSGO matchmaking, still going/);
});

test("a page that is not translated yet opens in English, and /en/ is the plain address", async () => {
  const notYet = await fetch(`${base}/de/terms.html`, { redirect: "manual" });
  assert.equal(notYet.status, 302);
  assert.equal(notYet.headers.get("location"), "/terms.html");
  const en = await fetch(`${base}/en/csgo-matchmaking.html`, { redirect: "manual" });
  assert.equal(en.status, 301);
  assert.equal(en.headers.get("location"), "/csgo-matchmaking.html");
  const unknown = await fetch(`${base}/xx/csgo-matchmaking.html`);
  assert.equal(unknown.status, 404);
});

test("the picker saves the choice and only ever sends people to our own pages", async () => {
  const pick = await fetch(`${base}/language?to=ru&back=/csgo-matchmaking.html`, { redirect: "manual" });
  assert.equal(pick.status, 302);
  assert.equal(pick.headers.get("location"), "/ru/csgo-matchmaking.html");
  assert.match(pick.headers.get("set-cookie"), /cs_lang=ru/);
  const evil = await fetch(`${base}/language?to=ru&back=//evil.example`, { redirect: "manual" });
  assert.equal(evil.headers.get("location"), "/ru/"); // home, in the language just picked
  const page = await (await fetch(`${base}/csgo-matchmaking.html`)).text();
  assert.match(page, /href="\/language\?to=zh&amp;back=%2Fcsgo-matchmaking\.html"/);
});

test("the site map lists the translated pages", async () => {
  const map = await (await fetch(`${base}/sitemap.xml`)).text();
  assert.ok(map.includes("/ru/csgo-matchmaking.html</loc>"));
  assert.ok(!map.includes("/ru/terms.html"));
});

test("every translated page has a title and description search engines can use", async () => {
  for (const [page, codes] of Object.entries(i18n.SETTINGS.pages)) {
    for (const code of codes.filter((c) => i18n.pageReady(c, page))) {
      const html = await (await fetch(base + i18n.addressOf(code, page))).text();
      const title = (html.match(/<title>([^<]+)<\/title>/) || [])[1] || "";
      const description = (html.match(/<meta name="description" content="([^"]+)"/) || [])[1] || "";
      assert.ok(title.includes("CS:GO Project") && [...title].length <= 75, `${code} ${page}: ${title}`);
      assert.ok([...description].length >= 30 && [...description].length <= 200, `${code} ${page}: ${description}`);
      assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, `${code} ${page}`);
    }
  }
});

test("screens (sign-in, missing page) have no /<code>/ address and no site map line", () => {
  for (const page of Object.keys(i18n.SETTINGS.screens || {})) {
    assert.equal(i18n.hasAddresses(page), false, page);
    assert.deepEqual(i18n.translatedAddresses([page]), [], page);
  }
  assert.equal(i18n.hasAddresses("features"), true);
});

test("the sign-in page follows a saved language choice, and /ru/login.html is not an address", async () => {
  const app = express();
  app.set("view engine", "ejs");
  app.set("views", path.join(__dirname, "..", "views"));
  app.use(i18n.middleware);
  app.get("/pages/login.html", (req, res) => {
    res.set("Vary", "Cookie, Accept-Language");
    res.render("login", { noindex: true, siteOrigin: "", assetVersion: "t", canonicalUrl: "/", ...i18n.pageLocals(i18n.pickForHome(req, "login"), "") });
  });
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const ru = await fetch(`${base}/pages/login.html`, { headers: { cookie: "cs_lang=ru" } });
    const html = await ru.text();
    assert.match(html, /<html lang="ru"/);
    assert.ok(html.includes(i18n.WORDS.ru["login.text1"]));
    const plain = await (await fetch(`${base}/pages/login.html`)).text();
    assert.match(plain, /<html lang="en"/);
    const odd = await fetch(`${base}/ru/login.html`, { redirect: "manual" });
    assert.equal(odd.status, 302);
    assert.equal(odd.headers.get("location"), "/login.html");
  } finally {
    server.close();
  }
});

test("every script line (W('key', 'English')) matches the English word file, so translators see the real words", () => {
  for (const file of ["home.js", "leaderboard.js", "profile.js", "matchHistory.js", "matches.js", "charts.js", "friends.js", "chat.js",
    "sidebar.js", "inventory.js", "csdb.js", "exchange.js", "shop.js", "project.js"]) {
    const text = fs.readFileSync(path.join(__dirname, "..", "js", file), "utf8");
    const found = [...text.matchAll(/W\('([a-z-]+\.js\.[\w.]+)', '((?:[^'\\]|\\.)*)'/g)];
    assert.ok(found.length > 3, file);
    for (const [, key, english] of found) assert.equal(i18n.WORDS.en[key], english.replace(/\\'/g, "'"), `${file} ${key}`);
  }
});

test("script words go into the page safely and in the page's language", () => {
  const en = i18n.pageLocals("en", "").scriptWords("leaderboard");
  assert.doesNotMatch(en, /</);
  assert.equal(JSON.parse(en)["leaderboard.js.rank"], "Rank");
  for (const code of i18n.CODES) {
    const lines = JSON.parse(i18n.pageLocals(code, "").scriptWords("app"));
    assert.ok(Object.keys(lines).every((k) => k.startsWith("app.js.") || k.startsWith("common.js.")), code);
  }
});

// 23 Dec 2026 (the owner): the website calls every mode, screen, item and button the launcher names by
// the launcher's own word in that language. locales/launcher-terms.json holds those words, copied from
// launcher/tools/i18n_catalog.json. Word endings may change by up to 2 letters for grammar.
test("translated lines use the launcher's own word for every name the launcher translates", () => {
  const glossary = JSON.parse(fs.readFileSync(path.join(LOCALES, "launcher-terms.json"), "utf8"));
  const skip = new Set(glossary.notTheName || []);
  // Lower case, with the dot Turkish capital İ leaves behind taken off.
  const plain = (t) => String(t).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").toLowerCase().replace(/\u0307/g, "");
  const stems = (term) => plain(term).split(/[\s-]+/).filter(Boolean).map((w) => (w.length <= 4 ? w : w.slice(0, -2)));
  const wrong = [];
  const escape = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const terms = Object.keys(glossary.terms);
  for (const [term, info] of Object.entries(glossary.terms)) {
    const inEnglish = new RegExp(`(?<![A-Za-z])${escape(term)}(?![A-Za-z])`);
    // A longer name holding this one ("Bot Deathmatch" holds "Deathmatch") covers it there.
    const longer = terms.filter((t) => t !== term && t.includes(term));
    for (const [key, english] of Object.entries(i18n.WORDS.en)) {
      let text = english.replace(/<[^>]+>/g, " ");
      for (const t of longer) text = text.replace(new RegExp(`(?<![A-Za-z])${escape(t)}(?![A-Za-z])`, "g"), " ");
      if (!inEnglish.test(text)) continue;
      for (const code of i18n.CODES) {
        const want = info.words[code];
        const have = i18n.WORDS[code][key];
        if (code === "en" || !want || typeof have !== "string" || skip.has(`${code} ${key} ${term}`)) continue;
        const ok = code === "zh" ? plain(have).includes(want.toLowerCase()) : stems(want).every((s) => plain(have).includes(s));
        if (!ok) wrong.push(`${code} ${key}: ${term} should be ${want}`);
      }
    }
  }
  assert.deepEqual(wrong, []);
});

test("News: the English page stays as it is; other languages swap each line, and a new post stays English", () => {
  const html = '<h1 class="reveal">News</h1><p>Brand new post nobody has translated yet.</p>';
  assert.equal(i18n.translateRendered(html, "en", "news"), html);
  const de = i18n.translateRendered(html, "de", "news");
  if (i18n.pageReady("de", "news")) {
    assert.ok(de.includes(`>${i18n.WORDS.de[Object.keys(i18n.WORDS.en).find((k) => i18n.WORDS.en[k] === "News" && k.startsWith("news."))]}<`));
    assert.ok(de.includes("Brand new post nobody has translated yet."));
  }
  // A line that holds a shorter line (a caption starting with a heading) is still swapped whole.
  const longer = Object.keys(i18n.WORDS.en).filter((k) => k.startsWith("news.") && /^<strong>/.test(i18n.WORDS.en[k]))[0];
  if (longer && i18n.pageReady("ru", "news")) {
    const ru = i18n.translateRendered(`<figcaption>${i18n.WORDS.en[longer]}</figcaption>`, "ru", "news");
    assert.equal(ru, `<figcaption>${i18n.WORDS.ru[longer]}</figcaption>`);
  }
});

test("the legal pages show one line in the reader's language, and none in English", () => {
  const req = (headers) => ({ get: (name) => headers[name.toLowerCase()] });
  assert.equal(i18n.legalNotice(req({})), null);
  assert.equal(i18n.legalNotice(req({ "accept-language": "en-GB" })), null);
  const ar = i18n.legalNotice(req({ "accept-language": "ar-SA,ar;q=0.9" }));
  assert.equal(ar.lang, "ar");
  assert.equal(ar.dir, "rtl");
  assert.equal(ar.text, i18n.WORDS.ar["common.legalEnglishCounts"]);
  assert.equal(i18n.legalNotice(req({ cookie: "cs_lang=de" })).lang, "de");
});

// Review 23 Dec 2026: taking the language out of an address must never lead to another site.
test("a language address with another site after it stays on our site", () => {
  const run = (url) => {
    const out = {};
    const req = { method: "GET", url, path: url.split("?")[0], query: {}, get: () => undefined, headers: {} };
    const res = { locals: {}, set() {}, redirect(status, to) { out.status = status; out.to = to; } };
    i18n.middleware(req, res, () => { out.next = true; });
    return out;
  };
  for (const url of ["/ru//evil.example.com", "/en//evil.example.com", "/de/\\evil.example.com", "/fr//evil.example.com/x.html?y=1", "/en/%2F%2Fevil.example.com"]) {
    const out = run(url);
    if (out.next) continue;
    assert.ok(/^\/(?![/\\])/.test(out.to), `${url} went to ${out.to}`);
    assert.ok(!out.to.split("?")[0].includes("evil"), `${url} went to ${out.to}`);
  }
  assert.equal(run("/en/features.html").to, "/features.html");
});

// 23 Dec 2026: rarity and wear names are the game's words, taken from the launcher
// (itm.rarity.*, itm.wear.*) into common.js.rarity.* and common.js.wear.*. Any other line that is
// only one of those names (a filter option, a tab) must use the very same word.
test("rarity and wear names are the same word everywhere on the site", () => {
  const names = Object.keys(i18n.WORDS.en).filter((k) => /^common\.js\.(rarity|wear)\./.test(k));
  assert.ok(names.length >= 13);
  for (const code of i18n.CODES) {
    const words = i18n.WORDS[code] || {};
    for (const nameKey of names) {
      const english = i18n.WORDS.en[nameKey];
      for (const [key, value] of Object.entries(i18n.WORDS.en)) {
        if (key === nameKey || value !== english || !(key in words)) continue;
        assert.equal(words[key], words[nameKey], `${code} ${key}`);
      }
    }
  }
});
