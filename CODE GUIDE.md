# CS:GO Project website: code guide

A Node website with two programs. `server/index.js` is the website. `server/db-api/index.js` runs next to the database and only answers a fixed list of questions, so the website itself never needs the database open to the internet.

Every file also says at the top what it does, and the bigger functions have a note above them. Three words in capitals have a fixed meaning in the code:

- **UNFINISHED** - not done. The code is commented out, and the note says what is missing.
- **NOT CONNECTED** - it works, but nothing in this release uses it. Most of it was called by our staff screens, which are not in here.
- **NOT USED** - old code that was replaced, kept because a test or another file still mentions it.

Dates in the notes are the day something was made or changed. "Review" means a second person read the change.

Some notes mention a file that is not in this release: our own plans (names in capitals that end in .md) and the scripts for our own servers. You don't need them.

## How it is built up

- **`views`** are the pages people see, in EJS. `views/partials` are the pieces they share, `views/pages` are the ones you have to sign in for.
- **`css`** has one file for each page. **`js`** has the scripts that run in the visitor's browser.
- **`server/routes`** take the requests. **`server/lib`** do the work: one file for each table or outside service.
- **`locales`** are the words, one folder for each language.
- **`sql/migrations`** are the tables and rights the website needs of its own.
- **`test`** are the tests. Run them with `npm test`.

## Where to change common things

| You want to | Go to |
| --- | --- |
| Colours and fonts | `css/tokens.css` |
| Any setting, address or key | `.env.example`. Copy it to .env and fill it in |
| The home page | `views/index.ejs` and `locales/en` |
| A word in any language | `locales` |
| The news | `server/lib/newsFeed.js` says where it is read from |
| The names and limits of the ranks | `server/lib/rankTier.js`. The launcher has the same list |
| Prices of the memberships | `server/data/donations-config.json` |
| The terms, privacy and licence pages | `views/terms.ejs`, `views/privacy.ejs` and `views/eula.ejs`. They are templates: write your own |
| Who may open the staff page | `server/lib/adminDb.js` |
| Pictures | `assets`. Ours are plain placeholders with the right size |

## Every file

Pictures, fonts, other people's code and generated word lists are left out.

### The top folder

| File | What it does |
| --- | --- |
| .env.example | Every setting of the website, with a note on each. Copy it to .env and fill it in. |
| eslint.config.js | Rules of the code check. |
| package.json | Which packages the site needs, and its commands. |

### assets

| File | What it does |
| --- | --- |
| site.webmanifest | The name and icon for when somebody puts the site on their phone. |

### css

| File | What it does |
| --- | --- |
| access-denied.css | Icon itself now reuses .login-icon (login.css) instead of its own red "danger" styling - the box (.auth-panel) was already shared with the login page, but a red icon on an otherwise identical card read as a different, ... |
| admin.css | .dashboard-main is `display: grid; gap: var(--space-5)` (app.css), so the hero/tabs/panel stack below gets consistent spacing for free - no per-section margin rules needed here, same as every other app page. |
| app.css | The frame of the signed-in pages: the menu on the left, the top bar and the space the page itself sits in. |
| appeal.css | Ban appeal page. Built on the sign-in page's panel (login.css), a little wider so the form has room. |
| base.css | The plain start of every page: fonts, colours from tokens.css, links, headings and the box sizes. |
| chat.css | The looks of the chat with friends. |
| components.css | The looks of the small parts every page shares: buttons, cards, tables, badges, drop-down lists, small messages. |
| csdb.css | The looks of the Skins pages: the filter column, the list of skins, one skin with its owners and price history. |
| exchange.css | CSGO Exchange - a separate page from the Skins Database (css/csdb.css). |
| features-page.css | The Features page: everything a player can do or see, in sections with a row of jump links at the top. |
| friends.css | The looks of the friends page. |
| help.css | The Help page. Sits on top of the legal page layout in styles.css, which gives it the column, the table of contents and the paragraph styles. |
| inventory.css | The looks of the inventory page. |
| leaderboard.css | The leaderboard: one compact list for every mode, the same look as the launcher's Rankings page, it used to have a podium). |
| live-numbers.css | Live player numbers on the home page. |
| login.css | The looks of the sign-in page. |
| matches.css | The looks of match rows, the same on Home, Matches and the profile. |
| not-found.css | Icon now reuses .login-icon (login.css) instead of its own near-identical copy - see the same consolidation on access-denied.css. |
| profile.css | The looks of a player's profile page. |
| project.css | The looks of the Project and team page. |
| reviews.css | Reviews: the star rating on the home page, the "What players say" section, and the /reviews.html page. |
| shop.css | Shop page (views/pages/shop.ejs, was the Donations page until. |
| styles.css | The looks of the public pages: the home page, features, download, guides, help, news, reviews and the foot of the page. |
| tokens.css | Fraunces Soft: the launcher's font, made from Google's Fraunces (SIL Open Font Licence, see /assets/fonts/OFL-Fraunces.txt) with the soft look fixed in and equal-width figures added. |

### deploy

| File | What it does |
| --- | --- |
| Caddyfile.example | Example web server settings, Caddy (from its name only). |
| ecosystem.config.js | Settings to keep the site running on a server. |
| nginx.conf.example | Example web server settings, nginx (from its name only). |

### developers

| File | What it does |
| --- | --- |
| 404.html | Its "not found" page. |
| developers.css | Its look, separate from the site. |
| developers.js | Code tabs, copy buttons and "Try it". |
| index.html | The partner API's guide. |

### js

| File | What it does |
| --- | --- |
| admin.js | The staff page: reports, players, trades, sales, log and system, one part for each tab. |
| app.js | Start of every signed-in page: must be signed in, unread chat count. |
| auth.js | Asks who is signed in, signs out, sends to sign in. |
| charts.js | Draws the charts on the signed-in pages by hand as SVG, such as the rating line. No chart library is used. |
| chat.js | The chat page: asks for new messages every few seconds, sends yours and marks them as read. |
| csdb.js | The Skins pages: the filters, the list, and one skin with its owners and price history. |
| exchange.js | The Item Exchange page: the filters, the list, and who owns each item. |
| friends.js | The friends page: search, ask, accept, remove, and who is online. |
| help.js | The Help page: the search box over the known issues, and opening an issue when a link points straight at it (help.html#issue-4551). |
| home.js | Fills the signed-in home page: rank, last matches, top of the leaderboard, friends online. |
| inventory.js | The inventory page: searches and sorts the whole list in the browser. |
| leaderboard.js | The leaderboard page: loads the list and searches it. |
| live-numbers.js | Players online, searching and in a match, once a minute. Hides what is not fresh. |
| login.js | Already signed in: straight on to the page they came for. |
| matches.js | The Matches page: draws your match list, with the result and map filters, the numbers for each map and the page buttons. |
| matchHistory.js | One match row, the same on Home and the profile. |
| no-fouc.js | Marks the page as "scripts work" before it is drawn. |
| notifySound.js | The sound of a new message, and its off switch. |
| profile.js | Draws a player's profile page, and saves your own About card. |
| project.js | The Project page: shows the staff and who is online. |
| reveal.js | Lets parts of the public pages fade in as you scroll to them. |
| reviews.js | Score, support rating and the reviews. |
| script.js | The public pages: the menu on a phone, and swapping the sign-in button for your account once you are signed in. |
| shop.js | Is your Patreon linked, which membership you have. Takes no payment. |
| sidebar-init.js | Runs before the page is drawn: puts the narrow menu back at once if that is how you left it, so it does not jump. |
| sidebar.js | The menu on the left of the signed-in pages: makes it narrow or wide, remembers which, and moves the highlight as you point at it. |
| tabs.js | Makes a row of tabs work with the mouse and the keyboard. |
| user.js | Puts the signed-in player's name, picture and masked Steam ID on the page. |
| util.js | Shared helpers: safe text, small messages, pictures, numbers, currencies, drop-down lists, keyboard focus. |
| verify.js | Its Copy button. |
| words.js | Gives the page scripts the words of the page in the visitor's language. |

### scripts

| File | What it does |
| --- | --- |
| generate-favicons.js | Makes the small site icons from the logo. |
| generate-social-image.js | REPLACED ON 2 NOV 2026. The link preview pictures are now made by scripts/make_preview_cards.py (one per page, in assets/og, with the right words). |
| make_preview_cards.py | Makes the link preview pictures. The words are in the file itself. |
| optimize-images.js | Makes big pictures smaller. |
| sync-item-data.js | Fetches item pictures and names again. |

### server

| File | What it does |
| --- | --- |
| index.js | Starts the website: safety headers, limits, sign-in sessions, every page address, robots.txt, site map, news feed and the /api parts. |

### server/data

| File | What it does |
| --- | --- |
| donations-config.json | Words and role prices. |
| doppler-phases.json | Doppler name to its phase numbers. |
| other-item-images.json | Pictures of cases, keys and the rest. |
| patches-by-def.json | Patch names and pictures. |
| pattern-prices.json | Prices of special patterns. Only the OLD price files read it. |
| price-sheet.json | Price rows copied from the launcher. Only the OLD price files read it. |
| skin-images.json | Pictures of skins. |
| souvenir-sticker-kits.json | Stickers the game puts on souvenirs, with their tournament. |
| sticker-images.json | Pictures of stickers. |
| trustpilot.json | The Trustpilot score to fall back on. |

### server/db-api

| File | What it does |
| --- | --- |
| index.js | Small program ON THE VPS: runs a fixed list of database questions for the website, the bot (/bot/rpc) and the game servers (/game/player). |

### server/lib

| File | What it does |
| --- | --- |
| adminDb.js | Its database questions, and closing a report. |
| authMiddleware.js | The gate on pages and answers: signed in, a member, an admin, not banned. |
| banAppealsDb.js | Saves appeals and answers, wait time after a no, what the bot asks about them. |
| chatDb.js | Saves and reads messages, only between friends. |
| clientIp.js | The visitor's real internet address behind Cloudflare, for the limits. |
| db.js | Database door that can only read. |
| dbApiClient.js | The website's side: asks the program on the VPS. |
| dbHealth.js | Is each database door open, which outside services are set up. |
| developersSite.js | Shows the "developers" folder on developers.example.com. |
| discordDonationNotifier.js | Writes the thank-you text. The bot posts it. |
| discordWidget.js | Asks our bot for the staff list, keeps the last good one. |
| displayName.js | Repairs item names saved with broken letters. |
| donationsConfig.js | Reads the words and prices of the membership file. |
| donationsDb.js | Payments, memberships and thank-yous waiting for the bot. |
| donationValidation.js | Checks an amount, a tier and a Steam ID. |
| dropsDb.js | How many drops a player has left today. |
| eloDb.js | Rating, ladders (5v5, Wingman, League), match history, career numbers. Hides ratings in placements. |
| exchangeDb.js | The database questions behind it, all kinds of items. |
| friendsDb.js | Friend links, and when a friend was last seen. |
| fxRates.js | Exchange rates for the currency choice. |
| giftColumns.js | Has gifts.sql been run yet? |
| giftRules.js | Rules for memberships won as a prize: which runs first, which waits. |
| giftsDb.js | Saves, lists and takes back such a prize. |
| giveawayGifts.js | What the bot may give for a giveaway: limits, holdIfPaid, giftsReady, log. Same answers as live. |
| hostItems.js | Prices and item details from the community host, the same as the launcher. The only source of prices. |
| i18n.js | Picks the language, puts the words in, own addresses such as /de/. |
| internalAuth.js | Checks the password of a program that asks. |
| inventoryDb.js | Reads one player's items. |
| itemCatalog.js | Finds the picture and name of a skin, sticker or other item. |
| itemClassification.js | Tells real skins from gloves, capsules and sticker rows. |
| itemOrigins.js | The words for where an item came from. |
| itemPricing.js | NOT USED: an older way to work out the price of an item. Only its test loads it. |
| liveNumbersDb.js | Reads the newest minute the host counted, and all players. |
| livePrice.js | NOT USED: an older way to get the last sale price from CSFloat. Only its test loads it. |
| messagesDb.js | Keeps those messages. |
| newsFeed.js | Turns the posts into pages and into /news.json. |
| patreon.js | Talks to Patreon, checks its messages, turns a tier into our role. |
| patreonDb.js | What Patreon last said, and which Steam account it belongs to. |
| patreonSync.js | Reads the whole member list now and then, in case a message was lost. |
| playerCard.js | One player's name (ours first) and picture. |
| playerPictures.js | A player's picture: the one our host saved first, then Steam. |
| playerPicturesDb.js | Reads the saved picture addresses. |
| priceRules.js | OLD price rules copied from the launcher. Only itemPricing and priceSheet load it. |
| priceSheet.js | NOT USED: an older price list reader. Only itemPricing.js loads it, and nothing loads that. |
| profileDb.js | The About card: country, map, play style, joined date. |
| rankTier.js | Rating number to rank name. |
| rarity.js | The one list of rarity names, in the launcher's order. |
| reviewsDb.js | Reviews left in our Discord. |
| safeRedirect.js | Allows a return address only when it is on our own site. |
| searchEngines.js | Site map, own address of each page, facts for search engines. |
| sentry.js | Sends errors to Sentry when an address for it is set, else only the log. |
| sessionDb.js | The database door for sign-ins only. |
| sessionRpc.js | VPS side: lets the website read and write sign-ins. |
| sessionStore.js | Keeps sign-ins in the database, here or through the VPS. |
| skinsDb.js | The database questions behind Skins. |
| socialRewardDb.js | A day of Supporter for a social post. |
| sqlLike.js | Makes % and _ in a search plain letters. |
| steamApi.js | Pictures from Steam, and names of players we don't know. |
| steamOpenId.js | Builds the Steam sign-in address and checks Steam's answer with Steam. |
| supporterRoles.js | The rules: who has which role, lifetime prices, daily drop limit. |
| supportRating.js | Stars from closed support tickets. |
| tournamentEvents.js | Tournament number to its name. |
| trustpilot.js | Reads our Trustpilot score every half hour. |
| verifyBot.js | Carries the form to our bot and the answer back. |
| wear.js | Float number to wear name. |
| whitelistDb.js | Is this Steam account a member, an admin or banned. Remembers for a short time. |
| writeDb.js | Database door for the website's own tables. |

### server/routes

| File | What it does |
| --- | --- |
| admin.js | The answers behind the staff page, for admins only. |
| api.js | Who am I, exchange rates, sign out. |
| appeal.js | Shows the ban, takes an appeal. |
| auth.js | Steam sign-in, there and back. A banned player may only see the appeal page. |
| chat.js | Conversations, messages, read. |
| donations.js | Your roles, the total, your memberships, and ending finished ones. Takes no payment. The live site still has the old one with PayPal and Square. |
| exchange.js | The answers for it. Never a price. |
| friends.js | The answers behind the friends page: list, search, ask, accept and remove. |
| gateway.js | The launcher's way in to the Skins Database and Exchange. |
| inventory.js | One player's items. |
| live.js | GET /api/live: the live player numbers on the home page. |
| messages.js | Messages and tickets for players with no Discord: /messages.html. |
| patreon.js | Link and unlink Patreon, the Join button, messages from Patreon. |
| reviews.js | Score and list. The bot reads the score too. |
| skins.js | Skins list, collections, sources, tournaments, stickers, history. |
| stats.js | Home summary, profile, leaderboard, About. |
| team.js | Answers /api/team: the staff list shown on the Project page. |
| verify.js | Takes the form, shows the answer and the invite code. |

### server/scripts

| File | What it does |
| --- | --- |
| check-website-access.js | Why can a player not sign in, in plain words. |
| gift-key.js | Makes the key the host uses for prizes. Never shows it. |
| gift-tool.js | Gives or takes back a prize by hand. |
| membership-setup.js | Sets up tables and settings for memberships, once. |
| resend-discord-thanks.js | Puts one thank-you back in the bot's queue. |

### sql

| File | What it does |
| --- | --- |
| vps-setup.sql | Everything the website needs, in order. |

### sql/migrations

| File | What it does |
| --- | --- |
| admin_activity_indexes.sql | Makes the staff lists faster. |
| admin_audit_log_grant.sql | Lets the website write in the staff log. |
| admin_panel_extensions.sql | Rights for the staff page. |
| ban_appeals.sql | Table for appeals. |
| clear_profile_ages.sql | Deletes saved ages. |
| cs_website_write_localhost_sync.sql | A proposal for the same rights on both names of the write login. |
| donation_subscriptions.sql | Table for memberships. |
| donations.sql | Table for payments. |
| donations_localhost_grant_fix.sql | Repairs rights for the two tables above. |
| exchange_database_indexes.sql | Makes Item Exchange faster. |
| gifts.sql | New columns for prizes. |
| leaderboard_modes_grants.sql | Rights to read the Wingman and League ladders. |
| live_numbers.sql | Rights to read the live numbers. |
| localhost_grant_fixes.sql | Repairs rights so member checks work. |
| patreon.sql | Tables for Patreon. |
| player_messages.sql | Tables for messages. |
| reviews.sql | Table for reviews. |
| session_db_dedicated_account.sql | Own login for sign-ins only. |
| skins_database_indexes.sql | Makes Skins faster. |
| social_post_reward.sql | Table for days won with a post. |
| supporter_roles.sql | Roles and the daily drop limit. |
| website_extensions.sql | Table for the About card. |
| website_players_view.sql | The website can no longer read launcher sign-ins. |
| website_players_view_pictures.sql | Adds the saved pictures to it. |
| write_pool_grant_fixes.sql | Repairs rights of the write login. |

### test

| File | What it does |
| --- | --- |
| accessibility.test.js | Every page can be used with a screen reader. |
| adminDb.test.js | Closing a report. |
| app.frontend.test.js | The unread count is asked for once. |
| banAppeals.test.js | Appeals from start to end. |
| chat.frontend.test.js | Chat in the page. |
| chatDb.test.js | Only friends can read and write. |
| chatRateLimit.test.js | Chat does not use up the limit of the rest. |
| clientIp.test.js | The visitor's real address. |
| csdb.frontend.test.js | Skins in the page. |
| dbApiClient.test.js | The website's side of the database road. |
| dbApiServer.test.js | The VPS side: passwords and the fixed list. |
| dbHealth.test.js | Which services are set up. |
| developersSite.test.js | The developers address shows only the guide. |
| displayName.test.js | Repaired item names. |
| donations.frontend.test.js | The membership page. |
| donationsDb.test.js | Payments are saved once. |
| donationValidation.test.js | Amounts and Steam IDs. |
| eloDb.test.js | No rating shown in placements. |
| exchange.frontend.test.js | Item Exchange in the page. |
| exchangeDbFilters.test.js | Coverage for server/lib/exchangeDb.js's query-building logic, exercised through the public listItems() - same mocked-pool approach as test/skinsDbFilters.test.js (see that file's header for the full reasoning). |
| exchangeQuery.test.js | Pure-logic coverage for the CSGO Exchange server-side query layer - no DB needed, same pattern as skinsQuery.test.js. |
| friendsDb.test.js | Two requests at the same moment. |
| gateway.test.js | Tests of the door other programs use to ask the website for answers: only with the right token, only for a Steam ID, and read only. |
| giftRules.test.js | Server/lib/giftRules.js: who gets which days of a membership won as a prize, and who counts as paying. |
| giftScripts.test.js | The two prize tools. |
| giftsDb.test.js | A prize is given once. |
| giveawayGifts.test.js | Who may give a giveaway gift, and what is refused. |
| hostItems.test.js | Prices come from the host. |
| i18n.test.js | The ten languages. |
| inventory.frontend.test.js | Your items in the page. |
| inventoryDb.test.js | Only your own items. |
| itemOrigins.test.js | Where an item came from. |
| itemPricing.test.js | Coverage for server/lib/itemPricing.js's computeSortValueCents - the sort key "Highest/Lowest Value" builds across the WHOLE filtered Skins Database catalog (server/lib/skinsDb.js's listPriceSortFields), so a bug here ... |
| liveNumbers.test.js | Live player numbers on the home page. |
| livePrice.test.js | OLD CSFloat prices. |
| messages.test.js | Messages and tickets for players with no Discord: server/lib/messagesDb.js and server/routes/messages.js. |
| mobileNav.frontend.test.js | Frontend coverage for js/sidebar.js's mobile "more" sheet (priority #6) - the small popover that gives the 5-slot bottom nav (visible below 640px, see css/app.css) a path to Profile/Friends/Skins Database/Exchange/ ... |
| newsFeed.test.js | The game's news. |
| oldPayments.test.js | Old PayPal and Square memberships still count. |
| patreon.test.js | Who gets a membership. |
| phoneLayout.frontend.test.js | Leaderboard and friends on Home. |
| playerPictures.test.js | Order of the pictures. |
| priceRules.test.js | OLD price rules. |
| profileDb.test.js | Coverage for server/lib/profileDb.js's upsertAbout sanitization - the self-reported age/favoriteMap/playStyle fields are public (shown on a player's profile to anyone), so the boundary checks here are the only thing stopping ... |
| rankTier.test.js | Tests that a rating number gives the right rank name. |
| rarity.test.js | The rarity names. Knives and gloves used to be called Contraband and the Howl Consumer, because the website's list had seven names for the launcher's eight numbers. |
| reveal.frontend.test.js | Long tables fade in too (old look). |
| reviews.frontend.test.js | Js/reviews.js: the star rating on the home page and the reviews page. |
| reviews.test.js | Scores added together. |
| safeRedirect.test.js | Only our own addresses. |
| searchEngines.test.js | Site map, own addresses, robots. |
| server.test.js | Who may open what, and the addresses our own programs use. |
| siteSpeed.test.js | The speed-ups keep the sign-in rules. |
| skinsDbFilters.test.js | Filters of Skins. |
| skinsQuery.test.js | Questions of Skins. |
| socialRewardDb.test.js | A day of Supporter for a post. |
| sourceFiles.test.js | No leftover merge marks in any file. |
| statTrakPrices.test.js | StatTrak worth the same as in the launcher. Tests the OLD price files only. |
| steamApi.test.js | Pictures and names from Steam. Fails when several test runs go at once. |
| steamLogin.test.js | Sign in with a slow connection. |
| supporterRoles.test.js | Role rules and drop limit. |
| tournamentEvents.test.js | Tournament names. |
| util.frontend.test.js | Shared page helpers. |
| wear.test.js | Tests that a float number gives the right wear name. |
| websiteBans.test.js | Banned players are kept out. |
| webVerify.test.js | The join check on the website. |
| wordsUsed.test.js | Every English line is used somewhere. |

### test-utils

| File | What it does |
| --- | --- |
| loadClientScript.js | Runs a page script in a pretend browser. |
| renderViewWithAxe.js | Draws a page and checks it can be used by everybody. |

### test/fixtures

| File | What it does |
| --- | --- |
| launcher-prices-20dec2026.json | The launcher's prices to compare with. |

### views

| File | What it does |
| --- | --- |
| access-denied.ejs | "This account can't sign in", with own words for a ban. |
| appeal.ejs | Ban appeal page, made by hand: what shows depends on the ban. |
| csgo-matchmaking.ejs | A page for people who search for CS:GO matchmaking. |
| csgo-revival-project.ejs | A page for people who search what the project is. |
| eula.ejs | Licence agreement page for the launcher. The words are a template: put your own in. |
| features.ejs | Every feature on one page. |
| guides.ejs | List of guides. |
| help.ejs | Help and known problems, with a search. |
| how-to-play-csgo.ejs | A page for people who search how to play CS:GO. |
| index.ejs | Home: the five answers, live numbers, reviews line, Download. |
| login.ejs | Sign in page. |
| messages.ejs | Tickets and staff answers for players without Discord. |
| news.ejs | The list of updates. |
| not-found.ejs | Page not found. |
| privacy.ejs | Privacy page. The words are a template: put your own in. |
| reviews.ejs | Reviews page. |
| terms.ejs | Terms of service page. The words are a template: put your own in. |
| verify.ejs | The join check on the website, for players without Discord. |

### views/pages

| File | What it does |
| --- | --- |
| admin.ejs | Staff page, made by hand, English only. |
| app.ejs | Your home after sign in. |
| chat.ejs | Chat with friends. |
| csdb.ejs | Skins: every skin our players own. |
| exchange.ejs | Item Exchange: each kind of item once, and who owns it. |
| friends.ejs | Friends and requests. |
| inventory.ejs | Your items (or another player's). |
| leaderboard.ejs | Leaderboard for every mode. |
| matches.ejs | The Matches page: your own recent matches. |
| profile.ejs | A player's page: numbers, playstyle, rating line, matches, about. |
| project.ejs | The project and the team. |
| shop.ejs | Membership page, open to everybody. |

### views/partials

| File | What it does |
| --- | --- |
| app-sidebar.ejs | The menu on the left of every signed-in page. |
| auth-header.ejs | The plain top bar of the sign-in pages: the logo and a link back home. |
| footer.ejs | Words come from locales/<code>/common.json. server/index.js puts the English ones in app.locals, so every page has them. |
| head.ejs | Top of every page's code: title, preview picture, style files, language addresses. |
| marketing-header.ejs | Words come from locales/<code>/common.json. server/index.js puts the English ones in app.locals, so every page has them. |
| match-table.ejs | The empty table that match rows are put in, shared by several pages. |
| scripts.ejs | The shared script tags. |
