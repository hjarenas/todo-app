// End-to-end: the MCP server as Claude uses it. OAuth discovery, client registration,
// sign-in on /connect, tokens, every tool, live sync into the app, and the security edges.
const { chromium } = require('playwright');
const { createHash, randomBytes } = require('crypto');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

const BASE = 'http://127.0.0.1:5000';
const CB = 'http://127.0.0.1:9999/callback';
const FS = 'http://127.0.0.1:8080/v1/projects/demo-todo/databases/(default)/documents';
const H = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };
let ok = true; const check = (name, cond, extra = '') => { console.log((cond ? 'PASS ' : 'FAIL ') + name, extra); if (!cond) ok = false; };
const b64u = b => b.toString('base64url');
const json = r => r.json();

async function signInApp(ctx, email, name) {
  const p = await ctx.newPage(); await p.goto(BASE + '/'); await p.waitForSelector('#signInBtn');
  await p.evaluate(([e, n]) => window.__testSignIn(e, n), [email, name]);
  await p.waitForSelector('.uid code'); return [p, await p.textContent('.uid code')];
}
const setDoc = (path, fields) => fetch(`${FS}/${path}`, { method: 'PATCH', headers: H, body: JSON.stringify({ fields }) });
const str = v => ({ stringValue: v });

async function connect(ctx, { allow = true } = {}) {
  const reg = await fetch(BASE + '/oauth/register', { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [CB], client_name: 'Claude', token_endpoint_auth_method: 'none' }) }).then(json);
  const verifier = b64u(randomBytes(32)), challenge = b64u(createHash('sha256').update(verifier).digest());
  const u = new URL(BASE + '/oauth/authorize');
  Object.entries({ response_type: 'code', client_id: reg.client_id, redirect_uri: CB, code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', resource: BASE + '/mcp' })
    .forEach(([k, v]) => u.searchParams.set(k, v));
  const p = await ctx.newPage();
  let landed = null;
  await p.route('http://127.0.0.1:9999/**', r => { landed = r.request().url(); r.fulfill({ body: 'ok' }); });
  await p.goto(u.toString());
  await p.waitForSelector(allow ? '#allow:not([hidden])' : '#deny:not([hidden])', { timeout: 15000 });
  const intro = await p.textContent('#intro');
  await p.click(allow ? '#allow' : '#deny');
  for (let i = 0; i < 50 && !landed && !(await p.isVisible('#err')); i++) await p.waitForTimeout(200);
  const err = (await p.isVisible('#err')) ? await p.textContent('#err') : null;
  await p.close();
  return { reg, verifier, landed: landed && new URL(landed), err, intro };
}
const tokenReq = body => fetch(BASE + '/oauth/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
async function mcp(token) {
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(BASE + '/mcp'), { requestInit: { headers: { Authorization: 'Bearer ' + token } } }));
  return c;
}
const text = r => r.content.map(c => c.text).join('\n');

(async () => {
  await fetch(FS.replace('/v1/', '/emulator/v1/'), { method: 'DELETE' });
  await fetch('http://127.0.0.1:9099/emulator/v1/projects/demo-todo/accounts', { method: 'DELETE' });
  const browser = await chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {});
  const errors = [];

  // discovery
  const prm = await fetch(BASE + '/.well-known/oauth-protected-resource/mcp').then(json);
  const asm = await fetch(BASE + '/.well-known/oauth-authorization-server').then(json);
  check('discovery metadata', prm.resource === BASE + '/mcp' && asm.code_challenge_methods_supported.includes('S256'));
  const noAuth = await fetch(BASE + '/mcp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  check('/mcp without sign-in: 401 pointing to metadata', noAuth.status === 401 && /resource_metadata=/.test(noAuth.headers.get('www-authenticate')));

  // Hector: admin, signed in to the app in this browser
  const hctx = await browser.newContext();
  const [app, hUid] = await signInApp(hctx, 'hector@example.com', 'Hector');
  app.on('pageerror', e => errors.push(e.message));
  await fetch(`${FS}/admins?documentId=${hUid}`, { method: 'POST', headers: H, body: JSON.stringify({ fields: { n: str('x') } }) });
  await app.waitForSelector('#board:not([hidden])', { timeout: 15000 });
  await app.fill('#add-do', 'Pay rent'); await app.click('#addb-do');

  // connect like Claude does
  const h = await connect(hctx);
  check('connect page names the client', /Claude/.test(h.intro), JSON.stringify(h.intro));
  check('allow redirects back with code and state', h.landed && h.landed.searchParams.get('code') && h.landed.searchParams.get('state') === 'xyz', h.err || '');
  const code = h.landed.searchParams.get('code');
  const bad = await tokenReq({ grant_type: 'authorization_code', code, client_id: h.reg.client_id, redirect_uri: CB, code_verifier: 'wrong' });
  check('wrong PKCE verifier rejected', bad.status === 400);
  // the failed attempt used up the code (single use), so connect again
  const h2 = await connect(hctx);
  const code2 = h2.landed.searchParams.get('code');
  const tok = await tokenReq({ grant_type: 'authorization_code', code: code2, client_id: h2.reg.client_id, redirect_uri: CB, code_verifier: h2.verifier }).then(json);
  check('code exchanged for tokens', !!tok.access_token && !!tok.refresh_token && tok.token_type === 'Bearer');
  const reuse = await tokenReq({ grant_type: 'authorization_code', code: code2, client_id: h2.reg.client_id, redirect_uri: CB, code_verifier: h2.verifier });
  check('code cannot be used twice', reuse.status === 400);

  // tools
  const c = await mcp(tok.access_token);
  const tools = (await c.listTools()).tools.map(t => t.name).sort();
  check('tools listed', JSON.stringify(tools) === JSON.stringify(['add_task', 'complete_task', 'delete_task', 'list_tasks', 'update_task']), tools.join(','));
  let r = await c.callTool({ name: 'list_tasks', arguments: {} });
  check('list_tasks sees the app\'s task', /Pay rent/.test(text(r)) && /Hector and Alexandra/.test(text(r)));
  r = await c.callTool({ name: 'add_task', arguments: { title: 'Book dentist', quadrant: 'plan', assignee: 'Alexandra', due: '2027-01-08', notes: 'Dr. Weber' } });
  const added = r.structuredContent.task;
  check('add_task with assignee by name', added.assignee === 'Alexandra' && added.due === '2027-01-08', JSON.stringify(added));
  await app.waitForSelector('#l-plan .card:has-text("Book dentist")', { timeout: 10000 });
  check('task added by Claude appears live in the app', true);
  r = await c.callTool({ name: 'update_task', arguments: { id: added.id, quadrant: 'do', assignee: 'both' } });
  await app.waitForSelector('#l-do .card:has-text("Book dentist")', { timeout: 10000 });
  check('update_task moves it (live in the app)', r.structuredContent.task.quadrant === 'do' && r.structuredContent.task.assignee === 'both');
  r = await c.callTool({ name: 'list_tasks', arguments: { assignee: 'alexandra' } });
  check('filter by person includes "both"', /Book dentist/.test(text(r)) && !/Pay rent/.test(text(r)));
  r = await c.callTool({ name: 'complete_task', arguments: { id: added.id } });
  await app.waitForSelector('#l-do .card:has-text("Book dentist")', { state: 'detached', timeout: 10000 });
  check('complete_task ticks it off (hidden in the app)', r.structuredContent.task.done === true);
  r = await c.callTool({ name: 'add_task', arguments: { title: 'x', quadrant: 'do', assignee: 'Bob' } });
  check('unknown person gives a helpful error', r.isError && /Hector/.test(text(r)));
  r = await c.callTool({ name: 'update_task', arguments: { id: 'nope', done: true } });
  check('unknown id gives a helpful error', r.isError && /list_tasks/.test(text(r)));
  r = await c.callTool({ name: 'delete_task', arguments: { id: added.id } });
  check('delete_task', /Deleted: Book dentist/.test(text(r)));

  // refresh rotation
  const ref1 = await tokenReq({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: h2.reg.client_id }).then(json);
  check('refresh gives new tokens', !!ref1.access_token && ref1.refresh_token !== tok.refresh_token);
  const ref2 = await tokenReq({ grant_type: 'refresh_token', refresh_token: tok.refresh_token, client_id: h2.reg.client_id });
  check('old refresh token no longer works', ref2.status === 400);
  const garbage = await fetch(BASE + '/mcp', { method: 'POST', headers: { Authorization: 'Bearer nope', 'Content-Type': 'application/json' }, body: '{}' });
  check('made-up token rejected', garbage.status === 401);

  // someone not approved cannot connect
  const mctx = await browser.newContext();
  await signInApp(mctx, 'mallory@example.com', 'Mallory');
  const m = await connect(mctx);
  check('unapproved account cannot connect', !m.landed && /access/.test(m.err || ''), m.err);
  const d = await connect(mctx, { allow: false });
  check('cancel returns access_denied', d.landed && d.landed.searchParams.get('error') === 'access_denied');

  // Alexandra: approved, connects, then access is removed
  const actx = await browser.newContext();
  const [, aUid] = await signInApp(actx, 'alexandra@example.com', 'Alexandra');
  await setDoc(`users/${aUid}`, { email: str('alexandra@example.com'), status: str('approved') });
  const a = await connect(actx);
  const at = await tokenReq({ grant_type: 'authorization_code', code: a.landed.searchParams.get('code'), client_id: a.reg.client_id, redirect_uri: CB, code_verifier: a.verifier }).then(json);
  const ac = await mcp(at.access_token);
  check('approved person can use the tools', /Pay rent/.test(text(await ac.callTool({ name: 'list_tasks', arguments: {} }))));
  await setDoc(`users/${aUid}`, { email: str('alexandra@example.com'), status: str('denied') });
  const after = await fetch(BASE + '/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + at.access_token, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
  check('removing access stops the connector at once', after.status === 403);
  const aref = await tokenReq({ grant_type: 'refresh_token', refresh_token: at.refresh_token, client_id: a.reg.client_id });
  check('and its refresh token', aref.status === 400);

  // billing guard (dry run on the emulator)
  const msg = n => ({ message: { data: Buffer.from(JSON.stringify(n)).toString('base64') } });
  const under = await fetch(BASE + '/internal/billing-guard', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(msg({ costAmount: 0.4, budgetAmount: 2, currencyCode: 'EUR' })) });
  const over = await fetch(BASE + '/internal/billing-guard', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(msg({ costAmount: 2.01, budgetAmount: 2, currencyCode: 'EUR' })) });
  check('billing guard: under budget does nothing', under.status === 204);
  check('billing guard: at budget turns billing off', over.status === 200 && (await over.json()).action === 'would_disable_billing');

  check('no page errors', !errors.length, JSON.stringify(errors));
  await browser.close();
  console.log(ok ? 'ALL PASS' : 'SOME FAILED');
  process.exit(ok ? 0 : 1);
})().catch(e => { console.error('CRASH', e); process.exit(1); });
