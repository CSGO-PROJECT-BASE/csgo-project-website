"use strict";

// developers.example.com (22 Nov 2026): the subdomain serves only
// the docs, keeps the main site's pages and API away from it, shares the
// brand files, and the main site's /developers sends people to it.

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const express = require("express");
const { middleware } = require("../server/lib/developersSite");

function startApp() {
  const app = express();
  app.use(middleware);
  // Stand-ins for the main site behind it.
  app.get("/assets/logo.png", (req, res) => res.type("png").send("logo"));
  app.get("/api/me", (req, res) => res.json({ main: true }));
  app.get("/", (req, res) => res.send("main site home"));
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function get(server, host, path, method = "GET") {
  return new Promise((resolve, reject) => {
    const request = http.request(
      { host: "127.0.0.1", port: server.address().port, path, method, headers: { Host: host } },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
      }
    );
    request.on("error", reject);
    request.end();
  });
}

const DEV = "developers.example.com";

test("the subdomain serves the docs page", async () => {
  const server = await startApp();
  try {
    const page = await get(server, DEV, "/");
    assert.equal(page.status, 200);
    assert.match(page.body, /CS:GO Project Partner API/);
    assert.match(page.headers["content-security-policy"], /connect-src 'self' https:\/\/api\.example\.com/);
    const css = await get(server, DEV, "/developers.css?v=20261122");
    assert.equal(css.status, 200);
    const js = await get(server, DEV, "/developers.js");
    assert.equal(js.status, 200);
  } finally {
    server.close();
  }
});

test("the subdomain never reaches the main site's pages or API", async () => {
  const server = await startApp();
  try {
    const api = await get(server, DEV, "/api/me");
    assert.equal(api.status, 404);
    assert.doesNotMatch(api.body, /"main":true/);
    assert.match(api.body, /There is no page here/);
    const post = await get(server, DEV, "/", "POST");
    assert.equal(post.status, 405);
  } finally {
    server.close();
  }
});

test("the brand files are shared with the main site", async () => {
  const server = await startApp();
  try {
    const logo = await get(server, DEV, "/assets/logo.png");
    assert.equal(logo.status, 200);
    assert.equal(logo.body, "logo");
  } finally {
    server.close();
  }
});

test("the main site is untouched, and /developers sends people to the subdomain", async () => {
  const server = await startApp();
  try {
    const home = await get(server, "example.com", "/");
    assert.equal(home.body, "main site home");
    const moved = await get(server, "example.com", "/developers");
    assert.equal(moved.status, 301);
    assert.equal(moved.headers.location, "https://developers.example.com/");
  } finally {
    server.close();
  }
});
