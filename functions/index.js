// One small HTTPS function behind Firebase Hosting (see "rewrites" in firebase.json):
//   /mcp                                  MCP server for Claude and other MCP clients
//   /.well-known/oauth-*                  OAuth discovery
//   /oauth/*                              sign-in for MCP clients
//   /internal/billing-guard               budget kill switch (Pub/Sub push)
import { onRequest } from 'firebase-functions/v2/https';
import { initializeApp } from 'firebase-admin/app';
import * as oauth from './src/oauth.js';
import { handleMcp } from './src/mcp.js';
import { billingGuard } from './src/billing.js';

initializeApp();

// Requests come through Hosting, so the public address is in X-Forwarded-Host.
function baseUrl(req) {
  if (process.env.PUBLIC_URL) return process.env.PUBLIC_URL;
  const host = String(req.get('x-forwarded-host') || req.get('host')).split(',')[0].trim();
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host);
  return `${local ? 'http' : 'https'}://${host}`;
}

function cors(req, res) {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, Mcp-Protocol-Version, Mcp-Session-Id, Last-Event-ID');
  res.set('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.set('Access-Control-Expose-Headers', 'WWW-Authenticate, Mcp-Session-Id');
}

async function route(req, res) {
  const path = req.path.replace(/\/+$/, '') || '/';
  const base = baseUrl(req);
  res.set('Cache-Control', 'no-store'); // never let the Hosting CDN cache these

  if (path.startsWith('/internal/billing-guard')) return billingGuard(req, res);

  cors(req, res);
  if (req.method === 'OPTIONS') return res.status(204).send('');

  if (path.startsWith('/.well-known/oauth-protected-resource')) return res.json(oauth.protectedResourceMetadata(base));
  if (path.startsWith('/.well-known/oauth-authorization-server') || path.startsWith('/.well-known/openid-configuration'))
    return res.json(oauth.authServerMetadata(base));

  if (path === '/oauth/register' && req.method === 'POST') return oauth.register(req, res);
  if (path === '/oauth/authorize' && req.method === 'GET') return oauth.authorize(req, res, base);
  if (path === '/oauth/request' && req.method === 'GET') return oauth.describeRequest(req, res);
  if (path === '/oauth/approve' && req.method === 'POST') return oauth.approve(req, res);
  if (path === '/oauth/token' && req.method === 'POST') return oauth.token(req, res);

  if (path === '/mcp') {
    if (req.method !== 'POST') return res.status(405).set('Allow', 'POST').json({ error: 'Use POST (stateless server).' });
    const who = await oauth.userForBearer(req);
    if (!who.user) {
      res.set('WWW-Authenticate',
        `Bearer error="${who.error}", error_description="${who.message}", resource_metadata="${base}/.well-known/oauth-protected-resource"`);
      return res.status(who.status).json({ error: who.error, error_description: who.message });
    }
    return handleMcp(req, res, who.user);
  }

  res.status(404).json({ error: 'not_found' });
}

// Cost limits: scales to zero, at most 2 instances, small memory, short timeout.
export const api = onRequest({
  region: 'europe-west3',
  serviceAccount: 'todo-api@',
  memory: '256MiB',
  cpu: 1,
  concurrency: 20,
  minInstances: 0,
  maxInstances: 2,
  timeoutSeconds: 30,
  invoker: 'public'
}, async (req, res) => {
  try { await route(req, res); }
  catch (e) { console.error(e); if (!res.headersSent) res.status(500).json({ error: 'server_error' }); }
});
