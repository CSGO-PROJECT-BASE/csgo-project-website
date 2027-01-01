"use strict";

// The rules for memberships given as a prize (24 Dec 2026). Pure functions:
// no database, no clock. server/lib/giftsDb.js does the reading and writing.
//
//   1. One gift runs at a time: the higher level first, then the one that was
//      there first. The others wait and lose no days.
//   2. A higher gift starts at once. The days left of the lower one come after.
//   3. Taking one back closes the gap: the gifts behind it move forward.
//   4. A Major gift behind a paid membership of the same or a higher level is
//      saved: no dates, only the days left. It starts once that membership
//      has really ended (blockedRank below).
//   5. A gift that starts in the middle of a day gets the rest of that day on
//      top, so 7 days are never less than 7.
//
// "donator" is Supporter and "supporter" is Supporter+, as everywhere here.
// Days are "YYYY-MM-DD" in UK time. `until` is the last day, counted in full.

const RANK = { donator: 0, supporter: 1 };
const DAY_MS = 24 * 60 * 60 * 1000;

// Days a saved gift waits after a paid membership ended.
const WAIT_CANCELLED = 1; // Patreon clearly says they cancelled: the next day
const WAIT_UNCLEAR = 3;
const WAIT_DECLINED = 14; // a declined payment may still be put right

const DAY = /^\d{4}-\d{2}-\d{2}$/;

function dayNumber(day) {
  if (!DAY.test(String(day))) throw new Error("not a YYYY-MM-DD day");
  return Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
}

function addDays(day, n) {
  return new Date((dayNumber(day) + n) * DAY_MS).toISOString().slice(0, 10);
}

function daysBetween(from, to) {
  return dayNumber(to) - dayNumber(from);
}

function laterDay(a, b) {
  return a > b ? a : b;
}

function rankOf(role) {
  return typeof role === "string" && Object.hasOwn(RANK, role) ? RANK[role] : -1;
}

// Only a Major gift is saved behind a paid membership. Cup weeks and
// giveaways simply run beside it.
function canBeSaved(ref) {
  return String(ref).startsWith("major-");
}

// gifts: one player's gifts [{ id, ref, role, status, start, until, daysLeft }]
//   status "active" (running) or "pending" (waiting with dates, or saved)
// blockedRank: the level a paid membership blocks, -1 for none
// midDay: true when somebody gives or takes back a gift, false for the half
//   hourly job, which starts gifts at the beginning of their day
// Returns only what has to change: [{ id, status, start, until, daysLeft }]
function planGifts({ gifts = [], today, blockedRank = -1, midDay = false }) {
  const changes = [];
  const change = (g, next) => {
    if (g.status !== next.status || (g.start || null) !== next.start || (g.until || null) !== next.until || (g.daysLeft ?? null) !== next.daysLeft) {
      changes.push({ id: g.id, ...next });
    }
  };

  // How many days each gift still has after today.
  const queue = [];
  let endsTonight = -1; // level of a gift on its last day
  let covered = today;
  const running = gifts.filter((g) => g.status === "active" && DAY.test(String(g.until)));
  running.sort((a, b) => (a.until < b.until ? -1 : a.until > b.until ? 1 : a.id - b.id));
  for (const g of running) {
    if (g.until < today) {
      change(g, { status: "canceled", start: g.start || null, until: g.until, daysLeft: null });
      continue;
    }
    // Two running at once can only come from the Christmas 2026 .bat, which
    // put the second one's end behind the first one's.
    // The version live since 25 Dec 2026 writes "active" on a waiting gift too, with its first day still to come: its days
    // count from there, and it doesn't run yet.
    const waits = DAY.test(String(g.start)) && g.start > today;
    if (waits) covered = laterDay(covered, addDays(g.start, -1));
    const left = daysBetween(covered, laterDay(covered, g.until));
    covered = laterDay(covered, g.until);
    if (left > 0) queue.push({ g, left, running: !waits });
    else endsTonight = Math.max(endsTonight, rankOf(g.role));
  }
  for (const g of gifts) {
    if (g.status !== "pending") continue;
    const dated = DAY.test(String(g.start)) && DAY.test(String(g.until));
    const left = dated ? daysBetween(g.start, g.until) + 1 : Number(g.daysLeft) || 0;
    if (left > 0) queue.push({ g, left, running: false });
  }

  const free = [];
  for (const q of queue) {
    if (canBeSaved(q.g.ref) && blockedRank >= rankOf(q.g.role)) {
      change(q.g, { status: "pending", start: null, until: null, daysLeft: q.left });
    } else {
      free.push(q);
    }
  }
  free.sort((a, b) =>
    rankOf(b.g.role) - rankOf(a.g.role) ||
    Number(b.running) - Number(a.running) ||
    (a.g.start || "9999").localeCompare(b.g.start || "9999") ||
    a.g.id - b.g.id
  );

  // A gift on its last day still covers today, so the next one starts tomorrow,
  // unless that one is a higher level.
  let lastDay = null;
  if (free.length && !free[0].running && endsTonight >= rankOf(free[0].g.role)) lastDay = today;
  for (const q of free) {
    if (lastDay === null) {
      // The one that runs now.
      const start = q.running ? q.g.start || today : today;
      const until = addDays(today, q.running || midDay ? q.left : q.left - 1);
      change(q.g, { status: "active", start, until, daysLeft: null });
      lastDay = until;
    } else {
      const until = addDays(lastDay, q.left);
      change(q.g, { status: "pending", start: addDays(lastDay, 1), until, daysLeft: null });
      lastDay = until;
    }
  }
  return changes;
}

// How a gift stands, for the host, the admin list and the bot.
function describeGift(g, today) {
  const dated = DAY.test(String(g.start)) && DAY.test(String(g.until));
  if (g.status === "active" && g.until >= today) {
    return { state: "running", start: g.start, until: g.until, daysLeft: daysBetween(today, g.until) };
  }
  if (g.status === "pending" && dated) {
    return { state: "waiting", start: g.start, until: g.until, daysLeft: daysBetween(g.start, g.until) + 1 };
  }
  if (g.status === "pending") return { state: "saved", start: "", until: "", daysLeft: Number(g.daysLeft) || 0 };
  return { state: "ended", start: g.start || "", until: g.until || "", daysLeft: 0 };
}

// ---- who pays --------------------------------------------------------------
//
// One player's facts, as giftsDb.readPaidFacts returns them:
//   payments: [{ role, plan, status, createdAt }]            from donators
//   patreon:  [{ role, status, amount, createdAt, updatedAt, endedDay, member }]
//     one for each "patreon:" row. member is what Patreon last said:
//     { role, patronStatus, lastChargeStatus, amountCents, pledgeStart,
//       notPaying, endedByPatreon, linkedSteamId, linkedAt } or null

function lifetimeRank(payments, at) {
  let base = -1;
  let upgrade = -1;
  for (const p of payments) {
    if (p.status !== "paid" || (at !== undefined && p.createdAt > at)) continue;
    if (p.plan === "lifetime") base = Math.max(base, rankOf(p.role));
    if (p.plan === "upgrade") upgrade = Math.max(upgrade, rankOf(p.role));
  }
  return base >= 0 ? Math.max(base, upgrade) : -1;
}

function isChargedBack(payments) {
  return payments.some((p) => p.status === "disputed");
}

function costsMoney(row) {
  const m = row.member;
  if (m && m.notPaying === true) return false;
  return m && row.status === "active" ? m.amountCents > 0 : row.amount > 0;
}

function wasRunning(row, at) {
  if (row.status !== "active") return row.createdAt <= at && row.updatedAt > at;
  const m = row.member;
  const known = m && m.pledgeStart > 0;
  // They stopped and came back later than `at`.
  if (known && m.pledgeStart > at) return false;
  if (row.createdAt <= at) return true;
  // We heard late, but Patreon says they were a member by then. The accounts
  // must have been linked by then too, or one paid membership could be moved
  // from player to player and count for each of them.
  return Boolean(known && m.linkedAt > 0 && m.linkedAt <= at);
}

// Which level a player was paying for at the moment `at` (seconds):
// "supporter", "donator" or "none".
function paidLevelAt({ payments = [], patreon = [] }, at) {
  if (isChargedBack(payments)) return "none";
  let rank = lifetimeRank(payments, at);
  for (const row of patreon) {
    if (costsMoney(row) && wasRunning(row, at)) rank = Math.max(rank, rankOf(row.role));
  }
  return rank === 1 ? "supporter" : rank === 0 ? "donator" : "none";
}

// The highest level a paid membership holds up saved gifts for today. That is
// one running now, one for life, or one that ended too short a time ago.
function blockedRankOn({ payments = [], patreon = [] }, steamId, today) {
  let rank = lifetimeRank(payments);
  for (const row of patreon) {
    if (rankOf(row.role) <= rank || !costsMoney(row)) continue;
    if (row.status === "active") {
      rank = rankOf(row.role);
      continue;
    }
    const m = row.member;
    if (m && m.role && m.linkedSteamId === steamId) continue; // changed level: the active row counts
    if (m && m.role && !m.linkedSteamId) {
      rank = rankOf(row.role); // only unlinked, still paying on Patreon
      continue;
    }
    if (!DAY.test(String(row.endedDay))) continue;
    const declined = Boolean(m) && (m.patronStatus === "declined_patron" || /^(declined|fraud)$/i.test(m.lastChargeStatus || ""));
    const cancelled = Boolean(m) && !m.role && m.patronStatus === "former_patron" && m.endedByPatreon === true && !declined;
    const wait = cancelled ? WAIT_CANCELLED : m && m.patronStatus === "declined_patron" ? WAIT_DECLINED : WAIT_UNCLEAR;
    if (daysBetween(row.endedDay, today) < wait) rank = rankOf(row.role);
  }
  return rank;
}

module.exports = {
  WAIT_CANCELLED,
  WAIT_UNCLEAR,
  WAIT_DECLINED,
  addDays,
  daysBetween,
  rankOf,
  canBeSaved,
  planGifts,
  describeGift,
  lifetimeRank,
  isChargedBack,
  paidLevelAt,
  blockedRankOn
};
