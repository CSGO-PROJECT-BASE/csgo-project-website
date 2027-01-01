# CS:GO Project website

CS:GO Project is CS:GO as if it had never stopped being worked on: our own launcher with matchmaking, our own game coordinator, a server plugin, a Discord bot and a website.

This part is the website: profiles, leaderboards, inventories, a skin database, reviews, news, help pages, memberships through Patreon, ban appeals and messages to staff, in ten languages. It also has a small service that lets the website and the Discord bot read the database safely.

**New to the code? Start with CODE GUIDE.md.** It says how this part is built up, where to change the common things, and what every file does.

## Thank you

Whether you played one match with us or hundreds, thank you. We wanted to make CS:GO as if it had never stopped being worked on. For a few months, with you lot, we got to find out what that looks like.

- **Everyone who played.** You gave your evenings to a game that was still being built, and you told us what was broken.
- **Our staff, past and present.** You answered the tickets, read the appeals, tested things late at night, and got very little for it.
- **BreeL**, for making a video about us when nobody had asked and nobody had paid. Those were the busiest days we ever had. Спасибо, BreeL!
- **Everyone who donated.** You helped cover the costs and kept the servers on for everybody else.
- **The people whose work this stands on.** They are named further down this page.

If we ever let you down or upset you, sorry.

## If you use any of this code

You are welcome to use it. There are two things we ask for.

**1. Say where it came from.** If you use any of our code, your app, your game or your website must have a section that people can find, which says that it was used from [our GitHub](https://github.com/CSGO-PROJECT-BASE) and thanks Eibson and Diah for it. For example:

> Parts of this project come from the CS:GO Project GitHub. Thank you to Eibson and Diah.

Put this link next to it: https://github.com/CSGO-PROJECT-BASE

**2. One percent for veterans.** The code is free to use, and that includes using it commercially. If you receive payments or donations, you must donate 1% of the income that uses our code to any UK veterans charity. You pick the charity.

The full wording is in TERMS.md.

## What you need

- Node.js 18 or newer
- The database the host makes (see csgo-project-launcher)
- A Steam Web API key from [steamcommunity.com/dev/apikey](https://steamcommunity.com/dev/apikey)

## Building it and setting it up

1. Copy `.env.example` to `.env` and fill it in. Never upload `.env`.
2. Run `npm install`, then `npm start`. It opens on http://localhost:3000.
3. Run `sql/vps-setup.sql` on your database once, after you have put your own passwords in it.

`npm test` runs the checks. One of them ("a linked Supporter+ sees their Patreon name") already failed before this release.

The privacy, terms and licence pages are empty templates. Write your own before you go live. The news page has two example posts. The home page and help pages describe our own project, so change the words to fit yours. They are in `locales`.

## Other people's work in here

- Item names and picture links from [CSGO-API](https://github.com/ByMykel/CSGO-API) by ByMykel
- Express and the other packages named in `package.json`, each with its own licence
- The Fraunces font (SIL Open Font Licence)
- The price list was made from prices on CSFloat

## What is not in here

- **Valve's files.** You need your own copy of CS:GO from Steam. No game files, maps, models, sounds or pictures from Valve are included.
- **Settings and passwords.** Everything that belonged to our own servers was taken out. Where you see `example.com`, `127.0.0.1`, `YOUR_SERVER_ID` or a number such as `100000000000000001`, put your own in.
- **Our pictures.** The logos and screenshots are plain placeholders with the same names and sizes. Swap in your own.
- **Some of our features.** A few things we worked hard on are held back. In this part that means the phone app's side.

We are not looking after this code any more, so there is no support and there will be no updates.

## The other parts

Each part is its own project. Put them next to each other in one folder, with these names, because some of them look for each other.

| Part | What it is |
|---|---|
| [csgo-project](https://github.com/CSGO-PROJECT-BASE/csgo-project) | The front page |
| [csgo-project-launcher](https://github.com/CSGO-PROJECT-BASE/csgo-project-launcher) | The app players open, and the host program that runs the community |
| [csgo-project-gc](https://github.com/CSGO-PROJECT-BASE/csgo-project-gc) | The game coordinator: items, cases, skins, stickers, charms and most of the changes inside the game |
| [csgo-project-game-files](https://github.com/CSGO-PROJECT-BASE/csgo-project-game-files) | Our changes to the game folder: the menus, what each DLL does, and what we found out |
| [csgo-project-server-plugin](https://github.com/CSGO-PROJECT-BASE/csgo-project-server-plugin) | The game server plugin, with Honour Duels and Ghost Hunt |
| [csgo-project-website](https://github.com/CSGO-PROJECT-BASE/csgo-project-website) | The website |
| [csgo-project-discord-bot](https://github.com/CSGO-PROJECT-BASE/csgo-project-discord-bot) | The Discord bot |
| [csgo-project-installer](https://github.com/CSGO-PROJECT-BASE/csgo-project-installer) | The installer and updater |
| [csgo-project-manifest-builder](https://github.com/CSGO-PROJECT-BASE/csgo-project-manifest-builder) | The tool that puts a new update out |
| [csgo-project-rank-helper](https://github.com/CSGO-PROJECT-BASE/csgo-project-rank-helper) | The helper that reads a player's Premier rank for the Discord bot |
| [csgo-project-recording-reader](https://github.com/CSGO-PROJECT-BASE/csgo-project-recording-reader) | The tool that reads match recordings for the stats, clips and replays |

