# Pigeon

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="design/pigeon-logo-on-dark.png">
    <img src="design/pigeon-logo.png" alt="Pigeon" width="380">
  </picture>
</p>

Follow purchase requests from "we need this" until it arrives, and chat and
share files with everyone on the same office network. No login.

One computer runs Pigeon. Everyone else opens its address in a browser on a
laptop or phone. Nobody creates an account. A browser is enough; a desktop app
is there for anyone who wants notifications on their computer.

## What you can do with it

Pigeon opens on **Orders**, the purchase tracker:

- **Requests**: ask for a part or supplies, online or from a local shop. Your
  approver approves it, an admin buys it and keeps it up to date, and you
  confirm when it reaches you.
- **Progress**: every request in your list shows how far it has got, from
  requested to received.
- **Change log**: every step and every change is recorded.
- **Spending**: admins see what was spent per month, department and shop, and
  download it as a spreadsheet.

Below it is **Chat**, for talking and passing files around the office:

- **Office board**: write a note or drop a file and the whole office sees it.
- **Team rooms**: a separate space per team, with an optional PIN.
- **Send to a person**: private between two devices. If the other person is
  away, it waits for them.
- **More than text**: files up to 2 GB, links, pasted screenshots and whole
  folders. Pictures, PDFs, video, audio and text open in the page.
- **Expiry**: the sender chooses 1 hour, 1 day, 7 days, or keep until deleted.

And on every device:

- **Desktop app** for Windows, Mac and Linux, with notifications. On phones,
  Pigeon goes on the home screen with its own icon.

---

## Set it up

Do these steps once, on the computer that will run Pigeon.

### Step 1. Install Node.js

Install [Node.js](https://nodejs.org) version 20 or newer. To check what you
have:

```sh
node --version
```

### Step 2. Get Pigeon

```sh
git clone https://github.com/iamGNU/pigeon.git
cd pigeon
npm install
```

### Step 3. Start it

```sh
npm start
```

The terminal shows the address to share and a QR code:

```
  Pigeon is running.

  Everyone on the same network can open:
    http://pigeon.local:8080
    http://192.168.1.10:8080
```

Both addresses open the same page. The first is a name that stays the same. The
second is this computer's numeric address, which can change after a restart.

Leave this window open. Press Ctrl+C to stop Pigeon.

### Step 4. Open it on this computer

Open the address from Step 3 in a browser. Pigeon opens on your requests,
with chat below them in the list on the left. On a phone, **Orders** and
**Chat** are tabs at the bottom.

You get a random name such as "Blue Fox". To type your own, click the name at
the bottom left, then **Change my name**. On a phone, tap **Me** at the bottom
instead.

### Step 5. Open it on a phone

Connect a phone to the same wifi and scan the QR code, or type the address.

If the page loads, the setup works. If it does not, go to
[If it does not work](#if-it-does-not-work).

### Step 6. Tell the office

Send everyone the address and ask them to bookmark it. To show the address and
QR code again, click your name at the bottom left, then **Open on a phone**.

---

## Checklist before you rely on it

- [ ] **Everyone bookmarks the name.** `http://pigeon.local:8080` keeps
      working when this computer's numeric address changes. For devices that
      cannot open the name, reserve this computer's IP address in your router
      (often called "DHCP reservation") so the numeric address stays the same too.
- [ ] **The computer stays on.** Pigeon only works while it is running. See
      [Start automatically](#start-automatically).
- [ ] **There is enough disk space.** Shared files are stored in the `data/`
      folder on this computer.
- [ ] **Everyone knows the limits.** Read
      [What it does not protect against](#what-it-does-not-protect-against).

---

## Purchase requests

Anyone can ask for something. Two kinds of people keep it moving:

- **Approvers** decide on the requests sent to them.
- **Admins** order what was approved, update each request until it arrives,
  and manage the list of approvers and admins.

The same person can be both. Approvers and admins sign in with their name and
a personal PIN. Everyone else needs nothing.

### Step 1. Add the first admin

On the computer that runs Pigeon, while it is running:

```sh
npm run admin -- add-staff "Meera" admin
```

It prints a 6-digit PIN. Give it to Meera in person.

### Step 2. Sign in as admin

1. Open Pigeon and click your name at the bottom left (on a phone, tap **Me**).
2. Click **Sign in as approver or admin**.
3. Choose your name, type your PIN and click **Sign in**.

You only do this once on each device. To change your PIN, click your name
again, then **Change my PIN**.

### Step 3. Add approvers and other admins

1. Click your name again (on a phone, tap **Me**), then **Approvers and
   admins**.
2. Click **Add person**, type the name, tick their roles and choose a PIN of at
   least 6 characters.
3. Give them the PIN in person. They sign in as in step 2.

### Make a request

1. Click **New request** at the top left (on a phone, tap **New** in the
   **Orders** tab).
2. Choose **Online** and paste the product link, or **Local market** and
   describe what is needed. For a link, Pigeon fills in the product name and
   picture from the shop's page when it can. Change the name if it is wrong,
   or remove the picture.
3. Fill in the quantity, your department, and why it is needed.
4. Choose your approver and click **Send for approval**.

You can add photos or a quote with **Add files**. Later, open the request to
comment or add more files with **+**. Everyone working on the request sees them, and
they are never deleted.

### What happens next

| Step | Who | What they do |
| --- | --- | --- |
| Waiting for approval | Approver | **Approve**, **Reject**, or **Ask for changes**. Only then do admins see the request. |
| Changes asked | Requester | **Edit** the request and **Send again**. |
| Approved | Admin | **Mark as ordered** with the shop or website and the price paid. For a local shop this is "Bought". |
| Ordered | Admin | **Mark as shipped**, with a tracking link if there is one. |
| Shipped | Admin | **Mark as arrived**, and where it is kept. |
| Arrived | Requester | **I received it**. An admin can also mark it as handed over. |
| Problem | Admin | If the requester reports a problem: **Order again**, or cancel. |

The next step is the big button at the top of the request. Everything else,
such as **Reject**, its history or a link to it, is under **⋯** beside it.

Admins can also put a request on hold, cancel it with a reason, or correct the
order details. The person who needs to act gets an alert.

Under **Orders** in the list on the left, everyone has **My requests**.
Approvers also get **To approve**, and admins **To order**. The number beside
a list is how many requests wait for you. Each request in a list has a short
line of steps that shows how far it has got. On a phone, the lists are the
buttons at the top of the **Orders** tab.

On a wide screen, the list of requests stays beside the one that is open.

### Use more than one device

Your requests belong to the device you made them on. To see them on your phone
too:

1. On the device you already use, click your name, then **My devices**, then
   **Link another device**.
2. Scan the code with your phone's camera. Or open Pigeon on the phone, tap
   **Me**, **My devices**, then **Enter a code**.

Both devices then show the same requests and the same name.

### The change log

Every request, step, comment, sign-in and change to the team is written to a
log that cannot be changed from the page. Admins read and search it in **Log**,
in the list on the left (on a phone: **Orders**, **⋯**, **Log**). To check
nobody edited the log file by hand, run:

```sh
npm run admin -- verify-log
```

### Spending and spreadsheets

Admins open **Spending** in the list on the left (on a phone: **Orders**,
**⋯**, **Spending**):

1. Choose a period at the top: this month, last month, the financial year
   (from April), or your own dates.
2. Read the totals: what was spent, how many purchases, the average, and how
   the prices compare with the estimates.
3. The charts show spending by month, by department and by shop or website.
   Point at a bar for the exact amount, or click **Show table**.
4. At the bottom, download a spreadsheet (CSV, opens in Excel): the purchases
   in the period, every approved request, or the whole change log. The log
   page has the same download.

Only purchases count, and cancelled requests do not. Set the currency symbol
with `currency` in [the settings](#change-the-settings).

---

## Chat and share files

1. Pick where, under **Chat** in the list on the left: the Office board, a
   team room, or a person. The list shows a few people; click **Show all** for
   everyone. On a phone, tap **Chat** at the bottom, then the name at the top
   of the page to switch.
2. Write a note, or add what you want to share. Any of these works:
   - drag files or a folder onto the page
   - click **+** next to the message box, then **Files or photos** or
     **A whole folder** (on a phone, also **Take a photo**)
   - press Ctrl+V to paste a screenshot or copied text
   - type a note or a link
3. Pigeon keeps it for 1 day. To change that, click **+** and choose under
   **Keep it for**. Pigeon remembers your choice, and the line under the
   message box says what it is.
4. Click the arrow button, or press Enter.

To copy, open, download or delete something, point at it and click **⋯** at
its top right. On a phone, the **⋯** is always there.

The other person sees it at once if the page is open. If not, it is waiting for
them the next time they open it.

### Make a team room

1. Click **+** next to "Chat" (on a phone, tap **Chat**, the name at the top,
   then **New room**).
2. Keep the suggested name or type another.
3. To lock the room, type a PIN of at least 4 characters. Leave it empty for a
   room anyone can open.
4. Give the PIN to your team. Each person enters it once per device.

---

## Desktop app

A browser is enough for Pigeon. The desktop app adds:

- notifications on your computer, also when its window is closed,
- a count of what is new on its icon,
- a Pigeon icon in the tray (on a Mac, in the menu bar at the top),
- starting when you log in.

### Install it

1. Open Pigeon in your browser. Click your name at the bottom left, then
   **Get the desktop app**.
2. Click the download for your computer.
3. Install it:

   | Computer | What to do |
   | --- | --- |
   | Windows | Open the file. If Windows says "Windows protected your PC", click **More info**, then **Run anyway**. |
   | Mac | Open the file and drag Pigeon into Applications. Open Pigeon. When macOS says it cannot check the app, click **Done**, open **System Settings**, **Privacy & Security**, scroll down and click **Open Anyway**. |
   | Ubuntu, Debian, Mint | Open the `.deb` file with the software installer, or run `sudo apt install ./Pigeon-*.deb`. |
   | Other Linux | Use the `.AppImage`: allow it to run as a program (right-click, Properties), then double-click it. On Ubuntu 24 and later, use the `.deb` instead. |

4. The app looks for `pigeon.local` by itself. If Pigeon has another address,
   type it when the app asks, for example `192.168.1.20:8080`.

Windows and macOS warn because the app is free and not signed with a paid
certificate. The warning comes once.

The app counts as a new device. To be the same person as in your browser,
click your name in the browser, then **My devices**, **Link another device**.
In the app, click your name, then **My devices**, **Enter a code**, and type
the code.

### Use it

- Closing the window keeps Pigeon running, so notifications still arrive.
  Open it again from the tray icon, or start Pigeon again from your apps.
- The tray icon's menu has **Start when I log in** (on by default),
  **Change Pigeon's address**, and **Quit Pigeon**.
- Files you download go to your Downloads folder.

### Put the installers on your Pigeon

**Get the desktop app** downloads the installers from Pigeon itself, which works
without internet. Until they are there, it links to GitHub instead. To put them
there, on the computer that runs Pigeon (this needs internet once):

```sh
npm run admin -- get-desktop
```

Run it again when there is a new version. It keeps only the newest one.

### Phones

On a phone, Pigeon can go on the home screen with its own icon. Pigeon shows a
tip once; it is also under **Me**, **Add to the home screen**.

- **iPhone**: in Safari, tap the Share button, then **Add to Home Screen**.
- **Android**: in Chrome, tap ⋮, then **Add to Home screen**.

The icon opens Pigeon in the phone's browser, so you stay the same person.

---

## If it does not work

| Problem | What to do |
| --- | --- |
| The page does not load on other devices | Check the firewall on the computer that runs Pigeon. Linux with ufw: `sudo ufw allow 8080/tcp`. Windows and macOS: click "Allow" when the system asks on first start. |
| Still does not load | Your wifi may block devices from reaching each other ("client isolation" or "AP isolation"). Turn that off in the router settings. |
| "Port 8080 is already in use" | Start on another port: `PORT=8081 npm start` |
| `pigeon.local` does not open on one device | Some devices cannot look up `.local` names, mostly Android phones older than Android 12. Use the numeric address on that device. |
| The numeric address changed | The computer got a new IP address. Use the `pigeon.local` name, or reserve the address in the router. |
| I show up twice in the list of people | Each browser is a separate entry, so your phone and laptop are two. This is expected. |
| My name and rooms are gone | Cookies were cleared, or you used a private window. Type your name and the room PINs again. |
| No alert when a file arrives | In a browser, alerts only work while the Pigeon tab is open. Keep it as a pinned tab, or use the [desktop app](#desktop-app). |
| The desktop app says "Can't reach Pigeon" | Check that the Pigeon computer is on and that you are on the office network. It tries again every 10 seconds. If Pigeon moved, type its new address. |
| The desktop app on Linux does not start | On Ubuntu 24 and later, the `.AppImage` needs `--no-sandbox`. Install the `.deb` instead. |
| A product link does not fill in the name | Some shops do not let other computers read their pages, or the Pigeon computer has no internet. Type the name yourself. |
| An approver or admin forgot their PIN | An admin clicks their name, then **Approvers and admins**, then **New PIN**. Or on the server: `npm run admin -- reset-pin <id>` (find the id with `staff`). |
| Someone lost their phone, or cleared cookies, and their requests are gone | An admin opens each request and clicks **Move to another person**. To move all of them at once, on the server: `npm run admin -- move-requests <old id> <new id>` (find the ids with `people`). |
| "Nobody can approve requests yet" | Add an approver: see [Purchase requests](#purchase-requests). |

---

## Good to know

**How people are recognised.** There are no accounts. The browser keeps a
cookie, so the same browser is the same person next time. A device that stays
away for 60 days is forgotten, together with its private conversations. Devices
that made purchase requests, and approvers and admins, are kept.

**Alerts.** When something arrives, the page shows a pop-up, counts unread items
in the tab title, and can play a sound. Change the sound in Settings (click
your name at the bottom left, then **Settings**). Browsers only show real notifications for an
`https://` address, which a plain office address is not. The
[desktop app](#desktop-app) shows them anyway. If you put Pigeon behind an
HTTPS reverse proxy, Settings shows a button to turn them on in the browser.

**Where files are kept.** Everything is in the `data/` folder: uploaded files in
`data/files/`, sharing in `data/db.json`, purchase requests in
`data/orders.json`, their product pictures in `data/request-images/`, and the
change log in `data/orders-log.jsonl`. Pigeon keeps a copy of the requests in
`data/backups/` every day for 30 days. `data/previews/` holds pictures from
product links for a day, and `data/downloads/` the desktop app installers. Copy
the whole `data/` folder to back up or move Pigeon.

---

## Change the settings

1. Copy `config.example.json` to `config.json`.
2. Change what you need.
3. Restart Pigeon.

| Setting | Default | Meaning |
| --- | --- | --- |
| `port` | `8080` | Port to listen on. |
| `dataDir` | `data` | Where files and `db.json` are kept. |
| `maxFileSizeMB` | `2048` | Largest single file. |
| `minFreeDiskMB` | `1024` | Uploads are refused when free disk space would drop below this. |
| `maxFilesPerShare` | `1000` | Most files in one share. This matters for folders. |
| `appName` | `Pigeon` | Name shown in the page. |
| `localName` | `pigeon` | The page answers to `http://<localName>.local`. Set it to `""` to turn this off. |
| `previousNames` | `["localshare"]` | Earlier names that still answer. Opening one moves the browser to the current name as the same person, so old bookmarks keep working. |
| `currency` | `₹` | Shown before prices in purchase requests. |
| `desktopRepo` | `iamGNU/pigeon` | The GitHub repository with the desktop app releases. Set it to `""` to hide the GitHub link. |

You can also set `PORT`, `HOST` and `DATA_DIR` when starting, for example
`PORT=9000 npm start`. These win over `config.json`.

### A shorter address

**The name.** Pigeon announces itself on the network as `pigeon.local`,
the same way printers do. If two computers on one network run Pigeon, give
each a different `localName`.

**Without `:8080`.** Browsers hide the port only when it is 80, and Linux does
not let a normal user open port 80. To allow it:

1. Let Node.js use low ports (repeat this after updating Node.js):

   ```sh
   sudo setcap 'cap_net_bind_service=+ep' "$(readlink -f "$(which node)")"
   ```

2. Start on port 80, or set `"port": 80` in `config.json`:

   ```sh
   PORT=80 npm start
   ```

The address is then `http://pigeon.local`.

---

## Manage it

There is no admin page. Run these in a second terminal on the same computer,
while Pigeon is running:

| Command | What it does |
| --- | --- |
| `npm run admin -- usage` | Show disk use and counts. |
| `npm run admin -- list` | List everything shared, largest first. |
| `npm run admin -- delete <item id>` | Delete one share. |
| `npm run admin -- purge 30` | Delete everything older than 30 days. |
| `npm run admin -- rooms` | List team rooms. |
| `npm run admin -- delete-room <id>` | Delete a room and everything in it. |
| `npm run admin -- people` | List everyone the server remembers, and whether they open Pigeon in the desktop app (with its version) or a browser. Someone not seen since this was added shows "not known yet" until they open Pigeon again. |
| `npm run admin -- delete-person <id>` | Forget a person and their private conversations. Use it for duplicate entries. |
| `npm run admin -- staff` | List approvers and admins. |
| `npm run admin -- add-staff "<name>" <roles>` | Add an approver or admin. Roles: `admin`, `approver`, or `admin,approver`. Prints their PIN. |
| `npm run admin -- reset-pin <id>` | Give someone a new PIN. Prints it. |
| `npm run admin -- remove-staff <id>` | Take away someone's roles. Their past actions stay in the log. |
| `npm run admin -- move-requests <from> <to>` | Move requests from a lost device to a new one. |
| `npm run admin -- verify-log` | Check that the change log was not edited by hand. This one also works while Pigeon is stopped. |
| `npm run admin -- get-desktop` | Download the newest desktop app installers from GitHub, so Pigeon offers them. Needs internet, not the server. |

Shares set to "Until deleted" never expire, so run `usage` now and then.

People can also clean up themselves: a sender can delete their own shares, and
whoever created a room can delete it.

---

## Start automatically

These examples are not tested on every system. Change the paths to match yours.

### Linux

1. Save this as `/etc/systemd/system/pigeon.service`:

   ```ini
   [Unit]
   Description=Pigeon
   After=network-online.target
   Wants=network-online.target

   [Service]
   User=YOUR_USER
   WorkingDirectory=/path/to/pigeon
   ExecStart=/usr/bin/node server/index.js
   Restart=on-failure

   [Install]
   WantedBy=multi-user.target
   ```

2. Turn it on:

   ```sh
   sudo systemctl enable --now pigeon
   ```

### Windows

1. Open Task Scheduler and create a task.
2. Set the trigger to "At startup".
3. Set the program to `node` and the argument to `server\index.js`.
4. Set "Start in" to the Pigeon folder.

### macOS

Add a login item that runs `npm start` in the Pigeon folder, or use a
process manager such as `pm2`.

---

## What it does not protect against

Pigeon is made for a network where the people on it are trusted.

- **Traffic is not encrypted.** It is plain HTTP, so someone on the same network
  with the right tools could read it. Do not use it for confidential documents.
- **The Office board is open.** Anyone on the network can see it, and any room
  without a PIN.
- **A PIN is not encryption.** It keeps a room out of sight in Pigeon only.
- **Names are not checked.** Anyone can pick any display name. Approvers and
  admins are different: they sign in with a personal PIN, and the log records
  who did what. Make sure each PIN stays with its owner.
- **The log shows edits, it cannot prevent them.** Someone with access to the
  server computer could rewrite the whole log file. Keep that computer locked,
  and keep backups of the `data/` folder somewhere else.
- **Product links are opened by the server.** To fill in a product's name, the
  Pigeon computer opens the link itself. It only opens addresses on the
  internet, never ones on your own network, and only keeps pictures.
- **The desktop app is not signed.** Download it only from your own Pigeon or
  from this project's GitHub releases.

One thing it does guard against: uploaded files can never run as part of the
Pigeon page. Web pages and scripts are shown as plain text or downloaded,
never executed.

---

## For developers

Run the tests:

```sh
npm test
```

This starts a private copy of the server on a spare port with a temporary data
folder. It checks sharing, privacy between people, PIN rooms, expiry, uploads
that are cut off, restarts, and every step of a purchase request including who
may see and do what.

Where things are:

| Path | What it holds |
| --- | --- |
| `server/index.js` | Starts the server and prints the address. |
| `server/app.js` | Every route, upload and download logic, clean-up. |
| `server/store.js` | State in memory, saved to `data/db.json`. |
| `server/hub.js` | Live updates over WebSocket. |
| `server/channels.js` | Who may see which feed. |
| `server/files.js` | File names, types and previews. |
| `server/localname.js` | Announces the `pigeon.local` name on the network. |
| `server/cli.js` | The admin tool. |
| `server/orders.js` | Purchase requests: routes, who sees what, live updates. |
| `server/requests.js` | The steps of a request and what each one needs. |
| `server/book.js` | Requests and approvers in `data/orders.json`, with daily backups. |
| `server/auditlog.js` | The change log, each line chained to the one before. |
| `server/preview.js` | Reads a product's name and picture from a link, refusing addresses on the local network. |
| `server/reports.js` | Spending totals and the spreadsheets. |
| `server/downloads.js` | Desktop app installers in `data/downloads/`. |
| `public/` | The page: plain HTML, CSS and JavaScript, no build step. |
| `desktop/` | The desktop app (Electron). |
| `.github/workflows/desktop.yml` | Builds the desktop installers on GitHub. |
| `test/` | Server tests. |

The page has no build step. Edit a file in `public/` and reload the browser.

The page uses the Inter font, kept in `public/fonts/` so it works without
internet. Inter is free under the SIL Open Font License
(`public/fonts/Inter-OFL.txt`).

### The desktop app

The app shows the Pigeon page from the server; the page itself lives in
`public/`. Only `desktop/main.js` (window, tray, notifications) and
`desktop/connect.html` (the "Can't reach Pigeon" page) are its own.

```sh
cd desktop
npm install
npm start          # on newer Ubuntu: npx electron . --no-sandbox
npm run dist       # installers for this computer, in desktop/dist/
```

To publish a new version:

1. Raise `version` in `desktop/package.json` and commit it.
2. Tag it and push the tag:

   ```sh
   git tag desktop-v1.0.1
   git push origin desktop-v1.0.1
   ```

3. GitHub builds the Windows, Mac and Linux installers and adds them to a
   release (Actions tab, "Desktop app"). Then run `get-desktop` on the server.

To try a build without publishing, open the Actions tab, choose "Desktop app",
**Run workflow**, and download the installers from the finished run.
