"use strict";

// Must be required (and Sentry.init() called) before express and the route
// modules are required, so its auto-instrumentation can see them - see the
// top of server/index.js. A no-op (falls back to console-only error
// logging, same as before this existed) until SENTRY_DSN is set - see
// .env.example for how to get one.
const Sentry = require("@sentry/node");

if (process.env.SENTRY_DSN) {
  Sentry.init({
    dsn: process.env.SENTRY_DSN,
    environment: process.env.NODE_ENV || "development",
    // Error tracking only for now, not performance tracing - keep this at 0
    // until tracing is explicitly wanted, to avoid surprise event volume/cost.
    tracesSampleRate: 0,
    integrations: [Sentry.expressIntegration()]
  });
  console.log("Sentry error tracking enabled.");
} else {
  console.warn(
    "SENTRY_DSN is not set - errors will only be logged to the console, not tracked anywhere. " +
      "See .env.example for how to get a free Sentry DSN."
  );
}

process.on("unhandledRejection", (reason) => {
  console.error("Unhandled promise rejection:", reason);
  if (process.env.SENTRY_DSN) Sentry.captureException(reason);
});

module.exports = Sentry;
