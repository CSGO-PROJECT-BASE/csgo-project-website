"use strict";

// The leaderboard list and the Home page's friends panel (js/leaderboard.js,
// js/home.js): every player listed once, your own place easy to find, and
// names from other players never turned into page code.

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadClientScript } = require("../test-utils/loadClientScript");

const ME = "76561198000000002";
const BOARD_HTML = `<!doctype html><html><body>
  <h1 id="leaderboardTitle"></h1><p id="leaderboardSubtitle"></p>
  <div id="leaderboardModes"><button data-mode="competitive"></button><button data-mode="wingman"></button><button data-mode="league"></button></div>
  <input id="leaderboardSearch">
  <div id="leaderboardOwn" hidden><p id="leaderboardOwnText"></p><button id="leaderboardJumpToMe"></button></div>
  <table class="lb-table"><thead><tr id="leaderboardHeadRow"></tr></thead><tbody id="leaderboardTableBody"></tbody></table>
</body></html>`;

function player(n, extra) {
  return { steamId: "7656119800000000" + n, personaName: "Player" + n, avatarUrl: null, skillRating: 2000 - n, matches: 20, winRate: 50, ...extra };
}

async function loadBoard(players) {
  const window = await loadClientScript(["util.js", "leaderboard.js"], {
    html: BOARD_HTML,
    stub: (w) => {
      w.CSAuth = { getCurrentUser: async () => ({ steamId: ME }) };
      w.Element.prototype.scrollIntoView = function () { w.scrolledTo = this; };
    },
    fetch: async (url) => ({
      ok: true,
      status: 200,
      json: async () => (String(url).includes("leaderboard") ? { players } : { user: { steamId: ME }, steamId: ME })
    })
  });
  await new Promise((r) => setTimeout(r, 60));
  return window;
}

const rows = (w) => [...w.document.querySelectorAll("#leaderboardTableBody tr:not(.lb-empty)")];

test("leaderboard lists every player once, the top three in the same rows as everyone else", async () => {
  const w = await loadBoard([1, 2, 3, 4].map((n) => player(n)));
  assert.equal(rows(w).length, 4);
  assert.equal(w.document.querySelectorAll("#leaderboardTableBody a[href*='steamId=']").length, 4);
});

test("leaderboard escapes player names", async () => {
  const w = await loadBoard([player(1, { personaName: "<img src=x onerror=alert(1)>" }), player(2)]);
  assert.equal(w.document.querySelector("#leaderboardTableBody img[src='x']"), null);
  assert.match(rows(w)[0].textContent, /<img src=x/);
});

test("leaderboard shows your own place, and Jump to me goes to your row even mid-search", async () => {
  const w = await loadBoard([1, 2, 3].map((n) => player(n)));
  assert.equal(w.document.getElementById("leaderboardOwn").hidden, false);
  assert.match(w.document.getElementById("leaderboardOwnText").textContent, /#2/);
  const search = w.document.getElementById("leaderboardSearch");
  search.value = "player3";
  search.dispatchEvent(new w.Event("input", { bubbles: true }));
  assert.equal(rows(w).filter((r) => !r.hidden).length, 1);
  w.document.getElementById("leaderboardJumpToMe").click();
  assert.ok(w.scrolledTo.classList.contains("is-you"));
  assert.equal(w.scrolledTo.hidden, false);
});

test("an empty leaderboard says so", async () => {
  const w = await loadBoard([]);
  assert.equal(rows(w).length, 0);
  assert.match(w.document.getElementById("leaderboardTableBody").textContent, /No ranked players yet/);
});

test("Home lists each online friend once, five at most, and counts the rest", async () => {
  const now = Math.floor(Date.now() / 1000);
  const friends = [1, 2, 3, 4, 5, 6, 7].map((n) => ({ ...player(n), state: "accepted", lastSeenAt: now }));
  friends.push({ ...player(8), state: "accepted", lastSeenAt: now - 90000 });
  const w = await loadClientScript(["util.js", "home.js"], {
    html: '<!doctype html><html><body><div id="dashboardFriends"></div></body></html>',
    fetch: async (url) => ({ ok: true, status: 200, json: async () => (String(url) === "/api/friends" ? { friends } : {}) })
  });
  await new Promise((r) => setTimeout(r, 60));
  const box = w.document.getElementById("dashboardFriends");
  const names = [...box.querySelectorAll(".friend-row-name")].map((e) => e.textContent);
  assert.deepEqual(names, ["Player1", "Player2", "Player3", "Player4", "Player5"]);
  assert.equal(box.querySelectorAll("img").length, 5);
  assert.match(box.textContent, /7 of 8 friends online now/);
  assert.match(box.textContent, /and 2 more/);
});
