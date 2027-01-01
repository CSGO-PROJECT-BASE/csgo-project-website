"use strict";

// The two memberships and their prices, the daily drop limit, the monthly goal
// and the Discord thank-you templates (server/lib/discordDonationNotifier.js) -
// see server/data/donations-config.json. Memberships are sold on Patreon only.
//
// Re-read from disk whenever the file's mtime changes (checked with a cheap
// fs.statSync on every call, not on a timer) rather than loaded once at
// startup - editing the JSON file and reloading the page is enough to see the
// change; no server restart needed. Falls back to hardcoded defaults if the
// file is missing/unreadable/invalid JSON, same fail-soft approach
// priceSheet.js uses for its own data files, so a bad edit degrades to
// generic copy instead of crashing every request that renders the page.

const fs = require("fs");
const path = require("path");

const CONFIG_PATH = path.join(__dirname, "..", "data", "donations-config.json");

// The two paid roles. Prices are pounds. Patreon takes the money, so a price
// changed here must be changed on Patreon too. Lifetime roles are not sold any
// more; their prices only label payments taken before that.
// Ids are the old words on purpose - see the note above DEFAULTS.
const DEFAULT_TIERS = [
  {
    id: "donator",
    name: "Supporter",
    tag: "",
    monthlyPrice: 4,
    lifetimePrice: 50,
    perks: ["Access to the highlight clip feature in the CS:GO Project app", "More in-application rewards when you play", "Supporter role on our Discord"]
  },
  {
    id: "supporter",
    name: "Supporter+",
    tag: "Most rewards",
    monthlyPrice: 8,
    lifetimePrice: 80,
    perks: ["Access to the highlight clip feature in the CS:GO Project app", "More in-application rewards when you play than Supporter", "Supporter+ role on our Discord"]
  }
];

// The same wording as server/data/donations-config.json, used only if that
// file is missing or cannot be read. The two memberships are shown to players
// as Supporter and Supporter+. Their ids are still the old words ("donator" is Supporter, "supporter" is Supporter+)
// because the database, the game servers and the Discord bot all store those
// ids, and changing them would move people who already paid to the wrong one.
const DEFAULTS = {
  currency: "GBP",
  monthlyGoal: 50,
  tiers: DEFAULT_TIERS,
  dailyDropLimit: 40, // 4 Nov 2026: was 20
  discordMessageTemplate: "{donorName} just became a lifetime {role} ({amount}). Thank you for supporting CS:GO Project!",
  discordMessageTemplateNoAmount: "{donorName} just became a lifetime {role}. Thank you for supporting CS:GO Project!",
  discordUpgradeTemplate: "{donorName} just upgraded to lifetime {role} ({amount}). Thank you for supporting CS:GO Project!",
  discordUpgradeTemplateNoAmount: "{donorName} just upgraded to lifetime {role}. Thank you for supporting CS:GO Project!",
  discordSubscriptionTemplate: "{donorName} just became a monthly {role} at {amount}/month. Thank you!",
  discordSubscriptionTemplateNoAmount: "{donorName} just became a monthly {role}. Thank you!",
  discordAnonymousName: "A member"
};

let cached = null;
let cachedMtimeMs = null;
let warnedMissing = false;

function price(value) {
  const n = Math.round(Number(value) * 100) / 100;
  return Number.isFinite(n) && n > 0 ? n : null;
}

// A tier with a bad id or a bad price is dropped rather than shown, since a
// wrong price on a buy button is worse than a missing card. If nothing valid
// is left, the built-in tiers above are used instead.
function normalizeTiers(raw) {
  if (!Array.isArray(raw)) return DEFAULT_TIERS;
  const seen = new Set();
  const tiers = [];
  for (const t of raw) {
    if (!t || typeof t !== "object") continue;
    const id = typeof t.id === "string" ? t.id.trim().toLowerCase() : "";
    if (!/^[a-z][a-z0-9-]{0,31}$/.test(id) || seen.has(id)) continue;
    const monthlyPrice = price(t.monthlyPrice);
    const lifetimePrice = price(t.lifetimePrice);
    if (monthlyPrice === null || lifetimePrice === null) continue;
    seen.add(id);
    tiers.push({
      id,
      name: typeof t.name === "string" && t.name.trim() ? t.name.trim() : id,
      tag: typeof t.tag === "string" ? t.tag.trim() : "",
      monthlyPrice,
      lifetimePrice,
      perks: Array.isArray(t.perks) ? t.perks.filter((p) => typeof p === "string" && p.trim()).map((p) => p.trim()) : []
    });
  }
  return tiers.length ? tiers : DEFAULT_TIERS;
}

function normalize(raw) {
  const cfg = { ...DEFAULTS, ...(raw && typeof raw === "object" ? raw : {}) };

  // Defensive coercion, same fail-soft stance as the fallback above - a typo
  // in the JSON (a string where a number belongs, a missing array) degrades
  // to the matching default field instead of breaking the page.
  const goal = Number(cfg.monthlyGoal);
  const dropLimit = Number(cfg.dailyDropLimit);

  return {
    ...cfg,
    tiers: normalizeTiers(cfg.tiers),
    monthlyGoal: Number.isFinite(goal) && goal > 0 ? goal : DEFAULTS.monthlyGoal,
    dailyDropLimit: Number.isInteger(dropLimit) && dropLimit >= 0 ? dropLimit : DEFAULTS.dailyDropLimit,
    currency: typeof cfg.currency === "string" && cfg.currency.length === 3 ? cfg.currency.toUpperCase() : DEFAULTS.currency
  };
}

// Reads the settings for payments.
function getConfig() {
  let stat;
  try {
    stat = fs.statSync(CONFIG_PATH);
  } catch {
    if (!warnedMissing) {
      console.warn(`donationsConfig: ${CONFIG_PATH} not found - using built-in defaults.`);
      warnedMissing = true;
    }
    return normalize(null);
  }

  if (cached && cachedMtimeMs === stat.mtimeMs) {
    return cached;
  }

  try {
    const raw = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    cached = normalize(raw);
    cachedMtimeMs = stat.mtimeMs;
    warnedMissing = false;
  } catch (e) {
    console.warn(`donationsConfig: failed to parse ${CONFIG_PATH} (${e.message}) - using built-in defaults.`);
    cached = normalize(null);
    cachedMtimeMs = stat.mtimeMs;
  }
  return cached;
}

module.exports = { getConfig };
