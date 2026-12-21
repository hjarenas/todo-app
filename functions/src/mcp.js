// The MCP server: the tools Claude sees.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { QUADRANTS, QK, listTasks, addTask, updateTask, deleteTask } from './tasks.js';

const quadrant = z.enum(QK).describe(
  'Eisenhower quadrant: ' + QK.map(k => `"${k}" = ${QUADRANTS[k]}`).join('; '));
const assignee = z.string().max(40).describe('Who it is for: a first name from the board, "both", or "none".');
const date = z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/, 'Use YYYY-MM-DD').describe('Due date as YYYY-MM-DD; empty string clears it.');

const INSTRUCTIONS = `This is a shared two-person to-do board laid out as an Eisenhower matrix.
Every task sits in one quadrant: ${QK.map(k => `${k} = ${QUADRANTS[k]}`).join('; ')}.
Tasks can be assigned to one of the two people, to both, or to nobody. Call list_tasks first to
see the people's names and task ids. Changes appear live in the app for both people.`;

const ok = (text, data) => ({ content: [{ type: 'text', text }], structuredContent: data });
const fail = e => ({ content: [{ type: 'text', text: String(e?.message || e) }], isError: true });
const line = t => `- ${t.title} [id ${t.id}]` + (t.assignee !== 'unassigned' ? ` · ${t.assignee}` : '')
  + (t.due ? ` · due ${t.due}` : '') + (t.done ? ' · done' : '') + (t.notes ? `\n  notes: ${t.notes}` : '');

function buildServer(user) {
  const server = new McpServer({ name: 'priorities', version: '1.0.0' }, { instructions: INSTRUCTIONS });

  server.registerTool('list_tasks', {
    title: 'List tasks',
    description: 'List tasks on the board, grouped by quadrant. Optionally filter by quadrant or person. Done tasks are left out unless include_done is true.',
    inputSchema: { quadrant: quadrant.optional(), assignee: assignee.optional(), include_done: z.boolean().optional() },
    annotations: { readOnlyHint: true }
  }, async args => {
    try {
      const r = await listTasks(args);
      const text = r.tasks.length
        ? QK.map(k => {
            const ts = r.tasks.filter(t => t.quadrant === k);
            return ts.length ? `${QUADRANTS[k]}:\n${ts.map(line).join('\n')}` : '';
          }).filter(Boolean).join('\n\n')
        : 'No matching tasks.';
      return ok(`People: ${r.people.first} and ${r.people.second}.\n\n${text}`, r);
    } catch (e) { return fail(e); }
  });

  server.registerTool('add_task', {
    title: 'Add a task',
    description: 'Add a task to a quadrant, optionally assigned to someone, with a due date and notes.',
    inputSchema: {
      title: z.string().trim().min(1).max(500), quadrant,
      assignee: assignee.optional(), due: date.optional(), notes: z.string().max(2000).optional()
    }
  }, async args => {
    try { const t = await addTask(args); return ok(`Added: ${line(t)}\n(in ${t.quadrant_name})`, { task: t }); }
    catch (e) { return fail(e); }
  });

  server.registerTool('update_task', {
    title: 'Update a task',
    description: 'Change a task: rename it, move it to another quadrant, reassign it, set or clear the due date, edit notes, or mark it done or not done. Only the fields given are changed.',
    inputSchema: {
      id: z.string().min(1).max(100), title: z.string().trim().min(1).max(500).optional(), quadrant: quadrant.optional(),
      assignee: assignee.optional(), due: date.optional(), notes: z.string().max(2000).optional(), done: z.boolean().optional()
    },
    annotations: { idempotentHint: true }
  }, async args => {
    try { const t = await updateTask(args); return ok(`Updated: ${line(t)}\n(in ${t.quadrant_name})`, { task: t }); }
    catch (e) { return fail(e); }
  });

  server.registerTool('complete_task', {
    title: 'Mark a task done',
    description: 'Mark a task as done (or not done again with done=false).',
    inputSchema: { id: z.string().min(1).max(100), done: z.boolean().optional() },
    annotations: { idempotentHint: true }
  }, async ({ id, done = true }) => {
    try { const t = await updateTask({ id, done }); return ok(`${done ? 'Done' : 'Not done'}: ${t.title}`, { task: t }); }
    catch (e) { return fail(e); }
  });

  server.registerTool('delete_task', {
    title: 'Delete a task',
    description: 'Delete a task permanently. Prefer complete_task for things that were finished.',
    inputSchema: { id: z.string().min(1).max(100) },
    annotations: { destructiveHint: true }
  }, async args => {
    try { const t = await deleteTask(args); return ok(`Deleted: ${t.title}`, { task: t }); }
    catch (e) { return fail(e); }
  });

  return server;
}

// Stateless: a fresh server per request, plain JSON responses (no long-lived streams).
export async function handleMcp(req, res, user) {
  const server = buildServer(user);
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
