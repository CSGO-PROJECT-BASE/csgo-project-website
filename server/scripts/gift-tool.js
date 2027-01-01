"use strict";

// Gives, takes back and shows memberships given as a prize, by hand, on the
// VPS (24 Dec 2026). Started by "Give a membership as a prize - run on the
// host VPS.bat". It uses the same rules as the cups (giftsDb.js), so gifts
// wait for each other and what somebody pays for is never touched.

const fs = require("fs");
const path = require("path");
const readline = require("readline");

const ROLE = { 1: "supporter", 2: "donator" };
const NAME = { supporter: "Supporter+", donator: "Supporter" };
const REFUSED = {
  bad_ref: "That name can not be used here. Use small letters, numbers and dashes, and not cup5v5-, cup2v2-, major- or giveaway- at the front.",
  different_gift: "This player already had a gift with that name, for the other membership. Use a new name, for example with -2 at the end.",
  chargeback: "A payment on this account was charged back. The website gives such an account no membership, so a gift would do nothing.",
  daily_limit: "The most gifts for one day have been given. Try again tomorrow.",
  not_found: "This player has no gift with that name."
};

function describe(g) {
  if (g.state === "saved") return `saved, ${g.daysLeft} days, starts when the membership they pay for ends`;
  if (g.state === "waiting") return `waiting, from ${g.start} to ${g.until}`;
  if (g.state === "running") return `running, last day ${g.until}`;
  return "ended";
}

// ask(question) gives the typed line, "" for just Enter. say(line) prints.
async function run({ ask, say, giftsDb, findName, log }) {
  const player = async () => {
    for (;;) {
      const steamId = (await ask(" Player's Steam ID (17 digits starting 7656, Enter on its own to go back): ")).trim();
      if (!steamId) return null;
      if (/^7656\d{13}$/.test(steamId)) {
        const name = await findName(steamId);
        if (name === null) {
          say(" No player with that Steam ID has ever signed in to the launcher. Check the number.");
          continue;
        }
        say(` The player: ${name || "(no name)"}`);
        return steamId;
      }
      say(" That does not look like a Steam ID.");
    }
  };
  const giftName = async () => (await ask(" Name of the giveaway or cup, for example christmas-2026 (Enter on its own to go back): ")).trim().toLowerCase();
  const tryTo = async (work) => {
    try {
      return await work();
    } catch (e) {
      if (!e.giftError) throw e;
      say(` ${REFUSED[e.giftError] || `Refused: ${e.giftError}`} Nothing changed.`);
      return null;
    }
  };
  const showList = async (steamId) => {
    const gifts = (await giftsDb.listGifts("all")).filter((g) => !steamId || g.steamId === steamId);
    if (!gifts.length) say(steamId ? " This player has no gift now." : " No gifts now.");
    for (const g of gifts) say(` ${g.steamId}  ${NAME[g.role]}  ${g.ref}  ${describe(g)}`);
  };

  // Asks who, what and how long, and gives the membership.
  const give = async () => {
    const steamId = await player();
    if (!steamId) return;
    await showList(steamId);
    const role = ROLE[(await ask(" 1 for Supporter+, 2 for Supporter (Enter on its own to go back): ")).trim()];
    if (!role) return;
    const ref = await giftName();
    if (!ref) return;
    const typed = (await ask(" How many days (1 to 366): ")).trim();
    if (!/^[1-9]\d{0,2}$/.test(typed) || Number(typed) > 366) return say(" That is not a number from 1 to 366. Nothing changed.");
    const paid = (await giftsDb.paidLevels([steamId], Math.floor(Date.now() / 1000)))[steamId];
    if (paid === "supporter" || paid === role) {
      say(` STOP AND READ: this player already pays for ${NAME[paid]}. The gift would run at the same time and give them nothing.`);
      if ((await ask(" To carry on anyway, type ANYWAY: ")).trim().toUpperCase() !== "ANYWAY") return say(" Nothing changed.");
    }
    say(` About to give ${NAME[role]} for ${typed} days to ${steamId}, as ${ref}.`);
    if ((await ask(" Type YES to give it: ")).trim().toUpperCase() !== "YES") return say(" Nothing changed.");
    const made = await tryTo(() => giftsDb.grantGift("staff", { ref, steamId, role, days: Number(typed) }));
    if (!made) return;
    if (made.already) return say(` This player was already given that. It is ${describe(made)}. Nothing changed.`);
    log(`GAVE ${NAME[role]} to ${steamId}, ${ref}, ${typed} days, ${describe(made)}`);
    say(` Done. It is ${describe(made)}.`);
  };

  const takeBack = async () => {
    const steamId = await player();
    if (!steamId) return;
    await showList(steamId);
    const ref = await giftName();
    if (!ref) return;
    say(" Only this gift ends. What they pay for stays, and gifts waiting behind it move forward.");
    if ((await ask(" Type YES to take it back: ")).trim().toUpperCase() !== "YES") return say(" Nothing changed.");
    const gone = await tryTo(() => giftsDb.revokeGift("staff", { ref, steamId }));
    if (!gone) return;
    if (gone.already) return say(" That gift had already ended. Nothing changed.");
    log(`TOOK BACK ${NAME[gone.role]} from ${steamId}, ${ref}`);
    say(" Done.");
    await showList(steamId);
  };

  for (;;) {
    say("");
    say(" 1  Give one player a membership");
    say(" 2  Take back one gift");
    say(" 3  Show every gift that has not ended");
    const pick = (await ask(" Which one? (Enter on its own to finish) ")).trim();
    if (!pick) return;
    if (pick === "1") await give();
    else if (pick === "2") await takeBack();
    else if (pick === "3") await showList(null);
    else say(" Type 1, 2 or 3.");
  }
}

// Reads the choices and runs them.
async function main() {
  const root = path.join(__dirname, "..", "..");
  require("dotenv").config({ path: path.join(root, ".env"), quiet: true });
  const giftsDb = require("../lib/giftsDb");
  const { searchPlayers } = require("../lib/adminDb");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  // Lines are kept until they are asked for, so nothing typed early is lost.
  const lines = [];
  const waiting = [];
  let ended = false;
  rl.on("line", (line) => (waiting.length ? waiting.shift()(line) : lines.push(line)));
  rl.on("close", () => {
    ended = true;
    while (waiting.length) waiting.shift()("");
  });
  const ask = (question) => {
    process.stdout.write(question);
    if (lines.length) return Promise.resolve(lines.shift());
    if (ended) return Promise.resolve("");
    return new Promise((resolve) => waiting.push(resolve));
  };
  await run({
    ask,
    say: (line) => console.log(line),
    giftsDb,
    findName: async (steamId) => {
      const [found] = await searchPlayers(steamId);
      return found ? found.personaName || "" : null;
    },
    log: (line) => fs.appendFileSync(path.join(root, "gifts-by-hand.log"), `${new Date().toISOString()}  ${line}\r\n`)
  });
}

module.exports = { run };

if (require.main === module) {
  main().then(() => process.exit(0), (e) => {
    console.error(e.code === "MIGRATION_NEEDED" ? " Not set up yet: run \"Set up prize memberships\" first." : ` It stopped: ${e.message}. Use choice 3 to see how things stand.`);
    process.exit(1);
  });
}
