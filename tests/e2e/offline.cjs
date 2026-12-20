const { chromium } = require('playwright');
const OUT = process.env.SHOTS ? process.env.SHOTS + '/' : null;
const URL = 'http://127.0.0.1:5000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const FS = 'http://127.0.0.1:8080/v1/projects/demo-todo/databases/(default)/documents';
const H = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };
let ok = true; const check = (name, cond, extra = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name, extra); if (!cond) ok = false; };

async function makeAdmin(uid) { await fetch(`${FS}/admins?documentId=${uid}`, { method: 'POST', headers: H, body: JSON.stringify({ fields: { n: { stringValue: 'x' } } }) }); }
async function approve(uid, email) { await fetch(`${FS}/users/${uid}`, { method: 'PATCH', headers: H, body: JSON.stringify({ fields: { email: { stringValue: email }, status: { stringValue: 'approved' } } }) }); }
async function getTask(title) {
  const r = await (await fetch(`${FS}/tasks?pageSize=100`, { headers: H })).json();
  const d = (r.documents || []).find(d => d.fields.title?.stringValue === title); if (!d) return null;
  return Object.fromEntries(Object.entries(d.fields).map(([k, v]) => [k, Object.values(v)[0]]));
}
const text = (p, sel) => p.textContent(sel);
const titles = async (p, q) => p.$$eval(`#l-${q} .card .t`, els => els.map(e => e.textContent));

// End-to-end: offline use, reopening offline, sync after reconnecting, two people editing
// the same task, deletes vs offline edits, slow network, install button, sign-out cleanup.
(async () => {
  await fetch('http://127.0.0.1:8080/emulator/v1/projects/demo-todo/databases/(default)/documents', { method: 'DELETE' });
  await fetch('http://127.0.0.1:9099/emulator/v1/projects/demo-todo/accounts', { method: 'DELETE' });
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const errors = [];
  const mk = async () => { const c = await browser.newContext({ viewport: { width: 1200, height: 900 } }); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); return [c, p]; };

  // Hector: sign in, become admin
  const [hc, h] = await mk();
  await h.goto(URL); await h.waitForSelector('#signInBtn');
  await h.evaluate(() => window.__testSignIn('hector@example.com', 'Hector'));
  await h.waitForSelector('.uid code'); await makeAdmin(await text(h, '.uid code'));
  await h.waitForSelector('#board:not([hidden])', { timeout: 15000 });
  check('admin gets board live, no reload needed', true);
  await h.fill('#add-do', 'Pay rent'); await h.click('#addb-do');
  await h.fill('#add-plan', 'Renew passport'); await h.click('#addb-plan');
  await h.waitForFunction(() => document.querySelector('#sync').dataset.state === 'ok', null, { timeout: 10000 });
  check('sync pill says saved', (await text(h, '#syncText')) === 'All changes saved');

  // Alexandra: approved, on her own device
  const [ac, a] = await mk();
  await a.goto(URL); await a.waitForSelector('#signInBtn');
  await a.evaluate(() => window.__testSignIn('alexandra@example.com', 'Alexandra'));
  await a.waitForSelector('.uid code'); await approve(await text(a, '.uid code'), 'alexandra@example.com');
  await a.waitForSelector('#l-do .card', { timeout: 15000 });

  // 1. Hector goes offline and keeps working
  await hc.setOffline(true); await sleep(500);
  await h.fill('#add-do', 'Call the bank (offline)'); await h.click('#addb-do');
  await h.click('#l-do .card:has-text("Pay rent") input[type=checkbox]');
  await sleep(500);
  const offText = await text(h, '#syncText');
  check('offline pill shows waiting changes', /Offline · 2 changes/.test(offText), JSON.stringify(offText));
  OUT && await h.screenshot({ path: OUT + 'o1-offline.png' });

  // 2. Reload the app while still offline (cold start, no network at all)
  await h.reload({ waitUntil: 'domcontentloaded' });
  await h.waitForSelector('#board:not([hidden])', { timeout: 15000 });
  await h.waitForSelector('#l-do .card');
  const doTitles = await titles(h, 'do');
  check('app opens offline, admin goes straight to board', true);
  check('offline-added task survives a reload', doTitles.includes('Call the bank (offline)'), JSON.stringify(doTitles));
  check('offline changes still queued after reload', /2 changes/.test(await text(h, '#syncText')), await text(h, '#syncText'));

  // 3. Conflict: both edit the same task, different fields, Hector offline
  await a.click('#l-plan .card .t'); await a.fill('#e-due', '2027-01-15'); await a.click('#editForm button[type=submit]');
  await h.click('#l-plan .card .t'); await h.fill('#e-notes', 'Need new photos'); await h.click('#editForm button[type=submit]');

  // 4. Delete while the other edits offline
  await a.fill('#add-hand', 'Old thing'); await a.click('#addb-hand');
  await sleep(1500); // let Alexandra's write land; Hector is offline so he hasn't seen it

  // back online
  await hc.setOffline(false);
  await h.waitForFunction(() => document.querySelector('#sync').dataset.state === 'ok', null, { timeout: 20000 });
  check('back online: everything synced', (await text(h, '#syncText')) === 'All changes saved');
  await a.waitForFunction(() => [...document.querySelectorAll('#l-do .t')].some(e => e.textContent.includes('Call the bank')), null, { timeout: 10000 });
  check('Alexandra receives Hector\'s offline task', true);
  const pp = await getTask('Renew passport');
  check('conflicting edits both kept (her date + his notes)', pp?.due === '2027-01-15' && pp?.notes === 'Need new photos', JSON.stringify({ due: pp?.due, notes: pp?.notes }));
  const rent = await getTask('Pay rent');
  check('offline tick-off synced', rent?.done === true);

  // 4b. Alexandra deletes "Old thing" while Hector, offline, renames it
  await h.waitForSelector('#l-hand .card');
  await hc.setOffline(true);
  await h.click('#l-hand .card .t'); await h.fill('#e-title', 'Old thing renamed'); await h.click('#editForm button[type=submit]');
  await a.click('#l-hand .card .x');
  await sleep(1500);
  await hc.setOffline(false);
  await sleep(4000);

  await h.waitForSelector('#toast:not([hidden])', { timeout: 15000 });
  check('edit to a task deleted elsewhere: friendly message', /deleted on another device/.test(await text(h, '#toastMsg')), await text(h, '#toastMsg'));
  await sleep(1000);
  check('deleted task stays deleted', (await h.$$('#l-hand .card')).length === 0 && !(await getTask('Old thing renamed')));
  check('no error status shown', !(await text(h, '#status')));

  // 5. Slow network: config endpoint and Firestore hang; app still starts from saved copy
  await h.route('**/__/firebase/init.json', async r => { await sleep(15000); r.continue().catch(() => {}); });
  const t0 = Date.now();
  await h.reload({ waitUntil: 'domcontentloaded' });
  await h.waitForSelector('#l-do .card', { timeout: 10000 });
  check('slow config endpoint does not block start', Date.now() - t0 < 6000, (Date.now() - t0) + 'ms');

  // 6. Fresh device offline: no hang, clear message
  const [fc, f] = await mk();
  await f.goto(URL); await f.waitForSelector('#signInBtn'); await f.evaluate(() => navigator.serviceWorker.ready);
  await fc.setOffline(true);
  await f.reload({ waitUntil: 'domcontentloaded' });
  await f.waitForSelector('#signInBtn', { timeout: 10000 });
  check('signed-out + offline: app opens, sign-in explains', /offline/i.test(await text(f, '#gateIn')) && await f.isDisabled('#signInBtn'));
  OUT && await f.screenshot({ path: OUT + 'o2-signedout-offline.png' });

  // 7. Install button shows on iPhone
  const ic = await browser.newContext({ ...require('playwright').devices['iPhone 15'] });
  const ip = await ic.newPage(); await ip.goto(URL); await ip.waitForSelector('#signInBtn');
  check('phone header is compact', (await ip.evaluate(() => document.querySelector('header').getBoundingClientRect().height)) < 140);
  await ip.click('#menuBtn'); await ip.waitForSelector('#menuDlg[open]');
  check('iPhone shows Install button in the menu', await ip.isVisible('#menuSlot #installBtn'));
  await ip.click('#installBtn'); await ip.waitForSelector('#installDlg[open]');
  OUT && await ip.screenshot({ path: OUT + 'o3-ios-install.png' });

  // 8. Signing out wipes the local copy
  await h.unroute('**/__/firebase/init.json');
  // signing out reloads the page to wipe the local copy; wait for that reload
  await Promise.all([h.waitForEvent('load', { timeout: 15000 }), h.click('#outBtn')]);
  await h.waitForSelector('#signInBtn', { timeout: 15000 });
  const left = await h.evaluate(() => Object.keys(localStorage).filter(k => k.startsWith('eisen-access')));
  check('sign out forgets access on this device', left.length === 0, JSON.stringify(left));

  console.log('page errors:', errors.length ? errors : 'none');
  await browser.close();
  console.log(ok ? 'ALL PASS' : 'SOME FAILED');
  if (!ok || errors.length) process.exit(1);
})().catch(e => { console.error('CRASH', e); process.exit(1); });
