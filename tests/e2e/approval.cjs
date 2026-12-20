const { chromium } = require('playwright');
const OUT = process.env.SHOTS ? process.env.SHOTS + '/' : null;
const URL = 'http://127.0.0.1:5000/';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function signIn(page, name, email) {
  await page.evaluate(([e, n]) => window.__testSignIn(e, n), [email, name]);
}
async function uidOf(page) { await page.waitForSelector('.uid code', { timeout: 15000 }); return page.textContent('.uid code'); }
async function makeAdmin(uid) {
  const r = await fetch(`http://127.0.0.1:8080/v1/projects/demo-todo/databases/(default)/documents/admins?documentId=${uid}`,
    { method: 'POST', headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' }, body: JSON.stringify({ fields: { note: { stringValue: 'owner' } } }) });
  if (!r.ok) throw new Error('makeAdmin ' + r.status + await r.text());
}

// End-to-end: sign-in, waiting for approval, approving, live sync, removing access.
// Run with `npm run test:e2e` (starts the emulators).
(async () => {
  await fetch('http://127.0.0.1:8080/emulator/v1/projects/demo-todo/databases/(default)/documents', { method: 'DELETE' });
  await fetch('http://127.0.0.1:9099/emulator/v1/projects/demo-todo/accounts', { method: 'DELETE' });
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const errors = [];
  const mk = async () => { const c = await browser.newContext({ viewport: { width: 1200, height: 900 } }); const p = await c.newPage(); p.on('pageerror', e => errors.push(e.message)); p.on('console', m => m.type() === 'error' && !/fonts\.g/.test(m.text()) && errors.push(m.text())); return p; };

  // 1. Hector signs in: lands on pending, then becomes admin via the console step
  const hector = await mk();
  await hector.goto(URL);
  await hector.waitForSelector('#signInBtn');
  OUT && await hector.screenshot({ path: OUT + '1-signed-out.png' });
  await signIn(hector, 'Hector Arenas', 'hector@example.com');
  const hUid = await uidOf(hector);
  console.log('hector pending, uid', hUid, '|', (await hector.textContent('#gateIn')).slice(0, 80));
  await makeAdmin(hUid);
  await hector.reload();
  await hector.waitForSelector('#board:not([hidden])', { timeout: 15000 });
  console.log('hector sees board; access button visible:', await hector.isVisible('#accessBtn'));

  console.log('status:', JSON.stringify(await hector.textContent('#status')), 'errors so far', errors);
  // add a task
  await hector.fill('#add-do', 'Book the plumber');
  await hector.click('#addb-do');
  await hector.waitForSelector('.card');

  // 2. Alexandra signs in: pending, cannot see tasks
  const alex = await mk();
  await alex.goto(URL);
  await alex.waitForSelector('#signInBtn');
  await signIn(alex, 'Alexandra Arenas', 'alexandra@example.com');
  await alex.waitForSelector('.uid code', { timeout: 15000 });
  await sleep(1000);
  OUT && await alex.screenshot({ path: OUT + '2-pending.png' });
  console.log('alex board hidden while pending:', await alex.isHidden('#board'));

  // 3. Hector sees the request and approves
  await hector.waitForSelector('#pendingCount:not([hidden])', { timeout: 10000 });
  console.log('pending badge:', await hector.textContent('#pendingCount'));
  await hector.click('#accessBtn');
  await hector.waitForSelector('.person [data-act="approve"]');
  OUT && await hector.screenshot({ path: OUT + '3-access.png' });
  await hector.click('.person [data-act="approve"]');
  await sleep(500);
  await hector.click('#accessDlg button[type=submit]');

  // 4. Alexandra's screen flips to the board live, sees the task, adds one
  await alex.waitForSelector('#board:not([hidden])', { timeout: 10000 });
  await alex.waitForSelector('.card');
  console.log('alex sees:', await alex.textContent('#l-do .t'));
  await alex.fill('#add-plan', 'Plan the summer trip');
  await alex.click('#addb-plan');
  await hector.waitForSelector('#l-plan .card', { timeout: 10000 });
  console.log('hector sees alex task:', await hector.textContent('#l-plan .t'));
  OUT && await hector.screenshot({ path: OUT + '4-board.png' });

  // 5. Revoke: Alexandra loses the board live
  await hector.click('#accessBtn');
  await hector.click('.person [data-act="deny"]');
  await alex.waitForSelector('#board[hidden]', { state: 'attached', timeout: 10000 });
  console.log('alex after revoke:', (await alex.textContent('#gateIn')).slice(0, 40));

  // mobile view + German
  const m = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const mp = await m.newPage(); await mp.goto(URL); await mp.click('#menuBtn'); await mp.click('#lang [data-l=de]'); await mp.click('#menuDlg button[type=submit]'); await mp.waitForSelector('#signInBtn');
  OUT && await mp.screenshot({ path: OUT + '5-mobile-de.png' });

  console.log('errors:', errors.length ? errors : 'none');
  await browser.close();
  if (errors.length) process.exit(1);
  console.log('ALL PASS');
})().catch(e => { console.error('FAIL', e); process.exit(1); });
