"use strict";

// The website in the launcher's 10 languages (22 and 23 Dec 2026).
//
// Words: locales/<code>/<page>.json, one file per page per language, plus
// locales/<code>/common.json for the header, footer and language picker.
// Every key starts with its file's name: "csgo-matchmaking.title",
// "common.nav.home". English (locales/en) is the master and has every key.
//
// A page is offered in a language only when locales/languages.json lists it
// under "pages" AND that language has every key the page needs (its own keys
// plus "common."), so nothing can go live half translated.
// test/i18n.test.js fails if a listed language misses a line, or if a line's
// HTML tags or {names} differ from the English.
//
// Addresses: English stays where people already link to it
// (/how-to-play-csgo.html). Other languages are under /<code>/
// (/ru/how-to-play-csgo.html), served by the same routes: middleware() sets
// the language and hands the request on as the English address. Nobody
// opening a link is sent to another language; only the bare home page "/"
// picks one, for someone who has not chosen (see pickForHome).

const fs = require("fs");
const path = require("path");

const DIR = path.join(__dirname, "..", "..", "locales");
const SETTINGS = JSON.parse(fs.readFileSync(path.join(DIR, "languages.json"), "utf8"));
const LANGUAGES = SETTINGS.languages;
const CODES = LANGUAGES.map((l) => l.code);
const DEFAULT = SETTINGS.default;
const COOKIE = "cs_lang";
const YEAR_MS = 365 * 24 * 60 * 60 * 1000;

function loadWords() {
  const words = {};
  for (const code of CODES) {
    words[code] = {};
    const folder = path.join(DIR, code);
    if (!fs.existsSync(folder)) continue;
    for (const file of fs.readdirSync(folder).filter((f) => f.endsWith(".json")).sort()) {
      const prefix = file.slice(0, -5) + ".";
      const lines = JSON.parse(fs.readFileSync(path.join(folder, file), "utf8"));
      for (const [key, text] of Object.entries(lines)) {
        if (key.startsWith("_")) continue; // notes for translators
        if (!key.startsWith(prefix)) throw new Error(`locales/${code}/${file}: ${key} must start with ${prefix}`);
        words[code][key] = text;
      }
    }
  }
  return words;
}
const WORDS = loadWords();

function info(code) {
  return LANGUAGES.find((l) => l.code === code) || LANGUAGES.find((l) => l.code === DEFAULT);
}

/** The keys a page needs, from English (the master). */
function keysFor(page) {
  return Object.keys(WORDS[DEFAULT]).filter((k) => k.startsWith("common.") || k.startsWith(`${page}.`));
}

function missing(code, page) {
  const have = WORDS[code] || {};
  return keysFor(page).filter((k) => typeof have[k] !== "string" || !have[k].trim());
}

/** Does any English line belong to this page? (Pages with none are English only.) */
function translatable(page) {
  return Object.keys(WORDS[DEFAULT]).some((k) => k.startsWith(`${page}.`));
}

/** Is this page offered in this language? */
function pageReady(code, page) {
  if (code === DEFAULT) return true;
  const listed = (SETTINGS.pages[page] || (SETTINGS.screens || {})[page] || []).includes(code);
  return listed && translatable(page) && missing(code, page).length === 0;
}

/** Does this page have /<code>/ addresses? Screens (sign-in, Home, Ranks) do not. */
function hasAddresses(page) {
  return Object.prototype.hasOwnProperty.call(SETTINGS.pages, page);
}

/** Languages this page is offered in, English first. */
function languagesFor(page) {
  return CODES.filter((code) => pageReady(code, page));
}

/** The English address of a page: "index" is "/", the rest "/<page>.html". */
function englishAddress(page) {
  return page === "index" ? "/" : `/${page}.html`;
}

/** The address of a page in a language. */
function addressOf(code, page) {
  const file = page === "index" ? "" : `${page}.html`;
  return code === DEFAULT ? `/${file}` : `/${code}/${file}`;
}

/** Which page an English address is: "/" and "/index.html" are "index". */
function pageOf(pathname) {
  if (pathname === "/" || pathname === "/index.html") return "index";
  const m = /^\/([a-z0-9-]+)\.html$/.exec(pathname);
  return m ? m[1] : "";
}

/** A function for templates: t("common.nav.home"), with {name} filled from vars. */
function translator(code) {
  const own = WORDS[code] || {};
  const english = WORDS[DEFAULT];
  return (key, vars) => {
    let text = typeof own[key] === "string" && own[key].trim() ? own[key] : english[key];
    if (typeof text !== "string") throw new Error(`No words for ${key}`);
    if (vars) text = text.replace(/\{(\w+)\}/g, (all, name) => (name in vars ? String(vars[name]) : all));
    return text;
  };
}

/** The best of `wanted` from an Accept-Language header, or "". */
function fromBrowser(header, wanted) {
  if (!header) return "";
  const asked = String(header)
    .split(",")
    .map((part) => {
      const [tag, ...params] = part.trim().split(";");
      const q = params.map((p) => p.trim()).find((p) => p.startsWith("q="));
      return { code: tag.trim().toLowerCase().split("-")[0], q: q ? Number(q.slice(2)) || 0 : 1 };
    })
    .filter((x) => x.code && x.q > 0)
    .sort((a, b) => b.q - a.q);
  for (const { code } of asked) {
    if (code === "*") return "";
    if (wanted.includes(code)) return code;
    // The browser named a language we don't have: it said something, so English.
    return DEFAULT;
  }
  return "";
}

function readChoice(req) {
  const raw = String(req.get("cookie") || "")
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith(`${COOKIE}=`));
  const code = raw ? raw.slice(COOKIE.length + 1) : "";
  return CODES.includes(code) ? code : "";
}

/**
 * Which language the bare home page should show someone: their saved choice,
 * else the browser's language, else the country Cloudflare says they connect
 * from (only when the browser says nothing).
 */
function pickForHome(req, page = "index") {
  const ready = languagesFor(page);
  const saved = readChoice(req);
  if (saved) return ready.includes(saved) ? saved : DEFAULT;
  const browser = fromBrowser(req.get("accept-language"), ready);
  if (browser) return browser;
  const country = String(req.get("cf-ipcountry") || "").toUpperCase();
  const byCountry = SETTINGS.countries[country];
  return byCountry && ready.includes(byCountry) ? byCountry : DEFAULT;
}

/** Only our own pages, never another site: "/x.html" yes, "//evil.com" no. */
function safeReturn(to) {
  const s = String(to || "/");
  return /^\/(?![/\\])[A-Za-z0-9/_.#-]*$/.test(s) ? s : "/";
}

/** Everything a page template needs about its language. */
function pageLocals(code, page, origin = "") {
  const lang = info(code);
  const here = page ? languagesFor(page) : [DEFAULT];
  const t = translator(lang.code);
  const out = {
    lang: lang.code,
    langDir: lang.dir,
    ogLocale: lang.ogLocale,
    t,
    // A link to one of our pages in this page's language, when that page has it.
    localHref(address) {
      const [pathPart, hash = ""] = String(address).split("#");
      const target = pageOf(pathPart);
      const out = target && hasAddresses(target) && pageReady(lang.code, target) ? addressOf(lang.code, target) : pathPart;
      return hash ? `${out}#${hash}` : out;
    },
    // Words that hold HTML (links, bold): our own pages' links point at this language too.
    th(key, vars) {
      return t(key, vars).replace(/href="(\/[^"/][^"]*|\/)"/g, (all, address) => `href="${out.localHref(address)}"`);
    },
    // The page's script lines (keys "<name>.js.") for js/words.js, safe inside a <script> tag.
    // Lines shared by several pages' scripts (the match list) are "common.js." and always come along.
    scriptWords(name) {
      const prefix = `${name}.js.`;
      const lines = {};
      for (const key of Object.keys(WORDS[DEFAULT])) if (key.startsWith(prefix) || key.startsWith("common.js.")) lines[key] = t(key);
      return JSON.stringify(lines).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
    },
    currentLanguage: lang,
    pageName: page,
    // The picker shows every language; one this page lacks saves the choice
    // and opens the English page.
    languagePicker: LANGUAGES.map((l) => ({
      ...l,
      href: `/language?to=${l.code}&back=${encodeURIComponent(page ? englishAddress(page) : "/")}`,
      current: l.code === lang.code
    })),
    // <link rel="alternate" hreflang>, as Google asks, when there is more than one.
    languageLinks:
      page && here.length > 1
        ? [
            ...here.map((c) => ({ lang: c, href: origin + addressOf(c, page) })),
            { lang: "x-default", href: origin + addressOf(DEFAULT, page) }
          ]
        : []
  };
  if (page) out.canonicalUrl = origin + addressOf(lang.code, page);
  return out;
}

/**
 * Express middleware, before the page routes.
 * /ru/features.html: the page in Russian, when it is ready, else the English page.
 * /en/...: the English address, for good.
 * "/": the home page in the visitor's language (saved choice, browser, country).
 */
function middleware(req, res, next) {
  if (!["GET", "HEAD"].includes(req.method)) return next();
  const origin = res.locals.siteOrigin || "";
  const query = req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : "";
  const m = /^\/([a-z]{2})(\/.*)?$/.exec(req.path);
  if (m && CODES.includes(m[1])) {
    const code = m[1];
    const rest = m[2] || "/";
    const page = pageOf(rest);
    // Only ever to one of our own pages: /ru//evil.example.com must not send anyone to another site.
    if (code === DEFAULT || !page) return res.redirect(301, (page ? englishAddress(page) : safeReturn(rest)) + query);
    if (rest === "/index.html") return res.redirect(301, `/${code}/${query}`);
    if (!hasAddresses(page)) return res.redirect(302, safeReturn(rest) + query);
    if (!pageReady(code, page)) return res.redirect(302, englishAddress(page) + query);
    Object.assign(res.locals, pageLocals(code, page, origin));
    res.set("Content-Language", code);
    req.url = (page === "index" ? "/" : rest) + query;
    return next();
  }
  const page = pageOf(req.path);
  if (req.path === "/") {
    // Caches must keep one copy per language choice.
    res.set("Vary", "Accept-Language, Cookie, CF-IPCountry");
    const pick = pickForHome(req);
    if (pick !== DEFAULT) {
      res.set("Cache-Control", "private, no-store");
      return res.redirect(302, `/${pick}/${query}`);
    }
  }
  Object.assign(res.locals, pageLocals(DEFAULT, page, origin));
  return next();
}

/** GET /language?to=ru&back=/features.html: saves the choice, opens the page in it. */
function chooseRoute(req, res) {
  const code = CODES.includes(String(req.query.to)) ? String(req.query.to) : DEFAULT;
  const back = safeReturn(req.query.back);
  res.cookie(COOKIE, code, {
    maxAge: YEAR_MS,
    sameSite: "lax",
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    path: "/"
  });
  const [pathPart, hash = ""] = back.split("#");
  const page = pageOf(pathPart);
  const target = page && hasAddresses(page) && pageReady(code, page) ? addressOf(code, page) : pathPart;
  res.set("Cache-Control", "no-store");
  return res.redirect(302, hash ? `${target}#${hash}` : target);
}

// Puts the words of a page into another language.
function translateRendered(html, code, page) {
  if (code === DEFAULT || !pageReady(code, page)) return html;
  const english = WORDS[DEFAULT];
  const locals = pageLocals(code, page);
  let out = html;
  // Longest English first, so a heading that is also part of a longer line ("Warm-up routines"
  // inside a picture caption) does not get swapped before the longer line can be.
  const keys = Object.keys(english).filter((key) => key.startsWith(`${page}.`)).sort((x, y) => english[y].length - english[x].length);
  for (const key of keys) {
    if (key === `${page}.title` || key === `${page}.description`) continue;
    const from = english[key];
    const to = key.startsWith(`${page}.attr`) ? locals.t(key).replace(/"/g, "&quot;") : locals.th(key);
    if (key.startsWith(`${page}.attr`)) {
      out = out.split(`alt="${from}"`).join(`alt="${to}"`).split(`aria-label="${from}"`).join(`aria-label="${to}"`);
    } else {
      out = out.split(`>${from}<`).join(`>${to}<`);
    }
  }
  return out;
}

/** 23 Dec 2026: the line at the top of the legal pages, in the visitor's language (none in English). */
function legalNotice(req) {
  const code = readChoice(req) || fromBrowser(req.get("accept-language"), CODES) || DEFAULT;
  if (code === DEFAULT) return null;
  const lang = info(code);
  return { lang: lang.code, dir: lang.dir, text: translator(lang.code)("common.legalEnglishCounts") };
}

/** Every page address in every language it is offered in, for the site map. */
function translatedAddresses(pages) {
  const out = [];
  for (const page of pages) {
    if (!hasAddresses(page)) continue;
    for (const code of languagesFor(page)) if (code !== DEFAULT) out.push([addressOf(code, page), page]);
  }
  return out;
}

module.exports = {
  LANGUAGES,
  CODES,
  DEFAULT,
  COOKIE,
  WORDS,
  SETTINGS,
  keysFor,
  missing,
  translatable,
  pageReady,
  hasAddresses,
  languagesFor,
  englishAddress,
  addressOf,
  pageOf,
  translator,
  fromBrowser,
  pickForHome,
  readChoice,
  safeReturn,
  pageLocals,
  middleware,
  chooseRoute,
  translatedAddresses,
  translateRendered,
  legalNotice
};
