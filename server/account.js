'use strict';
/**
 * The account Claude Code works under: who is signed in, signing in and signing out. All of it is
 * the CLI's own `claude auth status | login | logout`: the browser talks to the CLI (it listens on
 * localhost for the answer) and the CLI keeps the credentials (the macOS Keychain), so no password
 * or token passes through here.
 *
 * - status(opts) -> { loggedIn, email, org, plan, method }; the last answer serves for a while
 *   (`fresh` asks again). A CLI that can't be asked rejects: that is not "signed out".
 * - login(opts) -> { done, code(text), cancel() }: the CLI opens the browser itself; onUrl gets the
 *   address it prints for a browser that didn't open — that page shows a code, code() hands it over;
 *   onProblem gets what is wrong with a code the CLI wants once more. `done` resolves to the new
 *   status, or to null when cancelled.
 * - logout(opts) -> the status after it.
 *
 * The account is the machine's (of the CLI's config folder), not the window's: the terminal and
 * every other window work under it too. opts: { claudeBin, env }.
 */
const os = require('os');
const { spawn } = require('child_process');

const STATUS_TTL_MS = 30000;
const STATUS_TIMEOUT_MS = 15000;
const PROBLEM_MS = 1000; // a complaint it goes on after, not the one it ends with
const LOGIN_FLAGS = { claudeai: '--claudeai', console: '--console', sso: '--sso' };

let last = null;   // { at, info }
let asking = null; // the status being asked for

/** Runs `claude auth …`; resolves to { code, out, err }, rejects if it can't start or hangs. */
function run({ claudeBin, env }, args, timeoutMs) {
  return new Promise((resolve, reject) => {
    const child = spawn(claudeBin, ['auth', ...args], { cwd: os.homedir(), env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    const timer = setTimeout(() => { child.kill(); reject(new Error('The CLI did not answer')); }, timeoutMs);
    child.stdout.setEncoding('utf8').on('data', (s) => { out += s; });
    child.stderr.setEncoding('utf8').on('data', (s) => { err += s; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

/** The last thing the CLI said, without colours: the reason of a failure. */
const lastLine = (...texts) => texts.map((s) => s.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim()).filter(Boolean).pop()?.split('\n').pop().trim() || '';

/** "max_5x" -> "Max 5x". */
const planName = (s) => (s ? String(s).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()) : '');

async function ask(opts) {
  // Signed out it exits with 1, the JSON is there all the same.
  const { out, err } = await run(opts, ['status', '--json'], STATUS_TIMEOUT_MS);
  let d;
  try { d = JSON.parse(out); } catch { throw new Error(lastLine(out, err) || 'The CLI did not answer'); }
  if (typeof d.loggedIn !== 'boolean') throw new Error('The CLI did not answer');
  return {
    loggedIn: d.loggedIn,
    email: d.email || '',
    org: d.orgName || '',
    plan: planName(d.planTier || d.subscriptionType),
    method: d.authMethod || '',
  };
}

function status(opts, { fresh = false } = {}) {
  if (!fresh && last && Date.now() - last.at < STATUS_TTL_MS) return Promise.resolve(last.info);
  if (asking && !fresh) return asking;
  const mine = ask(opts).then((info) => {
    if (asking === mine) last = { at: Date.now(), info }; // an older answer doesn't replace a newer one
    return info;
  }).finally(() => { if (asking === mine) asking = null; });
  asking = mine;
  return mine;
}

/** @param {object} o { kind: 'claudeai' (a subscription) | 'console' (API billing) | 'sso', onUrl, onProblem } */
function login(opts, { kind = 'claudeai', onUrl = () => {}, onProblem = () => {} } = {}) {
  const child = spawn(opts.claudeBin, ['auth', 'login', LOGIN_FLAGS[kind] || LOGIN_FLAGS.claudeai], { cwd: os.homedir(), env: opts.env, stdio: ['pipe', 'pipe', 'pipe'] });
  let out = '', err = '', url = '', cancelled = false, problem = null;
  child.stdin.on('error', () => {}); // it has just ended
  child.stdout.setEncoding('utf8').on('data', (s) => {
    out += s;
    const m = !url && /(https:\/\/\S+)\s/.exec(out);
    if (m) onUrl(url = m[1]);
  });
  child.stderr.setEncoding('utf8').on('data', (s) => {
    err += s;
    clearTimeout(problem);
    problem = setTimeout(() => onProblem(lastLine(err)), PROBLEM_MS);
  });
  const done = new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => {
      clearTimeout(problem);
      if (cancelled) return resolve(null); // interrupted it exits with 0 as well
      if (code) return reject(new Error(lastLine(out, err).replace(/^(Couldn't log in|Login failed): /, '') || `claude auth login: ${code}`));
      status(opts, { fresh: true }).then(resolve, reject);
    });
  });
  return {
    done,
    code(text) { child.stdin.write(text.trim() + '\n'); },
    cancel() { cancelled = true; child.kill('SIGINT'); },
  };
}

async function logout(opts) {
  const { code, out, err } = await run(opts, ['logout'], 30000);
  if (code) throw new Error(lastLine(out, err) || `claude auth logout: ${code}`);
  return status(opts, { fresh: true });
}

module.exports = { status, login, logout };
