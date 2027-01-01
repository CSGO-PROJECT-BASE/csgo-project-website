"use strict";

// server/lib/giftRules.js: who gets which days of a membership won as a
// prize, and who counts as paying (24 Dec 2026). The dated examples are the
// ones in the plan the owner's rules were written down in.

const test = require("node:test");
const assert = require("node:assert/strict");
const rules = require("../server/lib/giftRules");

const PLUS = "supporter";
const BASIC = "donator";

// A small player: give, take back and let nights pass, the way giftsDb does.
class Player {
  constructor() {
    this.gifts = [];
    this.blocked = -1;
  }
  plan(today, midDay) {
    for (const c of rules.planGifts({ gifts: this.gifts, today, blockedRank: this.blocked, midDay })) {
      Object.assign(this.gifts.find((g) => g.id === c.id), c);
    }
  }
  give(today, ref, role, days) {
    this.plan(today, false);
    this.gifts.push({ id: this.gifts.length + 1, ref, role, status: "pending", start: null, until: null, daysLeft: days });
    this.plan(today, true);
  }
  takeBack(today, ref) {
    this.plan(today, false);
    Object.assign(this.gifts.find((g) => g.ref === ref), { status: "canceled", until: today, daysLeft: null });
    this.plan(today, true);
  }
  look(ref, today) {
    const g = rules.describeGift(this.gifts.find((x) => x.ref === ref), today);
    return [g.state, g.start, g.until, g.daysLeft];
  }
  dates(ref) {
    const g = this.gifts.find((x) => x.ref === ref);
    return [g.start, g.until];
  }
  // How many days each gift really covered, letting every night pass.
  run(from, to) {
    const used = {};
    for (let day = from; day <= to; day = rules.addDays(day, 1)) {
      this.plan(day, false);
      const on = this.gifts.filter((g) => g.status === "active");
      assert.ok(on.length <= 1, `two gifts at once on ${day}`);
      if (on.length) used[on[0].ref] = (used[on[0].ref] || 0) + 1;
    }
    return used;
  }
}

test("Supporter+ on Tuesday runs its week, Supporter won on Wednesday comes after it", () => {
  const p = new Player();
  p.give("2027-01-05", "cup5v5-1", PLUS, 7);
  p.give("2027-01-06", "cup2v2-2", BASIC, 7);
  assert.deepEqual(p.look("cup5v5-1", "2027-01-06"), ["running", "2027-01-05", "2027-01-12", 6]);
  assert.deepEqual(p.look("cup2v2-2", "2027-01-06"), ["waiting", "2027-01-13", "2027-01-19", 7]);
  assert.deepEqual(p.run("2027-01-06", "2027-02-01"), { "cup5v5-1": 7, "cup2v2-2": 7 });
});

test("Supporter first: Supporter+ starts at once and no Supporter day is lost", () => {
  const p = new Player();
  p.give("2027-01-05", "cup5v5-1", BASIC, 7);
  p.give("2027-01-06", "cup2v2-2", PLUS, 7);
  assert.deepEqual(p.look("cup2v2-2", "2027-01-06"), ["running", "2027-01-06", "2027-01-13", 7]);
  assert.deepEqual(p.look("cup5v5-1", "2027-01-06"), ["waiting", "2027-01-14", "2027-01-19", 6]);
  assert.deepEqual(p.run("2027-01-07", "2027-02-01"), { "cup2v2-2": 7, "cup5v5-1": 6 });
});

test("a giveaway month of Supporter+ in between", () => {
  const p = new Player();
  p.give("2027-01-01", "giveaway-1234567890123456", PLUS, 30);
  p.give("2027-01-05", "cup5v5-1", PLUS, 7);
  p.give("2027-01-06", "cup2v2-2", BASIC, 7);
  assert.deepEqual(p.dates("giveaway-1234567890123456"), ["2027-01-01", "2027-01-31"]);
  assert.deepEqual(p.dates("cup5v5-1"), ["2027-02-01", "2027-02-07"]);
  assert.deepEqual(p.dates("cup2v2-2"), ["2027-02-08", "2027-02-14"]);
});

test("a giveaway month of Supporter steps aside for a week of Supporter+", () => {
  const p = new Player();
  p.give("2027-01-01", "giveaway-1234567890123456", BASIC, 30);
  p.give("2027-01-05", "cup5v5-1", PLUS, 7);
  assert.deepEqual(p.dates("cup5v5-1"), ["2027-01-05", "2027-01-12"]);
  assert.deepEqual(p.dates("giveaway-1234567890123456"), ["2027-01-13", "2027-02-07"]);
});

test("a month from the Major, then both cups", () => {
  const p = new Player();
  p.give("2027-04-25", "major-3", PLUS, 30);
  p.give("2027-04-27", "cup5v5-9", PLUS, 7);
  p.give("2027-04-28", "cup2v2-10", BASIC, 7);
  assert.deepEqual(p.dates("major-3"), ["2027-04-25", "2027-05-25"]);
  assert.deepEqual(p.dates("cup5v5-9"), ["2027-05-26", "2027-06-01"]);
  assert.deepEqual(p.dates("cup2v2-10"), ["2027-06-02", "2027-06-08"]);
});

test("taking back the running gift starts the next one, with all its days", () => {
  const a = new Player();
  a.give("2027-01-05", "cup5v5-1", PLUS, 7);
  a.give("2027-01-06", "cup2v2-2", BASIC, 7);
  a.takeBack("2027-01-08", "cup5v5-1");
  assert.deepEqual(a.look("cup2v2-2", "2027-01-08"), ["running", "2027-01-08", "2027-01-15", 7]);

  const b = new Player();
  b.give("2027-01-05", "cup5v5-1", BASIC, 7);
  b.give("2027-01-06", "cup2v2-2", PLUS, 7);
  b.takeBack("2027-01-08", "cup2v2-2");
  assert.deepEqual(b.look("cup5v5-1", "2027-01-08"), ["running", "2027-01-08", "2027-01-14", 6]);
});

test("taking back one in the middle moves the last one forward and leaves the first alone", () => {
  const p = new Player();
  p.give("2027-01-05", "cup5v5-1", PLUS, 7);
  p.give("2027-01-06", "cup2v2-2", PLUS, 7);
  p.give("2027-01-07", "cup5v5-3", BASIC, 7);
  p.takeBack("2027-01-08", "cup2v2-2");
  assert.deepEqual(p.dates("cup5v5-1"), ["2027-01-05", "2027-01-12"]);
  assert.deepEqual(p.dates("cup5v5-3"), ["2027-01-13", "2027-01-19"]);
});

test("a gift given on another's last day waits for tomorrow, a higher one starts now", () => {
  const same = new Player();
  same.give("2027-01-05", "cup5v5-1", PLUS, 7);
  same.give("2027-01-12", "cup5v5-2", PLUS, 7);
  assert.deepEqual(same.dates("cup5v5-2"), ["2027-01-13", "2027-01-19"]);
  const higher = new Player();
  higher.give("2027-01-05", "cup5v5-1", BASIC, 7);
  higher.give("2027-01-12", "cup5v5-2", PLUS, 7);
  assert.deepEqual(higher.look("cup5v5-2", "2027-01-12"), ["running", "2027-01-12", "2027-01-19", 7]);
});

test("the half-hourly pass changes nothing on an ordinary day", () => {
  const p = new Player();
  p.give("2027-01-05", "cup5v5-1", PLUS, 7);
  p.give("2027-01-06", "cup2v2-2", BASIC, 7);
  for (const day of ["2027-01-06", "2027-01-09", "2027-01-12"]) {
    assert.deepEqual(rules.planGifts({ gifts: p.gifts, today: day }), [], day);
  }
});

test("a website that was off for days costs the waiting gift nothing", () => {
  const p = new Player();
  p.give("2027-01-05", "cup5v5-1", PLUS, 7);
  p.give("2027-01-06", "cup2v2-2", BASIC, 7);
  p.plan("2027-01-17", false);
  assert.deepEqual(p.look("cup2v2-2", "2027-01-17"), ["running", "2027-01-17", "2027-01-23", 6]);
});

test("two gifts from the Christmas .bat, both active with one end behind the other", () => {
  const gifts = [
    { id: 1, ref: "christmas-2026", role: PLUS, status: "active", start: "2026-12-27", until: "2027-01-26", daysLeft: null },
    { id: 2, ref: "new-year", role: PLUS, status: "active", start: "2027-01-02", until: "2027-02-25", daysLeft: null }
  ];
  assert.deepEqual(rules.planGifts({ gifts, today: "2027-01-05" }), [
    { id: 2, status: "pending", start: "2027-01-27", until: "2027-02-25", daysLeft: null }
  ]);
});

// ---- saved Major months ----------------------------------------------------

test("a Major month behind a paid membership is saved, starts when that ends, and is saved again", () => {
  const p = new Player();
  p.blocked = 1;
  p.give("2027-04-25", "major-3", PLUS, 30);
  assert.deepEqual(p.look("major-3", "2027-04-25"), ["saved", "", "", 30]);
  p.plan("2027-08-01", false);
  assert.deepEqual(p.look("major-3", "2027-08-01"), ["saved", "", "", 30]);
  p.blocked = -1;
  p.plan("2027-08-10", false);
  assert.deepEqual(p.look("major-3", "2027-08-10"), ["running", "2027-08-10", "2027-09-08", 29]);
  p.blocked = 1;
  p.plan("2027-08-15", false);
  assert.deepEqual(p.look("major-3", "2027-08-15"), ["saved", "", "", 24]);
});

test("paying for Supporter: Supporter+ starts at once, a month of Supporter is saved", () => {
  const p = new Player();
  p.blocked = 0;
  p.give("2027-04-25", "major-3", PLUS, 30);
  assert.equal(p.look("major-3", "2027-04-25")[0], "running");
  const q = new Player();
  q.blocked = 0;
  q.give("2027-04-25", "major-3", BASIC, 30);
  assert.equal(q.look("major-3", "2027-04-25")[0], "saved");
});

test("cup weeks and giveaways are never saved", () => {
  const p = new Player();
  p.blocked = 1;
  p.give("2027-01-05", "cup5v5-1", PLUS, 7);
  assert.equal(p.look("cup5v5-1", "2027-01-05")[0], "running");
});

test("a saved month also waits for a running gift", () => {
  const p = new Player();
  p.blocked = 1;
  p.give("2027-04-25", "major-3", PLUS, 30);
  p.give("2027-04-27", "cup5v5-9", PLUS, 7);
  p.blocked = -1;
  p.plan("2027-04-29", false);
  assert.deepEqual(p.dates("major-3"), ["2027-05-05", "2027-06-03"]);
});

// ---- who pays --------------------------------------------------------------

const AT = 1800000000;
const ME = "76561198000000001";
const member = (extra) => ({
  role: PLUS, patronStatus: "active_patron", lastChargeStatus: "Paid", amountCents: 800, pledgeStart: AT - 5000,
  notPaying: false, endedByPatreon: false, linkedSteamId: ME, linkedAt: AT - 9000, ...extra
});
const row = (extra, m) => ({
  role: PLUS, status: "active", amount: 8, createdAt: AT - 4000, updatedAt: AT + 10, endedDay: null, member: member(m), ...extra
});
const paid = (rows, payments = []) => rules.paidLevelAt({ payments, patreon: rows }, AT);

test("paying at the time asked about", () => {
  assert.equal(paid([row()]), "supporter");
  assert.equal(paid([row({ role: BASIC }, { role: BASIC, amountCents: 400 })]), "donator");
  assert.equal(paid([]), "none");
});

test("a late message from Patreon still counts, by Patreon's own time", () => {
  assert.equal(paid([row({ createdAt: AT + 900 })]), "supporter");
  assert.equal(paid([row({ createdAt: AT + 900 }, { pledgeStart: 0 })]), "none");
});

test("joining, coming back or linking after the time does not count", () => {
  assert.equal(paid([row({ createdAt: AT + 900 }, { pledgeStart: AT + 60 })]), "none");
  assert.equal(paid([row({}, { pledgeStart: AT + 60 })]), "none");
  assert.equal(paid([row({ createdAt: AT + 900 }, { linkedAt: AT + 60 })]), "none");
});

test("stopping after the time takes nothing away, stopping before does", () => {
  const gone = { role: null, patronStatus: "former_patron", amountCents: 0 };
  assert.equal(paid([row({ status: "canceled", updatedAt: AT + 60 }, gone)]), "supporter");
  assert.equal(paid([row({ status: "canceled", updatedAt: AT - 60 }, gone)]), "none");
});

test("a gifted or free Patreon place does not count", () => {
  assert.equal(paid([row({}, { notPaying: true })]), "none");
  assert.equal(paid([row({}, { amountCents: 0 })]), "none");
  assert.equal(paid([row({}, { notPaying: null })]), "supporter");
});

test("bought for life counts, a charge-back takes everything", () => {
  const life = { role: BASIC, plan: "lifetime", status: "paid", createdAt: AT - 100 };
  assert.equal(paid([], [life]), "donator");
  assert.equal(paid([], [life, { role: PLUS, plan: "upgrade", status: "paid", createdAt: AT - 50 }]), "supporter");
  assert.equal(paid([], [{ ...life, createdAt: AT + 1 }]), "none");
  assert.equal(paid([row()], [{ role: null, plan: null, status: "disputed", createdAt: 1 }]), "none");
});

test("how long a saved month waits after a paid membership ended", () => {
  const ended = (m) => ({ patreon: [row({ status: "canceled", endedDay: "2027-05-10" }, { role: null, amountCents: 0, ...m })] });
  const blocked = (m, day) => rules.blockedRankOn(ended(m), ME, day);
  const cancelled = { patronStatus: "former_patron", endedByPatreon: true };
  assert.equal(blocked(cancelled, "2027-05-10"), 1);
  assert.equal(blocked(cancelled, "2027-05-11"), -1);
  const guess = { patronStatus: "former_patron", endedByPatreon: false };
  assert.equal(blocked(guess, "2027-05-12"), 1);
  assert.equal(blocked(guess, "2027-05-13"), -1);
  const unpaid = { patronStatus: "former_patron", endedByPatreon: true, lastChargeStatus: "Declined" };
  assert.equal(blocked(unpaid, "2027-05-12"), 1);
  assert.equal(blocked(unpaid, "2027-05-13"), -1);
  const declined = { patronStatus: "declined_patron", lastChargeStatus: "Declined" };
  assert.equal(blocked(declined, "2027-05-23"), 1);
  assert.equal(blocked(declined, "2027-05-24"), -1);
});

test("a level change does not hold up a saved month, unlinking while still paying does", () => {
  const down = {
    patreon: [
      row({ status: "canceled", endedDay: "2027-05-10" }, { role: BASIC, amountCents: 400 }),
      row({ role: BASIC, amount: 4 }, { role: BASIC, amountCents: 400 })
    ]
  };
  assert.equal(rules.blockedRankOn(down, ME, "2027-05-10"), 0);
  const unlinked = { patreon: [row({ status: "canceled", endedDay: "2027-01-01" }, { linkedSteamId: null })] };
  assert.equal(rules.blockedRankOn(unlinked, ME, "2027-05-10"), 1);
});

test("waiting gifts written by the version live since 25 Dec keep exactly their days", () => {
  const today = "2026-12-26";
  const one = { id: 1, ref: "giveaway-1", role: "supporter", status: "active", start: today, until: "2027-01-25", daysLeft: null };
  const two = { id: 2, ref: "giveaway-2", role: "supporter", status: "active", start: "2027-01-26", until: "2027-02-01", daysLeft: null };
  const three = { id: 3, ref: "giveaway-3", role: "donator", status: "active", start: "2027-02-02", until: "2027-02-06", daysLeft: null };
  const plan = (gifts) => rules.planGifts({ gifts, today, midDay: true });
  const dates = (changes, id) => { const c = changes.find((x) => x.id === id); return c && [c.status, c.start, c.until]; };
  // All three there: the dates stay, only the word for waiting changes.
  assert.deepEqual([1, 2, 3].map((id) => dates(plan([one, two, three]), id)), [undefined, ["pending", two.start, two.until], ["pending", three.start, three.until]]);
  // The middle one taken back: the last keeps its 5 days, right behind the first.
  assert.deepEqual(dates(plan([one, three]), 3), ["pending", "2027-01-26", "2027-01-30"]);
  // The running one taken back: the next starts today, with the rest of today on top of its 7 days.
  assert.deepEqual(dates(plan([two, three]), 2), ["active", today, "2027-01-02"]);
  assert.deepEqual(dates(plan([two, three]), 3), ["pending", "2027-01-03", "2027-01-07"]);
});
