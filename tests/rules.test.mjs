import { readFileSync } from 'node:fs';
import { test, before, after, beforeEach } from 'node:test';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, serverTimestamp } from 'firebase/firestore';

let env;
const ADMIN = { uid: 'admin', email: 'admin@example.com' };
const ALICE = { uid: 'alice', email: 'alice@example.com' };
const MALLORY = { uid: 'mallory', email: 'mallory@example.com' };

const as = u => env.authenticatedContext(u.uid, { email: u.email }).firestore();
const anon = () => env.unauthenticatedContext().firestore();
const task = { title: 'Pay rent', q: 'do', who: 'both', due: '', notes: '', done: false, order: 1 };
const request = u => ({ email: u.email, name: u.uid, photo: '', status: 'pending', requestedAt: serverTimestamp() });

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-todo',
    firestore: { rules: readFileSync('firestore.rules', 'utf8') }
  });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async c => {
    const db = c.firestore();
    await setDoc(doc(db, 'admins/admin'), { note: 'owner' });
    await setDoc(doc(db, 'tasks/t1'), task);
  });
});
const approve = uid => env.withSecurityRulesDisabled(c =>
  setDoc(doc(c.firestore(), 'users', uid), { email: `${uid}@example.com`, status: 'approved' }));

test('signed-out visitors can read or write nothing', async () => {
  await assertFails(getDoc(doc(anon(), 'tasks/t1')));
  await assertFails(setDoc(doc(anon(), 'tasks/t2'), task));
  await assertFails(getDoc(doc(anon(), 'meta/people')));
});

test('a signed-in but unapproved person cannot see the board', async () => {
  await assertFails(getDoc(doc(as(ALICE), 'tasks/t1')));
  await assertFails(setDoc(doc(as(ALICE), 'tasks/t2'), task));
  await assertFails(getDoc(doc(as(ALICE), 'meta/people')));
});

test('a person can request access for themselves, as pending', async () => {
  await assertSucceeds(setDoc(doc(as(ALICE), 'users/alice'), request(ALICE)));
  await assertSucceeds(getDoc(doc(as(ALICE), 'users/alice')));
  // still no board access while pending
  await assertFails(getDoc(doc(as(ALICE), 'tasks/t1')));
});

test('nobody can approve themselves', async () => {
  await assertFails(setDoc(doc(as(ALICE), 'users/alice'), { ...request(ALICE), status: 'approved' }));
  await assertSucceeds(setDoc(doc(as(ALICE), 'users/alice'), request(ALICE)));
  await assertFails(updateDoc(doc(as(ALICE), 'users/alice'), { status: 'approved' }));
});

test('nobody can request access for someone else or with a fake email', async () => {
  await assertFails(setDoc(doc(as(MALLORY), 'users/alice'), request(ALICE)));
  await assertFails(setDoc(doc(as(MALLORY), 'users/mallory'), { ...request(MALLORY), email: 'ceo@example.com' }));
});

test('nobody can make themselves an admin', async () => {
  await assertFails(setDoc(doc(as(MALLORY), 'admins/mallory'), {}));
  await assertFails(setDoc(doc(as(ADMIN), 'admins/mallory'), {}));
});

test('people cannot read other people\'s requests', async () => {
  await assertSucceeds(setDoc(doc(as(ALICE), 'users/alice'), request(ALICE)));
  await assertFails(getDoc(doc(as(MALLORY), 'users/alice')));
});

test('the admin can see requests, approve, deny and remove', async () => {
  await assertSucceeds(setDoc(doc(as(ALICE), 'users/alice'), request(ALICE)));
  await assertSucceeds(getDoc(doc(as(ADMIN), 'users/alice')));
  await assertSucceeds(updateDoc(doc(as(ADMIN), 'users/alice'), { status: 'approved', decidedAt: serverTimestamp(), decidedBy: 'admin' }));
  await assertSucceeds(getDoc(doc(as(ALICE), 'tasks/t1')));
  await assertSucceeds(updateDoc(doc(as(ADMIN), 'users/alice'), { status: 'denied' }));
  await assertFails(getDoc(doc(as(ALICE), 'tasks/t1')));
  await assertSucceeds(deleteDoc(doc(as(ADMIN), 'users/alice')));
});

test('the admin cannot rewrite someone\'s email', async () => {
  await assertSucceeds(setDoc(doc(as(ALICE), 'users/alice'), request(ALICE)));
  await assertFails(updateDoc(doc(as(ADMIN), 'users/alice'), { email: 'x@example.com' }));
});

test('approved people and the admin can use the board', async () => {
  await approve('alice');
  for (const u of [ALICE, ADMIN]) {
    const db = as(u);
    await assertSucceeds(getDoc(doc(db, 'tasks/t1')));
    await assertSucceeds(setDoc(doc(db, 'tasks/t2'), task));
    await assertSucceeds(updateDoc(doc(db, 'tasks/t2'), { q: 'plan', done: true }));
    await assertSucceeds(deleteDoc(doc(db, 'tasks/t2')));
    await assertSucceeds(setDoc(doc(db, 'meta/people'), { h: 'Hector', a: 'Alexandra' }));
  }
});

test('tasks must have a title and a real quadrant', async () => {
  await approve('alice');
  await assertFails(setDoc(doc(as(ALICE), 'tasks/t3'), { ...task, title: '' }));
  await assertFails(setDoc(doc(as(ALICE), 'tasks/t3'), { ...task, q: 'elsewhere' }));
  await assertFails(setDoc(doc(as(ALICE), 'tasks/t3'), { ...task, title: 'x'.repeat(501) }));
});

test('approved people cannot see or approve other requests', async () => {
  await approve('alice');
  await assertSucceeds(setDoc(doc(as(MALLORY), 'users/mallory'), request(MALLORY)));
  await assertFails(getDoc(doc(as(ALICE), 'users/mallory')));
  await assertFails(updateDoc(doc(as(ALICE), 'users/mallory'), { status: 'approved' }));
});

test('browsers can never touch the MCP connector\'s sign-in data', async () => {
  await approve('alice');
  for (const u of [ALICE, ADMIN]) {
    for (const c of ['mcpTokens', 'mcpCodes', 'mcpClients', 'mcpAuthRequests']) {
      await assertFails(getDoc(doc(as(u), `${c}/x`)));
      await assertFails(setDoc(doc(as(u), `${c}/x`), { uid: u.uid }));
    }
  }
});
