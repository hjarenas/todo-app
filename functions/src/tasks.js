// The board's data, as the app stores it (see public/index.html).
import { db } from './store.js';

export const QUADRANTS = {
  do: 'Do first (urgent & important)',
  plan: 'Schedule (important, not urgent)',
  hand: 'Delegate (urgent, not important)',
  drop: 'Let go (neither urgent nor important)'
};
export const QK = Object.keys(QUADRANTS);

export async function people() {
  const s = await db().doc('meta/people').get();
  return { h: 'Hector', a: 'Alexandra', ...(s.exists ? s.data() : {}) };
}

// Accepts a name, "both", "none" or the stored codes; returns '', 'h', 'a' or 'both'.
export function whoCode(input, p) {
  if (input == null) return undefined;
  const v = String(input).trim().toLowerCase();
  if (['', 'none', 'nobody', 'unassigned', 'anyone'].includes(v)) return '';
  if (['both', 'both of us', 'us', 'everyone'].includes(v)) return 'both';
  if (v === 'h' || v === p.h.toLowerCase() || p.h.toLowerCase().startsWith(v)) return 'h';
  if (v === 'a' || v === p.a.toLowerCase() || p.a.toLowerCase().startsWith(v)) return 'a';
  throw new Error(`Unknown person "${input}". Use "${p.h}", "${p.a}", "both" or "none".`);
}
export const whoName = (code, p) => code === 'h' ? p.h : code === 'a' ? p.a : code === 'both' ? 'both' : 'unassigned';

const view = (d, p) => {
  const t = d.data();
  return {
    id: d.id, title: t.title, quadrant: t.q, quadrant_name: QUADRANTS[t.q] || t.q,
    assignee: whoName(t.who, p), due: t.due || null, notes: t.notes || null, done: !!t.done
  };
};

export async function listTasks({ quadrant, assignee, include_done = false } = {}) {
  const p = await people();
  const who = assignee == null ? undefined : whoCode(assignee, p);
  const snap = await db().collection('tasks').get();
  const rows = snap.docs
    .map(d => ({ d, t: d.data() }))
    .filter(({ t }) => (!quadrant || t.q === quadrant)
      && (include_done || !t.done)
      && (who === undefined || t.who === who || (who !== 'both' && who !== '' && t.who === 'both')))
    .sort((x, y) => QK.indexOf(x.t.q) - QK.indexOf(y.t.q) || (x.t.done - y.t.done) || ((x.t.order || 0) - (y.t.order || 0)));
  return { people: { first: p.h, second: p.a }, tasks: rows.map(({ d }) => view(d, p)) };
}

async function nextOrder(q) {
  const snap = await db().collection('tasks').where('q', '==', q).get();
  return Math.max(0, ...snap.docs.map(d => d.get('order') || 0)) + 1;
}
const newId = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export async function addTask({ title, quadrant, assignee, due, notes }) {
  const p = await people();
  const t = {
    title: title.trim(), q: quadrant, who: whoCode(assignee ?? '', p),
    due: due || '', notes: (notes || '').trim(), done: false,
    order: await nextOrder(quadrant), created: Date.now(), updated: Date.now()
  };
  const ref = db().collection('tasks').doc(newId());
  await ref.set(t);
  return view(await ref.get(), p);
}

export async function updateTask({ id, title, quadrant, assignee, due, notes, done }) {
  const p = await people();
  const ref = db().collection('tasks').doc(id);
  const cur = await ref.get();
  if (!cur.exists) throw new Error(`No task with id "${id}". Use list_tasks to find the right id.`);
  const ch = {};
  if (title != null) ch.title = title.trim();
  if (quadrant != null && quadrant !== cur.get('q')) { ch.q = quadrant; ch.order = await nextOrder(quadrant); }
  if (assignee != null) ch.who = whoCode(assignee, p);
  if (due != null) ch.due = due;
  if (notes != null) ch.notes = notes.trim();
  if (done != null) ch.done = done;
  if (Object.keys(ch).length) await ref.update({ ...ch, updated: Date.now() });
  return view(await ref.get(), p);
}

export async function deleteTask({ id }) {
  const ref = db().collection('tasks').doc(id);
  const cur = await ref.get();
  if (!cur.exists) throw new Error(`No task with id "${id}".`);
  const p = await people();
  const before = view(cur, p);
  await ref.delete();
  return before;
}
