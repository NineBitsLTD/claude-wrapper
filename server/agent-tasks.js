'use strict';
/**
 * Subagents of the chat runs (Agent tool, workflows, teammates) for the side panel's agent list,
 * built like the VS Code extension's agent map.
 *
 * A subagent has no OS process of its own: it works inside its run's claude process, so the
 * process registry can't see it. The server passes every run's stdout events here:
 * - system task_* events (task_started, task_progress, task_updated, task_notification) of agent
 *   tasks make the entries; nesting comes from parent_task_id;
 * - the subagent's own messages, which the CLI forwards with parent_tool_use_id = the Agent call
 *   that started it (tool calls only; text stays unsent), give its model and its recent steps;
 * - the Agent call's input gives the requested model until the served one is known;
 * - the end of a run ends whatever of it was still running;
 * - background_tasks_changed lists the run's tasks: one not seen starting (a window reloaded and took
 *   the run over) becomes an entry, its progress filling it from then on.
 * - a workflow's task_progress events carry its progress (workflow_progress: its phases and its
 *   agents, each queued, working, done or failed, with its tokens, tool calls and time; the phases'
 *   plan comes from the script's meta, the task's prompt);
 * spendOf(entry) adds up what an agent really used: the usage of each of its API calls in its
 * transcript (<session>/subagents/agent-<id>.jsonl, an internal format), read on from where the
 * last read stopped. The CLI's own usage.total_tokens is something else: the context of the
 * agent's latest request plus all its output.
 * stepsOf(entry, agentId?) reads the same transcript (a workflow's agent: by its agentId) into the
 * agent's steps — its tool calls with their input and result, its texts — and its plan: the items
 * of its task list (TodoWrite, TaskCreate / TaskUpdate), each step under the item in progress then.
 * Finished agents stay listed for KEEP_DONE_MS (at most MAX_DONE of them). In memory only: agents
 * end with their process anyway.
 *
 * list({ cwd, all }) -> entries, newest first: { id, runId, sessionId, cwd, runPrompt, kind,
 * agent, workflow, description, prompt, toolUseId, parentId, depth, background, started, ended,
 * status, model, messages, steps: [{ name, detail }], usage, lastTool, activity, result, error,
 * spend: { requests, input, cacheWrite, cacheRead, output } once spendOf() found the transcript,
 * a workflow's plan: [{ title, detail }] and flow: { phases: { [index]: { index, title } },
 * agents: { [index]: { index, label, phaseIndex, agentId, agentType, model, state (start | progress |
 * done | error), queuedAt, startedAt, tokens, toolCalls, durationMs, error, skipped, prompt, result } },
 * logs: [text] } }.
 * get(id) -> the entry; stepsOf(entry, agentId) -> { steps: [{ id, kind (tool | text | thinking),
 * name, detail, input, result, state (running | done | error), ts, ended, item }], items: [{ id,
 * subject, status }], requests, earlier (steps left out before the first one) } or null.
 */
const fsp = require('fs/promises');
const { StringDecoder } = require('string_decoder');
const sessions = require('./sessions');

const KINDS = new Set(['local_agent', 'remote_agent', 'local_workflow', 'in_process_teammate']);
const DONE = new Set(['completed', 'failed', 'killed', 'stopped']);
const KEEP_DONE_MS = 60 * 60_000;
const MAX_DONE = 100;
const MAX_TEXT = 4000;
const MAX_STEPS = 30;
const STEP_TEXT = 4000;   // characters of a step's input, result or text
const MAX_READ_STEPS = 300; // steps a reading returns (the latest)
const PLAN_TOOLS = new Set(['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']);
// A workflow agent's fields worth keeping (its rows come again with every progress event).
const ROW_FIELDS = ['index', 'label', 'phaseIndex', 'agentId', 'agentType', 'model', 'fallbackModel', 'state', 'queuedAt',
  'startedAt', 'lastProgressAt', 'tokens', 'toolCalls', 'durationMs', 'skipped', 'blocked', 'cached', 'endedWithRun', 'isolation'];
const AGENT_TOOLS = new Set(['Agent', 'Task']);

const agents = new Map();      // task_id -> entry
const byToolUse = new Map();   // tool_use_id of the Agent call -> task_id
const callInputs = new Map();  // tool_use_id of an Agent call -> its input, until task_started
const tails = new Map();       // task_id -> reading position in its transcript (spendOf)
const readers = new Map();     // transcript -> its steps read so far (stepsOf), the latest used last
const CHUNK = 4 * 1024 * 1024;
const cut = (s, max = MAX_TEXT) => (typeof s === 'string' && s.length > max ? s.slice(0, max) + '…' : s || '');

/** A tool call in a word: its command, file, pattern or address. */
function stepDetail(input = {}) {
  const v = input.command || input.file_path || input.path || input.pattern || input.url || input.query || input.description || input.prompt || '';
  return cut(String(v).replace(/\s+/g, ' ').trim(), 120);
}

/** A workflow's phases as its script's meta lists them (a literal): [{ title, detail }]. */
function phasesOf(script) {
  const meta = /export\s+const\s+meta\s*=\s*\{([\s\S]*?)\n\}/.exec(script || '')?.[1] || '';
  const list = /phases\s*:\s*\[([\s\S]*?)\]/.exec(meta)?.[1] || '';
  const field = (name, o) => new RegExp(`${name}\\s*:\\s*(['"\`])((?:\\\\.|(?!\\1).)*)\\1`).exec(o)?.[2]?.replace(/\\(.)/g, '$1') || '';
  return [...list.matchAll(/\{([^{}]*)\}/g)].map(([, o]) => ({ title: field('title', o), detail: field('detail', o) })).filter((p) => p.title);
}

/** A workflow's progress event: its phases, agents and log lines, merged into what is known. */
function mergeWorkflow(a, ev) {
  const w = (a.flow ??= { phases: {}, agents: {}, logs: [] });
  for (const r of Array.isArray(ev.workflow_progress) ? ev.workflow_progress : []) {
    if (r.type === 'workflow_phase') w.phases[r.index] = { index: r.index, title: r.title || '' };
    else if (r.type === 'workflow_log' && r.message) {
      const line = cut(r.message, 400);
      if (!w.logs.includes(line)) w.logs.push(line);
      if (w.logs.length > 50) w.logs.shift();
    } else if (r.type === 'workflow_agent') {
      const row = (w.agents[r.index] ??= { index: r.index });
      for (const k of ROW_FIELDS) if (r[k] !== undefined) row[k] = r[k];
      if (r.phaseTitle && r.phaseIndex != null && !w.phases[r.phaseIndex]) w.phases[r.phaseIndex] = { index: r.phaseIndex, title: r.phaseTitle };
      if (r.error !== undefined) row.error = cut(String(r.error), 600);
      if (r.promptPreview) row.prompt = cut(r.promptPreview, 600);
      if (r.resultPreview) row.result = cut(r.resultPreview, 600);
    }
  }
  for (const c of Array.isArray(ev.workflow_agent_tool_calls) ? ev.workflow_agent_tool_calls : []) {
    const row = w.agents[c.index];
    if (row && c.toolCalls > (row.toolCalls || 0)) row.toolCalls = c.toolCalls;
  }
}

/** Messages of the agents themselves (forwarded with parent_tool_use_id) and Agent calls. */
function onMessage(ev) {
  const blocks = Array.isArray(ev.message?.content) ? ev.message.content : [];
  for (const b of blocks) {
    if (b.type === 'tool_use' && AGENT_TOOLS.has(b.name)) {
      callInputs.set(b.id, b.input || {});
      if (callInputs.size > 200) callInputs.delete(callInputs.keys().next().value);
    }
  }
  const a = ev.parent_tool_use_id && agents.get(byToolUse.get(ev.parent_tool_use_id));
  if (!a || ev.type !== 'assistant') return;
  if (ev.message?.model) a.model = ev.message.model;
  a.messages++;
  for (const b of blocks) {
    if (b.type !== 'tool_use') continue;
    a.steps.push({ name: b.name, detail: stepDetail(b.input) });
    if (a.steps.length > MAX_STEPS) a.steps.shift();
  }
}

/** One stdout event of run `runId` ({ sessionId, cwd, prompt }). */
function onEvent(runId, run, ev) {
  if (ev.type === 'assistant' || ev.type === 'user') return onMessage(ev);
  if (ev.type === 'system' && ev.subtype === 'background_tasks_changed') {
    // The run's tasks as listed now (also what a reloaded window gets of a run it takes over): an
    // agent this process hasn't seen start becomes an entry, so its progress has where to go.
    for (const x of Array.isArray(ev.tasks) ? ev.tasks : []) {
      if (!KINDS.has(x.task_type) || agents.has(x.task_id)) continue;
      onEvent(runId, run, { type: 'system', subtype: 'task_started', task_id: x.task_id, task_type: x.task_type, subagent_type: x.subagent_type,
        description: x.description, parent_task_id: x.parent_task_id, tool_use_id: x.tool_use_id });
    }
    return;
  }
  if (ev.type !== 'system' || !ev.task_id || !/^task_/.test(ev.subtype || '')) return;
  let a = agents.get(ev.task_id);
  if (ev.subtype === 'task_started') {
    if (!KINDS.has(ev.task_type)) return;
    a = {
      id: ev.task_id, runId, sessionId: run.sessionId, cwd: run.cwd, runPrompt: run.prompt || '',
      kind: ev.task_type, agent: ev.subagent_type || '', workflow: ev.workflow_name || '',
      description: ev.description || '', prompt: cut(ev.prompt), toolUseId: ev.tool_use_id || null,
      parentId: ev.parent_task_id || null, depth: ev.spawn_depth || 1, background: !!ev.is_backgrounded,
      started: Date.now(), ended: null, status: 'running', model: callInputs.get(ev.tool_use_id)?.model || '', messages: 0, steps: [],
      usage: null, lastTool: '', activity: '', result: '', error: '',
      ...(ev.task_type === 'local_workflow' && { plan: phasesOf(ev.prompt), flow: null }),
    };
    agents.set(a.id, a);
    if (a.toolUseId) { byToolUse.set(a.toolUseId, a.id); callInputs.delete(a.toolUseId); }
    return;
  }
  if (!a) return;
  if (ev.workflow_progress || ev.workflow_agent_tool_calls) mergeWorkflow(a, ev);
  if (ev.subtype === 'task_progress') {
    if (ev.usage) a.usage = ev.usage;
    if (ev.last_tool_name) a.lastTool = ev.last_tool_name;
    if (ev.summary) a.activity = ev.summary;
  } else if (ev.subtype === 'task_updated') {
    const p = ev.patch || {};
    if (p.status) a.status = p.status;
    if (p.is_backgrounded != null) a.background = p.is_backgrounded;
    if (p.error) a.error = cut(p.error);
  } else if (ev.subtype === 'task_notification') {
    a.status = ev.status || 'completed';
    if (ev.usage) a.usage = ev.usage;
    if (ev.summary) a.result = cut(ev.summary);
  }
  if (DONE.has(a.status) && !a.ended) a.ended = Date.now();
}

/** The run's process is gone: its agents are gone with it. */
function onRunEnd(runId) {
  for (const a of agents.values()) {
    if (a.runId !== runId || a.ended) continue;
    a.status = 'killed';
    a.ended = Date.now();
  }
  prune();
}

function prune() {
  const done = [...agents.values()].filter((a) => a.ended).sort((x, y) => y.ended - x.ended);
  done.forEach((a, i) => {
    if (i < MAX_DONE && Date.now() - a.ended <= KEEP_DONE_MS) return;
    agents.delete(a.id);
    tails.delete(a.id);
    if (a.toolUseId) byToolUse.delete(a.toolUseId);
  });
}

/** What the agent used, summed over its API calls (last usage per message id); null until known. */
async function spendOf(a) {
  let t = tails.get(a.id);
  if (!t) tails.set(a.id, t = { file: null, offset: 0, rest: '', decoder: new StringDecoder('utf8'), byMessage: new Map(), final: false });
  if (t.final) return a.spend;
  t.file ??= await sessions.subagentFile(a.sessionId, a.id);
  if (!t.file) return null;
  let fh;
  try {
    fh = await fsp.open(t.file, 'r');
    const { size } = await fh.stat();
    while (t.offset < size) {
      const buf = Buffer.alloc(Math.min(CHUNK, size - t.offset));
      const { bytesRead } = await fh.read(buf, 0, buf.length, t.offset);
      if (!bytesRead) break;
      t.offset += bytesRead;
      const lines = (t.rest + t.decoder.write(buf.subarray(0, bytesRead))).split('\n');
      t.rest = lines.pop();
      for (const line of lines) {
        if (!line.includes('"usage"')) continue;
        let e;
        try { e = JSON.parse(line); } catch { continue; }
        // A message's content blocks are separate entries: the last one carries its final usage.
        if (e.type === 'assistant' && e.message?.id && e.message.usage) t.byMessage.set(e.message.id, e.message.usage);
      }
    }
  } catch {
    return a.spend || null;
  } finally {
    await fh?.close();
  }
  const s = { requests: t.byMessage.size, input: 0, cacheWrite: 0, cacheRead: 0, output: 0 };
  for (const u of t.byMessage.values()) {
    s.input += u.input_tokens || 0;
    s.cacheWrite += u.cache_creation_input_tokens || 0;
    s.cacheRead += u.cache_read_input_tokens || 0;
    s.output += u.output_tokens || 0;
  }
  a.spend = s;
  if (a.ended && Date.now() - a.ended > 5000) t.final = true; // its transcript is complete
  return s;
}

/** A tool result's text (a string, or blocks of text and images). */
function resultText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((b) => (b.type === 'text' ? b.text : b.type === 'image' ? '[image]' : '')).filter(Boolean).join('\n');
}

/** A tool call's input to show: the command, or the whole input as JSON. */
function inputText(input = {}) {
  if (typeof input.command === 'string') return cut(input.command, STEP_TEXT);
  try { return cut(JSON.stringify(input, null, 2), STEP_TEXT); } catch { return ''; }
}

/** The plan's calls: the items they create, start and finish. */
function planCall(st, b) {
  const i = b.input || {};
  if (b.name === 'TodoWrite' && Array.isArray(i.todos)) {
    st.items = new Map(i.todos.map((x) => ['c:' + x.content, { id: 'c:' + x.content, subject: cut(String(x.content || ''), 300), status: x.status || 'pending' }]));
    st.current = [...st.items.values()].find((x) => x.status === 'in_progress')?.id || null;
  } else if (b.name === 'TaskUpdate' && i.taskId != null) {
    const id = String(i.taskId), item = st.items.get(id);
    if (!item) return;
    if (i.status === 'deleted') { st.items.delete(id); if (st.current === id) st.current = null; return; }
    if (i.subject) item.subject = cut(String(i.subject), 300);
    if (i.status) item.status = i.status;
    if (i.status === 'in_progress') st.current = id;
    else if (i.status && st.current === id) st.current = null;
  }
}

/** One line of an agent's transcript (an internal format) into its steps. */
function addLine(st, line) {
  if (line.startsWith('{"type":"api-request') || line.startsWith('{"type":"attachment')) return;
  if (!line.includes('"type":"assistant"') && !line.includes('"type":"user"')) return;
  let e;
  try { e = JSON.parse(line); } catch { return; }
  const blocks = Array.isArray(e.message?.content) ? e.message.content : [];
  const push = (step) => {
    st.steps.push(step);
    if (st.steps.length > MAX_READ_STEPS * 2) st.earlier += st.steps.splice(0, MAX_READ_STEPS).length;
  };
  if (e.type === 'assistant') {
    if (e.message?.id) st.requests.add(e.message.id);
    blocks.forEach((b, n) => {
      const base = { ts: e.timestamp || null, item: st.current };
      if (b.type === 'tool_use') {
        const step = { ...base, id: b.id, kind: 'tool', name: b.name, detail: stepDetail(b.input), input: inputText(b.input), state: 'running', plan: PLAN_TOOLS.has(b.name) };
        if (b.name === 'TaskCreate') step.subject = cut(String(b.input?.subject || ''), 300);
        push(step);
        st.byTool.set(b.id, step);
        planCall(st, b);
      } else if (b.type === 'text' && b.text?.trim()) push({ ...base, id: `${e.uuid}:${n}`, kind: 'text', text: cut(b.text.trim(), STEP_TEXT) });
      else if (b.type === 'thinking' && b.thinking?.trim()) push({ ...base, id: `${e.uuid}:${n}`, kind: 'thinking', text: cut(b.thinking.trim(), STEP_TEXT) });
    });
  } else {
    for (const b of blocks) {
      if (b.type !== 'tool_result') continue;
      const step = st.byTool.get(b.tool_use_id);
      if (!step) continue;
      st.byTool.delete(b.tool_use_id);
      step.result = cut(resultText(b.content), STEP_TEXT);
      step.state = b.is_error ? 'error' : 'done';
      step.ended = e.timestamp || null;
      const created = step.name === 'TaskCreate' && !b.is_error && /#(\d+)/.exec(step.result)?.[1];
      if (created) st.items.set(created, { id: created, subject: step.subject || '#' + created, status: 'pending' });
    }
  }
}

/** The agent's steps and plan, read on from where the last reading of its transcript stopped. */
async function stepsOf(a, agentId = '') {
  const file = await sessions.subagentFile(a.sessionId, agentId || a.id);
  if (!file) return null;
  let r = readers.get(file);
  if (r) readers.delete(file); // used last: kept longest
  else r = { offset: 0, rest: '', decoder: new StringDecoder('utf8'), st: { steps: [], byTool: new Map(), items: new Map(), current: null, requests: new Set(), earlier: 0 } };
  readers.set(file, r);
  if (readers.size > 40) readers.delete(readers.keys().next().value);
  let fh;
  try {
    fh = await fsp.open(file, 'r');
    const { size } = await fh.stat();
    while (r.offset < size) {
      const buf = Buffer.alloc(Math.min(CHUNK, size - r.offset));
      const { bytesRead } = await fh.read(buf, 0, buf.length, r.offset);
      if (!bytesRead) break;
      r.offset += bytesRead;
      const lines = (r.rest + r.decoder.write(buf.subarray(0, bytesRead))).split('\n');
      r.rest = lines.pop();
      for (const line of lines) addLine(r.st, line);
    }
  } catch {
    // what was read so far
  } finally {
    await fh?.close();
  }
  const st = r.st, steps = st.steps.slice(-MAX_READ_STEPS);
  return { steps, items: [...st.items.values()], requests: st.requests.size, earlier: st.earlier + st.steps.length - steps.length };
}

/** An agent by its task id. */
const get = (id) => agents.get(id) || null;

/** Running agents (and finished ones with `all`), of one project folder when `cwd` is given. */
function list({ cwd = null, all = false } = {}) {
  prune();
  return [...agents.values()]
    .filter((a) => (!cwd || a.cwd === cwd) && (all || !a.ended))
    .sort((x, y) => y.started - x.started);
}

module.exports = { onEvent, onRunEnd, list, get, spendOf, stepsOf };
