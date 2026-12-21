// Billing kill switch.
// The project's budget publishes updates to the Pub/Sub topic "billing-cap"; a push
// subscription delivers them here. When the month's cost reaches the budget, billing is
// unlinked from the project: it falls back to the free Spark plan (site and data keep
// working, this server stops) and no further charges can occur. Relink billing in the
// Firebase console to undo.
import { GoogleAuth, OAuth2Client } from 'google-auth-library';

const AUDIENCE = 'billing-guard';
const project = () => process.env.GCLOUD_PROJECT || process.env.GCP_PROJECT;
const emulator = () => process.env.FUNCTIONS_EMULATOR === 'true';
const verifier = new OAuth2Client();

// Only Pub/Sub, signing as our billing-push account, may call this.
async function fromPubSub(req) {
  if (emulator()) return true;
  const m = /^Bearer\s+(.+)$/i.exec(req.get('authorization') || '');
  if (!m) return false;
  try {
    const ticket = await verifier.verifyIdToken({ idToken: m[1], audience: AUDIENCE });
    const p = ticket.getPayload();
    return p.email_verified && p.email === `billing-push@${project()}.iam.gserviceaccount.com`;
  } catch { return false; }
}

export function overBudget(n) {
  return typeof n?.costAmount === 'number' && typeof n?.budgetAmount === 'number'
    && n.budgetAmount > 0 && n.costAmount >= n.budgetAmount;
}

async function disableBilling() {
  const auth = new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-billing'] });
  const client = await auth.getClient();
  const url = `https://cloudbilling.googleapis.com/v1/projects/${project()}/billingInfo`;
  const info = (await client.request({ url })).data;
  if (!info.billingEnabled) return 'already off';
  await client.request({ url, method: 'PUT', data: { billingAccountName: '' } });
  return 'turned off';
}

export async function billingGuard(req, res) {
  if (!(await fromPubSub(req))) return res.status(401).send('');
  let n;
  try { n = JSON.parse(Buffer.from(req.body?.message?.data || '', 'base64').toString()); }
  catch { return res.status(204).send(''); } // malformed: acknowledge so it isn't retried forever
  const summary = `${n.costAmount} of ${n.budgetAmount} ${n.currencyCode || ''}`.trim();
  if (!overBudget(n)) { console.log(`Budget check: ${summary}, under budget.`); return res.status(204).send(''); }
  if (emulator() || process.env.BILLING_GUARD_DRY_RUN === 'true') {
    console.warn(`Budget reached (${summary}). Dry run: billing would be turned off now.`);
    return res.status(200).json({ action: 'would_disable_billing' });
  }
  try {
    const r = await disableBilling();
    console.warn(`Budget reached (${summary}). Billing ${r}.`);
    res.status(204).send('');
  } catch (e) {
    console.error('Budget reached but turning off billing failed:', e?.message || e);
    res.status(500).send(''); // Pub/Sub retries
  }
}
