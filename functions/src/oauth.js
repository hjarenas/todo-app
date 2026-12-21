// A small OAuth 2.1 authorization server, as MCP clients such as Claude expect:
// discovery metadata, dynamic client registration, authorization code + PKCE, refresh tokens.
// People prove who they are by signing in with Google on our own /connect page (Firebase Auth),
// and only admins and approved people get a code.
import { getAuth } from 'firebase-admin/auth';
import { db, C, randomToken, sha256, hasAccess } from './store.js';

const CODE_TTL = 5 * 60 * 1000;
const REQUEST_TTL = 10 * 60 * 1000;
const ACCESS_TTL = 60 * 60 * 1000;
const REFRESH_TTL = 30 * 24 * 60 * 60 * 1000;

export const resourceUrl = base => `${base}/mcp`;

export function protectedResourceMetadata(base) {
  return {
    resource: resourceUrl(base),
    authorization_servers: [base],
    bearer_methods_supported: ['header'],
    scopes_supported: ['tasks'],
    resource_name: 'Priorities board'
  };
}

export function authServerMetadata(base) {
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: ['tasks']
  };
}

class OAuthError extends Error {
  constructor(code, description, status = 400) { super(description); this.code = code; this.status = status; }
}
export const sendOAuthError = (res, e) => {
  if (!(e instanceof OAuthError)) { console.error(e); e = new OAuthError('server_error', 'Something went wrong.', 500); }
  res.status(e.status).set('Cache-Control', 'no-store').json({ error: e.code, error_description: e.message });
};

const okRedirect = u => {
  try {
    const x = new URL(u);
    if (x.hash) return false;
    if (x.protocol === 'https:') return true;
    return x.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(x.hostname);
  } catch { return false; }
};

// POST /oauth/register (RFC 7591)
export async function register(req, res) {
  try {
    const b = req.body || {};
    const uris = b.redirect_uris;
    if (!Array.isArray(uris) || !uris.length || uris.length > 5 || !uris.every(u => typeof u === 'string' && u.length < 500 && okRedirect(u)))
      throw new OAuthError('invalid_redirect_uri', 'redirect_uris must be 1-5 https (or localhost) URLs.');
    const method = b.token_endpoint_auth_method || 'none';
    if (!['none', 'client_secret_post', 'client_secret_basic'].includes(method))
      throw new OAuthError('invalid_client_metadata', 'Unsupported token_endpoint_auth_method.');
    const clientId = randomToken(16);
    const secret = method === 'none' ? null : randomToken(32);
    const doc = {
      redirect_uris: uris,
      client_name: String(b.client_name || 'MCP client').slice(0, 100),
      token_endpoint_auth_method: method,
      secretHash: secret ? sha256(secret) : null,
      created: Date.now()
    };
    await db().collection(C.clients).doc(clientId).set(doc);
    res.status(201).set('Cache-Control', 'no-store').json({
      client_id: clientId,
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      client_id_issued_at: Math.floor(doc.created / 1000),
      redirect_uris: uris,
      client_name: doc.client_name,
      token_endpoint_auth_method: method,
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code']
    });
  } catch (e) { sendOAuthError(res, e); }
}

const getClient = async id => {
  if (typeof id !== 'string' || !id || id.length > 100) return null;
  const s = await db().collection(C.clients).doc(id).get();
  return s.exists ? s.data() : null;
};

const withParams = (uri, params) => {
  const u = new URL(uri);
  for (const [k, v] of Object.entries(params)) if (v != null) u.searchParams.set(k, v);
  return u.toString();
};

// GET /oauth/authorize: check the request, park it, send the person to the sign-in page.
export async function authorize(req, res, base) {
  const q = req.query;
  const client = await getClient(q.client_id);
  if (!client) return res.status(400).type('text').send('Unknown client. Remove the connector in Claude and add it again.');
  if (!client.redirect_uris.includes(q.redirect_uri)) return res.status(400).type('text').send('This redirect address is not registered for the client.');
  const back = (error, description) => res.redirect(302, withParams(q.redirect_uri, { error, error_description: description, state: q.state }));
  if (q.response_type !== 'code') return back('unsupported_response_type', 'Only response_type=code is supported.');
  if (!q.code_challenge || q.code_challenge_method !== 'S256') return back('invalid_request', 'PKCE with S256 is required.');
  if (q.resource && q.resource !== resourceUrl(base)) return back('invalid_target', 'Unknown resource.');
  const id = randomToken(18);
  await db().collection(C.requests).doc(id).set({
    clientId: q.client_id, clientName: client.client_name, redirectUri: q.redirect_uri,
    state: q.state ?? null, codeChallenge: String(q.code_challenge).slice(0, 200),
    resource: resourceUrl(base), expires: Date.now() + REQUEST_TTL
  });
  res.redirect(302, `/connect?req=${id}`);
}

async function pendingRequest(id) {
  if (typeof id !== 'string' || !id || id.length > 100) return null;
  const ref = db().collection(C.requests).doc(id);
  const s = await ref.get();
  if (!s.exists) return null;
  const r = s.data();
  if (r.expires < Date.now()) { await ref.delete(); return null; }
  return { ref, ...r };
}

// GET /oauth/request?req=… (for the connect page: who is asking)
export async function describeRequest(req, res) {
  const r = await pendingRequest(req.query.req);
  if (!r) return res.status(404).set('Cache-Control', 'no-store').json({ error: 'expired' });
  res.set('Cache-Control', 'no-store').json({ client: r.clientName });
}

// POST /oauth/approve {req, idToken, allow}: the connect page's answer.
export async function approve(req, res) {
  try {
    const { req: id, idToken, allow } = req.body || {};
    const r = await pendingRequest(id);
    if (!r) throw new OAuthError('expired', 'This request has expired. Start again from Claude.', 404);
    if (!allow) {
      await r.ref.delete();
      return res.json({ redirect: withParams(r.redirectUri, { error: 'access_denied', state: r.state }) });
    }
    let user;
    try { user = await getAuth().verifyIdToken(String(idToken || ''), true); }
    catch { throw new OAuthError('not_signed_in', 'Please sign in again.', 401); }
    if (!(await hasAccess(user.uid))) throw new OAuthError('not_approved', 'This Google account has no access to the board yet.', 403);
    const code = randomToken(32);
    await db().collection(C.codes).doc(sha256(code)).set({
      uid: user.uid, email: user.email || '', clientId: r.clientId, redirectUri: r.redirectUri,
      codeChallenge: r.codeChallenge, resource: r.resource, expires: Date.now() + CODE_TTL
    });
    await r.ref.delete();
    res.json({ redirect: withParams(r.redirectUri, { code, state: r.state }) });
  } catch (e) { sendOAuthError(res, e); }
}

async function issueTokens(uid, email, clientId, resource) {
  const access = randomToken(32), refresh = randomToken(32), now = Date.now();
  const batch = db().batch();
  batch.set(db().collection(C.tokens).doc(sha256(access)), { type: 'access', uid, email, clientId, resource, expires: now + ACCESS_TTL });
  batch.set(db().collection(C.tokens).doc(sha256(refresh)), { type: 'refresh', uid, email, clientId, resource, expires: now + REFRESH_TTL });
  await batch.commit();
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_TTL / 1000, refresh_token: refresh, scope: 'tasks' };
}

// POST /oauth/token
export async function token(req, res) {
  try {
    const b = req.body || {};
    let clientId = b.client_id, secret = b.client_secret;
    const basic = /^Basic\s+(.+)$/i.exec(req.get('authorization') || '');
    if (basic) {
      const [u, p] = Buffer.from(basic[1], 'base64').toString().split(':');
      clientId = decodeURIComponent(u || ''); secret = decodeURIComponent(p || '');
    }
    const client = await getClient(clientId);
    if (!client) throw new OAuthError('invalid_client', 'Unknown client.', 401);
    if (client.secretHash && sha256(String(secret || '')) !== client.secretHash) throw new OAuthError('invalid_client', 'Wrong client secret.', 401);

    if (b.grant_type === 'authorization_code') {
      const ref = db().collection(C.codes).doc(sha256(String(b.code || '')));
      const c = await db().runTransaction(async tx => {
        const s = await tx.get(ref);
        if (!s.exists) return null;
        tx.delete(ref); // single use
        return s.data();
      });
      if (!c || c.expires < Date.now() || c.clientId !== clientId) throw new OAuthError('invalid_grant', 'The code is invalid or expired.');
      if (b.redirect_uri && b.redirect_uri !== c.redirectUri) throw new OAuthError('invalid_grant', 'redirect_uri does not match.');
      if (!b.code_verifier || sha256(String(b.code_verifier)) !== c.codeChallenge) throw new OAuthError('invalid_grant', 'PKCE check failed.');
      if (!(await hasAccess(c.uid))) throw new OAuthError('invalid_grant', 'Access to the board was removed.');
      return res.set('Cache-Control', 'no-store').json(await issueTokens(c.uid, c.email, clientId, c.resource));
    }

    if (b.grant_type === 'refresh_token') {
      const ref = db().collection(C.tokens).doc(sha256(String(b.refresh_token || '')));
      const t = await db().runTransaction(async tx => {
        const s = await tx.get(ref);
        if (!s.exists || s.get('type') !== 'refresh') return null;
        tx.delete(ref); // rotate: each refresh token works once
        return s.data();
      });
      if (!t || t.expires < Date.now() || t.clientId !== clientId) throw new OAuthError('invalid_grant', 'The refresh token is invalid or expired.');
      if (!(await hasAccess(t.uid))) throw new OAuthError('invalid_grant', 'Access to the board was removed.');
      return res.set('Cache-Control', 'no-store').json(await issueTokens(t.uid, t.email, clientId, t.resource));
    }

    throw new OAuthError('unsupported_grant_type', 'Use authorization_code or refresh_token.');
  } catch (e) { sendOAuthError(res, e); }
}

// For /mcp: who does this bearer token belong to, and may they still use the board?
export async function userForBearer(req) {
  const m = /^Bearer\s+(.+)$/i.exec(req.get('authorization') || '');
  if (!m) return { status: 401, error: 'invalid_request', message: 'Sign-in required.' };
  const s = await db().collection(C.tokens).doc(sha256(m[1].trim())).get();
  if (!s.exists || s.get('type') !== 'access' || s.get('expires') < Date.now())
    return { status: 401, error: 'invalid_token', message: 'The access token is invalid or expired.' };
  const t = s.data();
  if (!(await hasAccess(t.uid))) return { status: 403, error: 'insufficient_scope', message: 'Access to the board was removed.' };
  return { user: { uid: t.uid, email: t.email } };
}
