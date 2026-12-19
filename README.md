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

### 2. Let GitHub deploy
1. In the [Google Cloud console](https://console.cloud.google.com/iam-admin/serviceaccounts) for the
   same project, create a service account named `github-deploy` with these roles:
   **Firebase Hosting Admin**, **Firebase Rules Admin**, **Service Usage Consumer**
   (or simply **Firebase Admin**).
2. Open it → **Keys → Add key → JSON**, and download the file.
3. In this repo on GitHub, **Settings → Secrets and variables → Actions**:
   - **Secrets** tab → `FIREBASE_SERVICE_ACCOUNT` = the whole JSON file's contents.
   - **Variables** tab → `FIREBASE_PROJECT_ID` = your project ID.
4. Re-run the latest **Test and deploy** workflow (or push to `main`).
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
- **iPhone:** open the site in Safari → Share → **Add to Home Screen**.
- **Android:** open it in Chrome → menu → **Install app**.

## Development

```sh
npm install
npm run build        # bundles the Firebase SDK into public/vendor/
npm test             # security rules tests on the Firestore emulator (needs Java 25+)
npm run emulators    # local site at http://127.0.0.1:5000 with fake auth and database
```

On `localhost` the page talks to the emulators, never to the real project.

## Files
- `public/index.html`: the whole app
- `public/manifest.webmanifest`, `public/sw.js`, `public/icons/`: installable app and offline support
- `src/firebase.js`: the Firebase pieces the app uses, bundled at build time
- `firestore.rules`: who can read and write what
- `.github/workflows/deploy.yml`: tests every push, deploys `main`
