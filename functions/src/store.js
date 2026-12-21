// Shared helpers: Firestore access, random tokens, and "is this person allowed".
import { getFirestore } from 'firebase-admin/firestore';
import { createHash, randomBytes } from 'node:crypto';

export const db = () => getFirestore();

export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url');
export const sha256 = s => createHash('sha256').update(s).digest('base64url');

// Same rule as firestore.rules: admins, or people whose request was approved.
export async function hasAccess(uid) {
  const [admin, user] = await Promise.all([
    db().doc(`admins/${uid}`).get(),
    db().doc(`users/${uid}`).get()
  ]);
  return admin.exists || (user.exists && user.get('status') === 'approved');
}

// OAuth bookkeeping lives in collections the security rules never open to browsers.
export const C = {
  clients: 'mcpClients',
  requests: 'mcpAuthRequests',
  codes: 'mcpCodes',
  tokens: 'mcpTokens'
};
