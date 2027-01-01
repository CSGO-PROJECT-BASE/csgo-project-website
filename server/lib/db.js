// Database door that can only read.

"use strict";

const mysql = require("mysql2/promise");

let pool = null;

function isConfigured() {
  return Boolean(process.env.WHITELIST_DB_HOST && process.env.WHITELIST_DB_USER && process.env.WHITELIST_DB_NAME);
}

function getPool() {
  if (!pool) {
    pool = mysql.createPool({
      host: process.env.WHITELIST_DB_HOST,
      port: Number(process.env.WHITELIST_DB_PORT) || 3306,
      user: process.env.WHITELIST_DB_USER,
      password: process.env.WHITELIST_DB_PASSWORD || "",
      database: process.env.WHITELIST_DB_NAME,
      waitForConnections: true,
      connectionLimit: 10,
      connectTimeout: 4000
    });
  }
  return pool;
}

module.exports = { getPool, isConfigured };
