// The database door for sign-ins only.

"use strict";

const mysql = require("mysql2/promise");

// Dedicated pool for the session store (server/lib/sessionStore.js).
//
// SESSION_DB_* now points at cs_website_session, a narrow account with only
// SELECT/INSERT/UPDATE/DELETE on website_sessions (see the GRANT at the
// bottom of sql/migrations/website_extensions.sql) - this used to piggyback
// on WRITE_DB_USER's credential (cs_website_write already had the same
// grant) as a stopgap until an admin account was available to provision a
// dedicated one; that's done now.
let pool = null;

function isConfigured() {
  return Boolean(process.env.SESSION_DB_HOST && process.env.SESSION_DB_USER && process.env.SESSION_DB_NAME);
}

function getPool() {
  if (!pool) {
    pool = mysql.createPool({
      host: process.env.SESSION_DB_HOST,
      port: Number(process.env.SESSION_DB_PORT) || 3306,
      user: process.env.SESSION_DB_USER,
      password: process.env.SESSION_DB_PASSWORD || "",
      database: process.env.SESSION_DB_NAME,
      waitForConnections: true,
      connectionLimit: 5,
      connectTimeout: 4000
    });
  }
  return pool;
}

module.exports = { getPool, isConfigured };
