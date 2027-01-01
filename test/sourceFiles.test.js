"use strict";

// 23 Dec 2026: a three-way merge once left its marker lines in css/styles.css. Browsers
// cannot read those lines, so they quietly skipped the style rule after each one (the
// flag list lost "position: relative"). The other tests never load the styles, so
// nothing failed. These two checks look at the files themselves.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
// Only the site's own code and words. Never .env or other secret files.
const FOLDERS = ["css", "js", "views", "server", "locales", "test", "test-utils", "scripts", "developers", "sql"];
const KINDS = new Set([".js", ".ejs", ".css", ".json", ".html", ".sql", ".svg", ".md"]);

function filesIn(folder) {
  const out = [];
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (KINDS.has(path.extname(entry.name)) && !entry.name.includes(".bak_")) out.push(full);
    }
  };
  const start = path.join(ROOT, folder);
  if (fs.existsSync(start)) walk(start);
  return out;
}
const ALL = FOLDERS.flatMap(filesIn);

// Built from pieces so this file does not hold a marker line itself.
// The middle line of a merge is seven "=" alone, which a heading in a .md file can also be, so
// only the first and last marker lines count.
const MARKER = new RegExp("^(" + "<".repeat(7) + "|" + ">".repeat(7) + ")( |$)", "m");

test("no file holds merge marker lines left from a three-way merge", () => {
  assert.ok(ALL.length > 50);
  const bad = ALL.filter((file) => MARKER.test(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n")))
    .map((file) => path.relative(ROOT, file));
  assert.deepEqual(bad, []);
});

// A small strict reading of a style file: comments and strings out, then every block must
// close, every selector must be one a browser accepts, and every line inside a rule must be
// "name: value". Returns what is wrong, or "".
function styleProblem(text) {
  const css = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, " ")).replace(/"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'/g, "\"\"");
  let i = 0;
  const line = () => css.slice(0, i).split("\n").length;
  function block(inRule, depth) {
    for (;;) {
      let start = i;
      while (i < css.length && !"{};".includes(css[i])) i++;
      const piece = css.slice(start, i).trim();
      if (i >= css.length) {
        if (depth > 0) return `a block is not closed (near line ${line()})`;
        return piece ? `stray text at the end: "${piece.slice(0, 40)}"` : "";
      }
      const ch = css[i++];
      if (ch === "}") {
        if (depth === 0) return `a "}" with no block to close (near line ${line()})`;
        if (piece && inRule && !/^(--[\w-]+|-?[a-z][\w-]*)\s*:/i.test(piece)) return `not a "name: value" line (near line ${line()}): "${piece.slice(0, 40)}"`;
        if (piece && !inRule) return `stray text (near line ${line()}): "${piece.slice(0, 40)}"`;
        return "";
      }
      if (ch === ";") {
        if (!piece) continue;
        if (inRule ? !/^(--[\w-]+|-?[a-z][\w-]*)\s*:/i.test(piece) : !piece.startsWith("@")) {
          return `not a "name: value" line (near line ${line()}): "${piece.slice(0, 40)}"`;
        }
        continue;
      }
      // "{": what comes before it is a selector or an @ rule.
      if (!piece) return `a block with nothing before it (near line ${line()})`;
      if (!piece.startsWith("@")) {
        const outside = piece.replace(/\[[^\]]*\]/g, "[]").replace(/\([^()]*\)/g, "()");
        if (/[<=;]|>{2}|^[>+~]/.test(outside)) return `a selector a browser cannot read (near line ${line()}): "${piece.slice(0, 60)}"`;
      }
      const holdsRules = /^@(media|supports|layer|container|document|scope|starting-style)\b/.test(piece) || /^@(-[a-z]+-)?keyframes\b/.test(piece);
      // Inside @media and friends come more rules; inside a rule (or a keyframes step) come lines.
      const problem = block(!holdsRules, depth + 1);
      if (problem) return problem;
    }
  }
  return block(false, 0);
}

test("every style file can be read whole, with no rule a browser would skip", () => {
  const styles = ALL.filter((file) => file.endsWith(".css"));
  assert.ok(styles.length > 5);
  const bad = styles.map((file) => [path.relative(ROOT, file), styleProblem(fs.readFileSync(file, "utf8"))]).filter(([, p]) => p);
  assert.deepEqual(bad, []);
});

test("the style check catches a left-over merge and a broken block", () => {
  assert.equal(styleProblem(".a { color: red; }\n@media (max-width: 9px) { .b { margin: 0 } }"), "");
  assert.notEqual(styleProblem("<".repeat(7) + " live\n" + "=".repeat(7) + "\n.a { position: relative; }"), "");
  assert.notEqual(styleProblem(".a { color: red;\n.b { color: blue; }"), "");
  assert.notEqual(styleProblem(".a { color red }"), "");
  assert.equal(styleProblem("[dir=\"rtl\"] .a > .b { margin-left: auto; }"), "");
});
