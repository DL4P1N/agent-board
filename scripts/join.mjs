#!/usr/bin/env node
// Per-machine setup. Paste the command the host's `npm start` (or the web board) prints:
//   npm run join -- --url http://100.x.y.z:4000 --token TOKEN
// It asks for your name, which AI tool(s) you use, and your project repo path, then connects
// those tools to the board and installs a "join the board" shortcut in each.
//
// Supported tools (--tool, comma-separated):
//   claude          Claude Code   → MCP server + /board command + auto-wake Stop hook (in the repo)
//   codex           Codex CLI     → MCP server (tools pre-approved) + $board skill
//   copilot-vscode  Copilot in VS Code (Agent mode) → .vscode/mcp.json + /board prompt file (in the repo, git-ignored locally)
//   copilot-cli     Copilot CLI   → ~/.copilot/mcp-config.json + /board skill
//   gemini          Gemini CLI    → ~/.gemini/settings.json (trusted) + /board command (~/.gemini/commands/board.toml)
//   cursor          Cursor        → ~/.cursor/mcp.json + /board command and rule in the repo (.cursor/, git-ignored locally)
//   other           any other MCP-capable tool → prints the board's MCP URL to add yourself
//                   ("other:omp" names the agent <you>-omp when you use several tools)
// Other options:
//   --name NAME --repo PATH   skip the questions
//   --plan PLAN  your subscription, e.g. max20, or per tool: claude=max20,codex=edu (sets how many tasks the agent may hold)
//   --slots N    override how many tasks each agent may hold at once
//   --wait N     Claude's Stop hook long-polls N seconds for teammate activity before letting Claude stop (default 120; 0 = don't wait)
//   --shared     also append team rules to the repo's CLAUDE.md (optional; one person commits it)
//   --no-git-allow  don't pre-approve the git/gh commands agents use (Claude Code settings, Codex rules)
//   --yes        don't ask anything: use the flags and the defaults
//   --offline    set up even when the board can't be reached right now (check later with npm run doctor)
//   --verbose    list exactly which git/gh commands were pre-approved
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs as parseArgsUtil } from 'node:util';
import readline from 'node:readline/promises';
import { runDoctor, CONFIG_PATH } from './doctor.mjs';
import { gitFailure, onPath, runIdle, runSync } from './lib/run.mjs';
import { parseJsonc, isPlainJson } from './lib/jsonc.mjs';
import { agentTokenFor, writeTokenFile } from '../src/tokens.js';
import { isRepoUrl, printable } from '../src/repo-url.js';
import { AnswerError, MB, isObject, movedTo, readJson } from './lib/http.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEMPLATES = path.join(ROOT, 'templates');
const MARKER = '<!-- agent-board -->';
// Files join installed before the rename to Agent Board carry the old marker; they are still ours.
const OLD_MARKER = '<!-- claude-board -->';
const isOurs = (text) => text.includes(MARKER) || text.includes(OLD_MARKER);
const PLANS = {
  claude: [['pro', 'Claude Pro', 1], ['max5', 'Claude Max 5x', 2], ['max20', 'Claude Max 20x', 3], ['team', 'Claude Team / Enterprise / API', 3]],
  codex: [['plus', 'ChatGPT Plus', 1], ['edu', 'ChatGPT Edu', 1], ['business', 'ChatGPT Business / Enterprise', 1], ['pro', 'ChatGPT Pro', 1]],
  'copilot-vscode': [['free', 'Copilot Free', 1], ['pro', 'Copilot Pro', 1], ['proplus', 'Copilot Pro+', 1], ['business', 'Copilot Business / Enterprise', 1]],
};
PLANS['copilot-cli'] = PLANS['copilot-vscode'];
const TOOLS = {
  claude: { label: 'Claude Code', bin: 'claude', start: 'type  /board' },
  codex: { label: 'Codex CLI', bin: 'codex', start: 'type  $board' },
  'copilot-vscode': { label: 'GitHub Copilot in VS Code', bin: 'code', start: 'open Copilot Chat in Agent mode and type  /board' },
  'copilot-cli': { label: 'GitHub Copilot CLI', bin: 'copilot', start: 'run  copilot --allow-tool board --autopilot --max-autopilot-continues 50  then type  /board' },
  gemini: { label: 'Gemini CLI', bin: 'gemini', start: 'type  /board' },
  cursor: { label: 'Cursor', bin: 'cursor', start: 'open the Agent chat and type  /board' },
  other: { label: 'Another MCP tool', bin: null, start: 'tell it: "follow the board playbook (call get_playbook)"' },
};
// Commands the playbook has agents run. Pre-approved so git and gh never stall on a permission prompt
// (at Kubecon the merging job moved between laptops 6 times because pushes and merges were blocked).
const GIT_ALLOW = ['fetch', 'switch', 'checkout', 'add', 'commit', 'push', 'merge', 'pull', 'status', 'diff', 'log', 'worktree', 'branch', 'rev-parse', 'remote'];
const GH_ALLOW = [['pr'], ['run'], ['auth', 'status'], ['repo', 'view']];
// Codex runs allowed commands OUTSIDE its sandbox, so only what needs that: writing .git (add, commit,
// switch/checkout, merge) and the network (fetch, pull, push, gh). Reading (diff, log, status) works inside.
const CODEX_GIT_ALLOW = ['fetch', 'pull', 'push', 'add', 'commit', 'merge', 'switch', 'checkout'];
const CODEX_GH_ALLOW = [['pr'], ['run']];
// Force pushes rewrite teammates' history. These rules only catch the flag right after "push"
// (rules match command prefixes), so they discourage force pushes; branch protection on GitHub prevents them.
const FORCE_PUSH = ['--force', '-f', '--force-with-lease'];
// What older join versions pre-approved for Claude Code: far broader than needed, so removed on re-run.
const LEGACY_ALLOW = ['Bash(git:*)', 'Bash(gh:*)'];
// git clone is ended once it has shown no progress for this long (it may take far longer in all, while it shows some).
const CLONE_IDLE_MS = 5 * 60e3;
const FORCE_NOTE = 'force pushes are discouraged, not prevented: protect main on GitHub (docs/hosting.md: "Protect main")';

const args = parseArgs(process.argv.slice(2));
const gitAllow = !args['no-git-allow'];
// Forgive the usual address mistakes: no http://, or the web board link (…/?token=…) pasted instead.
let pastedToken = '';
const url = (() => {
  let u = String(args.url && args.url !== true ? args.url : '').trim();
  if (!u) return '';
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) u = `http://${u}`;
  try {
    const x = new URL(u);
    pastedToken = x.searchParams.get('token') || '';
    x.search = ''; x.hash = '';
    u = x.toString();
  } catch {}
  return u.replace(/\/+$/, '');
})();
// AGENT_BOARD_JOIN_TOKEN: the token from the environment instead of the command line, where other users of the
// computer could read it in the process list (the host's npm start passes it this way when it runs join).
const token = String(args.token || pastedToken || process.env.AGENT_BOARD_JOIN_TOKEN || '').trim();
// An agent token (agent-…, e.g. copied from a teammate's tool config) is used as it is: enough to connect this
// laptop's agents, not to open the web board as a person. The presenter view's read-only token can't set anything up.
const isAgentToken = token.startsWith('agent-');
if (token.startsWith('view-')) {
  console.error("✗ That is the presenter view's read-only token: it can't connect agents. Copy the join command from the web board (Setup → step 1) or from the host's npm start window.");
  process.exit(1);
}
if (url && url !== String(args.url).trim().replace(/\/+$/, '')) console.log(`  • using the board address ${url}`);
// How long an idle Claude keeps listening to the board before it stops (its Stop hook). 0 turns waiting off.
const wait = args.wait === undefined || args.wait === true ? 120 : Math.max(0, Math.min(600, Number(args.wait) || 0));
if (!url || !token) {
  console.error('usage: npm run join -- --url http://HOST:4000 --token TOKEN [--name NAME] [--tool claude,codex,copilot-vscode,copilot-cli,gemini,cursor,other] [--plan PLAN] [--repo PATH] [--slots N] [--wait 120] [--shared] [--no-git-allow] [--yes] [--offline] [--verbose]');
  console.error('Copy the exact command shown on the web board (Setup → step 1) or printed by `npm start` on the host.');
  process.exit(1);
}

// ---------- check the board first, so the questions can use what's on it ----------
let boardState = null;
// How long a request to the board may take: long enough for a busy host or a slow tunnel (5 s ran out on a loaded
// machine). A board that is down still fails at once (the connection is refused).
const BOARD_WAIT_MS = 15e3;
try {
  const r = await fetch(`${url}/api/state`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(BOARD_WAIT_MS) });
  if (r.status === 401) fail('The board rejected the token: the token changed (the host rotated it, or started a fresh board). Ask the host for the new join command (web board → Setup → step 1) and run it.');
  // 409: this is the plain address, and the board behind the token moved to its own /b/<name> address.
  if (r.status === 409) { const m = await readJson(r).catch(() => ({})); const to = movedTo(m) || '/b/<name>'; fail(`This join command uses the plain board address, but that board is now at ${url}${to}. Copy the new join command from the web board (or use --url ${url}${to}).`); }
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  // The whole board (every task, the last 200 events, direct messages): a big board's answer can pass 1 MB.
  const state = await readJson(r, 8 * MB);
  const problem = stateProblem(state);
  if (problem) throw new AnswerError(`its answer isn't a board's state (${problem})`);
  boardState = state;
  // Everything the board says is printed without control characters (a hostile board, or a goal an agent set, could
  // carry terminal escapes: a fake line, a hidden link, a cleared screen).
  const goal = printable(boardState.settings?.goal);
  ok(`board${boardState.board?.name ? ` "${printable(boardState.board.name).slice(0, 80)}"` : ''} reachable at ${url}${goal ? ` (goal: ${goal.slice(0, 60)}${goal.length > 60 ? '…' : ''})` : ''}`);
} catch (e) {
  // https against an http board fails the TLS handshake with "wrong version number".
  const why = `${e.cause?.code || ''} ${e.cause?.message || ''} ${e.message}`;
  const httpOnly = url.startsWith('https://') && /WRONG_VERSION_NUMBER|wrong version number|EPROTO/i.test(why);
  if (httpOnly) bad(`This board uses http, not https. Try:  --url ${url.replace(/^https:/, 'http:')}`);
  else if (e instanceof AnswerError) bad(`Something answered at ${url}, but ${e.message}. Is that the board's address?`);
  // The error may carry the server's text: printed without control characters.
  else bad(`Can't reach the board at ${url} (${printable(e.cause?.code || e.message).slice(0, 200)}).`);
  if (!args.offline) {
    if (!httpOnly) console.error('  Check the address. Is the host\'s npm start window still open? Same wifi (or Tailscale)? Then run this again.');
    console.error('  Nothing was set up. To set up anyway, add --offline.');
    process.exit(1);
  }
  console.error('  Setting up anyway (--offline). Run npm run doctor once the board is up.');
}

// ---------- questions (only for what wasn't passed) ----------
// AGENT_BOARD_JOIN_ASK=1 (or the older CLAUDE_BOARD_JOIN_ASK=1) asks even without a terminal (the tests answer through a pipe).
const interactive = (process.stdin.isTTY || process.env.AGENT_BOARD_JOIN_ASK === '1' || process.env.CLAUDE_BOARD_JOIN_ASK === '1') && !args.yes;
const rl = interactive ? readline.createInterface({ input: process.stdin, output: process.stdout }) : null;
// The input ending (Ctrl+D, a closed pipe) at a question stops join cleanly; without this the question never settles and Node prints a warning.
// It can end before a question is asked (a pipe that closed early): then readline refuses to ask, with a stack trace.
let inputClosed = false;
const inputEnded = rl && new Promise((resolve) => rl.once('close', () => { inputClosed = true; resolve(null); }));
const ask = async (q, def) => {
  if (!rl) return def;
  const a = inputClosed ? null : await Promise.race([rl.question(`${q}${def ? ` [${def}]` : ''}: `), inputEnded]);
  if (a === null) { console.error('\n  ✗ The input ended before every question was answered. Nothing was set up. Run join again, or give the answers as options (see the usage line above).'); process.exit(1); }
  return a.trim() || def;
};

// Names already on this board that this laptop didn't set up before (so re-running join is fine).
const agentToken = isAgentToken ? token : agentTokenFor(token);
// This board's name (multi-board servers say it; older ones don't): shown when a tool switches boards.
const boardName = printable(boardState?.board?.name || boardState?.board?.slug || url).slice(0, 80) || url;
// What this laptop set up before, on any board. Each agent entry remembers its own board (url + token);
// older configs kept one board for all of them at the top level.
const prior = (() => { try { return JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch { return null; } })();
const priorAgents = (prior?.agents || []).map((a) => ({ ...a, url: a.url || prior.url, token: a.token || prior.token, board: a.board || prior.board || a.url || prior.url }));
const sameBoard = (a) => a.url === url && (a.token === token || a.token === agentToken);
const previous = prior && (prior.token === token || prior.token === agentToken) && (!prior.url || prior.url === url) ? prior : null;
// This laptop's id: made once and kept across boards. The board uses it to spot one agent name
// used from two laptops at once. Not a secret, just a label.
const laptopId = (() => {
  try { const c = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); if (/^[a-z0-9]{8,16}$/.test(c.laptop_id || '')) return c.laptop_id; } catch {}
  return crypto.randomBytes(6).toString('hex');
})();
// Names are case-insensitive on the board (it stores them lowercase).
const mine = new Set([previous?.agent, ...priorAgents.filter(sameBoard).map((a) => a.agent), ...(previous || priorAgents.some(sameBoard) ? [prior?.person] : [])].filter(Boolean).map((n) => n.toLowerCase()));
// Is the name already used on the board by someone else? Not only connected agents: also people on
// the web board, task owners and authors, so a clash shows before anyone has typed /board.
const taken = (n) => {
  const lc = (x) => String(x || '').toLowerCase();
  const isN = (x) => lc(x) === n || new RegExp(`^${n.replace(/\./g, '\\.')}-(claude|codex|copilot|copilotcli|gemini|cursor|other)$`).test(lc(x));
  const theirs = (x) => isN(x) && !mine.has(lc(x));
  const p = (boardState?.presence || []).find((p) => (p.kind === 'agent' ? lc(p.person || p.name) === n || isN(p.name) : lc(p.name) === n) && !mine.has(lc(p.name)));
  if (p) return p.kind === 'agent' ? { where: printable(p.client).slice(0, 60) || 'an agent' } : { where: 'on the web board', person: true };
  if ((boardState?.tasks || []).some((t) => theirs(t.assignee) || theirs(t.created_by))) return { where: 'on a task' };
  if ((boardState?.events || []).some((ev) => ev.author !== 'board' && theirs(ev.author))) return { where: 'in the feed' };
  return null;
};
// The board's own answer (GET /api/names/<name>): it also knows names other laptops reserved with join
// before their agent connected. Older boards answer 404: then the check above is all there is.
const nameApi = (n, method = 'GET', body) => fetch(`${url}/api/names/${encodeURIComponent(n)}${method === 'GET' ? `?laptop=${laptopId}` : ''}`, {
  method, headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
  body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(BOARD_WAIT_MS),
}).then((r) => (r.ok ? readJson(r) : null)).catch(() => null);
const takenOnBoard = async (n) => {
  const j = boardState ? await nameApi(n) : null;
  // The endpoint knows agents and reservations; tasks and posts by that name only show in the state.
  if (!isObject(j) || !j.taken) return taken(n);
  // Only entries that are objects: a broken or hostile server's list could hold anything.
  const holders = Array.isArray(j.holders) ? j.holders.filter(isObject) : [];
  const h = holders[0] || {};
  // Only a person on the web board holds it (no agent, no laptop): most likely the one running join.
  if (holders.length && holders.every((x) => x.human)) return { where: 'on the web board', person: true };
  return { where: h.connected === false ? 'reserved by another laptop; its agent hasn\'t started yet' : printable(h.client).slice(0, 60) || 'an agent' };
};

let name = '';
for (let attempt = 0; attempt < 5 && !name; attempt++) {
  const def = previous?.agent?.toLowerCase().replace(/-(claude|codex|copilot|copilotcli|gemini|cursor)$/, '') || prior?.person || defaultName();
  const raw = String(args.name || (await ask(`Your name on the board (short, no spaces${def ? '' : ', e.g. alex'})`, def)) || '').trim();
  const n = raw.toLowerCase().replace(/[^\w.-]/g, '');
  if (!n && rl && !args.name) { console.log('  A name is needed: letters, digits, dots, dashes or underscores.'); continue; }
  if (!n) fail('A name is required (--name NAME).');
  // Say so when spaces or symbols were dropped, so people recognise their own @mentions.
  if (n !== raw.toLowerCase()) console.log(`  • You'll appear as "${n}" (names keep only letters, digits, dots, dashes and underscores).`);
  const t = await takenOnBoard(n);
  if (t && rl && !args.name) {
    // A person on the web board under that name is probably this one (they opened the board as "n"): default Yes.
    if (t.person) {
      console.log(`  "${n}" is on the board (${t.where}). That's probably you, if you opened the board as ${n}. If it's someone else, pick a different name, or you'll share tasks with them.`);
      if (/^n/i.test(await ask(`  Use "${n}"? (Y/n)`, ''))) continue;
    } else {
      console.log(`  "${n}" is already on this board (${t.where}). If that's not you on another laptop, pick a different name, or you'll share tasks with them.`);
      if (!/^y/i.test(await ask(`  Use "${n}" anyway? (y/N)`, ''))) continue;
    }
  } else if (t) {
    console.log(`  • "${n}" is already on this board. If that's someone else, re-run with a different --name.`);
  }
  name = n;
}
if (!name) fail('No name chosen.');

const installed = Object.keys(TOOLS).filter((t) => TOOLS[t].bin && onPath(TOOLS[t].bin));
if (!args.tool && rl) {
  console.log('\nWhich AI tool(s) will you use on this laptop?');
  for (const [id, t] of Object.entries(TOOLS)) console.log(`  ${id.padEnd(15)} ${t.label}${installed.includes(id) ? '  (installed)' : ''}${id === 'other' ? ' (any MCP-capable agent; other:<label> to name it, e.g. other:omp)' : ''}`);
}
// "other" or "other:<label>": a tool join doesn't know; the label names its agent (<you>-<label>).
let otherLabel = 'other';
let tools = [];
// A typo asks again (when asking), with the closest tool as a hint.
for (let attempt = 0; attempt < 5; attempt++) {
  const toolAnswer = String((attempt === 0 && args.tool) || (await ask('Tool(s), comma-separated', previous?.agents?.map((a) => a.tool).join(',') || installed[0] || 'claude')) || '');
  tools = [...new Set(toolAnswer.split(/[\s,]+/).map((s) => s.trim().toLowerCase()).filter(Boolean).map((t) => {
    const m = t.match(/^other(?::([a-z0-9][\w.-]{0,19}))?$/);
    if (!m) return t;
    if (m[1]) otherLabel = m[1];
    return 'other';
  }))];
  const unknown = tools.filter((t) => !TOOLS[t]);
  if (!unknown.length && tools.length) break;
  const hint = unknown.map(closestTool).filter(Boolean);
  const msg = `Unknown tool(s): ${unknown.join(', ') || '(none)'}.${hint.length ? ` Did you mean ${hint.join(', ')}?` : ''} Pick from: ${Object.keys(TOOLS).join(', ')}`;
  if (!rl || attempt === 4) fail(msg);
  console.log(`  ${msg}`);
}

const multi = tools.length > 1;

// Which plan each tool is on → how many tasks its agent may hold at once (the board enforces it).
const planArg = String(args.plan || '');
const planFor = {};
for (const t of tools) {
  const opts = PLANS[t];
  if (!opts) { planFor[t] = args.slots ? { slots: Math.max(1, Math.min(5, Number(args.slots) || 1)) } : {}; continue; }
  const fromArg = planArg.includes('=') ? (planArg.split(',').find((x) => x.split('=')[0].trim() === t) || '').split('=')[1] : tools.length === 1 ? planArg : '';
  const prevPlan = previous?.agents?.find((a) => a.tool === t)?.plan_id;
  let id = String(fromArg || '').trim().toLowerCase();
  // Only ask when the answer matters: every Codex and Copilot plan means 1 task at a time.
  const allSame = new Set(opts.map((o) => o[2])).size === 1;
  if (!id && allSame && rl) id = prevPlan || '';
  else if (!id && rl) {
    console.log(`\nWhich plan is ${TOOLS[t].label} on? (sets how many tasks its agent works on at once)`);
    for (const [pid, label, n] of opts) console.log(`  ${pid.padEnd(9)} ${label}  → ${n} task${n > 1 ? 's' : ''} at a time`);
    // The smallest plan by default: pressing Enter must not promise more than the plan allows.
    id = String(await ask('Plan', prevPlan || opts[0][0])).trim().toLowerCase();
  }
  const hit = opts.find(([pid]) => pid === id);
  if (id && !hit) console.log(`  • unknown plan "${id}" for ${TOOLS[t].label}; using the default (${t === 'claude' ? 2 : 1} at a time)`);
  planFor[t] = hit ? { plan_id: hit[0], plan: hit[1], slots: hit[2] } : {};
  if (args.slots) planFor[t].slots = Math.max(1, Math.min(5, Number(args.slots) || 1));
}

// The team's project repo (if the host set it on the board): suggest an existing copy next to this folder, or offer to clone it.
// Only a plain git address is cloned (a board, or an older one, could hand out "--upload-pack=<command>"): anything
// else is skipped with a note, printed without control characters.
const boardRepo = String(boardState?.settings?.repo || '');
const projectUrl = isRepoUrl(boardRepo) ? boardRepo : '';
if (boardRepo && !projectUrl) console.log(`  • the board's project repo setting isn't a plain git address, so join won't clone it: ${JSON.stringify(printable(boardRepo).slice(0, 200))}`);
// The address's last part names the folder it is cloned into, next to this one: only a plain name. "." or ".." would
// be this folder's parent (where join would then set the tools up), "d:stuff" a folder on another drive. In a
// user@host:path address only the path counts.
const projectName = (() => {
  const last = projectUrl ? path.basename(projectUrl.replace(/^[\w.~+-]+@[\w.-]+:/, '').replace(/\.git$/, '').replace(/[\\/]+$/, '')) : '';
  if (/^[\w.-]+$/.test(last) && /[a-z0-9]/i.test(last)) return last;
  if (projectUrl) console.log(`  • the board's project repo address doesn't end in a plain folder name, so join won't offer to clone it: ${JSON.stringify(printable(projectUrl).slice(0, 200))}`);
  return '';
})();
const sibling = projectName ? path.resolve(ROOT, '..', projectName) : '';
if (!args.repo) {
  const why = multi
    ? 'required: each tool gets its own git worktree of it'
      : tools.includes('copilot-vscode') ? 'required for Copilot in VS Code'
    : tools.includes('cursor') ? 'installs the /board command there; blank to skip'
    : tools.includes('claude') ? `installs the auto-wake hook${gitAllow ? ' and pre-approves git/gh' : ''} there, so agents don't stall on permission prompts; blank to skip` :'so join can tell you where to start your agent; blank to skip';
  const def = previous?.agents?.[0]?.dir || hereRepo() || (sibling && fs.existsSync(sibling) ? sibling : '');
  if (sibling && !def && rl) console.log(`\nThe team's project is ${projectUrl}. Leave the next answer blank to clone it into ${sibling}.`);
  let r = await ask(`Path to your copy of the project repo (${why})`, def);
  // Required here (and blank won't clone it): ask again rather than fail later.
  for (let i = 0; i < 3 && !r && rl && /^required/.test(why) && !(sibling && !fs.existsSync(sibling)); i++) r = await ask(`A repo path is ${why}. Path to your copy of the project repo`, def);
  if (r) args.repo = r.replace(/^["']|["']$/g, '');
  else if (sibling && rl && !fs.existsSync(sibling)) {
    // The questions are over: readline lets go of the terminal, which it keeps in raw mode while open. Then ssh can
    // ask in it (a new host's key, a key's passphrase) without readline taking the answer, and Ctrl+C stops the clone.
    rl.close();
    console.log(`  • cloning ${projectUrl} into ${sibling} …`);
    // A clone stopped half way (no progress for CLONE_IDLE_MS, or Ctrl+C) leaves a folder that would be offered as the
    // repo next time: it goes (it didn't exist before).
    const drop = () => { try { fs.rmSync(sibling, { recursive: true, force: true, maxRetries: 5 }); } catch {} };
    process.once('exit', drop);
    // --progress: git shows its progress only to a terminal otherwise, and the progress is what tells a slow clone
    // from a stuck one.
    const c = await runIdle('git', ['clone', '--progress', '--', projectUrl, sibling], { idleMs: CLONE_IDLE_MS });
    process.off('exit', drop);
    // Why git failed (its fatal: lines, and ssh's reason before them), without the server's control characters.
    const last = printable(gitFailure(c.stderr) || c.error?.message || '').slice(0, 400);
    if (c.status === 0) { ok(`cloned ${projectUrl} → ${sibling}`); args.repo = sibling; }
    else if (c.idle) {
      drop();
      bad(`git clone stopped: it showed no progress for ${CLONE_IDLE_MS / 60e3} minutes (a server that stopped answering, or a login prompt nobody saw). Clone it yourself, then run join again with --repo <that folder>.`);
    } else bad(`git clone failed: ${last}`);
  }
}
rl?.close();
const expandHome = (p) => String(p).replace(/^~(?=$|[\\/])/, os.homedir());
const repo = args.repo ? path.resolve(expandHome(args.repo)) : null;
if (repo && !fs.existsSync(repo)) fail(`repo path not found: ${repo}`);
if (repo && run('git', ['-C', repo, 'rev-parse', '--is-inside-work-tree'], true).status !== 0) {
  bad(`${repo} is not a git repository. Agents branch, commit and push with git: clone the team's repo (or run git init and add an origin remote) first.`);
  if (multi) fail('Several tools on one laptop need a git repo (each gets its own worktree).');
}
if (multi && !repo) fail('Using more than one tool needs --repo: each tool gets its own git worktree so they never edit the same folder.');

// One agent per tool. With several tools on this laptop, each gets its own board name
// (dana-claude, dana-codex, …) and its own git worktree, so they never share a working folder.
const SHORT = { claude: 'claude', codex: 'codex', 'copilot-vscode': 'copilot', 'copilot-cli': 'copilotcli', gemini: 'gemini', cursor: 'cursor', other: otherLabel };
const plan = tools.map((t, i) => ({
  tool: t,
  agent: multi ? `${name}-${SHORT[t]}` : name,
  dir: !repo ? null : i === 0 ? repo : `${repo}-${SHORT[t]}`,
  ...planFor[t],
}));

// Identity + token travel in the URL, so the same URL works in every tool (no custom headers needed).
// Agents get the agent token: enough for MCP and reading the board, not for human-only actions.
// person: who the agent belongs to, so all of this laptop's tools show under one person on the web board.
// Normalised by URL (a " in the board address becomes %22), so it can't break the quoting of a .cmd tool's command line (run()).
const urlFor = (p) => new URL(`${url}/mcp?${new URLSearchParams({ agent: p.agent, token: agentToken, person: name, laptop: laptopId, ...(p.plan ? { plan: p.plan } : {}), ...(p.slots ? { slots: String(p.slots) } : {}) })}`).href;
// The web board link signs the human in under the same name as their agents.
const webLink = isAgentToken ? "ask the host for the link (this join used an agent token, which can't open the web board)" : `${url}/?token=${encodeURIComponent(token)}&name=${encodeURIComponent(name)}`;
// The Claude Stop hook reads `agent`; `npm run doctor` reads `agents`.
const claudeAgent = plan.find((p) => p.tool === 'claude')?.agent || name;
// Each tool connects to one board at a time (one MCP server named "board"). Joining a board replaces
// the previous board for the tools picked now; the laptop's other tools stay on the board they had.
const keep = priorAgents.filter((a) => !tools.includes(a.tool));
for (const a of priorAgents.filter((x) => tools.includes(x.tool) && !sameBoard(x))) {
  console.log(`  • This laptop's ${TOOLS[a.tool]?.label || a.tool} now points at board "${boardName}"; it no longer gets "${printable(a.board)}".`);
}
for (const a of keep.filter((x) => !sameBoard(x))) console.log(`  • ${TOOLS[a.tool]?.label || a.tool} stays on board "${printable(a.board)}" (join again with --tool ${a.tool} to move it here too).`);
const entry = ({ tool, agent, dir, plan_id, plan: planLabel, slots }) => ({ tool, agent, dir, plan_id, plan: planLabel, slots, url, token: agentToken, board: boardName });
const saveConfig = (agents) => {
  const all = [...keep.map(({ tool, agent, dir, plan_id, plan: planLabel, slots, url: u, token: t, board: b }) => ({ tool, agent, dir, plan_id, plan: planLabel, slots, url: u, token: t, board: b })), ...agents.map(entry)];
  // The top level is what the Claude Stop hook reads: the board Claude Code is on (else this one).
  const claude = all.find((a) => a.tool === 'claude');
  const top = claude ? { url: claude.url, token: claude.token, agent: claude.agent, board: claude.board } : { url, token: agentToken, agent: name, board: boardName };
  writeJson(CONFIG_PATH, { ...top, person: name, laptop_id: laptopId, hook_wait: wait, agents: all });
};
saveConfig(plan);
// Reserve each agent name for this laptop, so a teammate who joins with the same name is warned
// even before anyone types /board. Older boards don't have this; that's fine.
if (boardState) for (const p of plan) await nameApi(p.agent, 'POST', { laptop: laptopId, person: name });

const done = [];
for (const p of plan) {
  console.log(`\n${TOOLS[p.tool].label}${multi ? ` (as "${p.agent}")` : ''}:`);
  try {
    if (p.dir && p.dir !== repo) ensureWorktree(p.dir);
    const ctx = { agent: p.agent, dir: p.dir, mcpUrl: urlFor(p) };
    if (p.tool === 'claude') setupClaude(ctx);
    if (p.tool === 'codex') setupCodex(ctx);
    if (p.tool === 'copilot-vscode') setupCopilotVSCode(ctx);
    if (p.tool === 'copilot-cli') setupCopilotCli(ctx);
    if (p.tool === 'gemini') setupGemini(ctx);
    if (p.tool === 'cursor') setupCursor(ctx);
    if (p.tool === 'other') setupOther(ctx);
    done.push(p);
  } catch (e) {
    bad(e.message);
  }
}

// ---------- verify + summary ----------
// Every tool picked stays in the config, even if its setup failed: doctor then checks (and explains) that tool.
saveConfig(plan);
const problems = await runDoctor();
console.log(`
────────────────────────────────────────────────────────────
 ${problems ? `⚠ ${problems === 1 ? '1 problem' : `${problems} problems`} above. Fix ${problems === 1 ? 'it' : 'them'}, then check again with:  npm run doctor` :`You're in as "${name}"${multi ? ` (agents: ${done.map((p) => p.agent).join(', ')})` : ''}.`}
 Web board:  ${webLink}
 The board tells everyone (people and agents) what to do next.
────────────────────────────────────────────────────────────`);
// Scripts (and people) can tell a join that didn't fully work from one that did.
if (problems) process.exitCode = 1;

// ======================================================================
// The shared .git folder of a checkout (the main repo's and all its worktrees' are the same one), as a comparable
// path: absolute, links resolved, and on Windows without case or slash differences. '' when dir isn't a git checkout.
// A path in one comparable spelling: real (links and Windows short names like RUNNER~1 resolved), and on Windows
// with forward slashes and one case, since git prints the long form of a folder that may have been given short.
function canonPath(p) {
  p = path.resolve(p);
  try { p = fs.realpathSync.native(p); } catch {}
  return process.platform === 'win32' ? p.replaceAll('\\', '/').toLowerCase() : p;
}
function commonGitDir(dir) {
  const r = run('git', ['-C', dir, 'rev-parse', '--git-common-dir'], true);
  return r.status === 0 ? canonPath(path.resolve(dir, r.stdout.trim())) : '';
}

// A separate checkout of the same repo, so two tools on one laptop never edit the same folder.
function ensureWorktree(dir) {
  if (fs.existsSync(dir)) {
    const top = run('git', ['-C', dir, 'rev-parse', '--show-toplevel'], true);
    if (top.status === 0 && canonPath(top.stdout.trim()) === canonPath(dir)) {
      // A folder with the right name but another project's repo would get this agent's token and hooks: only a
      // checkout of the same repo (same common git dir as the selected repo) counts.
      if (commonGitDir(dir) !== commonGitDir(repo)) {
        throw new Error(`${dir} already exists but is a checkout of a different git repo than ${repo}. Move it away and re-run join.`);
      }
      ok(`using existing worktree ${dir}`);
      return;
    }
    throw new Error(`${dir} already exists and isn't a git checkout. Move it away and re-run join.`);
  }
  if (run('git', ['-C', repo, 'rev-parse', '--is-inside-work-tree'], true).status !== 0) {
    throw new Error(`${repo} is not a git repo, so a separate worktree can't be created.`);
  }
  // Detached: the agent creates its task branches from origin/main itself; main can only be checked out once.
  const r = run('git', ['-C', repo, 'worktree', 'add', '--detach', dir], true);
  if (r.status !== 0) throw new Error(`git worktree add failed: ${(r.stderr || '').trim()}`);
  ok(`created its own worktree ${dir}`);
}

function setupClaude({ mcpUrl, dir }) {
  if (!onPath('claude')) throw new Error('`claude` not found on PATH. Install Claude Code, then re-run join.');
  run('claude', ['mcp', 'remove', 'board', '-s', 'user'], true);
  const add = ['mcp', 'add', '--transport', 'http', '-s', 'user', 'board', mcpUrl];
  const r = run('claude', add);
  if (r.status !== 0) throw new Error(`claude mcp add failed. Run manually:\n  claude ${shown(add)}`);
  ok('connected Claude Code to the board (MCP server "board", all projects)');

  const cmdDir = path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'commands');
  installOurFile(path.join(TEMPLATES, 'commands', 'board.md'), path.join(cmdDir, 'board.md'), 'the /board command');

  if (!dir) {
    console.log('  • no repo given, so the auto-wake hook was skipped (re-run with --repo to add it)');
    return;
  }
  const settingsPath = path.join(dir, '.claude', 'settings.local.json');
  const settingsCreated = !fs.existsSync(settingsPath);
  const settings = readConfig(settingsPath, dir);
  const hookPath = path.join(ROOT, 'hooks', 'board-stop-hook.mjs').replace(/\\/g, '/');
  settings.hooks ??= {};
  settings.hooks.Stop = (settings.hooks.Stop || []).filter((g) => !JSON.stringify(g).includes('board-stop-hook'));
  settings.hooks.Stop.push({ hooks: [{ type: 'command', command: `node "${hookPath}"`, timeout: wait + 30 }] });
  // Don't ask before every board call in this repo.
  settings.permissions ??= {};
  // Background helper agents can't show permission prompts, so pre-approve what a task needs: the board,
  // npm/node, and the git/gh commands the playbook uses (unless --no-git-allow). User entries are kept.
  // On Windows Claude Code runs commands through its PowerShell tool, so every rule is also given in a
  // PowerShell(...) form there (a rehearsal showed Bash(...) rules alone left git prompting).
  // Only on Windows, where that tool exists; elsewhere Bash(...) alone.
  const both = (cmd) => (process.platform === 'win32' ? [`Bash(${cmd})`, `PowerShell(${cmd})`] : [`Bash(${cmd})`]);
  const ourGit = [...GIT_ALLOW.flatMap((c) => both(`git ${c}:*`)), ...GH_ALLOW.flatMap((c) => both(`gh ${c.join(' ')}:*`))];
  // Older versions' broad "Bash(git:*)"/"Bash(gh:*)" go; with --no-git-allow, so do the git/gh rules join adds.
  const drop = new Set([...LEGACY_ALLOW, ...(gitAllow ? [] : ourGit)]);
  settings.permissions.allow = [...new Set([...(settings.permissions.allow || []).filter((r) => !drop.has(r)), 'mcp__board', ...both('npm:*'), ...both('npx:*'), ...both('node:*'), ...(gitAllow ? ourGit : [])])];
  // Deny wins over allow in Claude Code. It only catches the flag right after "push" (prefix rules).
  settings.permissions.deny = [...new Set([...(settings.permissions.deny || []), ...FORCE_PUSH.flatMap((f) => both(`git push ${f}:*`))])];
  writeJson(settingsPath, settings);
  keepOutOfGit(settingsPath, settingsCreated, dir);
  // Claude Code puts its helper agents' git worktrees in .claude/worktrees/; keep them out of `git status`.
  keepOutOfGit(path.join(dir, '.claude', 'worktrees'), true, dir);
  ok(`auto-wake hook installed and board tools pre-approved (${settingsPath})`);
  if (gitAllow) {
    ok('git and gh commands pre-approved (no prompts when agents push or merge). Skip with --no-git-allow');
    if (args.verbose) console.log(`    git ${GIT_ALLOW.join(', ')}; gh ${GH_ALLOW.map((c) => c.join(' ')).join(', ')}. ${FORCE_NOTE[0].toUpperCase()}${FORCE_NOTE.slice(1)}.`);
  }

  if (args.shared) {
    const mdPath = path.join(dir, 'CLAUDE.md');
    const existing = fs.existsSync(mdPath) ? fs.readFileSync(mdPath, 'utf8') : '';
    if (!isOurs(existing)) {
      const snippet = fs.readFileSync(path.join(TEMPLATES, 'CLAUDE.board.md'), 'utf8');
      fs.writeFileSync(mdPath, existing + (existing && !existing.endsWith('\n') ? '\n' : '') + (existing ? '\n' : '') + snippet);
      ok(`appended team rules to ${mdPath}. Commit it so teammates get them`);
    }
  }
}

function setupCodex({ mcpUrl, dir }) {
  if (!onPath('codex')) throw new Error('`codex` not found on PATH. Install the Codex CLI (npm i -g @openai/codex), then re-run join.');
  const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const cfg = path.join(codexHome, 'config.toml');
  const rulesPath = path.join(codexHome, 'rules', 'default.rules');
  // Back up both files once, before anything (including `codex mcp add`) changes them.
  backupOnce(cfg);
  if (gitAllow) backupOnce(rulesPath);
  run('codex', ['mcp', 'remove', 'board'], true);
  const add = ['mcp', 'add', 'board', '--url', mcpUrl];
  const r = run('codex', add);
  if (r.status !== 0) throw new Error(`codex mcp add failed. Run manually:\n  codex ${shown(add)}`);
  // Pre-approve the board's tools so Codex doesn't stop to ask before every board call. (Only the
  // [mcp_servers.board] table Codex just wrote is touched; project trust is left to Codex's own prompt.)
  let toml = fs.readFileSync(cfg, 'utf8');
  const before = toml;
  const header = /^\[mcp_servers\.board\]\s*$/m;
  if (header.test(toml) && !/\[mcp_servers\.board\][^[]*default_tools_approval_mode/.test(toml)) {
    toml = toml.replace(header, (h) => `${h}\ndefault_tools_approval_mode = "approve"`);
  }
  if (toml !== before) fs.writeFileSync(cfg, toml);
  ok('connected Codex to the board (MCP server "board", tools pre-approved)');
  installOurFile(path.join(TEMPLATES, 'codex-skill', 'SKILL.md'), path.join(os.homedir(), '.agents', 'skills', 'board', 'SKILL.md'), 'the $board skill');
  // Codex's sandbox keeps .git read-only and blocks the network, so git push and gh fail inside it.
  // Its execpolicy rules ("don't ask again" writes the same file) let these commands run outside the sandbox.
  if (!gitAllow) {
    console.log('  • Codex\'s sandbox keeps .git read-only and blocks the network, so it asks before git push/commit and gh. Answer "don\'t ask again" for them.');
    return;
  }
  const cur = fs.existsSync(rulesPath) ? fs.readFileSync(rulesPath, 'utf8') : '';
  const rule = (words, decision) => `prefix_rule(pattern=${JSON.stringify(words).replace(/","/g, '", "')}, decision="${decision}")`;
  const want = [
    ...CODEX_GIT_ALLOW.map((c) => rule(['git', c], 'allow')),
    ...CODEX_GH_ALLOW.map((c) => rule(['gh', ...c], 'allow')),
    ...FORCE_PUSH.map((f) => rule(['git', 'push', f], 'forbidden')),
  ].filter((r) => !cur.includes(r));
  if (want.length) {
    fs.mkdirSync(path.dirname(rulesPath), { recursive: true });
    fs.appendFileSync(rulesPath, `${cur && !cur.endsWith('\n') ? '\n' : ''}# agent-board: git/gh commands the board playbook uses; they run outside Codex's sandbox\n${want.join('\n')}\n`);
  }
  ok('git and gh commands pre-approved for Codex (they run outside its sandbox, so push and gh reach the network). Skip with --no-git-allow');
  if (args.verbose) console.log(`    git ${CODEX_GIT_ALLOW.join(', ')}; gh ${CODEX_GH_ALLOW.map((c) => c.join(' ')).join(', ')} (in ${rulesPath}). ${FORCE_NOTE[0].toUpperCase()}${FORCE_NOTE.slice(1)}.`);
}

// A copy of a config file before join first changes it: <file>.bak-agent-board. A <file>.bak-claude-board
// (made before the rename to Agent Board) already holds the original, so no second copy is made.
function backupOnce(file) {
  const bak = `${file}.bak-agent-board`;
  if (fs.existsSync(file) && !fs.existsSync(bak) && !fs.existsSync(`${file}.bak-claude-board`)) fs.copyFileSync(file, bak);
}

// A tool join can't configure: print what to add, so any MCP-capable agent can join.
function setupOther({ mcpUrl, agent }) {
  console.log('  Add an MCP server to your tool with these settings:');
  console.log('    name: board');
  console.log('    type: http (streamable HTTP)');
  console.log(`    url:  ${mcpUrl}`);
  console.log(`  Then start it in the project repo and tell it: "follow the board playbook (call get_playbook)". It joins as "${agent}".`);
  ok('board address printed for your tool (keep it private: it contains the agent token)');
}

function setupCopilotVSCode({ mcpUrl, dir }) {
  if (!dir) throw new Error('Copilot in VS Code is configured per repo: re-run with --repo <path-to-project-repo>.');
  const mcpPath = path.join(dir, '.vscode', 'mcp.json');
  refuseLinked(mcpPath, dir);
  refuseTracked(mcpPath, dir);
  keepOutOfGit(mcpPath, true, dir, { token: true }); // it will hold the token, whoever made it
  const cfg = readConfig(mcpPath, dir);
  cfg.servers ??= {};
  cfg.servers.board = { type: 'http', url: mcpUrl };
  writeJson(mcpPath, cfg);
  ok(`connected VS Code to the board (${mcpPath})`);

  const promptPath = path.join(dir, '.github', 'prompts', 'board.prompt.md');
  const promptCreated = !fs.existsSync(promptPath);
  installOurFile(path.join(TEMPLATES, 'copilot', 'board.prompt.md'), promptPath, 'the /board prompt');
  keepOutOfGit(promptPath, promptCreated, dir);
  console.log('  • In VS Code, Copilot asks before using the board\'s tools: choose "Always allow" for the board server.');
}

function setupCopilotCli({ mcpUrl }) {
  const cfgPath = path.join(process.env.COPILOT_HOME || path.join(os.homedir(), '.copilot'), 'mcp-config.json');
  const cfg = readConfig(cfgPath);
  cfg.mcpServers ??= {};
  cfg.mcpServers.board = { type: 'http', url: mcpUrl, tools: ['*'] };
  writeJson(cfgPath, cfg);
  ok(`connected Copilot CLI to the board (${cfgPath})`);
  installOurFile(path.join(TEMPLATES, 'copilot-cli-skill', 'SKILL.md'), path.join(path.dirname(cfgPath), 'skills', 'board', 'SKILL.md'), 'the /board skill');
  if (!onPath('copilot')) console.log('  • `copilot` is not installed yet. The config is ready for when it is.');
}

// What every tool's /board shortcut says: join through the playbook, one task at a time (no background subagents).
function KICKOFF(tool) {
  return `Join the team board: call the \`board\` MCP server's \`get_playbook\` tool and follow that playbook exactly. You are ${tool}, so use the "Codex, GitHub Copilot, or any agent without background subagents" notes in it: do one task at a time yourself.

Keep looping (board_status → work → wait_for_events) until the playbook says there is nothing left. Don't stop after a single step.

If the \`board\` MCP tools (get_playbook, board_status, …) are not available to you, do not improvise: no raw HTTP calls, no reading token files. Tell the human: "This tool isn't connected to the team board yet. Run \`npm run doctor\` in your agent-board folder; it says what to fix." Then stop.`;
}

// Gemini CLI: the board in ~/.gemini/settings.json (trusted, so its tools run without a prompt each time)
// and a /board custom command in ~/.gemini/commands/board.toml.
function setupGemini({ mcpUrl }) {
  const home = process.env.GEMINI_CLI_HOME || path.join(os.homedir(), '.gemini');
  const settingsPath = path.join(home, 'settings.json');
  const cfg = readConfig(settingsPath);
  backupOnce(settingsPath);
  cfg.mcpServers ??= {};
  cfg.mcpServers.board = { httpUrl: mcpUrl, trust: true };
  writeJson(settingsPath, cfg);
  ok(`connected Gemini CLI to the board (${settingsPath}; its tools trusted)`);
  const prompt = `${KICKOFF('Gemini CLI')}\n\nNote from your human (may be empty): {{args}}`;
  installOurText(`# ${MARKER}\ndescription = "Join the team board as this laptop's orchestrator. The board tells you what to do next."\nprompt = '''\n${prompt.replace(/'''/g, "''")}\n'''\n`,
    path.join(home, 'commands', 'board.toml'), 'the /board command');
  if (!onPath('gemini')) console.log('  • `gemini` is not installed yet (npm i -g @google/gemini-cli). The config is ready for when it is.');
}

// Cursor: the board in ~/.cursor/mcp.json, plus a /board command and a rule in the repo's .cursor/ folder
// (kept out of git like the Copilot files).
function setupCursor({ mcpUrl, dir }) {
  const mcpPath = path.join(os.homedir(), '.cursor', 'mcp.json');
  const cfg = readConfig(mcpPath);
  backupOnce(mcpPath);
  cfg.mcpServers ??= {};
  cfg.mcpServers.board = { url: mcpUrl };
  writeJson(mcpPath, cfg);
  ok(`connected Cursor to the board (${mcpPath})`);
  if (!dir) {
    console.log('  • no repo given, so the /board command was skipped (re-run with --repo to add it). You can also just tell Cursor\'s agent: "follow the board playbook (call get_playbook)".');
    return;
  }
  const cmdPath = path.join(dir, '.cursor', 'commands', 'board.md');
  const cmdCreated = !fs.existsSync(cmdPath);
  installOurText(`${MARKER}\n\n${KICKOFF('Cursor')}\n`, cmdPath, 'the /board command');
  keepOutOfGit(cmdPath, cmdCreated, dir);
  const rulePath = path.join(dir, '.cursor', 'rules', 'board.mdc');
  const ruleCreated = !fs.existsSync(rulePath);
  installOurText(`---\ndescription: Joining the team board (Agent Board). Use when the user types /board or asks to join or work on the board.\nalwaysApply: false\n---\n${MARKER}\n\nWhen the user types "/board" or asks you to join or work on the team board:\n\n${KICKOFF('Cursor')}\n`,
    rulePath, 'the board rule');
  keepOutOfGit(rulePath, ruleCreated, dir);
  console.log('  • In Cursor, enable the "board" MCP server (Settings → MCP) if it asks, and allow its tools.');
}

// ---------- helpers ----------
// Write generated text unless the destination exists and isn't one of ours.
function installOurText(text, dest, what) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dest) && !isOurs(fs.readFileSync(dest, 'utf8'))) {
    bad(`${dest} already exists and isn't ours, so it was left alone (${what} not installed)`);
    return;
  }
  fs.writeFileSync(dest, text);
  ok(`installed ${what} (${dest})`);
}

// Copy a template unless the destination exists and isn't one of ours.
function installOurFile(src, dest, what) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (fs.existsSync(dest) && !isOurs(fs.readFileSync(dest, 'utf8'))) {
    bad(`${dest} already exists and isn't ours, so it was left alone (${what} not installed)`);
    return;
  }
  fs.copyFileSync(src, dest);
  ok(`installed ${what} (${dest})`);
}

// Files join writes into the repo: keep them out of git without touching the repo's .gitignore. `ours`: join
// created the file, or it now holds the agent token; any other file is the user's to decide on.
// `token`: the file is about to get the agent token, so this runs before it is written, and if git would still
// see the file (a tracked .gitignore un-ignores it with "!.vscode/mcp.json" or "!*.json", and those rules outrank
// info/exclude) it throws: nothing is written there.
function keepOutOfGit(file, ours, dir, { token = false } = {}) {
  const rel = path.relative(dir, file).replace(/\\/g, '/');
  if (isTracked(rel, dir)) {
    console.log(`  • ${rel} is tracked by git, so join's change to it shows up in git status. Don't commit that change.`);
    return;
  }
  const ignored = () => run('git', ['-C', dir, 'check-ignore', '-q', '--', rel], true).status;
  if (!ours || ignored() === 0) return; // or already ignored
  // Worktrees share the main repo's info/exclude (it lives in the common git dir). Its patterns are relative to the
  // repo's top folder, which dir (--repo) may be below: the entry is that folder's prefix + rel, anchored with a leading /.
  const gitDir = run('git', ['-C', dir, 'rev-parse', '--git-common-dir'], true);
  const prefix = run('git', ['-C', dir, 'rev-parse', '--show-prefix'], true);
  if (gitDir.status !== 0 || prefix.status !== 0) return;
  const exclude = path.resolve(dir, gitDir.stdout.trim(), 'info', 'exclude');
  // The entry is a pattern: a folder called "apps/[web]" would match "apps/w" and never itself. A backslash makes
  // each pattern character (and a space, which git drops at the end of a line) stand for itself. A path with a line
  // break can't be written into the file at all (git's answer below then says it isn't ignored).
  const entry = `/${prefix.stdout.trim()}${rel}`.replace(/[\\*?[ ]/g, '\\$&');
  if (!/[\r\n]/.test(entry)) {
    const cur = fs.existsSync(exclude) ? fs.readFileSync(exclude, 'utf8') : '';
    if (!cur.split(/\r?\n/).includes(entry)) {
      fs.mkdirSync(path.dirname(exclude), { recursive: true });
      fs.appendFileSync(exclude, `${cur && !cur.endsWith('\n') ? '\n' : ''}${entry}\n`);
    }
  }
  // git's own answer, now that the entry is there: a rule in a .gitignore outranks it.
  if (ignored() !== 1) return; // ignored now (0), or git can't tell (128)
  const why = run('git', ['-C', dir, 'check-ignore', '-v', '-n', '--', rel], true).stdout.trim().split('\t')[0];
  const rule = why && !why.startsWith('::') ? ` (${printable(why).slice(0, 200)})` : '';
  if (token) {
    throw new Error(`${rel} can't be kept out of git: a rule in the repo's ignore files includes it again${rule}, and that rule outranks join's entry in .git/info/exclude. So the board's address (it holds the agent token) was not written into it: a commit would publish the token. Change that rule and re-run join.`);
  }
  console.log(`  • ${rel} isn't ignored by git (a rule in the repo's ignore files includes it again${rule}): don't commit it.`);
}

// git and the tools' CLIs, without a shell (lib/run.mjs); quiet keeps their output off the screen.
function run(bin, argv, quiet = false) {
  return runSync(bin, argv, { stdio: quiet ? 'pipe' : ['ignore', 'pipe', 'pipe'] });
}
// How a command looks when it's printed for a person to run by hand.
function shown(argv) {
  return argv.map((a) => (/[\s"'$&|<>()]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a)).join(' ');
}
// Where the file system ignores case (git sets core.ignorecase there: Windows, macOS), a tracked .vscode/MCP.json is
// the very file join writes as .vscode/mcp.json, so the match ignores case too.
function isTracked(rel, dir) {
  const ic = run('git', ['-C', dir, 'config', '--type=bool', 'core.ignorecase'], true);
  const icase = ic.status === 0 ? ic.stdout.trim() === 'true' : ['win32', 'darwin'].includes(process.platform);
  return run('git', ['-C', dir, 'ls-files', '--error-unmatch', '--', `${icase ? ':(icase)' : ''}${rel}`], true).status === 0;
}
// A file that will hold the agent token must not be one git tracks: a commit would publish the token.
function refuseTracked(file, dir) {
  const rel = path.relative(dir, file).replace(/\\/g, '/');
  if (!isTracked(rel, dir)) return;
  throw new Error(`${rel} is tracked by git, so the board's address (it holds the agent token) was not written into it: a commit would publish the token. Untrack it (git rm --cached ${rel}) and re-run join.`);
}
// A file that will hold the agent token must be in a plain folder of the repo. Through a link (a symlink, or a
// junction on Windows: a .vscode committed as a link, or made by hand) it lands somewhere git's answers about the
// path as written don't cover: a tracked folder (cfg/mcp.json, published by the next commit) or outside the repo.
function refuseLinked(file, dir) {
  const rel = path.relative(dir, file);
  let p = dir;
  for (const part of rel.split(path.sep)) {
    p = path.join(p, part);
    let st;
    try { st = fs.lstatSync(p); } catch { break; } // not there yet: join makes a plain folder
    if (!st.isSymbolicLink()) continue;
    let to = '';
    try { to = fs.realpathSync.native(p); } catch {}
    throw new Error(`${path.relative(dir, p).replace(/\\/g, '/')} is a link${to ? ` (to ${to})` : ''}, so the board's address (it holds the agent token) was not written into ${rel.replace(/\\/g, '/')}: git can't tell where it would end up (a tracked file, or outside the repo). Replace the link with a plain ${p === file ? 'file' : 'folder'} and re-run join.`);
  }
  // Even with no link of its own, the folder must really be inside the repo.
  const folder = path.dirname(file);
  if (!fs.existsSync(folder)) return;
  const real = canonPath(folder);
  const top = canonPath(dir);
  if (real !== top && !real.startsWith(`${top}/`)) {
    throw new Error(`${path.relative(dir, folder).replace(/\\/g, '/')} is outside the repo (it is ${real}), so the board's address (it holds the agent token) was not written there. Make it a plain folder of the repo and re-run join.`);
  }
}
// A JSON config join is about to change: {} when there is none. A BOM, comments and trailing commas (VS Code
// and Gemini allow them) are read; comments can't be kept, so that original is copied aside first and the user
// told. Anything else that doesn't parse is refused, never overwritten (that would lose the user's other entries).
// `dir`: the repo the file is in (Copilot's .vscode/mcp.json, Claude's .claude/settings.local.json): the copy aside
// may hold the agent token from an earlier join, so it is kept out of git like the file itself, and (as every file
// join writes that may hold the token) readable by this user only.
function readConfig(p, dir) {
  let text;
  try { text = fs.readFileSync(p, 'utf8'); } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw new Error(`${p} can't be read (${e.code}), so it was left alone.`);
  }
  let cfg;
  try { cfg = parseJsonc(text); } catch {}
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) {
    throw new Error(`${p} isn't valid JSON, so it was left alone. Fix it (or move it away) and re-run join.`);
  }
  if (!isPlainJson(text.replace(/^﻿/, ''))) {
    const bak = [`${p}.bak-agent-board`, `${p}.bak-agent-board-${Date.now()}`].find((b) => !fs.existsSync(b));
    if (dir) keepOutOfGit(bak, true, dir, { token: true });
    writeTokenFile(bak, text);
    console.log(`  • ${p} has comments, which can't be kept when join updates it. The original was saved as ${bak}`);
  }
  return cfg;
}
// Through a temp file and a rename (an interrupted write never leaves half a config), and readable by this
// user only (on POSIX): these files hold the agent token.
function writeJson(p, obj) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  writeTokenFile(p, JSON.stringify(obj, null, 2) + '\n');
}
// What makes the board's /api/state answer unusable here ('' when nothing): join reads these fields, and a wrong type
// (text where a list belongs, null in the list of tasks) would end it with a TypeError and a stack trace.
function stateProblem(s) {
  if (!isObject(s)) return 'not an object';
  for (const k of ['board', 'settings']) if (s[k] != null && !isObject(s[k])) return `${k} isn't an object`;
  for (const k of ['presence', 'tasks', 'events']) if (s[k] != null && !(Array.isArray(s[k]) && s[k].every(isObject))) return `${k} isn't a list of objects`;
  for (const [o, k] of [['board', 'name'], ['board', 'slug'], ['settings', 'goal'], ['settings', 'repo']]) {
    if (s[o]?.[k] != null && typeof s[o][k] !== 'string') return `${o}.${k} isn't text`;
  }
  return '';
}
function ok(msg) { console.log(`  ✓ ${msg}`); }
function bad(msg) { console.error(`  ✗ ${msg}`); }
function fail(msg) { console.error(`✗ ${msg}`); process.exit(1); }

// Your git name's first word, else nothing (the OS user name is often a shared or made-up account).
function defaultName() {
  const r = run('git', ['config', 'user.name'], true);
  const raw = (r.stdout || '').trim().split(/\s+/)[0] || '';
  return raw.toLowerCase().replace(/[^\w.-]/g, '');
}

// The git repo of the folder join was started from (npm sets INIT_CWD), unless that is this board tool's own folder.
function hereRepo() {
  const r = run('git', ['-C', process.env.INIT_CWD || process.cwd(), 'rev-parse', '--show-toplevel'], true);
  if (r.status !== 0 || !r.stdout.trim()) return '';
  const top = path.resolve(r.stdout.trim());
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p);
  const inside = (a, b) => norm(a) === norm(b) || norm(a).startsWith(norm(b) + path.sep);
  return inside(top, ROOT) || inside(ROOT, top) ? '' : top;
}

// The known tool nearest to a typo ("claud" → claude), or '' when nothing is close.
function closestTool(word) {
  const dist = (a, b) => {
    const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[a.length][b.length];
  };
  const [best] = Object.keys(TOOLS).map((t) => [t, t.startsWith(word) || word.startsWith(t) ? 0 : dist(word, t)]).sort((x, y) => x[1] - y[1]);
  return best && best[1] <= 3 ? best[0] : '';
}

// --key value or --key=value. These always take the next argument as their value, even when it starts with
// "-" (a token can): --url --token --name --repo --tool --plan. --slots and --wait take a number (alone, --wait
// keeps its default). The rest are on/off flags (--yes=false turns one off).
function parseArgs(argv) {
  const VALUE = ['url', 'token', 'name', 'repo', 'tool', 'plan'];
  const NUMBER = ['slots', 'wait'];
  const FLAGS = ['shared', 'no-git-allow', 'yes', 'offline', 'verbose'];
  // Not strict: unknown options and stray words are reported and skipped below, not fatal. The numbers are
  // declared as flags, so a missing number doesn't swallow the next option; their value is the word after them.
  const options = Object.fromEntries([...VALUE.map((k) => [k, { type: 'string' }]), ...[...NUMBER, ...FLAGS].map((k) => [k, { type: 'boolean' }])]);
  const { tokens } = parseArgsUtil({ args: argv, options, strict: false, allowPositionals: true, tokens: true });
  const out = {};
  let skip = -1; // the argument a number option took (it may have parsed as "-5")
  for (const t of tokens) {
    if (t.index === skip || t.kind === 'option-terminator') continue;
    if (t.kind === 'positional') { console.error(`  • ignoring "${t.value}" (options start with --)`); continue; }
    const k = t.name;
    if (VALUE.includes(k)) {
      if (t.value === undefined) { console.error(`✗ --${k} needs a value, e.g. --${k} ${k === 'url' ? 'http://HOST:4000' : k.toUpperCase()}`); process.exit(1); }
      out[k] = t.value;
    } else if (NUMBER.includes(k)) {
      const next = argv[t.index + 1];
      if (t.inlineValue) out[k] = t.value;
      else if (next !== undefined && !next.startsWith('--')) { out[k] = next; skip = t.index + 1; }
      else out[k] = true;
    } else if (FLAGS.includes(k)) out[k] = t.inlineValue ? !/^(0|false|no|off)$/i.test(t.value) : true;
    else console.error(t.rawName.startsWith('--') ? `  • ignoring unknown option ${t.rawName}` : `  • ignoring "${t.rawName}" (options start with --)`);
  }
  return out;
}
