// Runs synchronously (no `defer`) before first paint so CSS that targets
// `.js` can rely on it - this used to be an inline <script> in
// views/partials/head.ejs, moved out here so the CSP in server/index.js
// doesn't need scriptSrc: 'unsafe-inline'.
document.documentElement.classList.add('js');
