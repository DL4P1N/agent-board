// Starting a program with its arguments as a list: no shell, so nothing in a path, URL or token is ever interpreted.
// On Windows, tools installed with npm are .cmd shims, which only run through cmd.exe. Those start through the
// Node script the shim wraps instead (with this Node). A shim that wraps something else runs through cmd.exe with
// each argument quoted for it (paths can't hold a double quote there; one in a URL is doubled). cmd.exe still
// replaces %NAME% inside quotes and nothing escapes that, so an argument that would pick up a variable is refused.
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { killTree } from './board.mjs';

const found = new Map();
// The matches on PATH, in the order the shell would pick them ([] when missing). Looked up once per program.
export function whereIs(bin) {
  if (!found.has(bin)) {
    const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', [bin], { encoding: 'utf8', windowsHide: true });
    found.set(bin, r.status === 0 ? (r.stdout || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : []);
  }
  return found.get(bin);
}
export const onPath = (bin) => whereIs(bin).length > 0;

// Variables cmd.exe makes up on the spot (not in the environment), expanded like any other.
const CMD_DYNAMIC = new Set(['CD', 'DATE', 'TIME', 'RANDOM', 'ERRORLEVEL', 'CMDEXTVERSION', 'CMDCMDLINE', 'HIGHESTNUMANODENUMBER', '__CD__', '__APPDIR__']);

// [file, args, options] to hand to spawn or spawnSync for `bin argv…`, or null when bin isn't on PATH.
export function command(bin, argv) {
  const hits = whereIs(bin);
  if (!hits.length) return null;
  if (process.platform !== 'win32') return [bin, argv, {}];
  const hit = hits.find((p) => /\.(exe|com|cmd|bat)$/i.test(p)) || '';
  if (/\.(exe|com)$/i.test(hit)) return [hit, argv, {}];
  if (hit) {
    let shim = '';
    try { shim = fs.readFileSync(hit, 'utf8'); } catch {}
    const m = shim.match(/"%~?dp0%?\\([^"]+\.c?js)"/);
    const js = m && path.join(path.dirname(hit), m[1]);
    if (js && fs.existsSync(js)) return [process.execPath, [js, ...argv], {}];
  }
  for (const a of argv.map(String)) {
    // Every % starts a candidate (cmd re-scans after an unknown name); a URL's %C3%A9 only counts if C3 is a variable
    // (set, or one of cmd's dynamic ones).
    const name = [...a.matchAll(/(?=%([^%"]+)%)/g)].map((m) => m[1].split(':')[0]).find((n) => process.env[n] !== undefined || CMD_DYNAMIC.has(n.toUpperCase()));
    if (name) throw new Error(`${bin} runs through cmd.exe here, which would replace %${name}% in an argument with that variable's value. Remove the %…% from the address or path, or install ${bin} so it runs without cmd.exe.`);
  }
  return [[bin, ...argv].map((a) => `"${String(a).replace(/"/g, '""')}"`).join(' '), [], { shell: true }];
}

// spawnSync through command(); a program that isn't on PATH fails with ENOENT (r.error), as spawnSync would.
export function runSync(bin, argv, opts = {}) {
  const [file, args, extra] = command(bin, argv) || [bin, argv, {}];
  return spawnSync(file, args, { encoding: 'utf8', windowsHide: true, ...opts, ...extra });
}

// spawn through command(), for a program that may run for long (git clone). It is ended, with everything it started,
// once it has printed nothing for idleMs (stuck: a server that stopped answering, a login prompt nobody sees), not
// after a fixed time: a big clone on a slow network can take many minutes while it shows its progress. Resolves
// { status, signal, stdout, stderr, idle, error } (idle: it was ended for being silent; the outputs' last 64 KB).
export function runIdle(bin, argv, { idleMs = 5 * 60e3, ...opts } = {}) {
  return new Promise((resolve) => {
    const [file, args, extra] = command(bin, argv) || [bin, argv, {}];
    // Not detached, on POSIX too: in a process group of its own it would have no controlling terminal, so ssh couldn't
    // ask about a new host key or a key's passphrase (it fails with "Host key verification failed"), and Ctrl+C in the
    // terminal wouldn't reach it. endTree finds the helpers it started (git's remote-https and index-pack) instead.
    const child = spawn(file, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...opts, ...extra, detached: false });
    const out = { stdout: '', stderr: '' };
    let idle = false;
    let timer = null;
    const quiet = () => { clearTimeout(timer); timer = setTimeout(() => { idle = true; endTree(child); }, idleMs); };
    for (const k of ['stdout', 'stderr']) child[k].on('data', (d) => { out[k] = (out[k] + d).slice(-64e3); quiet(); });
    // Ctrl+C ends this process; what it started must not go on without it. (In the terminal's process group the
    // clone is sent the same SIGINT; this is for a signal sent to this process alone.)
    const stop = () => { endTree(child); process.exit(130); };
    process.once('SIGINT', stop);
    const done = (status, signal, error = null) => {
      clearTimeout(timer);
      process.off('SIGINT', stop);
      resolve({ status, signal, ...out, idle, error });
    };
    // Not started (not found, say): 'error' and maybe no 'close'. A second resolve does nothing.
    child.on('error', (e) => done(null, null, e));
    child.on('close', (status, signal) => done(status, signal));
    quiet();
  });
}

// Ends a child and everything it started. Windows: taskkill /T. POSIX, where the child shares this process's group:
// its descendants are read from ps before it goes (once it has, they belong to init and can't be found), then all are
// sent SIGTERM (git removes a half-made clone on it), and SIGKILL 2 s later if the child hasn't exited by then.
function endTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  if (process.platform === 'win32') return killTree(child);
  const pids = [child.pid, ...descendantsOf(child.pid)];
  const send = (sig) => { for (const pid of pids) { try { process.kill(pid, sig); } catch {} } };
  send('SIGTERM');
  setTimeout(() => { if (child.exitCode === null && child.signalCode === null) send('SIGKILL'); }, 2000).unref();
}

// The process ids under pid (children, theirs, …) from `ps -A -o pid=,ppid=` (Linux and macOS); [] when ps fails.
function descendantsOf(pid) {
  const r = spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 5000 });
  return r.status === 0 ? treeOf(String(r.stdout || ''), pid) : [];
}

// From ps's "pid ppid" lines: the process ids under pid, at any depth.
export function treeOf(psText, pid) {
  const kids = new Map();
  for (const line of psText.split('\n')) {
    const [p, pp] = line.trim().split(/\s+/).map(Number);
    if (p > 0 && Number.isInteger(pp)) kids.set(pp, [...(kids.get(pp) || []), p]);
  }
  const found = [];
  for (let todo = [pid]; todo.length;) for (const k of kids.get(todo.pop()) || []) if (k !== pid && !found.includes(k)) { found.push(k); todo.push(k); }
  return found;
}

// Why git failed, from what it printed: its "fatal:" and "error:" lines, with the line just before the first of them
// when that isn't git's own progress (ssh's "Host key verification failed.", "Permission denied (publickey)."); without
// one, its last line. Not just the last line: after "fatal: Could not read from remote repository." git adds
// "Please make sure you have the correct access rights / and the repository exists.", which says nothing of the cause.
export function gitFailure(stderr) {
  const lines = String(stderr || '').split(/[\r\n]+/).map((l) => l.trim()).filter(Boolean);
  const isErr = (l) => /^(fatal|error):/i.test(l);
  const first = lines.findIndex(isErr);
  if (first < 0) return lines.at(-1) || '';
  const before = first > 0 && !/^(Cloning into|remote:|Receiving objects|Resolving deltas|Updating files|warning:)/i.test(lines[first - 1]) ? [lines[first - 1]] : [];
  return [...before, ...lines.filter(isErr)].join(' ');
}
