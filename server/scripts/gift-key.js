"use strict";

// Makes the key the host uses for /host/* (24 Dec 2026) and writes it in two
// places: HOST_API_TOKEN in this folder's .env, and host_api_token in
// csgo_project_roles.cfg beside the host. Started by "Set up prize
// memberships - run on the host VPS.bat". The key itself is NEVER shown,
// logged or copied anywhere else.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const MIN = 32;

// Changes one "name=value" line, or adds it at the end. Nothing else moves.
function setLine(text, name, value) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const line = new RegExp(`^${name}=.*?(?=\\r?$)`, "m");
  if (line.test(text)) return text.replace(line, () => `${name}=${value}`);
  return text + (text && !text.endsWith("\n") ? eol : "") + `${name}=${value}${eol}`;
}

function getLine(text, name) {
  const found = text.match(new RegExp(`^${name}=(.*?)\\s*$`, "m"));
  return found ? found[1].replace(/^(["'])(.*)\1$/, "$2") : "";
}

// Written beside the file first, then swapped in, so a fault never leaves
// half a settings file.
function save(file, text) {
  const next = `${file}.new`;
  try {
    fs.writeFileSync(next, text, { mode: 0o600 });
    fs.renameSync(next, file);
  } catch (e) {
    try {
      fs.unlinkSync(next);
    } catch {
      // It was never made.
    }
    throw e;
  }
}

// "made", "same" (both files already agree) or "copied" (one had it).
function setKey(envFile, rolesFile) {
  const env = fs.readFileSync(envFile, "utf8");
  const roles = fs.readFileSync(rolesFile, "utf8");
  const inEnv = getLine(env, "HOST_API_TOKEN");
  const inRoles = getLine(roles, "host_api_token");
  const others = ["INTERNAL_API_TOKEN", "BOT_API_TOKEN", "GAME_API_TOKEN"].map((n) => getLine(env, n)).filter(Boolean);
  const usable = inEnv.length >= MIN && !others.includes(inEnv);
  if (usable && inEnv === inRoles) return "same";
  const key = usable ? inEnv : crypto.randomBytes(32).toString("hex");
  if (!usable) save(envFile, setLine(env, "HOST_API_TOKEN", key));
  save(rolesFile, setLine(roles, "host_api_token", key));
  return usable ? "copied" : "made";
}

module.exports = { setKey, setLine };

if (require.main === module) {
  try {
    const how = setKey(path.join(__dirname, "..", "..", ".env"), process.argv[2]);
    console.log(how === "same" ? " The key was already there, in both files." : " The key is in both files. It is not shown here, and nobody needs to see it.");
  } catch (e) {
    console.error(` The key could not be saved (${e.code || "unknown fault"}). Run this again.`);
    process.exit(1);
  }
}
