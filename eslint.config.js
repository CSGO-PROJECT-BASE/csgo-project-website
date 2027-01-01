"use strict";

// Flat config (ESLint 9+). Scoped deliberately narrow: this is meant to
// catch real mistakes and protect the style the codebase already has, not
// impose a new one - see the per-scope comments below for why each rule
// set matches what's already there. Run with `npm run lint`.

const js = require("@eslint/js");
const globals = require("globals");

module.exports = [
  {
    // _to_delete holds old files waiting to be deleted by hand, and tmp is
    // scratch space; neither is part of the site, so neither is checked.
    ignores: ["node_modules/**", "sql/**", "assets/**", "css/**", "views/**", ".vs/**", "_to_delete/**", "tmp/**"]
  },

  js.configs.recommended,

  // Shared across server/tests/scripts: plain Node/CommonJS (require +
  // module.exports throughout, no bundler), double-quoted strings,
  // modern const/let/arrow syntax. test-utils/ (shared test helpers, e.g.
  // loadClientScript.js) is deliberately its OWN top-level directory rather
  // than living under test/ - see that file's header: node --test's default
  // file discovery runs every .js file under a directory named test/tests
  // as its own test file, which a plain helper module isn't.
  {
    files: ["server/**/*.js", "test/**/*.js", "test-utils/**/*.js", "scripts/**/*.js", "deploy/**/*.js", "eslint.config.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "commonjs",
      globals: {
        ...globals.node
      }
    },
    rules: {
      quotes: ["error", "double", { avoidEscape: true, allowTemplateLiterals: true }],
      eqeqeq: ["error", "smart"],
      "no-var": "error",
      "prefer-const": "error",
      // The `== null` / `!= null` idiom (checks null and undefined in one
      // comparison) is used throughout server/lib/* deliberately -
      // eqeqeq's "smart" option above already exempts it from the loose-
      // equality rule; this exempts the same idiom from no-unused-vars'
      // catch-binding check where it appears as `catch (e) {}`.
      "no-unused-vars": ["error", { args: "none", caughtErrors: "none" }],
      // `try { localStorage... } catch (e) {}` (best-effort, deliberately
      // silent) is an established pattern here, not an oversight.
      "no-empty": ["error", { allowEmptyCatch: true }]
    }
  },

  // developers.example.com's one script (22 Nov 2026): a plain
  // <script src> on the partner API docs, double-quoted like the server code.
  {
    files: ["developers/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "script",
      globals: {
        ...globals.browser
      }
    },
    rules: {
      quotes: ["error", "double", { avoidEscape: true, allowTemplateLiterals: true }],
      eqeqeq: ["error", "smart"],
      "no-var": "error",
      "prefer-const": "error"
    }
  },

  // Client scripts (js/**): loaded as plain <script src> tags (see
  // views/partials/scripts.ejs), not ES modules - each file is its own
  // top-level scope, most wrapped in an IIFE and attaching to `window.CS*`.
  // Predominantly single-quoted strings and let/const; js/sidebar.js is the
  // one remaining file still using `var` throughout, so that's a warning
  // here rather than an error - flagged for a future cleanup pass without
  // failing lint or forcing an unrelated rewrite right now.
  {
    files: ["js/**/*.js"],
    languageOptions: {
      ecmaVersion: 2021,
      sourceType: "script",
      globals: {
        ...globals.browser,
        // Each of these is assigned by its own file (`window.CSFoo = ...`)
        // and consumed by others - see views/partials/scripts.ejs for the
        // load order every page relies on to make them available in time.
        CSAuth: "writable",
        CSCharts: "writable",
        CSMatchHistory: "writable",
        CSReveal: "writable",
        CSTabs: "writable",
        CSUser: "writable",
        CSUtil: "writable"
      }
    },
    rules: {
      quotes: ["error", "single", { avoidEscape: true, allowTemplateLiterals: true }],
      eqeqeq: ["error", "smart"],
      "no-var": "warn",
      "no-unused-vars": ["error", { args: "none", caughtErrors: "none" }],
      "no-empty": ["error", { allowEmptyCatch: true }]
    }
  }
];
