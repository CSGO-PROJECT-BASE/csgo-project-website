// Database door for the website's own tables.

"use strict";

const mysql = require("mysql2/promise");

let pool = null;

function isConfigured() {
  return Boolean(process.env.WRITE_DB_HOST && process.env.WRITE_DB_USER && process.env.WRITE_DB_NAME);
}

function getPool() {
  if (!pool) {
    pool = mysql.createPool({
      host: process.env.WRITE_DB_HOST,
      port: Number(process.env.WRITE_DB_PORT) || 3306,
      user: process.env.WRITE_DB_USER,
      password: process.env.WRITE_DB_PASSWORD || "",
      database: process.env.WRITE_DB_NAME,
      waitForConnections: true,
      connectionLimit: 5,
      connectTimeout: 4000
    });
  }
  return pool;
}

module.exports = { getPool, isConfigured };
