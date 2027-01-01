"use strict";

// Puts one payment's Discord thank-you back in the queue, so the Discord bot
// posts it again within about a minute (cogs/supporter_roles.py polls the
// internal DB API for waiting thank-yous - see
// server/lib/discordDonationNotifier.js for how that works).
//
// Usage, from the website folder on a machine with the real .env:
//
//   node server/scripts/resend-discord-thanks.js <internal_reference>
//
// Find the internal_reference first, e.g. with HeidiSQL on the VPS:
//   SELECT internal_reference, steam_id, amount, role, plan, status,
//          discord_notified_at, created_at
//   FROM donators ORDER BY created_at DESC LIMIT 10;

require("dotenv").config();

const donationsDb = require("../lib/donationsDb");

// Sends the thank you of one payment again.
async function main() {
  const reference = process.argv[2];
  if (!reference) {
    console.error("Usage: node server/scripts/resend-discord-thanks.js <internal_reference>");
    process.exit(1);
  }

  const donation = await donationsDb.findByReference(reference);
  if (!donation) {
    console.error(`No payment found with internal_reference ${reference}`);
    process.exit(1);
  }
  if (donation.status !== "paid") {
    console.error(`Payment ${reference} has status "${donation.status}", not "paid" - refusing to thank anyone for it.`);
    process.exit(1);
  }

  const queued = await donationsDb.requeueThanks(reference);
  if (!queued) {
    console.error(`Could not put ${reference} back in the queue - check the database connection.`);
    process.exit(1);
  }
  console.log(`Queued. The Discord bot will post the thank-you for ${reference} within about a minute.`);
  process.exit(0);
}

main().catch((e) => {
  console.error("Failed:", e);
  process.exit(1);
});
