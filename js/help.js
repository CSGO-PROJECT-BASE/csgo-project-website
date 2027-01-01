// The Help page (31 Oct 2026): the search box over the known issues, and
// opening an issue when a link points straight at it (help.html#issue-4551).
(function () {
  "use strict";

  var list = document.getElementById("issue-list");
  var input = document.getElementById("issue-filter");
  var none = document.getElementById("issue-none");
  if (!list) {
    return;
  }
  var issues = Array.prototype.slice.call(list.querySelectorAll(".help-issue"));

  function openFromAddress() {
    var id = window.location.hash.slice(1);
    if (!id) {
      return;
    }
    var target = document.getElementById(id);
    if (target && target.classList.contains("help-issue")) {
      target.open = true;
    }
  }

  function filter() {
    var words = input.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    var shown = 0;
    issues.forEach(function (issue) {
      var text = issue.textContent.toLowerCase();
      var match = words.every(function (word) {
        return text.indexOf(word) !== -1;
      });
      issue.hidden = !match;
      if (match) {
        shown += 1;
      }
    });
    if (none) {
      none.hidden = shown !== 0;
    }
  }

  if (input) {
    input.addEventListener("input", filter);
  }
  window.addEventListener("hashchange", openFromAddress);
  openFromAddress();
})();
