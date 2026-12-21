# Priorities: a shared Eisenhower matrix

A two-person to-do board split into four quadrants (do first, schedule, delegate, let go).
It runs on Firebase Hosting at **https://todo.arenas.rocks**, stores tasks in Firestore
and syncs live between devices. You can install it on a phone from the browser.

## Who can see it

- Anyone can **sign in with Google**, but signing in alone shows nothing but a
  "waiting for approval" screen.
- The admin approves, denies or removes people from the **Access** button in the header.
- This is enforced by [`firestore.rules`](firestore.rules) on Google's servers,
  not just hidden in the page, and covered by tests in [`tests/`](tests/rules.test.mjs).
- Admins are listed in the `admins` collection, which can only be edited in the Firebase console.

## One-time setup

### 1. Create the Firebase project
1. Go to <https://console.firebase.google.com> → **Add project** (Analytics not needed).
2. **Build → Firestore Database → Create database**, production mode, a location near you
   (for example `eur3` or `europe-west3`). The rules in this repo replace the default ones on first deploy.
3. **Build → Authentication → Get started → Sign-in method → Google → Enable.**
4. **Build → Hosting → Get started** (just click through, deploys come from GitHub).
5. Note the **project ID** (Project settings → General).

### 2. Let GitHub deploy (no keys or secrets)
GitHub gets short-lived Google tokens through Workload Identity Federation, only for
pushes to `main` of this repo. There is no key file to download or store.

1. Open [Google Cloud Shell](https://shell.cloud.google.com) with the same Google account.
2. Run, with your project ID:
   ```sh
   curl -fsSLO https://raw.githubusercontent.com/hjarenas/todo-app/main/scripts/setup-github-deploy.sh
   bash setup-github-deploy.sh YOUR_PROJECT_ID
   ```
3. It prints three values. In this repo on GitHub, **Settings → Secrets and variables → Actions →
   Variables tab → New repository variable**, add each:
   `FIREBASE_PROJECT_ID`, `GCP_WIF_PROVIDER`, `GCP_SERVICE_ACCOUNT`.
4. Push to `main` (or re-run the latest **Test and deploy** workflow).
   The site is then live at `https://<project-id>.web.app`.

### 3. Point todo.arenas.rocks at it
1. Firebase console → **Hosting → Add custom domain** → `todo.arenas.rocks`.
2. Add the DNS records it shows (a TXT record to verify, then A records) at the place
   that manages DNS for `arenas.rocks`. If you use Cloudflare, set them to **DNS only**
   (grey cloud) so Firebase can issue the certificate.
3. Firebase console → **Authentication → Settings → Authorized domains → Add domain** → `todo.arenas.rocks`.
4. [Google Cloud console → APIs & Services → Credentials](https://console.cloud.google.com/apis/credentials)
   → the OAuth client called **Web client (auto created by Google Service)** → under
   **Authorized redirect URIs** add `https://todo.arenas.rocks/__/auth/handler` → Save.
   (On the custom domain, sign-in runs through the site's own domain so it works in
   Safari and in the installed iPhone app.)
5. Optional: under **Branding / OAuth consent screen**, set the app name to "Priorities"
   so the Google sign-in screen shows that instead of the project ID.

### 4. Make yourself the admin
1. Open https://todo.arenas.rocks and sign in. You'll see "Waiting for approval" and **Your user ID**.
2. Firebase console → **Firestore → Start collection** → collection ID `admins`,
   document ID = that user ID, add any field (for example `note` = `owner`) → Save.
3. Reload the page. You'll see the board and the **Access** button.
4. Ask Alexandra to sign in, then approve her under **Access**.

## Install on a phone
The page has an **Install app** button.
- **Android / Chrome / Edge:** it opens the browser's install prompt.
- **iPhone / iPad:** it shows the steps: in Safari, Share → **Add to Home Screen**.

It then opens full screen from the home screen like any other app.

## Offline, slow connections and syncing
- **Works offline.** The app itself is kept on the device (service worker), and the board
  is kept in the browser's database by Firestore. You can open the app with no connection,
  add, edit, tick off and delete tasks; changes are saved on the device right away.
- **Syncs by itself.** Changes made offline are sent as soon as there is a connection,
  even if the app was closed and reopened in between.
- **Shows what's going on.** Next to the filters: *All changes saved*, *Saving 2 changes…*,
  *Offline · 2 changes saved here, will sync*, or *Slow connection · showing saved copy*.
- **Never waits on a slow connection to start.** The page and settings load from the device
  first and refresh in the background (the page gives the network 3 seconds).
- **Two people editing the same task** keep both changes: edits only send the fields that
  changed, so one person changing the date while the other ticks it off doesn't overwrite anything.
- **Editing a task someone else deleted** shows "That task was deleted on another device"
  rather than bringing it back half-filled.
- **Approval works offline too.** Once approved on a device, it opens straight to the board,
  and the server re-checks in the background (removing someone's access takes effect as soon
  as they're online).
- **Signing out** clears this device's copy of the board. If changes haven't synced yet,
  it warns first.

## Use it from Claude (MCP)
The board has an MCP server at **`https://todo.arenas.rocks/mcp`**, so Claude can read and
change tasks ("what's in Do first?", "add 'book dentist' for Alexandra, due Friday").

**Add it to Claude:** Settings → Connectors → **Add custom connector** → URL
`https://todo.arenas.rocks/mcp` → **Connect**. Claude opens a sign-in page: sign in with
Google and tap **Allow**. Only admins and approved people can connect; removing someone
under **Access** also cuts off their connector immediately.

Tools: `list_tasks`, `add_task`, `update_task` (rename, move, reassign, due date, notes,
done), `complete_task`, `delete_task`. Changes appear live in the app.

How it works: one small Cloud Function (`functions/`) behind Hosting serves `/mcp`, the OAuth
sign-in Claude uses (`/oauth/*`, `/.well-known/*`, with the page `public/connect.html`), and
the billing kill switch. Sign-in tokens are stored hashed in Firestore collections that the
security rules keep closed to browsers.

### Cost protection (Blaze plan)
- The function scales to zero and to at most 2 instances (256 MB, 30 s timeout).
- A monthly budget (default 2, in your billing currency) emails at 50%, 90% and 100%.
- **Kill switch:** at 100% the budget's Pub/Sub message reaches `/internal/billing-guard`,
  which turns billing off for the project. It drops to the free Spark plan: site, sign-in
  and data keep working; the MCP server stops. Re-link billing in the Firebase console to undo.
- Google reports costs with a delay of hours, so the cap is not to the cent.

One-time setup, after upgrading to Blaze, in [Cloud Shell](https://shell.cloud.google.com):
```sh
curl -fsSLO https://raw.githubusercontent.com/hjarenas/todo-app/main/scripts/setup-blaze.sh
bash setup-blaze.sh arenas-todo 2
```

## Development

```sh
npm install
npm run build        # bundles the Firebase SDK into public/vendor/
npm test             # security rules tests on the Firestore emulator (needs Java 25+)
npm ci --prefix functions   # MCP server dependencies
npm run test:e2e     # browser tests: approvals, offline use, sync conflicts, MCP (Playwright + emulators)
npm run emulators    # local site at http://127.0.0.1:5000 with fake auth and database
```

On `localhost` the page talks to the emulators, never to the real project.

## Files
- `public/index.html`: the whole app
- `public/manifest.webmanifest`, `public/icons/`: installable app
- `src/sw.js` → `public/sw.js` (generated by `npm run build` with a per-build version): offline support
- `src/firebase.js`: the Firebase pieces the app uses, bundled at build time
- `functions/`: MCP server, OAuth sign-in for MCP clients, billing kill switch
- `public/connect.html`: the "Allow Claude" sign-in page
- `scripts/setup-blaze.sh`: budget, kill switch and permissions (run once)
- `firestore.rules`: who can read and write what
- `.github/workflows/deploy.yml`: tests every push, deploys `main`
