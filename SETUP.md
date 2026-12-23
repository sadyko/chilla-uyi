# Easy-Med Local — Setup

Fully local clinic system. No internet is needed to run it.

## Requirements
- Windows PC (the "server PC")
- Node.js 24+ (one-time install)

## First start
Open a terminal in this folder:

    npm ci --ignore-scripts   (first time only, needs internet once)
    npm start

`--ignore-scripts` is safe here: better-sqlite3 ships a prebuilt Windows
binary, so nothing needs to compile (a plain `npm install` tries to and
fails on machines without Visual Studio build tools).

The console prints the addresses and, on the very first run, the generated
admin password:

    Easy-Med Local is running.
      On this PC:      http://localhost:9000
      On the network:  http://192.168.x.x:9000

    FIRST RUN - admin account created:
      username: admin
      password: <generated>

Log in and change the password (Users page → Reset password on your own row).
If Windows Firewall asks, click "Allow access" so other clinic PCs can connect.

## Daily use
- Server PC: keep `npm start` running (autostart comes in a later phase).
- Any other PC on the clinic network: open `http://<server-ip>:9000` in a browser.
- All data lives in one file: `data/easymed.db`. To back up, stop the server
  and copy that file (automatic backups come in a later phase).
- If the app says the port is already in use, Easy-Med is already running —
  check for an open Easy-Med window before starting it again.

## Public website
Easy-Med also runs a separate, public-facing clinic website on its own port
(`http://localhost:8001` by default, `SITE_PORT` env var — set it to `0` to
turn the site off entirely). It has no admin login, no `/api/db`, no
`/api/rpc`: nothing from the ERP is reachable through it.

Manage its content from inside the ERP admin: sidebar → **Веб-сайт**
(content, contacts, SEO, legal texts) and **Заявки с сайта** (incoming
requests). Putting the site on the internet (a domain, HTTPS, safe exposure
of `:8001` while `:9000` stays LAN-only) is a separate step — see
`docs/website-hosting.md` before giving the address to patients.

## Tests
    npm test

## Activation (vendor notes)

The program runs for a period set by the vendor. Each installation shows its
**installation code** in Settings → «Активация программы»; the vendor issues an
**activation code** for it (N days or until a date); the clinic enters the code.
When the period ends, the program locks until a new code is entered.

- Keys: run `node server/license/keygen.js` once on YOUR computer. It writes the
  private key to `%USERPROFILE%\.easymed-vendor\private.key` (keep it, back it
  up, never copy it to a client) and the public key to
  `server/license/public-key.json` (part of the program — copy it with it).
- The computer with the private key is the vendor machine: no activation is
  needed there, and the issuing panel appears in Settings → «Активация
  программы» behind the vendor password (set it there the first time).
- Giving a client a copy: copy the program folder WITHOUT `data/` (a fresh
  database gets its own installation code on first start). If you do copy a
  database, regenerate its code first:
  `UPDATE license SET installation_id = upper(hex(randomblob(4))), code = NULL, valid_until = NULL;`
- Issued codes and the vendor password hash live in
  `%USERPROFILE%\.easymed-vendor\vendor.json`.

## At the Chilla clinic

The clinic does not run `npm start`. It runs the self-updating install made by
the setup kit (`npm run build:setup`): `C:\EasyMed-Chilla\EasyMed.cmd`, started
when the Windows user logs in, installing each GitHub release by itself. See
`docs/RELEASING.md`.
