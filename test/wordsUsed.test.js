// 23 Dec 2026: every English word line must be used by a page, a script or the server. A line that
// nothing uses still sits in the language files, and if it is a script line (*.js.*) every signed-in
// page sends it along, so a word for a feature that is not out yet could be read in the page source.
// A line counts as used when its key, or its key up to the last dot (keys built in a loop, such as
// 'common.js.wear.' + name), or its first and last parts around a loop name, is written in quotes somewhere in views, js or server.
// News lines are used by their English text (i18n.translateRendered), so they are left out here.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");

function sourceText() {
  let text = "";
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ejs|js)$/.test(entry.name) && !entry.name.includes(".bak")) text += fs.readFileSync(full, "utf8") + "\n";
    }
  };
  for (const dir of ["views", "js", "server"]) walk(path.join(ROOT, dir));
  return text;
}

function quoted(text, key) {
  return ["'", '"', "`"].some((q) => text.includes(q + key + q) || text.includes(q + key + "'") || text.includes(q + key + '"') || text.includes(q + key + "`"));
}

test("every English word line is used by a page, a script or the server", () => {
  const text = sourceText();
  const dir = path.join(ROOT, "locales", "en");
  const unused = [];
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "news.json")) {
    for (const key of Object.keys(JSON.parse(fs.readFileSync(path.join(dir, file), "utf8")))) {
      if (key.startsWith("_")) continue;
      if (quoted(text, key) || quoted(text, key.slice(0, key.lastIndexOf(".") + 1))) continue;
      // Built with the middle part from a list: 'csgo-matchmaking.' + part + '.h'.
      const first = key.slice(0, key.indexOf(".") + 1), last = key.slice(key.lastIndexOf("."));
      if (first !== key.slice(0, key.lastIndexOf(".") + 1) && quoted(text, first) && quoted(text, last)) continue;
      unused.push(file + " " + key);
    }
  }
  assert.deepEqual(unused, [], "word lines nothing uses: take them out, or keep them for the release that uses them");
});
