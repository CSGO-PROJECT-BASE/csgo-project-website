"use strict";
// PM2 process config - keeps the website running as a background service on
// the VPS: survives an SSH session closing, restarts automatically if the
// process crashes, and can be told to restart on boot (see DEPLOY.md's
// `pm2 startup` step). Node's own `--watch` (used for local dev via
// `npm run dev`) is deliberately NOT used here - that's a development
// convenience for picking up file edits, not something a production
// deployment wants (a production restart should be a deliberate `pm2
// restart`, e.g. after a `git pull`, not automatic on every file touch).
//
// Usage (see DEPLOY.md for the full walkthrough):
//   pm2 start deploy/ecosystem.config.js
//   pm2 save            # persist the process list across reboots
//   pm2 startup         # print (and follow) the command to auto-start pm2 itself on boot
//   pm2 logs csgo-project-website
//   pm2 restart csgo-project-website   # after pulling new code
//
// The second app below (csgo-project-db-api) is only needed if a
// separate deployment of this same site (e.g. on shared hosting with no
// direct MySQL access) needs to reach this VPS's database through the
// internal DB API instead of connecting directly - see
// deploy/DB-API-DEPLOY.md. If that doesn't apply to you, ignore it; `pm2
// start` still starts both apps listed here, so either remove that entry or
// just leave it running (it idles harmlessly with nothing calling it).
// Conversely, on a Linux VPS that only hosts the database + this API
// (website on shared hosting), start ONLY that entry:
//   pm2 start deploy/ecosystem.config.js --only csgo-project-db-api
// otherwise the website process also starts here, fails its own
// SITE_URL/SESSION_SECRET checks and restart-loops.
//
// The actual production database VPS is WINDOWS, where PM2 can't
// auto-start on boot - deploy/DEPLOYMENT-MANUAL.md uses NSSM
// (deploy/windows/install-services.ps1) and Caddy (deploy/Caddyfile.example)
// there instead of this file + Nginx. This file stays for Linux hosts.
module.exports = {
  apps: [
    {
      name: "csgo-project-website",
      script: "server/index.js",
      // Run from the repo root regardless of where `pm2 start` is invoked
      // from, so this file can be started via an absolute path
      // (`pm2 start /var/www/csgo-project-website/deploy/ecosystem.config.js`)
      // without needing to `cd` there first.
      cwd: __dirname + "/..",
      instances: 1,
      exec_mode: "fork",
      // NODE_ENV=production is also expected to be set in .env - set here
      // too as a safety net, since it's security-relevant (secure session
      // cookies, the SITE_URL requirement) and PM2's own env takes
      // precedence, so a misconfigured .env can't silently downgrade it.
      env: {
        NODE_ENV: "production"
      },
      // Every app-data (`.env`, session secret, DB credentials) is read via
      // dotenv from the repo's own .env file, not from anything set here -
      // nothing else needs to be duplicated into this config.
      max_memory_restart: "300M",
      autorestart: true,
      // node --watch's file-watching is a dev-only concern; PM2's own
      // `watch` option is a different (also dev-oriented) feature that
      // restarts on file changes - explicitly off so a routine file touch
      // (e.g. a log rotation, an editor's temp file) can never bounce the
      // live site.
      watch: false,
      // Keeps a rolling log instead of one file growing forever.
      max_restarts: 10,
      min_uptime: "10s",
      out_file: "logs/out.log",
      error_file: "logs/error.log",
      time: true
    },
    {
      name: "csgo-project-db-api",
      script: "server/db-api/index.js",
      cwd: __dirname + "/..",
      instances: 1,
      exec_mode: "fork",
      env: {
        NODE_ENV: "production"
      },
      // Reads its own .env via dotenv, same as the main app - see
      // deploy/DB-API-DEPLOY.md for what needs to be in it
      // (INTERNAL_API_TOKEN plus the same WHITELIST_DB_*/WRITE_DB_*/
      // SESSION_DB_* vars the main app already uses).
      max_memory_restart: "300M",
      autorestart: true,
      watch: false,
      max_restarts: 10,
      min_uptime: "10s",
      out_file: "logs/db-api-out.log",
      error_file: "logs/db-api-error.log",
      time: true
    }
  ]
};
