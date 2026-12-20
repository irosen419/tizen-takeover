# Home Hub live server (the Raspberry Pi part)

## What this is

This folder is a small server that runs on your Raspberry Pi and keeps the data Home Hub shows, such as your to-do list. The TV keeps one open line to it, so when you (or Claude) change something, the TV updates straight away. If the TV is off or the Pi is down, nothing breaks: the TV keeps working from what it saved last time.

A few words used below:

- **Terminal**: the window where you type commands on the Pi (over SSH or with a keyboard and screen).
- **Docker**: a tool that runs programs in a sealed box, so you do not have to install Node yourself.
- **Token**: a long random password. Commands to the server need it. It lives in a file called `.env` in this folder.
- **Port**: a numbered door on the Pi. This server uses door `8097`.

## Install with Docker

You need Docker with the Compose plugin on the Pi. If `docker compose version` prints a version number, you have it.

1. Get the code. The first time:

   ```sh
   git clone https://github.com/irosen419/tizen-takeover.git
   ```

   If you already have it, go into it and fetch the latest version instead:

   ```sh
   cd tizen-takeover && git pull && cd ..
   ```

   You should see a list of files being downloaded, or `Already up to date.`

2. Go into this folder:

   ```sh
   cd tizen-takeover/pi
   ```

3. Create the token (only once):

   ```sh
   ./hub token
   ```

   You should see `Token created and saved in pi/.env.` If the Pi has no Node, this runs inside Docker for you; the first time it downloads the Node image, which takes a minute. The same thing by hand is:

   ```sh
   docker compose run --rm --no-deps --user "$(id -u):$(id -g)" hub node hubctl.js token
   ```

4. Start the server:

   ```sh
   docker compose up -d
   ```

   You should see `Container pi-hub-1  Started` (the name can differ slightly). It now starts by itself after every reboot.

5. Check it:

   ```sh
   ./hub status
   ```

   You should see `The server is running (version 0.25.0, ...)` and `No screen is connected right now.` until the TV connects.

## Try it

Turn the TV on with Home Hub open (it needs to know the Pi's address; that is set on the hub side). Then:

1. `./hub say "Hello from the Pi"`: the message appears at the bottom of the TV. The terminal says `Sent. 1 screen showed it.`
2. `./hub show weather`: the weather opens. Add `--full` for full screen. `./hub home` closes it.
3. `./hub todo add "Buy milk"`: the item appears on the TV's to-do list. The terminal says `Added "Buy milk" to If you can.`

If the TV is off you will see `Sent, but no screen is listening`. That is normal: commands are only for a screen that is on right now. To-dos are kept and show up when the TV turns on.

Run `./hub help` for every command.

## Sound on the TV

From server 0.21.0 and hub v0.37.0 the TV can play audio:

- `./hub play https://example.com/doorbell.mp3 --title "Doorbell"`: the TV plays it and shows `Playing: Doorbell`. Any http or https audio address the TV's browser can play (MP3 is safest). A new `play` replaces what was playing.
- `./hub stop`: stops it.
- `./hub news`: plays the newest **NPR News Now** newscast, NPR's five minute summary that is posted every hour. The Pi reads NPR's public feed (`https://feeds.npr.org/500005/podcast.xml`, no account or key), picks the newest episode by date, follows NPR's tracking redirects (prfx.byspotify.com, podtrac) to the MP3 itself and sends that final address as `play` (if the redirects can't be followed in 8 s it sends the feed's address and the TV tries); the terminal says which one, for example `NPR News Now, 7pm ET, November 19. Sent. 1 screen showed it.` The code is `news.js`; tests are `node pi/news-test.js`.

The hub has to be open (`./hub status` shows the screen). The TV's browser may refuse to start sound that no key press asked for. To get ahead of that, the first key press after the hub loads plays a silent blip, which unlocks sound for later plays. If the TV still refuses, the hub shows "Press any button on the remote to start the sound", and the next key press within 10 minutes starts it (no need to send it again). Switching layouts loads the hub afresh; sound that was playing carries on from where it was (hub v0.38.5). The All sounds test widget shows what the TV itself plays first, with "Living room TV" as the speaker.

### To-do notes

A to-do can carry notes, plain text up to 300 characters. The TV shows them under the title, in smaller gray text, and shows nothing extra for an item without notes.

- `./hub todo add "Buy milk" --notes "Oat, not dairy"` adds an item with notes. The terminal says `Added "Buy milk" to If you can, with notes.`
- `./hub todo notes "Buy milk" "Oat, not dairy"` sets or changes the notes of an item (by id or exact title); `./hub todo notes "Buy milk" --clear` removes them.
- `./hub todo list` prints each item's notes on the line under it.

This needs server 0.3.0. After pulling it: `git pull`, then `docker compose restart hub` (or `sudo systemctl restart home-hub`); `./hub status` should say `version 0.3.0`. Nothing changes in `.env`, and the TV needs nothing: it picks up its part by itself. An older server keeps notes it is sent through `todo/ops` but ignores `--notes` on `todo add`.

## Phone and tablet app, and the grocery list (server 0.26.0)

The Pi also serves a touch app for phones, tablets and computers: open `http://<the Pi's address>:8097/` on the home Wi-Fi, or `http://<the Pi's Tailscale address or name>.ts.net:8097/` from anywhere on your tailnet. There is no login: being on the home network or the tailnet is the key. A small screen opens on a menu of every widget (the ones without a touch view say "TV only"), then one widget per view; a tablet or computer shows them side by side. `?as=phone`, `?as=tablet` or `?as=tv` picks the shape by hand.

The first touch widget is the grocery list. From the Pi or the mailbox:

- `./hub grocery add "Milk" "Eggs"` (one quoted name per item, up to 20 at a time; a name already on the list is not doubled)
- `./hub grocery list`, `./hub grocery done "Milk"`, `./hub grocery remove "Milk"` (id or name), `./hub grocery clear` (drops ticked items; a ticked item also goes by itself after 48 hours)
- Mailbox: `grocery.add {"items": ["Milk", "Eggs"]}`, `grocery.list`, `grocery.done {"name": "Milk"}` or `{"id": "..."}`, `grocery.remove` the same, `grocery.clear`

The log only counts changes; it never names an item. After pulling this change: `hubup` (it mounts `../app` read only into the container, so it needs `docker compose up -d`, not just a restart); `./hub status` should say `version 0.26.0`. Nothing changes in `.env`. Even when `HUB_TV_IPS` is set, the touch app and its two routes (`/touch/state`, `/grocery/ops`) answer any home or Tailscale address, and a phone is never counted as a screen.

### Scanning barcodes (the products catalog)

The grocery view has a **Scan** button: the phone's camera reads a product's barcode (EAN-13, UPC-A, UPC-E, EAN-8; the decoder is served by the Pi, nothing loads from another site), the Pi looks the code up and the item lands on the list as "Brand Name", with a small picture and the size under it. A torn label can be typed in instead.

The lookup is its own small service on the Pi (`products.js`), so a pantry or meal planner can use the same catalog later. Order: the Pi's own catalog (`data/products.json`, pictures in `data/products/`), then Open Food Facts, Open Products Facts and UPCitemdb's free tier (100 a day). Only the barcode number leaves the Pi, with a generic User-Agent; no account, no key. A hit is saved with its thumbnail (stored on the Pi, never linked), so the next scan of that product needs no internet. A code nobody knows is remembered for 24 hours (in memory) and opens a short form: brand, name, size and an optional photo of the pack. What you type is saved as a manual entry and always wins over web data. At most 5000 products; the oldest web ones make room. The log counts lookups and saves, never a code or a name.

For the camera the page must be opened over HTTPS. Tailscale gives the Pi a free certificate: once, in the Tailscale admin console, under DNS, turn on MagicDNS and HTTPS Certificates, then on the Pi:

```sh
tailscale serve --bg 8097
```

Then open `https://<the Pi's machine name>.<your tailnet>.ts.net/` on the phone. Certificates renew by themselves. The machine name ends up in public certificate logs, so keep it generic (like `hub-pi`), never a person's name. Never use `tailscale funnel`: that would put the hub on the open internet. `tailscale serve status` shows it; `tailscale serve --https=443 off` stops it. The plain `http://` address keeps working for everything but the camera (the number box still works there).

For a shopping run (the export): `./hub grocery export` prints one search line per item to get ("Brand Name Size", or just the name), and the mailbox has `grocery.export`. The full list, with brand, name, size, code and a picture path per item, is `GET /api/grocery/export` (token). A lookup must come from the app's own page (a same-host Origin, `Sec-Fetch-Site: same-origin`, or the `X-Hub-Touch: 1` header the app sends), at most 10 web lookups a minute per phone, and ends within 20 seconds. Products on the grocery list are never dropped to make room. Routes: touch `GET /products/lookup?upc=<code>`, `POST /products/save`, `GET /products/image/<code>`; control `GET /api/products?upc=<code>`, `GET /api/products/image?upc=<code>`. After pulling this change: `hubup`, then `./hub status` should say `version 0.27.1`. Nothing changes in `.env`.

For an ordering run that only reads (a delivery app order, for example): `GET /api/grocery/list` returns every grocery row as `{ id, name, quantity, onList, brand, size, search, upc, store, substitution, doordash }` plus `counts: { onList, ticked }`. `onList` is false for a ticked row (kept 48 hours). `quantity` is the pantry's list quantity (1 when unset); `size` is the catalog's size text, else the pantry's size and unit; `substitution` is `similar`, `preselected`, `refund` or `contact_me`; `doordash` is always `null` for now (no pinned product is stored yet). It takes the full token or a read-only key: `./hub read-token` saves `HUB_READ_TOKEN` in `.env` (never printed), and after a restart that key opens this route only (any other route answers 403). The mailbox has the same rows as `grocery.orderlist`.

The TV has a grocery tile too (on the "Groceries test" layout). It reads the list over the live line like every other widget and posts its changes to the same `POST /grocery/ops`. Its page is on another origin, so that needs server 0.26.1 (it answers the browser's preflight): run `hubup` once, then `./hub status` should say `version 0.26.1`. With an older server the TV shows the list but a change says it didn't save and goes back. The log says `screen changed the grocery list` for the TV and `touch app changed the grocery list` for a phone, never an item's name.

### The pantry (server 0.30.0)

What is at home, on the phone (menu: **Pantry**): Stock (what you have, low items first) and Usual items (everything you keep or have bought, with a search that ignores case and accents), place chips (Fridge, Freezer, Pantry, Bathroom, Other), a − n + stepper, a cart button, and a Low badge with the restock point ("Low · buy at 6"). Tap a row for its settings: place, "buy more when I have", how many to buy, the auto-add switch, what to do if it is out, brand and category (picked from the list, or added once: "heinz" finds "Heinz", never a second brand), size and unit; the preferred store is picked from a list of stores or added once (a typo like "Wlagreens" still finds "Walgreens", and the same store typed another way is never doubled). Scan has an **Add to** chip, Groceries or Pantry, remembered on the phone for each view.

When a count drops to or under its restock point, the Pi puts the item on the grocery list itself, once (never on the add that first puts it in the pantry: a new item at its restock point just shows Low). Counts and restock points are whole numbers; a size may be a decimal (0.5 gal, "½ gal"). Remove that row while it is still low and it stays off until the count has gone above the restock point again. The starting restock point comes from the kind of item (eggs 6, milk and bread 1, frozen and canned 2, paper goods 1, ...), and each item can change its own.

Storage is SQLite in `data/pantry.db` (Node's built-in `node:sqlite`, Node 22.13 or newer; `docker compose pull` gets a newer `node:22-alpine` if the log says `pantry: off`). On the first start it copies the catalog (`data/products.json`) and the grocery list in once, keeps copies in `data/pantry-backup/`, and leaves both JSON files as they are (`products.json` stays the barcode lookup cache). The grocery list keeps working the same way everywhere; every change to it is mirrored into the pantry's open list, so `GET /api/grocery/export` adds `fromPantry` and `reason` (`low`, `manual` or empty) to each item and `counts.fromPantry`.

- `./hub pantry add "Eggs" --qty 12 --at 6 --place fridge` (`--brand "Vital Farms"`, `--auto off` optional; adding the same item again adds to its count)
- `./hub pantry set "Eggs" --qty 2` (id or name; `--at 6`, `--place freezer`, `--auto on|off`)
- `./hub pantry list`, `./hub pantry low`
- Mailbox: `pantry.add {"name": "Eggs", "qty": 12, "restockAt": 6, "location": "fridge"}` (or `"upc"`; `brand`, `autoAdd` optional), `pantry.set {"name": "Eggs", "qty": 2}` (or `"id"`; `qty`, `restockAt`, `location`, `autoAdd`), `pantry.list`, `pantry.low`

Routes: touch `POST /pantry/ops` (ops `add`, `adjust`, `set`, `edit`, `want`, `remove`, `brand`, `category`, `check`, `listQty`, `listMode`); the TV's `POST /pantry/screen-ops` (the same ops, the same trust as its `/grocery/ops`); control `GET /api/pantry`, `POST /api/pantry/ops`, `GET /api/pantry/low`. `/touch/state` and the live line carry `pantry` (rev and data). The log counts changes and low items added; it never names a product, a brand or a code. After pulling: `hubup`, then `./hub status` should say `version 0.30.0`. From server 0.38.0 an `add` takes `onlyNew: true` (a pasted list of codes: a product already at home is left as it is and answers `existed: true, skipped: true`), and `POST /grocery/ops` answers `results` with one `{ op: 'add', id, already }` per add (`already` true when the item was on the list and not ticked, so nothing changed). Nothing changes in `.env`.

### Guest mode PIN (server 0.31.0)

Turning Guest mode on needs no PIN (this screen only). Turning it off on the TV's Clock page asks for a 4-digit PIN in a pop-up: type it with the number keys on the remote (or the keypad on the screen); it shows dots, never the digits. The first time, the TV asks you to create one and enter it again. The Pi checks it (`pi/guestpin.js`, `POST /guest/pin` from the TV, a screen route: home addresses, or only the TV when `HUB_TV_IPS` is set (see "Optional: only allow the TV" below), not the phone app's door) and keeps only a salted scrypt hash in `data/guest-pin.json` (mode 0600), never the PIN. Three wrong tries in a row lock it for 30 seconds, then 60, 120, 240 and at most 5 minutes; a right PIN clears that. If the TV can't reach the Pi, nothing changes. The log counts wrong tries and locks, never a PIN.

Forgot the PIN? On the Pi:

```
./hub guest-pin reset
```

The TV then asks you to create a new one the next time you turn Guest mode off. `./hub guest-pin status` says whether one is set. Control API: `GET /api/guest-pin`, `POST /api/guest-pin/reset`. After pulling: `hubup`, then `./hub status` should say `version 0.31.0`. Nothing changes in `.env`.

### Photo album (from the wall calendar)

Friends' photos on the Dragon Touch wall calendar (eCalendar app, `/sdcard/CloudAlbum/`) are copied to the Pi so the TV and the tablet can show them. A script on the Pi itself, outside Docker (the container has no adb), runs every 30 minutes from a systemd **user** timer: `pi/photos-sync.sh` connects to the calendar over adb (`PHOTOS_ADB_ADDR=<address>:5555` in `.env`, kept out of the public repo; without it, the one network device adb is already connected to), pulls only the photos that are not here yet into `data/photos/orig/`, makes a 480 px wide thumb in `data/photos/thumb/`, then rebuilds `data/photos/index.json` and `state.json`. It never deletes anything, on the calendar or here. Videos (the "live photos", `.mp4 .mov .m4v`) are pulled too and, with ffmpeg, made into a small H.264 clip (`data/photos/clip/`, 1280 px at most, no sound, 30 s at most; HEVC plays on neither the TV nor the tablet) plus a still of the first frame (`still/`, and a thumb); the TV and tablet show the still, play the clip once and move on. Without ffmpeg the videos wait (one log line says how many) and join the album once it is installed, even while the calendar is away. A video ffmpeg cannot read gets `clip/<id>.bad` and is not tried again (delete that file to retry). When the calendar is off it quietly does nothing. It prints counts only, never a file name; a photo's copy is named by a hash of its file name and size, found at any folder depth (the app keeps them about eight folders down), and `.downloading` folders are skipped.

Set it up once on the Pi (adb, ImageMagick with WebP for the thumbs, ffmpeg for the videos; the data folder belongs to root because Docker made it, so give the photos folder to your user):

```
sudo apt install android-tools-adb imagemagick webp ffmpeg
cd ~/code/tizen-takeover/pi && sudo mkdir -p data/photos && sudo chown -R $(id -un): data/photos
mkdir -p ~/.config/systemd/user && cp photos-sync.service photos-sync.timer ~/.config/systemd/user/
systemctl --user daemon-reload && systemctl --user enable --now photos-sync.timer
systemctl --user start photos-sync.service && ./hub photos status
```

The calendar asks once to allow USB debugging from the Pi: tap Allow (and "Always allow"). If the repo is not at `~/code/tizen-takeover`, change the two paths in `photos-sync.service`. A different address: uncomment the `Environment=` line there. The timer only runs while you are logged in unless linger is on (`sudo loginctl enable-linger $(id -un)`). By hand: `pi/photos-sync.sh`. Without node on the Pi, it rebuilds the index with the hub's `node:22-alpine` image.

Routes (read only, the touch door's trust: home and Tailscale addresses): `GET /photos/list` gives `{ ok, rev, count, items: [{ id, w, h, month }] }`, newest first, at most 500 (`rev` changes only when the album does); `GET /photos/img/<id>?size=full|thumb` gives the picture with a day-long immutable cache (a video's still); items with `video: 1` (and `dur`, seconds) also have `GET /photos/clip/<id>` (video/mp4, byte ranges). Control API: `GET /api/photos` (counts, last sync). `./hub photos status`; mailbox `photos.status`. The server picks up new photos by itself, no restart; the code itself needs `hubup` once.

## Tile layout

Where each tile sits on the home screen can be changed from the Pi, without editing `app/config.js`:

- `./hub layout show` lists the tiles, or says the TV uses its built-in layout.
- `./hub layout set layout.json` sends a new layout. The file holds a list of tiles, or `{ "layout": [ ... ] }`. With Docker the file must be in this folder; `./hub layout set - < layout.json` reads it from input instead.
- `./hub layout reset` goes back to the layout in `app/config.js`.

A tile is `{ "widget": "weather", "x": 0, "y": 0, "w": 3, "h": 2 }` on a grid 12 wide and 6 high: whole numbers, inside the grid, no two tiles overlapping, each widget once, at most 24 tiles. The server refuses anything else and says why. A TV that is on moves its tiles at once (if the set of widgets changed it reloads once). It waits while a panel is open. The TV keeps the last layout, so it starts with it even when the Pi is away.

## A World Worth Saving snapshot

The A World Worth Saving tiles on the TV (to-dos, handoffs, outreach and the rest) show one small file of figures, called the **snapshot**. A scheduled Claude routine builds it from places only a signed-in Claude can read and sends it to the Pi through the Claude mailbox (below), once a day at 7:12 AM Central, and when the TV's Sync now row asks (`./hub awws resync`); money has its own weekly routine. See `docs/awws-sync/`. The Pi checks it, keeps it in `data/state.json` and passes it to the TV. School visits and other dates still come from the calendars, not from the snapshot.

The full description of the file, field by field, is in [`docs/awws-snapshot.md`](../docs/awws-snapshot.md). A made-up example is `fixtures/awws-sample.json` in this folder.

- `./hub awws show` says when the snapshot was sent, how big it is (at most 48 KB), and one line per part, such as `khaya     11 of 12 done, as of 9:00 AM`. Before any snapshot it says `No A World Worth Saving snapshot yet.`
- `./hub awws set snapshot.json` stores a snapshot from a file. With Docker the file must be in this folder; `./hub awws set - < snapshot.json` reads it from input instead.
- `./hub awws clear` removes it. The tiles then say "Not synced yet".

The Pi checks each part (it calls them sections) on its own. A section that breaks a rule is refused by name and the Pi keeps its last good copy; the other sections are still stored. The snapshot must never hold email addresses or links, and the Pi refuses a section that does. It must not hold notes or librarians' last names either; the Pi cannot tell those apart from other words, so the sender has to leave them out. You said yes to money figures on the TV on 2026-11-16, so the money section may be sent; to keep money off the TV (for guests, say), set `showMoney: false` under `widgets.awws` in `app/config.js`.

### After pulling this change

This adds one new file, `awws.js`, next to `server.js`. Docker uses this folder as it is (it is mounted into the container, and nothing is built), so a restart is enough. No rebuild, and no change to `.env`:

1. `cd tizen-takeover && git pull && cd pi`
2. With Docker: `docker compose restart hub`. With systemd: `sudo systemctl restart home-hub`.
3. `./hub status` should say `version 0.2.0` (or newer), and `./hub awws show` should say `No A World Worth Saving snapshot yet.` If it says `The server said no: no such call.` instead, the server is still running the old code: do step 2 again.

From the cloud, a mailbox `ping` answers `Home Hub live server 0.2.0 is running.` (or a newer version) once this is in place.

## Budget snapshot

The budget tiles on the TV (Daily room, Card day, Goals, Budget lab) and the "New charge" banner show one small file of totals, the **budget snapshot**. Your budget app, running on this Pi, works the figures out and sends them to the hub server here with the token (`POST http://127.0.0.1:8097/api/budget`); they never go through the cloud. Only totals: the room per day, the card day and how it is covered, goal states, and the names of merchants with a new charge. Never a balance, and never an amount on an alert.

The full description, field by field, with a `curl` example, is in [`docs/budget-snapshot.md`](../docs/budget-snapshot.md). A made-up example is `fixtures/budget-sample.json` in this folder.

- `./hub budget show` says when it was sent, its size, and one line per section with dates, counts and states only (never a label or an amount), such as `cardDay  2026-11-19 (in 3 days), covered, 3 transfers, 2 paychecks, as of 9:05 AM`. Before any snapshot it says `No budget snapshot yet.`
- `./hub budget set budget.json` stores one by hand (`-` reads it from input).
- `./hub budget clear` removes it. The tiles then say "Waiting for the budget app".

Each section is checked on its own, with the same rules as the A World Worth Saving snapshot: no email addresses or links, unknown fields dropped, at most 48 KB. To hide the budget on the TV (for guests, say), set `show: false` under `widgets.budget` in `app/config.js`.

### After pulling this change

It adds `budget.js` next to `server.js` and makes the server version 0.4.0. A restart is enough, with no rebuild and no change to `.env`:

1. `cd tizen-takeover && git pull && cd pi`
2. With Docker: `docker compose restart hub`. With systemd: `sudo systemctl restart home-hub`.
3. `./hub status` should say `version 0.4.0` or later, and `./hub budget show` should say `No budget snapshot yet.` If it says `The server said no: no such call.`, the server is still running the old code: do step 2 again.

### To-do levels (server 0.6.0)

Every to-do has a level: `must` (Must today), `optional` (If you can, the default) or `passive` (a reminder the TV shows under Coming up from 2 days before its due date). `./hub todo add "Take weekly shot" --level must --due 2026-11-18`, `./hub todo level "Buy milk" passive`, and the mailbox's `todo.add` with `level` and `todo.level`. `./hub todo list` groups items by level. Sections (`--section`) are still taken and kept, but the TV no longer shows them.

An older server keeps a level the TV sets (Move on the TV) but refuses `level` on `todo add` and in the mailbox, and has no `todo level`. Until it is updated, a level can ride in the notes: end them with `[level:must]` or `[level:passive]`; the TV reads the tag and never shows it. To update: `git pull`, then `docker compose restart hub` (or `sudo systemctl restart home-hub`); `./hub status` should say `version 0.6.0`. Nothing changes in `.env`.

### Coming up lead (server 0.7.0)

A passive to-do can say how many days before its due date the TV starts showing it under Coming up: `lead`, a whole number from 0 to 30 (0 means only on the day it is due; none means 2). `./hub todo add "School meeting" --level passive --due 2026-11-20 --lead 3`, `./hub todo lead "School meeting" 5` (`--clear` goes back to 2), and the mailbox's `todo.add` with `lead` and `todo.lead` (`"lead": null` clears it). `./hub todo list` shows it as `(due 2026-11-20, lead 3 days)`.

An older server drops `lead` on `todo add` (the mailbox refuses it) and has no `todo lead`. Until it is updated, the lead can ride in the notes as `[lead:3]`, next to `[level:passive]`; the TV reads the tag and never shows it, and a `lead` field wins over it. To update: `git pull`, then `docker compose restart hub` (or `sudo systemctl restart home-hub`); `./hub status` should say `version 0.7.0`. Nothing changes in `.env`.

### Budget lab sections (server 0.5.0)

Server 0.5.0 also keeps four more optional sections for the Budget lab tile: `lab` (the room to card day), `merchants` (the top 5 merchants this month, with their month-to-date totals), `pace` (one spending total and the morning's cap per day) and `runway` (headroom from today to card day, never a balance). An older server drops them and keeps the rest, so the budget app may send them first. `./hub budget show` prints counts and dates for them, never a merchant name or an amount. After pulling: `docker compose restart hub` (or `sudo systemctl restart home-hub`); `./hub status` should say `version 0.5.0` or later.

Server 0.18.0 keeps one more optional section, `investments` (the portfolio total, its accounts, the top holdings and one total per day for a trend line), for the Investments tile. The owner approved dollar figures for it on 2026-11-19; the TV blurs them in guest mode. `./hub budget show` prints counts and dates for it, never a name or an amount. An older server drops it and keeps the rest. After pulling: `docker compose restart hub`; `./hub status` should say `version 0.16.0` or later.

## Ambience (the room's lights)

The Ambience tile on the TV sets the room's lights: scenes such as "Chill night", each light's level, and the plant wall's moods. The TV only talks to this server. The server talks to Home Assistant (which talks to the bulbs) and to the plant wall's WLED controller. The TV never gets the token or an address, and it can only send the ids of lights, scenes and moods you saved here.

This needs server 0.7.0. Other changes also move the server's version (each feature that changes the server bumps it), so after pulling, `./hub status` should say `version 0.25.0` or later (0.7.0 is enough for Ambience).

### Before you start: your bulbs must be in Home Assistant

The hub does not talk to any bulb itself. Every light must first show up in Home Assistant as a `light.` entity (or a `switch.` entity for a plug). Check in Home Assistant under Settings, Devices and services, Entities: you should see each bulb there, and turning it on and off from Home Assistant should work.

- **Geeni** bulbs are Tuya devices inside. The usual ways into Home Assistant are the built-in **Tuya** integration (through the Tuya cloud) or the community **LocalTuya** integration (on your network, needs each bulb's local key). Which one works for your bulbs has **not been tried** yet. Get them working in Home Assistant first; the hub can't do this part.
- **Sengled** bulbs come in through their own hub or Zigbee. They often drop off the network. That is between the bulb, its hub and Home Assistant, and this code can't fix it. What the hub does: a scene still applies to every light that answers, and the TV names the one that didn't.
- The **camera plug** (or any smart plug) works as a `switch.` entity: on and off, no level.

### Step 1: a token from Home Assistant (once)

1. In Home Assistant, open your profile (your name, bottom left), then the **Security** tab.
2. Under **Long-lived access tokens**, choose **Create token**, name it `Home Hub`, and copy it. It is shown only once.
3. On the Pi, add it to `pi/.env` (keep it only there, never in git or a chat):

   ```sh
   HA_TOKEN=PASTE-LONG-LIVED-TOKEN
   # Only if Home Assistant is not on this Pi:
   # HA_URL=http://homeassistant.local:8123
   # Only if you have the plant wall's WLED controller:
   # WLED_URL=http://PASTE-WLED-ADDRESS
   ```

4. Restart: `docker compose restart hub` (or `sudo systemctl restart home-hub`). The log says `ambience: on (0 lights, 0 scenes, 3 moods)`.

### Step 2: tell the hub which lights and scenes you have

The lights, scenes and plant wall moods are kept in `data/ambience.json`. Start from the example:

```sh
cp ambience.example.json my-lights.json
```

Edit `my-lights.json`:

- `lights`: one per bulb or plug. `id` is your short name for it (a-z, 0-9, `-` or `_`), `name` is what the TV shows, `entity` is its entity id in Home Assistant (like `light.living_room_lamp`), `kind` is `light` or `switch`. Add `"flaky": true` for a bulb that often drops off.
- `scenes`: each has an `id`, a `name`, an `icon` (`moon`, `sun`, `book`, `film`, `power`, `sparkle`, `bulb`, `leaf`, `sofa` or `bed`) and, for each light, `on`, a level `pct` (1 to 100), and either a white `kelvin` (1500 to 6500) or a `color` `[red, green, blue]`. `wled` names a plant wall mood to set with the scene.
- `moods`: the plant wall's moods, each a WLED state (`on`, `bri` from 0 to 255, optionally `ps` for a WLED preset).

At most 12 lights, 10 scenes and 12 moods; the file is at most 8 KB. Then:

```sh
./hub ambience set my-lights.json
```

It says `Saved: 3 lights, 5 scenes, 3 moods. Screens that are on change now.` or, if something is wrong, which part and why (for example `scene 1 uses a light id that is not in "lights"`). With Docker the file must be in this folder; `./hub ambience set - < my-lights.json` reads it from input instead.

### Commands

- `./hub ambience status`: how many lights answer and are on, which scene is on, one line per light, and the plant wall.
- `./hub ambience scenes`: the ids of the scenes, lights and moods.
- `./hub ambience scene chill`: apply a scene. `Chill night: applied (2 of 2 lights answered).` or `Chill night: partly applied (1 of 2 lights answered; Sengled lamp didn't answer).`
- `./hub ambience light geeni 40` (or `on`, `off`): one light.
- `./hub ambience mood dim`: a plant wall mood. Every plant wall look goes through Moods (the one door): one that only turns the wall off (`off`, and a scene's `"wled": "off"`) is Wall off; any other (a chip, a scene's wall part) is sent by Moods after its safety checks (the checks Vibes itself uses: a segment with no `id` is the segment at its place in the list, as WLED takes it; a body they refuse is refused, never sent), and the mood, wall effect and snapshot on it end there too.
- `./hub ambience reset`: back to the defaults (no lights; the three plant wall moods Off, Dim and Bright).

From the cloud, the Claude mailbox has the same: `ambience.status`, `ambience.scene` `{ "id": "chill" }`, `ambience.light` `{ "id": "geeni", "pct": 40 }` (or `"on": true|false`), `ambience.mood`, `ambience.set` `{ "config": { ... } }` and `ambience.reset`.

The server asks Home Assistant how the lights are every 10 seconds while a TV is on, and every minute when none is, waiting longer (up to 5 minutes) while Home Assistant doesn't answer. The log only ever says counts and results, such as `ambience: scene applied (1 of 2 lights answered)`: never the token, an address, an entity id or a light's name.

### Now and Everything off (Vibes)

The top of the Vibes panel is **Now**: a small picture of the room and four cells, Wall, Floor lamp and bars, Room lights and Sound, from the live resource `vibes` (`pi/vibes.js`, rebuilt 150 ms after Moods, Ambience, the lamp and bars or Now Playing change). **Everything off** turns off, in this order: music lights (they give way), Follow music, the wall (Wall off through Moods), the floor lamp and bars (sent twice, 1.5 s apart), and every room light that is on (Grow Lights included). The button then reads "Everything is off · Undo" for 10 s on that screen; the Pi keeps the Undo for 15 s and puts back only what was on.

- `./hub vibes`: the Now lines. `./hub vibes off`, `./hub vibes undo`: the same as the button.
- `GET /api/vibes/now`, `POST /api/vibes/off`, `POST /api/vibes/undo` (token); `/api/command` type `vibes` with `{ "off": true }` or `{ "undo": true }`; screens post `/vibes/off` and `/vibes/undo`. Mailbox: `vibes.status` (read only).
- Home Assistant: `node dev/vibes-ha.js --out <dir>` writes a package (`sensor.vibes_now`, scripts "Vibes everything off" and "Vibes undo", which call the hub through `rest_command.hub_command`) and a card. Installing it needs the owner's OK.
- Log lines: `vibes: everything off (ok; music ok, wall ok, lamp and bars ok, room lights ok, 2 switched off) from a screen` and `vibes: undo (ok; room lights ok, wall ok, lamp and bars ok) from a screen` (`partial`, `skipped` or `failed` when a part did not answer). Never a light's name or an entity id.

### Looks (Vibes)

Under Now, **Looks** holds every look in the catalog below (63) in one place (`pi/roomlooks.js`): four switches, **Wall**, **Lamp**, **Bars** and **Kitchen**, then the filters **All**, **Still**, **Moving**, **With music** and **Favourites** (each with its count; the filter chosen is kept on that screen), **Pick favourites**, and the looks as cards (a band of the look's colours, its name, how it moves; the look on now is ringed in its own colour). OK on a look sets it on every part switched on; a part switched off is left exactly as it is. Only the first screenful of cards is drawn (12 in the panel, 15 at full screen); **+N more looks** draws the next. With **Pick favourites** on, OK on a look stars it (or takes the star off) instead of setting it; Back ends picking. A tablet's finger taps a card's star directly. Favourites are app-wide like the switches (`data/room-looks.json`), so the TV, the tablets and Home Assistant see the same ones. Still, Moving and With music split the looks by how the wall moves (the mood's or effect's own `facts`: With music is `music: true`, Still is `motion: "still"`). It replaced the Whole room row, the lamp and bars preset rail and the plant wall's mood chips in Vibes; the floor lamp, Bar 1 and Bar 2 by themselves stay, under the scenes. Night light: the wall's Night light mood at 30% (the mood alone, its own lamp and bars look not paired in), the floor lamp and both bars ember orange `#ff6a14` at 2%, and the kitchen bulbs RGB 255, 115, 22 at 5% through Home Assistant. Nothing runs by itself.

The Looks catalog behind it (`./hub vibes looks`, `GET /api/vibes/looks`) has 64 looks: the 44 moods, then the wall effects but Candle and Breathe (14; Ian took Candle out 12-08, and the Breathe mood takes the Breathe effect's place) and 4 saved board presets (`pi/moods/effects.json`), then the lamp and bars presets no mood uses (Octane and Warm drift: the preset on the lamp and bars, slow Colorwaves in the preset's colours on the wall, two of those colours in the kitchen). Rainforest, Thunderstorm, Chill and Chill moving are one look each with their mood. Chill and Chill moving are built-in presets painted by the hub now (no Govee app snapshots); a preset saved on the Pi under a built-in id gives way to the built-in one. An effect look plays the effect on the wall exactly as `./hub moods fx` would, gives the floor lamp and both bars a gradient of the effect's three colours (35%, the sound effects 45%; drifting, a slow wave or still, after the wall's own motion; the sound effects stay still), and the kitchen bulbs two of those colours at 50%. The Aurora effect's look is `aurora-curtains` (the Aurora mood keeps `aurora`). Breathe and Candle flicker (`candle-flicker`) are moods drawn by the Pi (MOODS_ENGINE=mood) at 60 fps with dithering, so a slow fade at the wall's low level never shows steps; Candle flicker is a calm per-bulb candle that replaces the board's Candle (whose whole sections flickered as one). Both set Kitchen 2 to the standard amber at 75% and Kitchen 1 to 255,135,0 at 50%. Without the Pi renderer they fall back to the board's Breathe and Candle. Example: `./hub vibes look lake-1`.

**The Looks catalog.** Every mood in `pi/moods/moods.json` (not `check`) is a look with the same id: the wall is the mood (its saved brightness), the lamp and bars are the mood's own lamp and bars look, or the preset it names (Rainforest, Rainforest storm and Thunderstorm use the Rainforest and Thunderstorm presets, so each is one look; `./hub lights preset rainforest` still works); Chill and Chill moving use the built-in Chill and Chill moving presets the same way. The kitchen comes from the mood's four swatches: near-identical ones count as one colour; the colour on most swatches (a tie: the first listed) goes on Kitchen 2 (the main bulb, first in `KITCHEN_HA_LIGHTS`), the next distinct one on Kitchen 1, both at 50%; one colour: both bulbs the same. Looks Ian set on the live bulbs (Sunset, Golden hour, Teal and amber, Dinner party, Candle glow, Breathe, Candle flicker, Movie night, Menorah lighting, Menorah glow) have their own colour and brightness per bulb (`HAND` in `pi/roomlooks.js`); the standard kitchen amber is 255, 120, 0 (`KITCHEN_AMBER`, the same as `--project-amber` in `app/theme.css`). The lamp and bars are set through the music lights store as a preset (music lights stop, Lights follow pauses); with only one of Lamp and Bars switched on, the other light is kept as it is. Sunrise with Wall, Lamp and Bars all on climbs the lamp and bars with the wall. The `vibes` live resource carries every look in a small form (`roomLooks.looks`: id, names, colour, up to four swatches, `mo` how the wall moves, `mu` moves with sound, `k` kind, `w` the wall's mood or effect id, `l` the lamp and bars preset it pairs with) and the favourites (`roomLooks.favs`); `./hub vibes looks` lists every look with its kitchen colours, and `roomLooks.catalog` (in `GET /api/vibes/looks` only) has every look's parts. Picture sheet: `node dev/looks-sheet.js`.

- Kitchen bulbs: `KITCHEN_HA_LIGHTS` in `pi/.env`, the light entity ids, comma separated, main bulb first. Without it the Kitchen switch shows dashed ("not set up") and a look skips the kitchen.
- `./hub vibes look night-light`; `./hub vibes include kitchen off`; `./hub vibes fav chill on`. `GET /api/vibes/looks` (token) lists the looks, switches and favourites; `POST` `{ "look": "night-light" }`, `{ "part": "kitchen", "on": false }` or `{ "fav": "chill", "on": true }`; `/api/command` type `roomlook` with the same; screens post `/vibes/look { id }`, `/vibes/include { part, on }` and `/vibes/fav { id, on }`. The live resource `vibes` carries them as `roomLooks`, and `./hub vibes` / mailbox `vibes.status` print them.
- Home Assistant: `node dev/vibes-ha.js --out <dir>` also writes `vibes-room-package.yaml` (`sensor.vibes_room` with the favourites in its `favs` attribute, one `script.vibes_<id>` per look such as `script.vibes_night_light`, `script.vibes_favourite` (fields `look`, `favourite`) to star a look, `switch.vibes_room_wall|lamp|bars|kitchen`, the hub's own switches) and a card. It replaces Home Assistant's own `room_looks.yaml`. Installing it needs the owner's OK.
- Home Assistant favourite slots (for the phone widget): the same package adds `sensor.vibes_favourite_1` to `_4` (the 1st to 4th starred look: state its id or `none`, attributes `name` and `es`, from `favNames` in `GET /api/vibes/looks`) and `script.vibes_favourite_slot_1` to `_4` (sets that look; nothing when the slot is empty). Star another look and the slot follows.
- **Home Assistant Vibes dashboard**: the same command writes `vibes-dashboard.yaml` (English) and `vibes-dashboard-es.yaml` (Spanish, words from `app/i18n.js`), one whole dashboard generated from the catalog. View **Looks**: Now and Everything off (Undo while open), the Room switch, the four What-a-look-changes switches, the favourite slots, then every look in colour groups (Warm whites and ambers, Reds and pinks, Greens and teals, Blues and purples, Moves with music). View **A to Z**: the same looks by name (Home Assistant's stock cards can't re-sort a page, so this is its own tab). View **Lamp and bars**: Floor lamp, Bar 1, Bar 2 by themselves. When the hub refuses a look, a favourite or a switch (for example "every part is switched off"), Home Assistant shows its reason as a notification (`vibes_hub_refused`); the next call that works takes it away. Every control goes through the hub (the packages' scripts and switches); none fires a Govee scene or a light straight (sync fix E), so the hub's Now stays right. Install: a new dashboard (url `vibes`), raw configuration editor, paste; undo: delete the dashboard. Needs the three Vibes packages.
- Log lines: `room looks: kitchen left out`, `room looks: chill added to favourites`, `room looks: chill taken out of favourites` and `room looks: night light (ok; wall ok, lamp ok, bars ok, kitchen ok) from a screen` (`left` for a part switched off, `skipped` when not set up, `partial` or `failed` when a part did not answer). Never an entity id.

### If it says something else

| What you see | What it means | What to do |
|---|---|---|
| TV: **Set up lights**, "Home Assistant isn't connected yet"; log `ambience: off (no HA_TOKEN in .env)` | No token | Step 1 |
| Log `ambience: off (HA_TOKEN or HA_URL does not look right)` | The token is too short or has spaces, or `HA_URL` is not an `http://` or `https://` address | Copy the token again; check `HA_URL` |
| TV: **Set up lights**, "No lights added yet" | No lights saved | Step 2 |
| TV: "Home Assistant refused the token"; log `ambience: Home Assistant refused the token (401)` | The token was deleted or mistyped | Make a new one (Step 1) and restart |
| TV: "Home Assistant isn't answering"; log `ambience: Home Assistant did not answer (timeout)` or `(network)` | Home Assistant is off or restarting, or `HA_URL` is wrong | The tile keeps the last known lights and the server keeps trying. Check Home Assistant opens in a browser |
| TV and `./hub ambience scene` say "Sengled lamp didn't answer" | **Sengled keeps dropping: scenes still apply to the others.** That bulb is offline in Home Assistant | Nothing to do here. Power the bulb off and on, or look at its hub. Its reliability is outside this code |
| `light ... didn't answer` for a Geeni bulb | Home Assistant has it but can't reach it | Check it in Home Assistant first (Tuya or LocalTuya, see above) |
| Log `ambience: plant wall did not answer` | The WLED controller is off or `WLED_URL` is wrong | Open `WLED_URL` in a browser on the same network |
| Log `ambience: plant wall off (WLED_URL does not look right)` | `WLED_URL` is not an `http://` address | Fix it in `.env` and restart |
| Log `ambience: a screen sent commands too fast (asked it to slow down)` | Someone held a button down | Nothing: the TV waits and tries again |
## Wall heat watchdog

`pi/heatwatch.js` reads the Zigbee Environment sensor (behind a canvas on the plant wall) from Home Assistant once a minute. At 38 C (100.4 F) it logs a warning and shows a message on the TV (at most every 30 minutes); at 45 C (113 F) it sends Wall off, the same as `./hub moods walloff`, with a 10 minute cooldown before it would send it again. It never turns the wall back on. Install (a systemd user timer, nothing stays running): `pi/heatwatch/install.sh`; remove: `pi/heatwatch/install.sh --remove`. Settings in `.env.example`. Log: `journalctl --user -u hub-heatwatch.service -n 20`. Test: `node pi/heatwatch-test.js`.

## Nightly Home Assistant backup

`backup/ha-backup.sh` packs the Home Assistant config folder (no history database), `data/` (no photos) and `.env`, encrypts it with age to a public key (the private key is only in the owner's password manager) and uploads it to the private R2 bucket `home-hub-ha-backups` every night at 3:30 AM Central, keeping 7 daily and 4 weekly. Setup, the restore test and a full restore: `backup/README.md`. Test: `node pi/habackup-test.js`.

## Music lights (the lamp and bars follow the music)

The Govee floor lamp and light bars follow whatever the Pi plays: your phone over Bluetooth, Spotify, anything going to the speaker. A small engine runs on the Pi itself (`pi/lights/engine.js`, not in Docker, because it listens to the Pi's own sound) as the user unit `music-lights`. The hub keeps the settings; you change them with `./hub lights` (or the mailbox), later from the phone and the TV.

- `./hub lights on` / `./hub lights off`: on, it saves how each light is, fades in and follows the music. Off fades out and puts the lights back.
- `./hub lights chill`, `groove`, `party`: both dials at once (Low/Low, Medium/Medium, High/High). Groove is the demo you approved.
- `./hub lights set --vibrancy high --beat low --palette sunset --quiet 15`: **Vibrancy** is how rich and bright, **Beat** how dense the pulses are (Low once a bar, Medium every beat, High every beat plus the eighth notes when the song has them); `--quiet` is the minutes of quiet before it turns itself off (`never` keeps it on).
- `./hub lights palettes`: Warm drift (default), Lo-fi chill, Sunset, Dinner party, Rainforest, Aurora, Ocean drift, Octane. They live in `pi/lights/palettes.json`.
- `./hub lights`: on or off and why, the dials, what the engine is doing.

Mailbox: `lights.status`, `lights.on`, `lights.off`, `lights.set` `{ "palette": "sunset", "vibrancy": "high", "beat": "low", "preset": "party", "quiet": 15 }` (any of them; `"quiet": "never"`), `lights.palettes`. (`preset` here means the dials; the lamp and bars presets are below.)

**Quiet.** Between songs it holds the palette and dims to a calm glow; music back fades it up within a second. After 15 quiet minutes (the `--quiet` setting) it turns itself off and puts the lights back, so nothing stays on overnight.

**Anything else wins.** Setting the lights another way turns music lights off and leaves your change alone: a hub Ambience scene or light that includes the lamp or bars straight away (music lights stop first, then the scene is set; with `LIGHTS_HA_LAMP`/`LIGHTS_HA_BARS` unset, any scene or light counts); the Govee app, a voice command or a Home Assistant scene as soon as Home Assistant sees the change (it checks every few seconds for on/off, a scene or effect, a white temperature, or brightness moved more than about 10%). Picking only a new color in the Govee app is not noticed: Home Assistant's color read-back wanders while the engine draws and froze the lamp twice; switch music lights off first, or set `LIGHTS_WATCH=color` to try the color check. The light you changed keeps your setting; the other one is put back. Switch music lights on again when you want them. A light switched **off** another way (Alexa, the Govee app) stays off: while music lights are on the engine asks Home Assistant to poll the two lights (at most every 10 s) and reads Govee's cloud power as for a moving preset (below: the lights are switched on in the cloud when music lights start, and after one off read that light gets no frames until it is read again 3 s later), and when it gives way it sends that light off twice at once and once more half a second later, so a frame already on its way cannot light it again (log: `music lights: gave way (floor lamp: power or effect)` or `(floor lamp: power)` from the cloud, then `music lights: floor lamp left off`).

**Always true.** Nothing reads white, colors never cycle, a beat only changes brightness (never the color), and a pulse always fades over more than 150 ms, and eighth notes only show up to 150 BPM. `pi/lights-test.js` checks all of it with made-up audio.

**Tempo.** The song's tempo comes from Spotify's track through `vibe.js` (ReccoBeats) when Spotify plays, and from listening for the beat otherwise; listening also finds where the beats fall, and the pulses land on them. With no steady beat (a pad, noise) there are no pulses, only the slow mood.

**Song sections.** Loudness over a second or two is compared with the last few seconds: a chorus or a drop brightens the lights and moves the palette on one step, a quieter verse calms them again.

**Lights follow (the switch on the TV).** The Now Playing page (expanded and full screen) has a Lights follow switch beside the Visualizer button, off by default. On: music lights switch on now and again each time Spotify starts on Home Hub (the Pi's Soloist speaker) after a quiet stop. Off: music lights off and nothing starts them by itself. It is the same setting as `./hub lights follow on|off` (`POST /lights/follow {"on": true}` from the screens), so the switch always shows where the Pi stands, after a restart too.

**Lights follow and the plant wall.** Each time the switch goes on and nothing Ian picked is on the wall (no mood, no wall effect, not Wall sections; Wall off counts as free), the Pi's answer carries `wall: { ask: true, effects: [...] }` and the page asks which of the board's eight sound effects the wall should run (Ripple Peak, Gravimeter, Puddlepeak, Juggles, Midnoise, Noisemeter, Freqwave, Waterfall). The pick goes as `POST /lights/follow {"on": true, "fx": "juggles"}` and plays through the same path as `./hub moods fx` (compile safety, power and flash caps, snapshot, heat watchdog), marked as Lights follow's own; "Not now" or Back sends nothing. If a mood or effect landed on the wall in between, the answer is `taken` and the wall is left alone. Switching follow off (the switch, `./hub lights follow off`, Home Assistant) or the Bluetooth speaker dropping runs Mood off for that effect only: an effect or mood picked another way since is never touched. While that effect is on, wall sync is on too (the board's mic barely hears the Bluetooth speaker): the Pi turns `wall` on and sets the board's AudioReactive sound sync to Receive (`POST /json/cfg`, `um.AudioReactive.sync.mode` 2, keeping the mode it had). When the effect ends (follow off, the speaker dropping, Mood off, a mood or another effect over it), both go back, and only what follow switched: wall sync a person switched on stays on (the board keeps Receive until it goes off), a board already on Receive is left on Receive, and a mode changed on the board since is left. With follow off the board listens with its own mic again, for music not played through the Pi. Home Assistant: the Wall effects dashboard has "Lights follow: on/off" (the same switch as the TV's and `./hub lights follow`: on stays on, so music lights start again each time Spotify starts on Home Hub) and one "Lights follow + <effect>" button per sound effect; with the wall in use that button changes nothing at all and Home Assistant shows a notification ("the plant wall is in use"; the next follow command clears it). They go through `rest_command.hub_command` with `{"type": "follow", "data": {"on": true, "fx": "<id>"}}` (regenerate it with `node dev/moods-ha.js`). Pictures: `node dev/vibes-follow-shots.js` (the switch and choices now live in Vibes as Follow music).

**Wall sync (the plant wall hears the music too).** `./hub lights wall on` sends the Pi's music to the plant wall as WLED audio sync packets, so the wall's own sound moods follow the song instead of the board's mic; `./hub lights wall off` stops it (off by default, independent of music lights on/off). Needs `WLED_URL` in `pi/.env` and the board set to Receive once in its WLED page. Mailbox: `lights.set {"wall": true}`. Details, the board steps and the undo: `docs/wall-sync.md`.

### Set up (once, on the Pi)

1. In `pi/.env`: `GOVEE_LAMP_IP`, `GOVEE_BARS_IP` and the two Home Assistant entity ids (`LIGHTS_HA_LAMP`, `LIGHTS_HA_BARS`; see `.env.example`). `HA_TOKEN` is already there.
2. `node pi/lights/engine.js --check` says what it found (never an address).
3. Install the unit: `cp pi/lights/music-lights.service ~/.config/systemd/user/music-lights.service`, then `systemctl --user daemon-reload && systemctl --user enable --now music-lights`. It idles until `./hub lights on`. Undo: `systemctl --user disable --now music-lights`.

The auto-pull timer restarts the unit when a file in `pi/lights/` changes (only when the unit runs the engine). Only that unit is ever restarted; never the audio services (that drops the speaker and the phone). If the speaker drops, the engine waits and tries listening again every 30 seconds.

**The log** (`journalctl --user -u music-lights`) says states and counts only, never a song, an address or an entity id: `music lights: engine started (lamp, bars; Home Assistant on)`, `music lights: on`, `music lights: off`, `music lights: off after 15 quiet minutes`, `music lights: lights put back (2 of 2)`, `music lights: gave way (floor lamp: brightness)` (or `power or effect`, `color`), `music lights: listening stopped; trying again every 30 s`, `music lights: cannot reach the hub; keeping the last settings`. The hub's own log says `music lights: switched on`, `music lights: settings changed` and `music lights: off, the lights were set another way`; the engine's once-a-second report is never logged.

### Lamp and bars presets (one tap sets both)

In the Govee app the lamp and the bars are two devices. A **preset** sets both together: built-in ones in `pi/lights/looks.json` (Octane, Rainforest, Thunderstorm, Warm drift, Chill, Chill moving; the Chill pair painted by the hub since 2026-12-08, no Govee app snapshots) and ones saved on the Pi in `data/lights-looks.json` (a saved one with a built-in id gives way to the built-in one). The engine paints them over the local network, so it must be running even when music lights are off.

- Each light gets a brightness and one of: one `color`, a `gradient` (lamp bottom to top; bars up the left bar and down the right), `sections` (lamp 7, bars 12), a music `palette`, or a `snapshot`: the name of a Snapshot you saved in the Govee app (a real app scene that can move), fired through Govee's cloud with `GOVEE_API_KEY`. Govee allows about 10 cloud calls a minute per device, so the engine spaces them 6.5 s apart. Snapshot ids are read from Govee at run time; only the name is stored, and only on the Pi.
- `"motion"`: `still` (default), `wave` (a slow sine wave rolls up the lamp, 17 s a wave, ten updates a second: Chill moving's lamp), or `drift` (the colors glide along and back over a minute). A snapshot light moves on its own either way.
- `./hub lights presets` lists them; `./hub lights preset chill-moving` sets one (`off`: none). `./hub lights save "Pink"` saves what the lamp and bars show now (one color and brightness each, all that Govee reports); `./hub lights add dusk.json` saves a whole preset; `./hub lights forget my-pink`; `./hub lights snapshots` lists the Govee app snapshots per light.
- Mailbox: `lights.presets`, `lights.preset {"id": "octane"}`, `lights.save {"name": "Pink"}`, `lights.add {"look": {...}}`, `lights.forget {"id": "..."}`, `lights.snapshots`.
- The TV's Ambience panel has a **Lamp and bars** row (OK sets one). Home Assistant (and so voice) can call the hub: `POST /api/lights` with `{"look": "octane"}` and the hub token, from a `rest_command`.
- **Taking turns.** A preset stops music lights at once. Music lights on pause the preset; when they stop, the preset comes back (instead of putting back what Home Assistant saved). An Ambience scene with the lamp or bars, or a change in the Govee app or Home Assistant (power, effect, white, brightness), ends the preset. Switching the lamp or bars **off** another way (Alexa, the Govee app) stops a moving preset and leaves that light off: its next frame would light it again, so while a preset moves the engine asks Home Assistant to poll the two lights (it does so at most every 10 s) and Govee's cloud (`GOVEE_API_KEY`) whether each is on, one light every 15 s (at most 4,000 reads a day, every 5 minutes while the cloud answers nothing). Govee's cloud only knows what went through it, not the LAN frames, so a moving preset also switches its LAN-painted lights on in the cloud when it starts (an off counts only after the cloud showed or took it on). An off must read twice in a row: after the first, that light gets no frames (a frame would light it again) and is read again 3 s later; on again, its frames carry on. So it takes up to about half a minute. If the other light goes off within a minute it is kept off too. Log: `music lights: preset stopped (floor lamp switched off another way); left off`, then maybe `music lights: light bars switched off too; left off`; the hub says `music lights: preset stopped, a light was switched off another way`. After an engine restart (a deploy, a reboot) a moving preset reads the two lights first (Home Assistant, else Govee's cloud); if one is off it is not carried on and the hub ends the preset (log: `music lights: preset not carried on after a restart (floor lamp off); left off`), with nothing sent to the lights. Lights that cannot be read count as on, so the preset carries on as before.

Example preset file (`./hub lights add dusk.json`; an id a built-in preset has is refused):

```json
{ "id": "my-dusk", "name": "Dusk", "es": "Anochecer", "motion": "wave",
  "lamp": { "brightness": 48, "gradient": [[255,19,200],[40,70,255]] },
  "bars": { "snapshot": "Dusk bars" } }
```

### Floor lamp, Bar 1 and Bar 2 by themselves (Vibes parts)

The two bars are one Govee device (sections 0-5 the left bar, Bar 1; 6-11 the right bar, Bar 2), so the hub sets each bar as half of that device (`pi/lights/parts.js`). Each part (Floor lamp, Bar 1, Bar 2) is on or off, in a color, at a level. They are painted as one still preset with the id `parts` ("Custom" on the Now line), over the local network like any preset: a part change stops music lights and pauses Lights follow, as picking a preset does. A bar off is shown dark while the other stays lit; the bars device goes off only when both are. The first change starts from what the preset on now shows; with no preset on, the other bar keeps the color Home Assistant reads, and the floor lamp is left as it is. Kept in `data/lights-parts.json`.

- TV and tablets: Vibes, under the presets, one card per part. OK turns it on or off; Left/Right step through 8 colors (warm white, amber, red, pink, purple, blue, teal, green); a finger taps a color dot.
- `./hub lights parts` (one line each); `./hub lights part bar1 off`, `./hub lights part bar2 teal` (or `#rrggbb`), `./hub lights part lamp 40%`. Mailbox: `lights.parts`, `lights.part {"part": "bar1", "on": false}` (`color`, `level` 1-100).
- API: `GET /api/lights/part`, `POST /api/lights/part {"part": "bar1", "on": false}` (token); screens post `/lights/part`; Home Assistant `POST /api/command {"type": "part", "data": {...}}`.
- Home Assistant: `node dev/vibes-ha.js --out <dir>` also writes `vibes-parts-package.yaml` (`sensor.vibes_parts` and three template lights, `light.vibes_floor_lamp`, `light.vibes_bar_1`, `light.vibes_bar_2`: on, off, color and brightness, through the existing `rest_command.hub_command`) and `vibes-parts-card.yaml` (three stock tile cards). Installing it needs the owner's OK.
- Log lines: `music lights: bar 1 set off`, `music lights: floor lamp set` (never a color or an entity id).

## Spotify on the Pi (Spotify Soloist)

[Spotify Soloist](https://developer.spotify.com/documentation/soloist/tutorials/getting-started) is Spotify's own Spotify Connect player for Linux. With it the Pi is a speaker named **Home Hub** in the Spotify app: the music plays on the Pi, through PipeWire, to the Bluetooth speaker, so the music lights hear it directly. The user unit `soloist` runs it in a small Docker container (`soloist`, image `home-hub-soloist`, built from `soloist/Dockerfile` on Debian trixie), because Soloist needs glibc 2.38 and the Pi's Debian 12 has 2.36. Only the libraries are in the image: the program, sign-in and cache stay in your home folder and are mounted in. The container uses the Pi's network (so phones find it on the Wi-Fi) and its PipeWire and PulseAudio sockets, runs as you, and gets the key as an environment variable (never printed). systemd restarts it on failure (not Docker). It replaces Raspotify, which Spotify stopped serving (librespot issue #1649).

**Set it up once.** No sudo: the program goes in `~/.local/bin`, the units in `~/.config/systemd/user`, the image in Docker (your user already runs the hub's `docker compose`).

1. Make an API key at [developer.spotify.com/dashboard/soloist](https://developer.spotify.com/dashboard/soloist) (needs Premium). It is a different key from `SPOTIFY_CLIENT_ID`/`SPOTIFY_CLIENT_SECRET`, which stay as they are.
2. Add it to `.env` as `SOLOIST_API_KEY` without showing it on screen:

```sh
cd ~/code/tizen-takeover && if grep -q '^SOLOIST_API_KEY=' pi/.env; then echo "SOLOIST_API_KEY is already there"; else read -rsp "Paste Soloist key: " K && echo && printf 'SOLOIST_API_KEY=%s\n' "$K" >> pi/.env && unset K && echo "Added"; fi
```

3. `cd ~/code/tizen-takeover/pi && ./hub soloist setup`: builds the image (a minute or two the first time), downloads the build for this Pi, checks it runs in the image, installs it and starts `soloist` and the weekly update timer. If the build needs a library the image lacks, setup names it.
4. On your phone, on the home Wi-Fi: Spotify, the speaker icon, **Home Hub**. Soloist keeps the sign-in in `~/.local/share/soloist`.

**Commands.** `./hub soloist status` (version, service and container state, name, port, whether the key is there, next update check; never the key), `./hub soloist update` (newest build now), `./hub soloist remove` (undo all of it: service, timer, container, image, program, saved sign-in, cache and the `SOLOIST_API_KEY` line; the shared `debian:trixie-slim` base stays, `docker image rm debian:trixie-slim` drops it). Logs: `journalctl --user -u soloist -n 50`.

**Updates.** Each Soloist build stops working 90 days after it was built (it exits with code 10, and the unit then stays stopped). `soloist-update.timer` checks every Monday at 4:20 AM, swaps in a newer build only when `soloist --version` differs, and restarts the service.

**The hub listens to it.** `soloistws.js` (in the hub) keeps a connection to Soloist's local WebSocket and tries again by itself when Soloist is down. A start, pause or song change makes the hub ask Spotify at once, so Now Playing moves within about a second instead of five. The next song in Soloist's queue shows as **Up next** on the Now Playing page (only for the song the Pi's speaker plays). `./hub lights follow on` makes music lights switch on when Spotify starts playing on Home Hub (off by default; only at the start, so a light set another way afterwards still wins, and a hub restart mid-song does not switch them on). `./hub status` (the `/api/status` answer) says whether the hub is connected. Never logs a song. `SOLOIST_EVENTS=off` in `.env` turns the link off (then `docker compose restart hub`).

**Speaker switched off.** The mood sound player (user unit `mood-sounds`, below) tells the hub when the Bluetooth speaker goes (`POST /api/speaker {"state":"gone"}`, about a second after the switch-off) and when it is back. The hub then pauses Spotify on Home Hub through Soloist's `pause` command (Soloist stays up, nothing plays into PipeWire's dummy output) and switches music lights off (`offReason` `speaker`; they put the lamp and bars back as after the quiet minutes). The plant wall is left alone. While the speaker is away, a play pressed in the Spotify app is paused again. Only Home Hub is ever paused: Soloist also reports what plays on the account's other speakers (an Echo, a phone, a browser), and those are left alone (Soloist's `is_active` says whether Home Hub is the one playing). Music lights follow only Home Hub too; a song handed over to Home Hub mid-play counts as a start. When it is back nothing resumes: press play on Home Hub again. The player repeats what it knows every 30 s; a "gone" it stops repeating no longer counts after 90 s, so a stopped player never blocks Spotify. A "gone" as the hub's first word after it starts (a restart or a boot with the speaker off) pauses Spotify but leaves music lights alone. wpctl's "no speaker" counts only twice in a row; the Bluetooth line counts at once. `./hub status` shows `speaker`. Needs `mood-sounds` running.

**Volume.** Soloist starts at full volume (`--initial-volume 100`), so the Spotify app's slider and the speaker set the level; Soloist's own default (40) made Spotify much quieter than the storm sounds. `SOLOIST_VOLUME` (0-100) changes it, then `systemctl --user restart soloist`.

**Optional settings in `.env`.** `SOLOIST_NAME` (speaker name, default `Home Hub`), `SOLOIST_WS_PORT` (default 8099; the hub reads it too), `SOLOIST_VOLUME` (start volume, default 100), `SOLOIST_AUDIO=pulse` (PulseAudio only, in case Soloist's PipeWire output fails in the container; then `systemctl --user restart soloist`). Soloist's local WebSocket (play, pause, song and queue events) listens on 127.0.0.1 only, because it has no password.

## Moods (the plant wall's moods)

Whole-wall looks for the plant wall's WLED controller (39 moods: 14 still ones such as Warm glow, Gallery uplight and Reading light, then Rainforest, Christmas, the Menorah family, Movie night...), set from the TV's **Moods** widget, the wall tablet, the phone, `./hub moods`, the mailbox or Home Assistant. The code is `moods/` (`controller.js` is the one place that talks to WLED for Moods); the TV only sends saved mood ids to the Pi. Each mood can also set the lamp and bars to a matching look.

**Data.**
- `moods/moods.json`: the moods (English and Spanish names), their vase and frame designs, palettes and WLED effects by name. One hidden mood, `check`, is for first light only: each vase, drop, frame side and candle in its own colour at 20%.
- **Menorah family** (`"family": "menorah"`, shown together on the rail): Menorah (flickering gold candles, blue and white frames), Menorah glow (steady gold candles, soft amber frames, blue vases), Menorah lighting (the shamash first, then tonight's candles one by one, the newest first as at a real lighting: night 3 lights candle 3, then 2, then 1; then they flicker; `"sequence"`, a step every 4 s and never faster than 3 s; a step the wall refuses is tried once more, then every candle is sent at once, then the resource says partial; Off, another mood or a night change stops it; a restart part way says "interrupted" until the mood is set again, and sends nothing) and Menorah silver (cool white candles, blue frames with a faint white twinkle, no gold). All four end with the same candles for a night. Each takes `night` 1 to 8. A night a person picks (screen stepper, HA's Night buttons, `./hub moods night`, the mailbox, `--night`) holds for the whole family until the end of that civil day (kept in `data/moods-state.json` as `nightPicked`; the resource's `param.night.tonight` carries it, so every Menorah card on a screen shows the night a tap lights); otherwise it is tonight's real Hanukkah night from the Hebrew calendar (`moods/hebrew.js`, pure arithmetic: night 1 on the date of 24 Kislev, so 2026-12-04; a date-only rule), and 8 outside Hanukkah. `"hanukkah": { "2026": "12-04" }` in `moods.json` can override a year's first night (empty by default; impossible dates are refused).
- **Time lapse** (`"group": "timelapse"`, `pi/moods/sunrise.js`): Sunrise. The wall starts very dim deep red and climbs to warm gold at full over 15 minutes (`"sequence": { "kind": "sunrise", "minutes": 15, "stepSeconds": 10, "goveeAt": 11, "colors": [...] }`): one frame every 10 s, timed by the hub from the set (closing a screen changes nothing), each with a 10 s WLED fade (`tt`). Every frame is compiled on its own and scaled like any mood, so none tops the power budget. From minute 11 the lamp and bars join in the wall's colour, fading in over a minute, then follow it to the mood's own lamp and bars look (unless pairing is off or music lights are on). A brightness change sets how bright it ends. Mood off, Wall off, a wall effect or another mood stop it; three frames in a row not taken, or a restart part way, stop it with problem `sunrise` (nothing is sent at start). `./hub moods set sunrise --dry-run` prints a few frames, the most current and when the lamp and bars join. The TV shows it first in the Whole wall row with a "Time lapse" tag; the phone and Home Assistant give it its own Time lapse section.
- `moods/wall.json`: which bulbs are what (vases, drops, wire runs, the three frames and their sides, the menorah candles), the live preset's segments and the power budget. Numbers marked `"sure": false` are derived, not measured.
- `data/moods-wall.json` (Pi only, optional): a fix of the wall map with any of `zones`, `sides`, `menorah`, `power`; it wins over `wall.json`, so a wrong bulb number is fixed without a merge. `./hub moods wall set fix.json` saves it, `./hub moods wall reset` removes it.
- `data/moods-state.json`: what is on, the snapshot to put back, brightness per mood, tune values and the last probe.

**Settings in `.env`** (see `.env.example`):
- `WLED_URL`: the same line Ambience uses. Without it Moods says "not set up" and sends nothing.
- `MOODS_ENGINE`: `none` (default), `forest` (the Pi draws the two Rainforest moods itself with `moods/forest-render.js`, streaming every bulb so thunder can dim just 2 to 4 bulbs), or `mood` (the general renderer, a stretch). Leave it unset until the Pi-drawn forest has been checked on the wall with Ian watching; every mood also has a WLED effects form that always works.
- `MOODS_ENGINE_PORT`: the renderer's trigger port on 127.0.0.1 (4810).
- `MOODS_DRY=1`: never send anything to the wall; every call answers as a dry run.
After changing `.env`, restart the hub (`hubrestart`).

**Commands.**
- `./hub moods`: what is on, in one line (`./hub ambiance` works too). `./hub moods list`: the ids.
- `./hub moods set christmas --bri 60`: a mood (`--no-pair` leaves the lamp and bars alone, `--night 3` for Menorah, `--dry-run` sends nothing and prints exactly what would be sent).
- `./hub moods off` (Mood off): the wall back to how it was before the first mood.
- **The watcher** (sync PR B): while the hub holds the wall (a mood, a wall effect, Wall off or sections, a Vibes look) Moods reads `/json/state` every 5 s and compares it with what it last sent (on, brightness, preset, the main segment's effect, palette and first colour; what a preset brings is taken from the next read; brightness 0 counts as off). Never while a change is queued, nor within 3 s of its own write. While the Pi-drawn renderer or Crescendo draws (and realtime for a few seconds after they stop), or a playlist or nightlight that a preset the hub loaded started, only on/off counts; realtime, a playlist or a nightlight the hub did not start (the WLED app, Home Assistant, LedFx, xLights) is a change outside the hub. Changed outside the hub (the board's page, its button, Home Assistant): Moods lets go: Sunrise, thunder, candle lighting and the renderer stop, the paired lamp and bars look is cleared, the snapshot is dropped, no lights command is sent (`/json/state`; Lights follow may still tidy the board's sound-sync setting through `/json/cfg`) and nothing turns the wall back on (`moods: the wall was changed outside the hub (...); let go`). `./hub room` then shows the wall held outside. After a restart a held wall is read once before it is believed, and forgotten the same way when it no longer matches.
- `./hub moods walloff` (Wall off): every bulb off (`{ on: false }`), whatever runs stops; nothing is put back, so a later mood's Off returns to off. `./hub moods sections` (Wall sections): loads WLED preset 3, "Wall sections" (saved on the wall 2026-11-29: each part in its own colour, bulbs 1-6 and 113-118 dark), set in `moods/wall.json` as `live.sectionsPreset`. The TV, the phone and Home Assistant have both as cards or buttons (`{ wall: "off" | "sections" }`); `/api/moods/now` says `wall: "off"` or `"sections"` while no mood is on.
- `./hub moods bri 40`: brightness (10 to 100) of the mood on now (with nothing on, Warm glow comes on at that brightness). `./hub moods night 3`: Hanukkah night (1 to 8) of the Menorah mood on now (refused when none is on). `./hub moods event thunder 2`: a thunder cue (only Rainforest storm has one: a few bulbs dim behind a painting, or the drum frame in the effects form); automatic thunder then pauses 5 minutes.
- `./hub moods probe`: reads the wall's effects, palettes, power limit, bulb current, colour gamma, segments and "receive realtime", changes nothing, and lists mismatches with the catalog.
- `./hub moods tune rainforest --cycle 65.5 --spans 1` (`--gamma off`, `--clear`): the Pi-drawn drift, used the next time the mood is set.
- Each mood lights the whole wall, halos included, as the mood has it (per-painting halo picks were removed 2026-11-29; an old saved pick is ignored).
- Mailbox: `moods.status`, `moods.list`, `moods.set {"id": "christmas", "pair": false}`, `moods.off`, `moods.bri {"pct": 40}`, `moods.night {"night": 3}`, `moods.event {"name": "thunder", "n": 2}`, `moods.probe`, `moods.tune {"id": "rainforest", "cycleSeconds": 65.5}`, `moods.wall {"override": {...}}`.

**API** (control token): `GET /api/moods` (list, what is on, engine, last probe); `GET /api/moods/now` (flat, for Home Assistant's sensor: `id`, `name`, `on`, `bri`, `path`, `stale`, `night`, `pair`, `since`); `POST /api/moods/set` `{ id, bri?, night?, pair?, dry? }`, `/off` `{ dry? }`, `/bri` `{ pct, id? }`, `/night` `{ night, dry? }` (the Menorah mood on now; 409 when none is on), `/event` `{ name, n? }`, `/probe`, `/tune` `{ id, cycleSeconds?, spans?, gamma? }`, `/wall` `{ override }`. `POST /api/command` with `{ "type": "mood", "data": { "id": "christmas" } }` (or `"id": "off"`, `{ "bri": 60 }`, `{ "night": 3 }` for the Menorah mood on now, `{ "event": "thunder" }`) is handled on the Pi and never sent to a screen: Home Assistant's Wall moods buttons use it through the existing `rest_command.hub_command`. Screens use `POST /moods/set` `{ id }` or `{ off: true }` (saved ids only, never a dry run; a touch route: home and Tailscale addresses, the Origin check, rate limited); `{ id, bri }` only changes the brightness, and a control moved on a screen goes as `{ id, pair, step: true }` (only the lamp and bars) or `{ id, night, step: true }` (no resend for brightness or pairing, the renderer keeps running; a step for a mood that is no longer on never turns it back on: the brightness is kept for later, the pairing choice remembered, a night ignored), and Menorah's `night` is sent only when a person stepped it (otherwise the night on now, else tonight's from the date, else 8). The phone gets the moods in `GET /touch/state`. `MOODS_DRY=1` makes set, off, bri, event, probe, tune and wall answer as dry runs.

**Safety rules (always true).**
- Passive: nothing is sent to the wall at start or after a merge; only a mood, Off or a probe talks to it.
- Transient states only: a mood is a `POST /json/state` checked before it is sent (segment ranges inside the 162 lit bulbs, ids 0 to 31, a short list of allowed keys). Presets, playlists and the config are never written; a mood may only *select* preset 2.
- Still moods (`still: true` in `moods.json`, 15 of them: Warm glow, Golden hour, Candle glow, Gallery uplight, Reading light, Soft daylight, Color splash, Rose glow, Lavender dusk, Teal and amber, Greenhouse, Moonlight, Deep sea, Night light, Chill): steady colour on the vases and all three halos, nothing moves, no sound. They come first in the Whole wall row on the screens and in their own "Still light" section in Home Assistant. The data test refuses a still mood with a moving design. Since 2026-12-05 `wall.json` marks the halo sides sure (checked live), so two-tone ones, Gallery uplight and Chill light each frame side on its own; a Pi-only wall map fix that marks them unsure again brings back one blended colour per frame (the card says approximate).
- Power: every mood is fitted under 800 mA (the controller's limiter is 1000) with one fixed scale, and flashes are capped again. 55 mA per bulb is assumed, so palette moods can look dim; a probe that reads a higher bulb current tightens the budget, a lower one never loosens it. The Pi-only wall map fix (`data/moods-wall.json`) can only tighten it too: the limiter and base current cannot be changed, and a higher `budgetMa` or `flashMa` or a lower `ledMa` is kept at the file's value (each must be a number above 0). An older `data/moods-wall.json` that still sets `limiterMa` or `baseMa` keeps its zones but its power part is ignored, with the log line `moods: wall override ignored (power keys)`; Moods stays on. The hidden check mood takes no brightness change.
- Gamma: the power estimate assumes WLED's colour gamma 2.8 (its default) until `./hub moods probe` confirms it on its gamma line (a "Note:" line says when it could not be read; another value is listed as a mismatch).
- Presets: after a change that selects a preset, the hub waits about 0.7 seconds and reads the wall until it reports that preset (about 2 seconds at most) before sending the next change, so the preset's own brightness cannot land over it.
- Off restores: the first mood saves a snapshot of the wall's state; Off stops the renderer, sends the snapshot back (deleting any extra segments; preset 2 if the snapshot cannot be used) and clears the mood's lamp and bars look if it is still on.
- The lamp and bars are left alone while music lights are on, and Moods never switches music lights on.
- The log says `moods:` with counts only: never an address, a token or a mood's name.

Never run a mood together with the Pi's `storm-lights` unit until someone has read what that unit sends. If Off ever misbehaves, picking preset 2 in WLED's own page puts the live look back.

### Wall effects (the board's own effects)

The list in `pi/moods/effects.json` (16 effects: 8 that listen to sound, 8 calm; 4 saved presets of the board; 7 color sets, 4 of them pickable). `./hub moods fx` lists them; `./hub moods fx ripple-peak --colors forest --bri 40` plays one (`--speed`, `--strength` 0-255, `--dry-run`); `./hub moods fx --colors candle` recolors the one on now. Home Assistant sends `{"fx": "<id>"}` (a `Wall effects` dashboard from `dev/moods-ha.js`), the mailbox `moods.fx`, `POST /api/moods/fx`.

- Wall only: the three live segments play it; the lamp and bars are never paired. Every other segment id is deleted, so no mood's leftovers stay lit.
- Names are looked up on the board each time (`/json/effects`, `/json/palettes`, `/presets.json`), so a firmware that moved a number still plays the right effect. A name the board lacks is refused (409), nothing sent. A "listens to sound" effect is refused when `./hub moods probe` found no microphone.
- A saved preset of the board is only selected (`ps`, one of `wall.json` `live.selectPresets`), never written. Its own brightness is kept when inside the power budget, else capped to it.
- Same safety as a mood: `checkState`, the flash cap, the 800 mA budget (the board's INA226 sensor is not wired, so the power is estimated), a snapshot before the first change and Mood off to put it back. Wall off, Wall sections and any mood end the effect.
- `now.wall` is `fx:<id>` while one is on (`now.id` stays `off`, so older screens show no mood); `./hub moods` says `Wall effect: ...`. The HA sensor reads `fx-<id>`.

## Mood sounds (a mood's sound on the Pi's speaker)

A mood with a sound (Thunderstorm and Rainforest storm for now: rain, with thunder over it) can be started two ways: lights only, or **with sound**. Home Assistant shows those moods as a split button (left: lights only, right: with sound); the TV and phone show a sound switch on the mood's card. `./hub moods set thunderstorm --sound` does the same; `./hub moods sound on|off` changes only the sound of the mood on now. Another mood, Mood off or Wall off stops the sound.

- `moods/sounds.json`: the sounds (a loop, or a song played once, plus short hits). A mood names one with `sound.play` in `moods.json`. Rainforest storm's thunder follows its own thunder events (the bulbs dim, then the thunder rolls in); Thunderstorm plays thunder at random times and its sound-reactive bursts follow the board's mic.
- The files live in the private mailbox bucket under `files/mood-sounds/` (songs never go in a public bucket). The player copies each one once into `~/.cache/home-hub/mood-sounds/`.
- The player is `moods/sound-player.js`, a systemd **user** unit on the Pi host like music lights (it needs the Pi's audio, so not Docker). Install once:

```
cp pi/moods/mood-sounds.service ~/.config/systemd/user/mood-sounds.service
systemctl --user daemon-reload && systemctl --user enable --now mood-sounds
```

  Undo: `systemctl --user disable --now mood-sounds && rm ~/.config/systemd/user/mood-sounds.service` (and `rm -r ~/.cache/home-hub/mood-sounds` for the files). Check it: `node pi/moods/sound-player.js --check`. It reads `HUB_TOKEN`, `HUB_PORT` and the `HUB_MAILBOX_` keys from `.env` and never touches the audio services.
- The rain loops with no gap: ffmpeg decodes it once, its end is blended into its start, and one `pw-play -` is fed that as a WAV stream (Debian 12's pw-play has no `--raw`); after about 6 hours the stream's size runs out and it starts again with one short gap. If that pw-play stops within 3 s, the player says `mood sounds: no gapless loop (pw-play stopped at once), using plain playback` once and plays the file the plain way (a short gap at each repeat) until the unit restarts; if the plain play stops as fast too, PipeWire was not ready and the next try is gapless again.
- Speaker switched off: the sound stops about a second later. The player watches `bluetoothctl` for the speaker's "Connected: no" line, waits a second, and confirms with `bluetoothctl info` that it is an audio device still disconnected (a phone or a link that flaps back does not stop it). PipeWire alone keeps the dead speaker as its output for ~10 s, so the old check (every 3 s) stays as a backup. Only the sound stops, never the lights or the mood. A loop starts again about 30 s after the speaker returns. The player also tells the hub (`POST /api/speaker`, sound playing or not; a wpctl check every 5 s, the state repeated every 30 s), which pauses Spotify on Home Hub and switches music lights off (see "Spotify on the Pi"). After a code change: `systemctl --user restart mood-sounds`.
- `./hub moods` says "With sound" and, when the player is not playing, why (not running, files not copied yet, speaker not connected). The log has `mood sounds:` lines (journalctl --user -u mood-sounds) with fixed words only.
- API: `GET /api/moods/sound` (what to play), `POST /api/moods/sound {"on": true}`, `POST /api/moods/sound/report {"state": "playing"}` (the player). Mailbox: `moods.set {"id": "thunderstorm", "sound": true}`, `moods.sound {"on": false}`. Home Assistant: the mood command takes `"sound": true` beside an id.

## Spanish for your own text (server 0.12.0)

In Spanish mode the TV shows your to-dos, calendar events and AWWS task lines in Spanish. It sends new lines to `POST /translate`; the Pi answers lines it already knows from `data/translations-es.json` (up to 5000) and sends new ones to Gemini (`gemini-3.5-flash-lite`; 2.5 Flash-Lite refuses new keys with HTTP 403) in one batch, so each line is translated once. Show titles, songs and place names are kept as they are.

It uses `HUB_TRANSLATE_KEY` from `.env`, or else `GEMINI_VIDEO_GEN_KEY` (your personal key; `GEMINI_API_KEY` is never used). With neither set, the TV simply stays in English for those lines. At most 2000 new lines a day go to Gemini. After an error it waits 1 minute, then 2, 4, 8 and at most 10, and a good answer resets the wait. The log counts lines and never shows the text, for example:

```
translate: 4 asked, 1 cached, 3 new (Gemini 812 ms, 210 + 95 tokens)
```

To see what it costs, Claude sends the mailbox command `translate.status` (or call `GET /api/translate/usage` with the token): new lines, Gemini calls, tokens and an estimated dollar cost for today, this month and all time, from `data/translate-usage.json` (62 days kept). The estimate uses Flash-Lite's list price ($0.30 per million tokens in, $2.50 out, thinking counted as out; `PRICE_IN`/`PRICE_OUT` in `translate.js`); Google's billing page is the real number.

## TV shows (the Schedule)

The Entertainment panel on the TV has a **Schedule**: what airs today, this week and this month from the shows on your list, and which seasons are coming back. The Entertainment tile also puts first the apps that have something new, with a small count. The Pi keeps the list and looks the shows up on [TVmaze](https://www.tvmaze.com/api), a free public TV guide that needs no key or account.

- `./hub shows list` shows the list. For each show it says still running or ended, what airs next and when, a returning season, or why it couldn't be read.
- `./hub shows add "Stick" --service "Apple TV"` adds a show. The options:
  - `--service` names the app it shows under (its badge on the TV). It wins over what TVmaze says.
  - `--id 12345` sets its TVmaze number when the name finds the wrong show (the number is in the show's address on tvmaze.com).
  - `--watch Hulu` opens a different app than the badge.
  - `--also "Hulu,Peacock"` lists other apps that carry it (up to 4); the TV offers each as "Also on Hulu".
  - `--via "Prime Video"` is for a service billed through another app (Prime Video Channels). The badge still says HBO Max, the TV adds "via Prime Video", and Watch opens Prime Video. `watchVia` in `app/config.js` does this for every show of a service.
  - `--link 80123456` keeps the show's id in its app (a Netflix or Prime number, a YouTube video id; letters, digits and `. _ : -`, up to 80). Optional. Watch still opens only the app: no title link works on this TV (the Pi's remote DEEP_LINK crashes Netflix, "this app doesn't support your TV"), and the tablet then shows "Go to: <title>" to find it. The mailbox takes `link` on `shows.add` and in `shows.set` entries. The Pi never logs it.
  Adding a show that is already there updates it.
- `./hub shows remove "Stick"` takes one off.
- `./hub shows watched "Stick" S3E4` marks an episode watched by hand, and `./hub shows unwatch "Stick" S3E4` takes the mark off (server 0.8.0). The TV marks episodes when the person answers "Did you finish?" or taps the check on a row (`POST /shows/watched` and `POST /shows/unwatch` from the screen; README.md, Schedule); these two are for mistakes made elsewhere. Leave the episode out of `watched` to mark the earliest episode out in the last week that is not marked. The marks live in `data/shows.json` (`watched: [{ "s": 3, "e": 4, "at": "..." }]`) and `./hub shows list` ends a show's line with `[watched S3E4]`. The mailbox has `shows.watched` and `shows.unwatch`.
- `./hub shows upto "Stick" S3E4` marks the show watched up to and including S3E4 (a binge: every earlier episode counts too, kept as `upTo` in `data/shows.json`), and `./hub shows caughtup "Stick"` marks every episode that has aired so far (server 0.10.0). Both are normally set on the show page on the TV (`POST /shows/upto` and `POST /shows/caughtup`); these are for the owner telling Claude. Marking an earlier episode with `upto` replaces the old point: episodes after it become unwatched again, except ones marked one by one. `./hub shows list` ends a show's line with `[up to S3E4]`. The mailbox has `shows.upto` and `shows.caughtup`. The Pi also keeps each show's full episode list in `data/show-episodes.json` for the show page (`GET /shows/episodes?id=<show id>`).
- `./hub shows refresh` asks TVmaze about every show now and waits up to 25 seconds. Otherwise the Pi asks every 6 hours, and right after the list changes.

The list starts with Hell's Kitchen and Shark Tank (Disney+), The Great British Baking Show (Netflix) and Stick (Apple TV), and lives in `data/shows.json`. The schedule itself is kept in `data/state.json`.

If TVmaze can't be reached, each show keeps its last good copy and the TV keeps showing it. `./hub shows list` then says the copy is old. The Pi asks TVmaze at most 20 times in 10 seconds (TVmaze's limit), one call at a time; a list of 4 shows takes about 12 calls.

On the TV, OK on a show opens its app (with "Search: Stick" as a reminder, since the apps don't take a show from outside yet). Hulu titles open in Disney+ by default (`watchAliases` in `app/config.js`), with "Also on Hulu" beside them. The shape of the data is in [`docs/shows-snapshot.md`](../docs/shows-snapshot.md).

`HUB_SHOWS=off` in `.env` stops the TVmaze lookups. `HUB_SHOWS=sample` sends a made-up sample instead (`fixtures/shows-sample.json`), to try the TV without TVmaze.

The log names no show. It only counts, for example `shows refresh: 4 of 4 shows read` or `shows refresh: 3 of 4 shows read, 1 failed (timeout)`. Marking watched logs `screen marked an episode watched` (from the TV) or the usual `control POST /api/shows/watched -> 200 marked an episode watched` line.

### Watch link test answers

The TV's About panel has a **Watch link test**: each recipe tries one way of opening a title straight in an app (Prime Video, Netflix, Apple TV, Disney+...). You answer "Opened the title", "Only opened the app" or "Nothing". The TV sends each answer here, and the Pi keeps the last 100. `./hub linktests` lists them, newest first, so a Claude thread can see which deep links work on this TV.

### TV remote from the Pi (two-step launch)

The TV refuses remote key presses it sends to itself, so some Watch link test rows ("Open, Enter, then ...") ask the Pi to press the keys. The Pi talks to the TV's remote-control WebSocket (`wss://<tv>:8002`, or `ws://<tv>:8001` if that does not connect) under the name "Home Hub Pi" (`tvremote.js`, server 0.23.0). A run opens the app, waits about 10 seconds, presses Enter (the default profile), waits about 5 seconds, then sends the title link while the app is already running, either as a deep link or by DIAL (HTTP POST to `http://<tv>:8080/ws/apps/Netflix`). Then you answer the usual "Opened the title / Only opened the app / Nothing".

**One-time Allow prompt.** The first run makes the TV show a prompt to allow "Home Hub Pi": press Allow on the remote within 30 seconds. The TV answers with a token, which the Pi keeps in `data/tvremote.json` (readable by you only, never in a log, never sent anywhere). If the TV said no, allow it under Settings > General > External Device Manager > Device Connection Manager > Device List, then try again.

**The TV's address** comes from the screen's own request, or set `HUB_TV_REMOTE_IP=192.168.1.x` in `.env` to name it (needed for runs from the mailbox before the TV has talked to the Pi). One run at a time.

- `./hub tvremote` says whether the Pi is paired and shows the last run's steps (what was sent, how long each took). `./hub tvremote run '{"id":"x","appId":"3201907018807","link":"dial","dialApp":"Netflix","payload":"m=..."}'` starts one by hand. The mailbox has `tvremote.status` and `tvremote.run` with the same fields (`open`, `waitOpen`, `enter`, `waitAfter`, `link` = `deeplink`, `dial` or `none`, `payload`, `dialApp`).
- The log says only what was done, for example `tvremote: netflix-2step-dial: opened app (ok), Enter (ok), DIAL Netflix -> HTTP 201`; never the link or the token.
- Tests: `node pi/tvremote-test.js` (a fake TV and a fake DIAL port).

### Opening apps on the TV from a tablet or phone (`tvlaunch.js`, server 0.33.0)

`POST /tv/launch` (from the tablet or phone hub) answers 202 at once. In the background the Pi asks Home Assistant to turn the TV on if it is off, waits until it has stayed on, then opens the app with `select_source`, using the name in the TV's source list. An app that list lacks, or that did not open, goes through the Pi's own remote link (above). It needs `HA_TOKEN` (as for Ambience); `TV_ENTITY` in `.env` names the TV (set it if the default does not fit). Without a token only apps work, through the remote link. The mailbox `tv.status` shows the TV's state, the app names Home Assistant can open and the last launch; `tv.launch {"kind":"app","name":"Netflix"}` sends the TV a command. Tests: `node pi/tvlaunch-test.js`.

### After pulling this change

It adds `shows.js`, `shows-seed.json` and `linktests.js` next to `server.js` and makes the server version 0.6.0. A restart is enough, with no rebuild and no change to `.env`:

1. `cd tizen-takeover && git pull && cd pi`
2. With Docker: `docker compose restart hub`. With systemd: `sudo systemctl restart home-hub`.
3. `./hub status` should say `version 0.6.0`. In a few seconds, `./hub shows list` should list the four shows with what airs next. If it says `The server said no: no such call.`, the server is still running the old code: do step 2 again.

The Pi needs to reach `api.tvmaze.com` over HTTPS. If your network blocks it, the Schedule says "TVmaze couldn't be reached".

## Calendars

The Pi can read your Google calendars and send the coming events to the TV. Each calendar has a private link, called the **secret address**. The Pi reads that link every few minutes. Nobody needs to sign in to Google on the Pi.

The secret address is like a key: anyone who has it can read that calendar. Keep it only in `.env` on the Pi. Never put it in git, a chat, an email or a screenshot.

### Calendar to-dos, and deleting ticked events

Events titled `TODO:` (optional), `TODO!:` (must) and `TODO~:` (passive) become to-dos on every calendar refresh (`todoconvert.js`). Once the to-do is ticked:

| Event | After the tick |
|---|---|
| `TODO:` | deleted from Google Calendar (hidden from the hub calendar as soon as it is a to-do) |
| `TODO!:`, `TODO~:` | stays on the calendar |
| description has `#keep` | stays (a `TODO:` event then also stays on the hub calendar) |
| description has `#remove` | deleted, even for `TODO!:` and `TODO~:` |

Only that day's occurrence of a repeating event is deleted, never the series. A to-do removed without a tick deletes nothing. The delete happens at the next calendar refresh (within about 5 minutes). Google keeps deleted events in the calendar's Trash for 30 days.

The calendars are read through their secret iCal links, which cannot change anything, so deleting uses a Google service account (`gcal.js`). Set it up once, on a computer:

1. console.cloud.google.com: create a project (`home-hub`).
2. APIs & Services, Library: enable **Google Calendar API**.
3. IAM & Admin, Service accounts: **Create** (`hub-calendar`, no roles). Open it, **Keys**, **Add key**, **JSON**. Copy its email (`...iam.gserviceaccount.com`).
4. Google Calendar on the web, for each calendar with TODO events: Settings and sharing, Share with specific people, add that email with **Make changes to events**.
5. On the Pi, paste the downloaded file into `data/google-calendar-key.json` (`nano data/google-calendar-key.json`), then `chmod 600 data/google-calendar-key.json`. No restart needed: the next refresh finds it.

No key file: nothing is deleted. A calendar not shared with the account: the event stays (the log counts it as "not shared with the hub"). Log line, counts only: `Calendar to-dos: 1 ticked event deleted from the calendar, 0 not shared with the hub, 0 to try again`. Never commit or print the key file (`data/` is ignored by git).

### Set up a calendar

1. On a computer (not the phone app), open [Google Calendar](https://calendar.google.com).
2. Click the gear at the top right, then **Settings**.
3. On the left, under **Settings for my calendars**, click the calendar you want on the TV.
4. Scroll down to **Integrate calendar**.
5. Find **Secret address in iCal format** and click the copy button next to it. It starts with `https://calendar.google.com/calendar/ical/` and ends with `basic.ics`.
6. On the Pi, go to this folder and open the settings file:

   ```sh
   cd tizen-takeover/pi
   nano .env
   ```

7. Find the `CALENDAR_` lines near the bottom. For your first calendar, make two lines like these (no `#` at the start), and paste your link after `CALENDAR_1_URL=`:

   ```
   CALENDAR_1_NAME=Ian
   CALENDAR_1_URL=https://calendar.google.com/calendar/ical/.../basic.ics
   ```

   The name is what you will see in `./hub calendar status`. A second calendar uses `CALENDAR_2_NAME` and `CALENDAR_2_URL`, and so on up to 9.

   If your `.env` has no `CALENDAR_` lines (it was made before calendars existed), just type them at the end.

8. Save and close: press Ctrl+O, then Enter, then Ctrl+X.
9. Restart the server so it reads the new settings:

   ```sh
   docker compose restart hub
   ```

10. Check it:

    ```sh
    ./hub calendar status
    ```

    You should see one line per calendar, such as `Ian: 42 events, read at 7:10 AM`, and then the next event, such as `Next: Thursday 9:00 AM, Dentist`. If it says `No calendars are set up yet`, check that the two lines in `.env` have no `#` in front.

The TV shows events from yesterday up to 60 days ahead.

### Show a calendar as just "Busy"

For a calendar whose details should stay private (work, for example), add a third line:

```
CALENDAR_2_DETAILS=busy
```

The TV then shows each event as `Busy`, with its time but no title, no place, no notes and no guests. (A calendar without this line also sends each event's notes, its description in Google Calendar, from server 0.16.0: links and email addresses are taken out, and the TV hides notes while Guest mode is on.) Restart the server after the change, as in step 9.

### Choose a calendar's color

The secret address does not carry Google's colors, so the TV gives each calendar a color by its number (1 to 9). To match Google, or just to pick your own, add a line per calendar:

```
CALENDAR_3_COLOR=red
```

Use `red`, `orange`, `yellow`, `green`, `teal`, `blue`, `purple`, `pink` or `gray`, or a code like `#d50000`. These names are tuned to be readable on the TV. A color the server does not understand is logged by calendar name and the default is used. Restart the server after the change, as in step 9.

### New events and waiting

Google can take a while to put a new or changed event into the secret address. We have not confirmed how long. The Pi reads every 5 minutes (change it with `CALENDAR_REFRESH_MINUTES` in `.env`).

To read all calendars right now:

```sh
./hub calendar refresh
```

You should see something like `Refreshed. 3 calendars, 57 events (changed).` This reads at once, but it cannot make Google update its side sooner. If a new event is not there yet, try again in a few minutes.

### If a secret address leaks

1. Go back to the same Google screen (gear, **Settings**, click the calendar, **Integrate calendar**).
2. Next to **Secret address in iCal format**, click **Reset**. The old link stops working.
3. Copy the new link and paste it into `.env` in place of the old one (steps 6 to 9 above).

### Holidays and other public calendars

A public calendar, such as a Holidays calendar, has a normal public address and does not need the secret one. On its **Integrate calendar** screen, use **Public address in iCal format** instead, in the same `CALENDAR_` lines.

### If a calendar cannot be read

`./hub calendar status` says what went wrong in plain words, for example `Health: could not be read (HTTP 404), showing the 12 events from 6:55 AM`. The TV keeps showing the last events it had for up to a day.

- `could not be read (HTTP 404)`: the link is wrong or was reset. Copy it again from Google.
- `did not look like a calendar`: the link leads to a web page, not a calendar. Make sure you copied the **iCal** address.
- `timed out` or `could not be reached`: the Pi could not reach Google. Check its internet connection; it tries again by itself.

The server never writes a calendar link in its log, so `docker compose logs hub` is safe to show.

## Spotify (Now Playing)

The Now Playing tile shows what is playing on your Spotify. The Pi asks Spotify every few seconds (every 5 s while the TV is on and something plays, every 10 s when nothing does, once a minute when no TV is on) and sends the song to the TV. The TV never sees your Spotify secret or sign-in.

Spotify asks for two things, once: a **redirect address** added to your Spotify app, and **your OK** (signing in). Both are below. The app's **client ID** and **client secret** are already in `.env` (`SPOTIFY_CLIENT_ID` and `SPOTIFY_CLIENT_SECRET`).

**Check first:** `./hub spotify status` should say `Spotify is set up but not signed in.` If it says `not set up yet`, a line in `.env` is missing or has a typo (it names which one); fix it, then `docker compose restart hub`.

### Step 1: add the redirect address to your Spotify app (once)

1. Open the [Spotify developer dashboard](https://developer.spotify.com/dashboard) and click your app.
2. Click **Settings**.
3. Under **Redirect URIs**, type exactly this and click **Add**, then **Save** at the bottom:

   ```
   http://127.0.0.1:8097/spotify/callback
   ```

   (If you changed `HUB_PORT` in `.env`, use that number instead of 8097.) Spotify only accepts `127.0.0.1` here, never the Pi's own address or `localhost`; that is why step 2 has a paste.
4. The app must list the **Web API** under "APIs used". It does if you ticked it when you made the app. The Spotify account that owns the app must be Premium, and you must be the account you sign in with in step 2.

### Step 2: sign in (once, about a minute)

On the Pi, in `tizen-takeover/pi` after `git pull` and `docker compose restart hub`:

```sh
./hub spotify login
```

It prints a long link and waits.

1. Open the link on a **laptop or computer** (a phone browser may hide the address). Sign in to Spotify if it asks, then click **Agree**.
2. The browser then goes to an address that starts with `http://127.0.0.1:8097/spotify/callback?code=` and shows an **error page** ("can't be reached", or "refused to connect"). That is expected: it is the laptop's own 127.0.0.1, not the Pi.
3. Click the address bar, select the **whole address** and copy it.
4. Back in the Pi's terminal, paste it where it says `Paste the address here`, and press Enter.

You should see `Spotify is connected (signed in as <your name>). The TV shows what is playing within a few seconds.` Play something on Spotify and watch the tile.

If you cannot paste into the terminal (or it just returns to the prompt), run it in one line instead, keeping the quotes:

```sh
./hub spotify code "http://127.0.0.1:8097/spotify/callback?code=...&state=..."
```

**Or let Claude do the paste:** tell Claude "run Spotify login", open the link it gives you, click Agree, and paste the address of the error page into the chat. Claude sends it to the Pi through the mailbox below (`spotify.login`, then `spotify.code`). The one-time code in that address works once, for a few minutes, and only with the secret that stays on the Pi, so it is safe to paste.

The sign-in link works for 15 minutes. After that, or after a restart of the server, run `./hub spotify login` again.

### What gets stored, and for how long

The sign-in is a long-lived key saved in `data/spotify.json` on the Pi (readable by you only, never in git, never sent to the TV, never in a log). It renews itself every hour. Spotify can end it: if you remove the app's access at [spotify.com/account/apps](https://www.spotify.com/account/apps), or after a long while, the tile says `Not connected yet` and `./hub spotify login` fixes it. `./hub spotify logout` forgets it on purpose. Changing the client secret in the dashboard means pasting the new one into `.env` and restarting.

### The song's vibe (for the visualizer)

In full screen, Now Playing has a classic-style visualizer that moves with the song (see "Now Playing" in the main README). For that, the Pi looks up each new song's **vibe** once: its tempo, energy, mood, danceability and acousticness.

1. It asks [ReccoBeats](https://reccobeats.com), a free service with no sign-up: `GET https://api.reccobeats.com/v1/audio-features?ids=<the song's Spotify ID>`.
2. If ReccoBeats doesn't know the song, it guesses from the first artist's genres, which it reads from Spotify with the sign-in it already has.
3. If neither works (a podcast, a home recording), the TV moves gently at 100 BPM.

The lookup runs on its own, one song at a time, so the tile never waits for it; the song shows at once and the visualizer picks up the vibe a moment later. Answers are kept in `data/vibes.json` (the last 500 songs), so a song played again is not asked about again; a song nobody knew is tried again after a day.

**Privacy:** ReccoBeats sees the Spotify IDs of the songs you play and the Pi's internet address, nothing else: no sign-in, no token, no name, no account. The TV never talks to ReccoBeats or Spotify itself. To stop it, add this line to `.env` and run `docker compose restart hub`:

```
SPOTIFY_VIBE=off
```

With it off, the Pi still guesses from Spotify's genres (no one new sees anything), and `./hub spotify status` says `Vibe lookups: off (SPOTIFY_VIBE=off).`

`./hub spotify status` (and the mailbox's `spotify.status`) ends with a **Vibe** line for the song playing, for example:

- `Vibe: features, 124 BPM, energy 0.78, mood 0.82.` (ReccoBeats knew it)
- `Vibe: from genres (indie pop, dream pop).` (a guess from the artist)
- `Vibe: looking it up.`, `Vibe: none yet.`, `Vibe: none (songs only, not podcasts).`
- and, when the last lookup failed, `Last lookup problem: ReccoBeats answered HTTP 500 (40 seconds ago).` It is retried after half an hour; nothing else is affected.

### Commands

- `./hub spotify status` says what is playing, and whether Spotify is reachable. Its last line is the song's vibe (above).
- `./hub spotify login`, `./hub spotify code "<address>"`, `./hub spotify logout` as above.
- `./hub show nowplaying` opens the page on the TV (add `--full` for full screen).

### If it says something else

| What you see | What it means | What to do |
|---|---|---|
| `Spotify is not set up yet` | `SPOTIFY_CLIENT_ID` or `SPOTIFY_CLIENT_SECRET` is missing, or has a typo | Add or fix both lines in `.env` (32 letters and digits each), then `docker compose restart hub` |
| Spotify's page says `INVALID_CLIENT: Invalid redirect URI` | Step 1 was not saved, or the address differs by one character | Check **Redirect URIs** in the dashboard against the address `./hub spotify login` shows (`redirect_uri=` in the link) |
| `Spotify says the request was declined` | You clicked Cancel | Run `./hub spotify login` again and choose **Agree** |
| `Spotify did not accept that code` | The code was used already, or is older than a few minutes | Run `./hub spotify login` again and use the new link |
| `That address belongs to an older sign-in link` | You opened an earlier link | Use the newest link from the last `./hub spotify login` |
| `Spotify did not accept the client ID or secret` | One of them is wrong in `.env` | Copy them again from the dashboard, restart |
| The tile says `Can't reach Spotify` (and `Spotify refused the request` in the log) | Spotify answered 403. In development mode only the app's owner and people added under **User Management** may use it | Add your Spotify email under the app's **User Management**, or make sure you signed in as the owner |
| Nothing on the tile while music plays | Spotify only reports playback from a signed-in Spotify app or device (not "private session" or some web players) | Turn private session off, and play from the phone or computer app. `./hub spotify status` says what the Pi sees |
| Pause or skip does not show for a few seconds | The Pi looks every 5 seconds | Normal |

Spotify's rules can limit how often the Pi may ask; if it asks for a pause the Pi waits as long as told and the log says so (`asked us to slow down`).

## All sounds (test widget)

The Now Playing widget on the TV (its expanded and full-screen pages) shows what plays anywhere: the Echo speakers through Home Assistant, and Spotify (Spotify wins when both play). `allsounds.js` reads Home Assistant's REST API (`GET /api/states`, every 5 seconds while something plays, 20 seconds otherwise, backing off up to 2 minutes when it cannot get through) and keeps the `allsounds` resource; it changes nothing for Now Playing.

Setup (once):

1. In Home Assistant, the Alexa Media Player integration (HACS) must be installed and signed in, so each Echo is a `media_player` entity.
2. In Home Assistant, open your profile, the **Security** tab, and create a **long-lived access token**. Copy it.
3. Add it to `.env` as `HA_TOKEN=...` (see `.env.example`). `HA_URL` defaults to `http://127.0.0.1:8123`, Home Assistant on this Pi.
4. Set `ALLSOUNDS_ENTITIES` to your own speakers, for example `ALLSOUNDS_ENTITIES=media_player.ian_s_echo_show,media_player.ian_s_echo_dot`. Left out, the Pi watches every Alexa speaker Home Assistant knows (entities with `last_called` or `bluetooth_list`), and Alexa Media Player lists every Echo and Fire TV on the Amazon account, so someone else's (Stan's, say) could show on your TV. It never watches `media_player.everywhere` (a group that repeats the others), TVs, the Xbox or `browser_mod` panels.
5. `docker compose restart hub`, then `./hub allsounds status`.

What reaches the TV: the state, the app's name when Home Assistant gives one ("TuneIn"), the speaker's name, the title, artist and album, and a picture only when it is an absolute `https` address. Never the token or a Home Assistant address. The token is only ever sent to `HA_URL`.

What a real Echo Show sends (seen 2026-11-17), and what the TV shows:

- Amazon Music: the title, artist, album and picture, but no app name. The TV shows the song and the speaker, with no source chip.
- TuneIn: the station's name as the title (`KERA`) and a picture, no artist or album. The TV shows the station, then the speaker. In the first few seconds after it starts there is nothing at all; the TV then shows "Something is playing" and the speaker, with the music mark.
- NPR: reported as `idle`, so the TV says "Nothing playing".
- Audible (and other apps Alexa Media Player does not understand): it keeps showing the last song as playing. When that song has a length and should have ended over a minute ago, the TV adds a small "May be out of date" line under the title. Radio streams have no length and never get it; Spotify never does.

What reaches the log (fixed words only, never the token, an address, a title, a speaker's name or the app's name):

```
allsounds: off (no HA_TOKEN in .env)
allsounds: off (HA_TOKEN does not look like a Home Assistant token)
allsounds: off (HA_URL does not look right (it is like http://127.0.0.1:8123))
allsounds: off (ALLSOUNDS_ENTITIES must be media_player ids, separated by commas)
allsounds: off (ALLSOUNDS_ENTITIES lists more than 12)
allsounds: watching Home Assistant
allsounds: watching Home Assistant (2 listed speakers)
allsounds: playing from an Echo
allsounds: playing from Spotify
allsounds: paused
allsounds: nothing playing
allsounds: Home Assistant refused the token (401)
allsounds: Home Assistant could not be reached
allsounds: Home Assistant sent a reply that could not be read
allsounds: Home Assistant answered HTTP 500
allsounds: Home Assistant timed out
allsounds: Home Assistant working again
allsounds: unexpected problem
```

Commands: `./hub allsounds status` (state, source, speaker, title and artist), `./hub show nowplaying` (the page on the TV). Tests: `node pi/allsounds-test.js` (against the pretend Home Assistant in `dev/mock-ha.js`).

| What you see | What it means | What to do |
|---|---|---|
| `All sounds: not set up` | No `HA_TOKEN` in `.env` | Steps 2 to 5 above |
| Someone else's Echo shows | `ALLSOUNDS_ENTITIES` is not set, so every Echo on the Amazon account is watched | Step 4 above |
| `Home Assistant refused the token` | The token is wrong or was deleted | Make a new one, put it in `.env`, restart |
| `Home Assistant cannot be reached` | `HA_URL` is wrong, or Home Assistant is down | Check Home Assistant opens at that address from the Pi |
| `nothing playing` while an Echo plays | Alexa Media Player has not caught up (it can lag 10 to 30 seconds), or the speaker is not listed in `ALLSOUNDS_ENTITIES` | Wait a moment; check the entity in Home Assistant |

## Echo controls (server 0.22.0)

`./hub echo ...` starts an app on one of your Echo speakers, or pauses, skips, stops and sets the volume, through the same Home Assistant and Alexa Media Player (AMP) setup as All sounds (`HA_TOKEN`, `HA_URL`). Without `HA_TOKEN` it says `Echo controls are off (no HA_TOKEN in .env)`. The code is `echo.js`; tests are `node pi/echo-test.js`.

```sh
./hub echo status                                  # targets, and what the hub started
./hub echo audible                                 # resume your book on Audible
./hub echo kera --on dot                           # KERA 90.1 on the Echo Dot
./hub echo news                                    # the Alexa flash briefing
./hub echo start pandora --query "jazz"            # or: start amazon-music, start tunein --query "KERA"
./hub echo pause | resume | next | stop            # add --on show|dot|everywhere
./hub echo volume 40                               # 0 to 100, or up or down
```

**Apps.** Only these presets can be started: `audible` (says "resume my book on Audible"), `pandora` and `amazon-music` (with no `--query` they say "play Pandora" or "play Amazon Music"; with one they search for it), `tunein` (needs a `--query`, a station or show), `kera` (TuneIn's KERA 90.1) and `news` (Alexa's flash briefing). A query is plain text up to 100 characters; `audible`, `news` and `kera` take none.

**Targets.** `show`, `dot` and `everywhere` (Alexa's group of all speakers) by default; the first is used when `--on` is left out. To use other speakers, set `ECHO_TARGETS` in `.env` as `key=media_player.id` pairs (key: letters a-z, digits and `-`, up to 20 characters; up to 8; the first is the default), for example `ECHO_TARGETS=show=media_player.ian_s_echo_show,dot=media_player.ian_s_echo_dot,everywhere=media_player.everywhere`, then `docker compose restart hub`. A target called `everywhere` (or `media_player.everywhere`) is a group: one call goes to it, and every other target counts as a member of it.

**What "All sounds" shows.** Amazon does not tell AMP what Audible or the news is playing, and AMP keeps the last song's title. So when the hub starts something, it remembers that (a label in `data/echo.json`, mode 600, no query saved) and All sounds shows `Audible` (or `Alexa news`) on that speaker with no title and "started by the hub", instead of the stale song. On Ian's Echo Show (2026-11-20) Alexa Media Player does report an Audible book: its title, the author as `By ...` and the cover. All sounds then names it Audible (server 0.22.1) and keeps those details with the "started" line (0.22.2); only a stale song is hidden. An Echo still claiming Spotify "playing" while Spotify itself says paused counts as paused (0.22.2). For Pandora, Amazon Music and TuneIn the real title shows as usual and the label only supplies the app's name (and `KERA 90.1` for the first seconds). Started on `everywhere`, the device reads "Everywhere".

**When the label clears.** On `./hub echo stop`; when something else clearly starts on that speaker (a new picture or title, Spotify, another app); after 6 hours; and for Pandora, Amazon Music and TuneIn when the speaker has been idle for 10 minutes.

**Pause, skip and stop for Audible and the news.** AMP cannot control these as a media player, so while the hub's label says one of them is playing, `pause`, `resume`, `next` and `stop` are sent as spoken commands ("pause", "resume", "next", "stop") instead. Volume always uses the normal speaker volume.

**Not tested yet (written from how AMP is documented):** the spoken commands on the `everywhere` group, whether AMP's `custom` voice commands include "pause" and "resume" for Audible, and the exact words AMP needs for Pandora and Amazon Music with no query.

**Limits and the log.** At most 10 commands in 10 seconds (`Too many Echo commands; wait a few seconds.`). The log gets fixed words and target keys only, never a query, a speaker's name or a title: `echo: started Audible on show`, `echo: pause on dot (voice)`, `echo: volume on show`, `echo: label cleared on show (other playback)` (also `(timeout)`, `(stop)`), `echo: Home Assistant refused the token (401)`. The control API is `GET /api/echo` and `POST /api/echo` (`{ action, target?, app?, query?, level? }`); the TV cannot reach it. The Sound control widget (hub v0.39.0, server 0.24.0) uses its own screen route instead, `POST /echo/run` (`{ action, target?, app?, level?, step? }`): presets only (`audible`, `pandora`, `amazon-music`, `kera`, `news`, and from server 0.24.2 `npr` (Alexa asked to "play NPR News Now") and `spotify` ("play Spotify", or a Spotify search from `./hub`); no `tunein`, no query, unknown fields refused), `volume` takes `step: "up"|"down"` or `level` 0 to 100, a foreign Origin gets 403, more than 6 presses in 5 seconds gets 429, and the reply is only `{ ok, message }` (no address or token). The mailbox commands are `echo.status`, `echo.start`, `echo.pause`, `echo.resume`, `echo.next`, `echo.stop` and `echo.volume`.

## Weekly health report (server 0.15.0)

Once a week (Sundays at 3:15 AM Central) a script checks the whole Pi and writes one report, so Claude can tell you if anything is drifting before it breaks. It runs on the Pi itself, outside Docker, from a systemd **user** timer, so it needs no sudo.

It checks: CPU temperature and throttling, under-voltage, memory and swap, disk space (and how big `pi/data`, `~/code/*`, the journal and Docker's images and volumes are), SD card or disk errors in the kernel log, reboots that came without a clean shutdown, every Docker container (running, restarts since last week, out-of-memory kills, log problem lines), your user services (the budget app) and any failed units, timers, whether each checkout under `~/code` is on its main branch and up to date with GitHub (so a stuck hourly auto-update shows), Wi-Fi signal, drops and pings, the hub's own log problems, how old the calendar, shows, budget and AWWS data are, and translation use against the 2,000-new-lines-a-day cap. If `HA_TOKEN` is set, it also reads Home Assistant's own Pi sensors (System Monitor, Raspberry Pi power) with a week of history, how many lights and speakers are unavailable, and which Home Assistant updates are waiting.

Each finding is a flag, `bad` or `warn`, with a plain sentence. Where the lines are drawn is the `LIMITS` table at the top of `health/pi-health.py`.

**Where it lands:** `data/health/latest.json` (the newest), one dated copy per week (the newest 12 kept) and `data/health/latest.txt` (the flags in plain lines). Within a minute the hub copies `latest.json` to the Claude mailbox bucket as `health/latest.json` and `health/YYYY-MM-DD.json` (kept 180 days), and `status.json` gains a one-line `health` summary. The hub log says, once per new report:

```
Claude mailbox: health report sent (warn, 38 KB)
```

**What it never holds:** anything from `.env`, IP or MAC addresses, the Wi-Fi name, links, email addresses, Home Assistant entity ids, budget amounts, to-do text, or what plays. The report is scrubbed once more before it is written, and its test checks that with a fake hub and Home Assistant that leak on purpose.

### Set it up (once)

```
cd ~/code/tizen-takeover && git pull && pi/health/install.sh --run && cd pi && docker compose restart hub
```

`install.sh` writes `~/.config/systemd/user/pi-health.service` and `.timer`, turns the timer on, says when it runs next, and points out anything that would hide part of the picture (linger off, or your user not in the `adm`, `docker` or `video` group, each with the command that fixes it). `--run` makes a first report right away and prints its summary. After that the script itself updates with every `git pull`; the timer never needs installing again. `install.sh --remove` turns it off.

By hand: `python3 health/pi-health.py` (writes the files), `--print` (prints the report, writes nothing), `--quick` (skips pings, a week of history and Docker logs).

### Adding checks for new things

Lights, the Bluetooth storm speaker and whatever comes next add their own check as a small executable in `health/checks.d/` that prints one JSON object; it appears under `extras` in the report and its flags join the list. The contract and an example are in `health/checks.d/README.md`.

## Run without Docker

If you prefer, install Node 14 or newer (`node --version` shows yours) and run it directly:

1. `cd tizen-takeover/pi`
2. `./hub token`
3. `node server.js`

You should see `Home Hub live server 0.24.2 listening on port 8097`. It stops when you close the terminal or press Ctrl+C.

To keep it running and start it at boot, use **systemd** (the Pi's built-in service manager). Create the file with `sudo nano /etc/systemd/system/home-hub.service` and paste this, changing `pi` and the path to your user name and folder:

```ini
[Unit]
Description=Home Hub live server
After=network-online.target
Wants=network-online.target

[Service]
User=pi
WorkingDirectory=/home/pi/tizen-takeover/pi
ExecStart=/usr/bin/env node server.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Then:

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now home-hub
systemctl status home-hub
```

The last command should say `active (running)`.

## Updating

### By itself: the auto-pull timer (server 0.32.0)

Once installed, the Pi pulls `main` every 5 minutes and you never run `hubup` after a merge. It is a plain shell script (`autopull/autopull.sh`) run by a systemd **user** timer: no Claude, no tokens. Install once:

```
cd ~/code/tizen-takeover && git pull && pi/autopull/install.sh --run && hubup
```

(`hubup` this once, so the server is 0.32.0; after that the timer restarts it.) Each run fast-forwards only. A change to `app/`, `docs/`, `dev/` or `studio/` restarts nothing: the hub serves `app/` fresh, and the wall tablet and phone reload by themselves within 5 minutes once nobody has touched them for 2 minutes (`app/appver.js` compares the version in `GET /health`, `app`, with its own; the About panel's Version check row says "Update available" and a tap reloads; a quiet dot shows on the Clock tile). A change to a server file in `pi/` restarts the hub, then the budget user service if there is one (the order `hubup` uses).

It skips, and says so once in the log, when the off switch exists (`hubauto off` / `hubauto on`; the file is `autopull.off` in the state folder, and the old `data/autopull.off` still works), the checkout is not on `main`, files were changed by hand, or the Pi has its own commits (not a fast-forward). A failed fetch or restart waits 10 minutes, then 20, and so on up to 6 hours. Its log, state and lock live in `~/.local/state/tizen-takeover/autopull/` (your home folder, because `pi/data` is owned by root). `hubauto` shows whether it is on, the last status, the last 5 log lines and the last error line (lines starting `ERROR`), for example:

```
2026-11-23 16:05 pulled 3 commit(s), 5 file(s) (app 4, pi 1), restarted hub+budget
```

If the state folder cannot be created or written, the script exits 1 and says why on stderr (`journalctl --user -u hub-autopull.service`); `hubauto` shows that when there is no log. An old `pi/data/autopull.off` made with sudo is removed with `sudo rm`. The log holds counts only, never a file name or a commit message. `autopull/install.sh --remove` turns it off. The weekly health report points at this log when the checkout falls behind.

### By hand

1. `cd tizen-takeover && git pull && cd pi`
2. With Docker: `docker compose restart hub`. With systemd: `sudo systemctl restart home-hub`.
3. `./hub status` should show the new version.

Your `.env` and your data are not touched by an update.

The Docker log is kept to about 15 MB (three files of 5 MB; the oldest is dropped). A change to that setting in `docker-compose.yml` only takes effect after `docker compose up -d`, because a plain restart does not re-create the container. So after pulling the change that added it, run `docker compose up -d` once.

## Turning it off

- With Docker: `docker compose down` (from this folder). It stays off until you run `docker compose up -d` again.
- With systemd: `sudo systemctl disable --now home-hub`.

The TV carries on as normal without it.

## Troubleshooting

| What you see | What it means | What to do |
|---|---|---|
| `could not listen on port 8097: that port is already in use` in the log | Something else uses door 8097 | Put `HUB_PORT=8098` (or another free number) in `.env`, restart, and tell the hub the new port |
| About this hub on the TV's Clock page says `Live: the Pi refused this TV` | The TV's address is not allowed | Check `HUB_TV_IPS` in `.env`. Empty allows any home device. Run `./hub status` while the TV tries, and check the log for its address |
| `Sent, but no screen is listening` | No TV is connected right now | Turn the TV on with Home Hub open. `./hub status` lists connected screens |
| `The server is not running on this Pi (nothing answered on port 8097).` | The server is stopped | `docker compose up -d`, then look at the log |
| `The server rejected the token in pi/.env.` | The running server has a different token | Restart the server so it reads `.env` again: `docker compose restart hub` |
| `The server has no token yet.` | `.env` had no token when the server started | `./hub token`, then `docker compose restart hub` |
| You want to see what it is doing | | Docker: `docker compose logs -f hub` (Ctrl+C to stop watching). systemd: `journalctl -u home-hub -f` |
| You want to see only what went wrong | | `./hub log --errors` (see below) |

### Recent log lines: `./hub log`

The server keeps its last 400 log lines in memory (they are gone after a restart; the Docker log keeps more).

- `./hub log` prints the last 50, each with its local time.
- `./hub log --errors` prints only the problems.
- `./hub log --lines 120` prints more (1 to 200).

The last line counts the problems, for example `3 problems in the last 24 hours.` Reading the log does not add to it. The Spotify account name is never logged.

## Optional: only allow the TV

By default any device on your home network may read the to-do list and edit it from the screen side. To allow only the TV:

1. Find the TV's address in your router, or in the server log when the TV connects (`screen connected (live line) 192.168.1.x`).
2. In `.env` set `HUB_TV_IPS=192.168.1.x` (the real number). Several addresses are separated by commas.
3. `docker compose restart hub`.

The Pi itself is always allowed. Sending commands still needs the token either way.

## Optional: the tunnel side door

This is not needed to start. A **tunnel** (for example Cloudflare Tunnel or Tailscale Funnel) gives Claude in the cloud a web address that leads to your Pi.

The server can open a second door only for that: set `HUB_TUNNEL_PORT=8098` in `.env` and restart. That door:

- listens on the Pi itself only (`127.0.0.1`), so nothing on your network can use it directly;
- accepts only token-protected commands and `/health`; it never shows your lists to a screen.

Point the tunnel at `http://127.0.0.1:8098` and nothing else. Never point a tunnel at the main door (8097).

## Claude mailbox

### What it is, and why

Claude runs in the cloud and cannot reach your Pi (that is good: nothing on the internet can). The mailbox is a way round that, with no open door on the Pi:

- You have a storage bucket on Cloudflare R2 called `home-hub-mailbox`. Think of it as a shared folder on the internet.
- Claude drops a small note in it, such as "add Buy milk to the to-do list".
- Every 10 seconds the Pi looks in the bucket, does what the note says, and leaves a reply note next to it.

The Pi only ever goes *out* to Cloudflare; nothing comes in. It can only do the things `./hub` does (show a widget, say a message, to-dos, calendar status and refresh, layout, the A World Worth Saving snapshot, status, recent log lines with addresses and names taken out, and restart the server). It cannot run any other command, git or Docker. Notes older than a day, or that do not look exactly right, are refused and never run.

### One-time setup

You need the Cloudflare account where the `home-hub-mailbox` bucket was made.

1. On a computer, sign in to the [Cloudflare dashboard](https://dash.cloudflare.com).
2. On the left, click **R2 Object Storage**, then **Manage R2 API Tokens** (on the right of the R2 page; on some screens it is under **API**).
3. Click **Create API token** (pick the **Account API token** kind if it asks).
4. Give it a name such as `home-hub-pi`. Under **Permissions**, choose **Object Read & Write**.
5. Under **Specify bucket(s)**, choose **Apply to specific buckets only** and pick `home-hub-mailbox`. Leave the rest as it is and click **Create API Token**.
6. The next page shows three things you need. Copy each one now (the secret is shown only once):
   - **Access Key ID**
   - **Secret Access Key**
   - the S3 endpoint, under **Use jurisdiction-specific endpoints for S3 clients**, which looks like `https://<a long number>.r2.cloudflarestorage.com`

   Keep this page open until step 9. The Access Key ID and Secret Access Key are passwords: never put them in git, a chat, an email or a screenshot.
7. On the Pi, open the settings file:

   ```sh
   cd ~/code/tizen-takeover/pi
   nano .env
   ```

8. Go to the end of the file and type these three lines, pasting your own values after each `=` (no spaces, no quotes):

   ```
   HUB_MAILBOX_ENDPOINT=https://...r2.cloudflarestorage.com
   HUB_MAILBOX_ACCESS_KEY_ID=...
   HUB_MAILBOX_SECRET_ACCESS_KEY=...
   ```

   If the endpoint you copied ends with `/home-hub-mailbox`, that is fine too.
9. Save and close: press Ctrl+O, then Enter, then Ctrl+X.
10. Get the new code and restart the server:

    ```sh
    git pull
    docker compose restart hub
    ```

11. Wait about 15 seconds, then check it:

    ```sh
    ./hub mailbox status
    ```

    You should see `Claude mailbox: connected, checked 5 seconds ago.` and `Bucket home-hub-mailbox at ...`. `./hub status` also has a `Claude mailbox:` line.

This is Pi-only: the TV app does not change, and nothing on jsDelivr needs refreshing.

### If it says something else

| What you see | What it means | What to do |
|---|---|---|
| `The Claude mailbox is off.` | The three lines are not in `.env`, or have a `#` in front | Check step 8, then `docker compose restart hub` |
| `The Claude mailbox is off: HUB_MAILBOX_... missing in pi/.env` | One of the three lines is missing or empty | Add it, then restart |
| `NOT connected (R2 answered HTTP 403 SignatureDoesNotMatch)` | The secret key is wrong (often a missing character) | Paste it again, or make a new token, then restart |
| `NOT connected (R2 answered HTTP 403 AccessDenied)` or `InvalidAccessKeyId` | The token is wrong, deleted, or not allowed on this bucket | Make a new token for `home-hub-mailbox` (steps 2 to 6) |
| `NOT connected (R2 answered HTTP 404 NoSuchBucket)` | The endpoint is for another account, or the bucket has a different name | Copy the endpoint again |
| `NOT connected (network problem ...)` or `cannot find ...` | The Pi cannot reach the internet right now | It keeps trying by itself, at most once a minute |
| `This server does not know the Claude mailbox yet.` | The server is still running the old code | `git pull`, then `docker compose restart hub` |

The log (`docker compose logs hub`) says when the mailbox connects, when it first loses the connection and when it is back; it never shows the keys.

### If a key leaks

In the Cloudflare dashboard, go back to **R2 Object Storage**, **Manage R2 API Tokens**, and delete that token. The old keys stop working at once. Then make a new one (steps 3 to 6) and put the new values in `.env` (steps 7 to 10).

### Cost

At one look every 10 seconds the Pi makes about 8,600 list calls a day (about 260,000 a month), plus one small status write a minute (about 43,000 a month). R2's free tier includes 1 million such calls a month, and the notes are tiny, so this stays free. Setting `HUB_MAILBOX_POLL_SECONDS=30` in `.env` cuts it to a third; Claude's commands then take up to 30 seconds to happen.

### How it works (for builders)

- Claude writes `inbox/<id>.json`: `{"id": "<id>", "created": "<ISO time>", "cmd": "<name>", "args": {...}}`. The id is 6 to 64 letters, digits, `_` or `-` and must match the file name; `created` must be within the last 24 hours and at most 5 minutes ahead; the file must be under 64 KB; only `id`, `created`, `cmd` and `args` are allowed.
- Commands: `show {widget, full?}`, `home`, `say {text, seconds?}`, `play {url, title?}`, `stop`, `news`, `echo.status`, `echo.start {app, target?, query?}`, `echo.pause`, `echo.resume`, `echo.next`, `echo.stop` (each `{target?}`), `echo.volume {level, target?}`, `reload`, `screen` (what the TV shows and which animations can play), `layout.pick {id}`, `scene {name}`, `visualizer` (the TV only), `todo.add {title, level?, section?, due?, notes?}`, `todo.level {id or title, level}`, `todo.notes {id or title, notes}`, `todo.list`, `todo.done {id or title}`, `todo.remove {id or title}`, `calendar.status`, `calendar.refresh`, `layout.show`, `layout.set {layout: [...]}`, `layout.reset`, `awws.show`, `awws.set {snapshot: {...} or null}`, `awws.clear`, `budget.show`, `budget.set {snapshot: {...} or null}`, `budget.clear`, `log.tail {lines?, errors?}`, `status`, `ping`, `restart`. They go through the same control API, and the same checks, as `./hub`.
- The Pi writes `outbox/<id>.json`: `{id, cmd, ok, state, message, data, started, finished}`. `message` is the same text `./hub` prints (several lines for lists). First it writes `state: "running"` as a claim, then the final result with `state: "done"`; a command with an outbox file is never run again, even after a crash. Then it deletes the inbox file.
- At most 20 commands per look, oldest `created` first, one at a time.
- `status.json` is rewritten every minute and after each command: version, uptime, how many screens are listening, the mailbox's last command and last error, a calendar summary (counts only), and `log: {errors24h, lastErrorAt}` (a count and a time, never log text).
- `log.tail` answers with the last log lines (`lines` 1 to 200, default 50; `errors: true` for problems only). Its text is always scrubbed on the Pi before it is written to the bucket: every IP address becomes `[address]`, and each calendar's name, the Spotify account's name, the bucket name and the R2 host become `[name]`. Each line is cut to 300 characters. `message` is one line, such as `50 lines, 3 problems in the last 24 hours.`; `data` is `{lines: [{t, text, level}], errors24h}`.
- About once an hour, results older than 7 days and leftover inbox files older than 24 hours are deleted.
- `restart` writes its result, then stops the server; Docker (`restart: unless-stopped`) starts it again with whatever code is on the Pi. It does not run `git pull`. Without Docker or systemd the server just stops.
- Settings: `HUB_MAILBOX_ENDPOINT`, `HUB_MAILBOX_BUCKET` (default `home-hub-mailbox`), `HUB_MAILBOX_ACCESS_KEY_ID`, `HUB_MAILBOX_SECRET_ACCESS_KEY`, `HUB_MAILBOX_POLL_SECONDS` (default 10, at least 3). The code is `mailbox.js`; tests are `node pi/mailbox-test.js`.

### How Claude sends a command

Claude uses the Cloudflare REST API through its own connection (no R2 keys needed on that side; the account id below is not a secret). The full steps for Claude are in `pi/CLAUDE.md`. In short:

```sh
B=https://api.cloudflare.com/client/v4/accounts/f24d1741cf57727291b631def49ffacb/r2/buckets/home-hub-mailbox/objects
curl -sS -X PUT "$B/inbox%2F<id>.json" -H 'content-type: application/json' --data @cmd.json   # send
curl -sS "$B/outbox%2F<id>.json"                                                              # the reply
curl -sS "$B/status.json"                                                                     # is the Pi alive
curl -sS "$B?prefix=outbox/"                                                                  # list replies
```

## Where your data lives, and backups

Everything is in `data/state.json` in this folder (the to-do list, the tile layout, the A World Worth Saving snapshot, and the latest calendar events; never the calendar links). It is rewritten safely on each change. If it ever gets damaged, the server moves it aside as `data/state.bad-<time>.json` and starts an empty list instead of failing.

To back up, copy that file somewhere safe:

```sh
cp data/state.json ~/home-hub-backup-$(date +%F).json
```

To restore, stop the server, copy the file back to `data/state.json`, and start it again.

## Security notes

- The token is the key to sending commands. It lives only in `pi/.env` on the Pi.
- Never put the token in git, in a chat, or in a screenshot. `.env` is listed in `.gitignore` so git skips it.
- `./hub` never prints the token, and the server never logs it.
- The calendar secret addresses are also only in `.env`. The server never logs them or shows them in any answer.
- The Claude mailbox keys (`HUB_MAILBOX_ACCESS_KEY_ID`, `HUB_MAILBOX_SECRET_ACCESS_KEY`) are only in `.env` too, and are never logged or written to the bucket. If one leaks, delete the token in Cloudflare ("If a key leaks" above).
- Log lines that leave the Pi (the mailbox's `log.tail`) are scrubbed first: no IP addresses, calendar names, Spotify name, bucket name or R2 host. `./hub log` on the Pi shows them as they are, like `docker compose logs`.
- If you think it leaked, delete the `HUB_TOKEN=` line from `.env`, run `./hub token`, and restart the server.

## Shortcuts on the Pi (`pi/aliases.sh`)

One-time setup, then open a new shell:

```sh
echo '[ -f ~/code/tizen-takeover/pi/aliases.sh ] && . ~/code/tizen-takeover/pi/aliases.sh' >> ~/.bashrc
```

`hubup` (pull, restart hub, then budget, then status), `hubrestart` (hub only), `budgetrestart`, `hubstat`, `hublog [--errors]`, `hubhub <any ./hub command>`, `hubdocker <compose args>`. Nothing runs by itself; each runs only when typed.
