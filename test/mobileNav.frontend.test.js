"use strict";

// Frontend coverage for js/sidebar.js's mobile "more" sheet (priority #6) -
// the small popover that gives the 5-slot bottom nav (visible below 640px,
// see css/app.css) a path to Profile/Friends/Skins Database/Exchange/
// Project/Donations/Admin, none of which fit in the 5 slots themselves.
// Focused on the real interaction contract: aria-expanded stays in sync,
// Escape closes it and returns focus to the trigger, and a backdrop click
// closes it - all real keyboard/screen-reader-relevant behavior, not just
// "does clicking toggle a class".

const test = require("node:test");
const assert = require("node:assert/strict");
const { loadClientScript } = require("../test-utils/loadClientScript");

// js/sidebar.js's DOMContentLoaded handler runs the desktop sidebar-collapse
// setup FIRST, in its own try block that does an early `return` (from the
// WHOLE handler, not just that block) when #appSidebar/.app-shell/
// .sidebar-collapse-btn aren't found - so the mobile "more" sheet setup
// right after it never runs at all without these present too, even though
// this suite has nothing to do with the desktop collapse behavior itself.
const SIDEBAR_HTML = `<!doctype html><html><body>
  <div class="app-shell">
    <div id="appSidebar">
      <button type="button" class="sidebar-collapse-btn"></button>
    </div>
  </div>
  <button type="button" id="bottomNavMoreBtn" aria-haspopup="true" aria-expanded="false" aria-controls="bottomNavMoreSheet">More</button>
  <div class="bottom-nav-more-backdrop" id="bottomNavMoreBackdrop" hidden></div>
  <div class="bottom-nav-more-sheet" id="bottomNavMoreSheet" role="menu" aria-label="More" hidden>
    <a class="bottom-nav-more-item" href="/pages/profile.html" role="menuitem">Profile</a>
    <a class="bottom-nav-more-item" href="/pages/friends.html" role="menuitem">Friends</a>
    <a class="bottom-nav-more-item" href="/pages/csdb.html" role="menuitem">Skins Database</a>
  </div>
</body></html>`;

async function setupSidebar() {
  return loadClientScript("sidebar.js", { html: SIDEBAR_HTML });
}

test("opening the sheet shows it, marks the trigger expanded, and focuses the first item", async () => {
  const window = await setupSidebar();
  const btn = window.document.getElementById("bottomNavMoreBtn");
  const sheet = window.document.getElementById("bottomNavMoreSheet");
  const backdrop = window.document.getElementById("bottomNavMoreBackdrop");

  btn.click();

  assert.equal(sheet.hidden, false);
  assert.equal(backdrop.hidden, false);
  assert.equal(btn.getAttribute("aria-expanded"), "true");
  assert.equal(window.document.activeElement, sheet.querySelector(".bottom-nav-more-item"));
});

test("clicking the trigger again closes the sheet (toggle)", async () => {
  const window = await setupSidebar();
  const btn = window.document.getElementById("bottomNavMoreBtn");
  const sheet = window.document.getElementById("bottomNavMoreSheet");

  btn.click();
  assert.equal(sheet.hidden, false);
  btn.click();
  assert.equal(sheet.hidden, true);
  assert.equal(btn.getAttribute("aria-expanded"), "false");
});

test("clicking the backdrop closes the sheet", async () => {
  const window = await setupSidebar();
  const btn = window.document.getElementById("bottomNavMoreBtn");
  const sheet = window.document.getElementById("bottomNavMoreSheet");
  const backdrop = window.document.getElementById("bottomNavMoreBackdrop");

  btn.click();
  assert.equal(sheet.hidden, false);
  backdrop.click();
  assert.equal(sheet.hidden, true);
  assert.equal(backdrop.hidden, true);
});

test("pressing Escape while open closes the sheet and returns focus to the trigger button", async () => {
  const window = await setupSidebar();
  const btn = window.document.getElementById("bottomNavMoreBtn");
  const sheet = window.document.getElementById("bottomNavMoreSheet");

  btn.click();
  assert.equal(sheet.hidden, false);

  window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));

  assert.equal(sheet.hidden, true, "Escape must close the sheet");
  assert.equal(btn.getAttribute("aria-expanded"), "false");
  assert.equal(window.document.activeElement, btn, "focus must return to the trigger button, not get lost on the closed sheet");
});

test("Escape does nothing when the sheet is already closed (no error, no state change)", async () => {
  const window = await setupSidebar();
  const sheet = window.document.getElementById("bottomNavMoreSheet");
  assert.equal(sheet.hidden, true);
  assert.doesNotThrow(() => {
    window.document.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  });
  assert.equal(sheet.hidden, true);
});
