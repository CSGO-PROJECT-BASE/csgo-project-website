"use strict";

// Escapes MySQL LIKE metacharacters (% and _) plus the backslash that would
// otherwise re-introduce them, so a user-supplied search term is matched as
// a literal substring rather than a wildcard pattern. Parameterized queries
// already stop this being a SQL-injection vector, but without this a search
// for e.g. "50%" or "a_b" silently behaves like "starts with 50" / matches
// any single char in place of the underscore - not what a search box user
// typing a literal % or _ expects, and a search for just "%" matches every
// row in the table.
function escapeLikePattern(value) {
  return String(value).replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

module.exports = { escapeLikePattern };
