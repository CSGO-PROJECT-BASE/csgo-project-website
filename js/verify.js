// The Copy button on the verify page (22 Dec 2026). The page works without
// it: the code is plain text that can be selected and copied by hand.
(function () {
  'use strict';
  const button = document.querySelector('[data-copy-target]');
  if (!button || !navigator.clipboard) return;
  const target = document.getElementById(button.getAttribute('data-copy-target'));
  if (!target) return;
  button.hidden = false;
  button.addEventListener('click', function () {
    navigator.clipboard.writeText(target.textContent.trim()).then(function () {
      button.textContent = 'Copied';
      setTimeout(function () { button.textContent = 'Copy'; }, 2000);
    }, function () {
      button.textContent = 'Select the code and copy it';
    });
  });
})();
