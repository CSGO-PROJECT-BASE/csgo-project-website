// Allows a return address only when it is on our own site.

"use strict";

// Is this a page of our own site?
function isSafeRedirect(path) {
  if (typeof path !== "string" || path.length === 0) {
    return false;
  }
  if (path.charAt(0) !== "/" || path.charAt(1) === "/" || path.charAt(1) === "\\") {
    return false;
  }
  if (path.indexOf("\\") !== -1) {
    return false;
  }
  // 10 Nov 2026 sweep: browsers silently drop tabs and line breaks from a
  // web address, so "/<tab>/evil.com" turns into "//evil.com" (another site).
  // No real page address has these characters in it.
  for (let i = 0; i < path.length; i++) {
    const code = path.charCodeAt(i);
    if (code < 32 || code === 127) {
      return false;
    }
  }
  return true;
}

module.exports = { isSafeRedirect };
