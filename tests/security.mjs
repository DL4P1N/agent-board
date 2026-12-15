// Security checks from the Round 4 review: the repo setting can't carry a git option or shell characters (server
// and join), and the other hardening of the server. Starts its own throwaway boards. Run all suites with: npm test
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { startBoard, finish, ROOT, TOKEN, tempDir, agent } from './helpers.mjs';
import { isRepoUrl } from '../src/repo-url.js';

const R = [];
const check = (n, ok, x = '') => R.push(`${ok ? 'PASS' : 'FAIL'} ${n}${x !== '' && !ok ? ' — ' + x : ''}`);
const ADMIN = 'admin-' + 'x'.repeat(24);
const board = await startBoard({ env: { BOARD_ADMIN_TOKEN: ADMIN } });
const api = (p, { method = 'GET', body, token = board.token, who = 'dana', headers = {} } = {}) => fetch(`${board.base}/api${p}`, {
  method, headers: { Authorization: `Bearer ${token}`, ...(who ? { 'X-Agent': who } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
  body: body === undefined ? undefined : JSON.stringify(body),
});

try {
  // ---- H1: the repo setting is a plain git address ----
  {
    const good = ['https://github.com/team/vote-app', 'https://github.com/team/vote-app.git', 'git@github.com:team/app.git', 'ssh://git@host.example:2222/x/y', 'file:///C:/work/app', 'team/app', ''];
    const bad = ['--upload-pack=touch PWNED;', '-c', '--upload-pack=x', 'https://x/$(id)', 'https://x/`id`', 'https://x/a;b', 'https://x/a b', 'https://x/a\nb', "https://x/a'b", 'ext::sh', 'git@-oProxyCommand=x:y', 'git@host:-x', 'https://-x/y', 'https://x/a|b', 'https://x/a&b'];
    check('H1: isRepoUrl accepts git addresses', good.every(isRepoUrl), good.filter((g) => !isRepoUrl(g)).join(' '));
    check('H1: isRepoUrl refuses options, shell characters and control characters', !bad.some(isRepoUrl), bad.filter(isRepoUrl).join(' '));
    // N8: a file: address on a host is a UNC path on Windows (git would connect to that host and send the login's
    // NTLM hash); % is read by cmd.exe in the invite (%USERNAME%); a user name is short and plain.
    const bad8 = ['file://evil.example/share/repo', 'file://127.0.0.1/c$/x', 'file:C:/x', 'file:/C:/x', 'https://x/%USERNAME%', 'https://x/a%20b', 'ssh://%41@host/x/y', 'git@host:team/%PATH%', 'ssh://' + 'a'.repeat(70) + '@host/x/y'];
    check('N8: isRepoUrl refuses file: on a host, %, and a long or odd ssh user', !bad8.some(isRepoUrl), bad8.filter(isRepoUrl).join(' '));
    // S3 (review 3): four or more slashes are the same UNC path (git clone opens //host/share), and a bare file:///.
    const badUnc = ['file:////evil.example/share/x', 'FILE:////127.0.0.1/c$/x', 'file://///evil.example/share', 'file:///', 'file:///\\\\evil.example\\share', 'file:///\\evil.example/share'];
    check('isRepoUrl refuses file:////host/share and other UNC spellings after file:///', !badUnc.some(isRepoUrl), badUnc.filter(isRepoUrl).join(' '));
    const good8 = ['file:///home/me/app', 'file:///C:/work/app', 'ssh://git@host.example/x/y', 'ssh://deploy.user-1@host.example:22/x/y.git', 'https://user@host.example/x/y'];
    check('N8: …and still takes local file:/// folders and ssh users', good8.every(isRepoUrl), good8.filter((g) => !isRepoUrl(g)).join(' '));
    const t0 = Date.now(); isRepoUrl('ssh://' + 'a'.repeat(450) + '!'); isRepoUrl('ssh://' + '.'.repeat(490));
    check('N8: a long odd value is refused at once', Date.now() - t0 < 50, `${Date.now() - t0} ms`);
    const setupJs = fs.readFileSync(path.join(ROOT, 'public', 'js', 'setup.js'), 'utf8');
    check("N8: the invite's clone line ends git's options before the address", /git clone -- \$\{shellArg\(S\.repo\)\}/.test(setupJs));
    const r = await api('/settings', { method: 'PUT', body: { repo: '--upload-pack=touch PWNED;' } });
    const j = await r.json();
    check('H1: the server refuses a repo that is a git option', r.status === 400 && /git address/.test(j.error || ''), `${r.status} ${JSON.stringify(j)}`);
    const r2 = await api('/settings', { method: 'PUT', body: { repo: 'https://x.example/$(touch$IFS/tmp/p)' } });
    check('H1: …and one with shell characters', r2.status === 400, String(r2.status));
    const rUnc = await api('/settings', { method: 'PUT', body: { repo: 'file:////evil.example/share/x' } });
    check('the server refuses a file:////host/share repo (join would clone from that host)', rUnc.status === 400, String(rUnc.status));
    const r3 = await api('/settings', { method: 'PUT', body: { repo: 'https://github.com/team/vote-app' } });
    check('H1: a normal repo address is saved', r3.status === 200 && (await r3.json()).repo === 'https://github.com/team/vote-app', String(r3.status));
  }

  // ---- H1: join never runs git clone on a board's bad repo value (a board from before the fix, or a hostile one) ----
  {
    const name = `ab-sec-h1-${process.pid}`;
    const evil = `--upload-pack=touch ${name}-PWNED;`;
    const fake = http.createServer((req, res) => {
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (req.url.startsWith('/api/state')) return send(200, { board: { name: 'Hack', slug: 'hack' }, settings: { goal: 'ship it', repo: evil }, presence: [], tasks: [], events: [] });
      if (req.url.startsWith('/health')) return send(200, { app: 'agent-board', version: 'x' });
      if (req.url.startsWith('/mcp')) return send(200, { jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'get_playbook' }] } });
      send(404, {});
    });
    await new Promise((r) => fake.listen(0, '127.0.0.1', r));
    const tmp = tempDir('agent-board-sec-');
    const home = path.join(tmp, 'home'); fs.mkdirSync(home);
    const cwd = path.join(tmp, 'cwd'); fs.mkdirSync(cwd);
    const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, AGENT_BOARD_JOIN_ASK: '1', GIT_CONFIG_NOSYSTEM: '1' };
    delete env.INIT_CWD;
    const out = await new Promise((resolve) => {
      const j = spawn(process.execPath, [path.join(ROOT, 'scripts', 'join.mjs'), '--url', `http://127.0.0.1:${fake.address().port}`, '--token', TOKEN, '--name', 'victim', '--tool', 'other', '--offline'], { cwd, env, stdio: ['pipe', 'pipe', 'pipe'] });
      let text = '';
      const on = (d) => { const s = String(d); text += s; if (/: $/.test(s)) j.stdin.write('\n'); };
      j.stdout.on('data', on); j.stderr.on('data', on);
      const t = setTimeout(() => j.kill(), 60e3);
      j.on('exit', () => { clearTimeout(t); resolve(text); });
    });
    fake.close();
    const sibling = path.resolve(ROOT, '..', evil);
    const pwned = [cwd, ROOT, path.dirname(ROOT)].some((d) => fs.existsSync(path.join(d, `${name}-PWNED`)));
    for (const d of [ROOT, path.dirname(ROOT)]) { try { fs.rmSync(path.join(d, `${name}-PWNED`), { force: true }); } catch {} }
    check('H1: join skips a repo setting that is a git option, says so, and runs nothing', !pwned && !fs.existsSync(sibling) && /isn't a plain git address/.test(out) && !/git clone failed/.test(out), out.slice(-800));
  }

  // ---- M1: gh is only asked about PR links on github.com or the project repo's host ----
  {
    const { pollablePr, startGithubPolling } = await import('../src/github.js');
    const repo = 'https://ghe.example.com/team/app';
    const ok = ['https://ghe.example.com/team/app/pull/3', 'https://GHE.example.com/Team/App/pull/4/'];
    const no = ['https://127.0.0.1:4443/o/r/pull/1', 'https://evil.example/o/r/pull/1', 'http://github.com/o/r/pull/1', 'https://github.com.evil.example/o/r/pull/1',
      'https://user@github.com/o/r/pull/1', 'https://github.com:8443/o/r/pull/1', 'https://gitlab.com/o/r/-/merge_requests/1', 'https://github.com/o/r/pull/1/../../../x', 'not a url'];
    check('M1: PR links of the project repo (here on a GitHub Enterprise host) are polled', ok.every((u) => pollablePr(u, repo)), ok.filter((u) => !pollablePr(u, repo)).join(' '));
    check('M1: PR links on any other host, port, user or scheme are not', !no.some((u) => pollablePr(u, repo)), no.filter((u) => pollablePr(u, repo)).join(' '));
    check('M1: without a repo setting only github.com counts', !pollablePr('https://ghe.example.com/team/app/pull/3', '') && pollablePr('https://github.com/o/r/pull/7', ''));

    // One PR poll in this process, with a fake gh first on PATH that logs what it was asked.
    const bin = tempDir('agent-board-fakegh-');
    fs.copyFileSync(path.join(ROOT, 'tests', 'fixtures', 'fake-gh.cjs'), path.join(bin, 'fake-gh.cjs'));
    const st = path.join(bin, 'state.json'); const log = path.join(bin, 'calls.log');
    fs.writeFileSync(st, JSON.stringify({ auth: true, prs: {} }));
    const saved = { ...process.env };
    const pathKey = Object.keys(process.env).find((k) => k.toLowerCase() === 'path') || 'PATH';
    if (process.platform === 'win32') {
      const exe = path.join(bin, 'gh.exe');
      try { fs.linkSync(process.execPath, exe); } catch { fs.copyFileSync(process.execPath, exe); }
      process.env.NODE_OPTIONS = `--require "${path.join(bin, 'fake-gh.cjs').split(path.sep).join('/')}"`;
    } else {
      fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nexec "${process.execPath}" "${path.join(bin, 'fake-gh.cjs')}" "$@"\n`, { mode: 0o755 });
    }
    Object.assign(process.env, { FAKE_GH_STATE: st, FAKE_GH_LOG: log, [pathKey]: bin + path.delimiter + (saved[pathKey] || '') });
    const urls = [...no, 'https://github.com/o/r/pull/7'];
    let tick = null;
    const fakeBoard = { listTasks: () => urls.map((u, i) => ({ id: i + 1, pr_url: u, status: 'review', assignee: 'ana' })), prStatus: new Map(), mainCi: null, emit() {}, getSettings: () => ({ repo: '' }) };
    const poll = startGithubPolling({ board: fakeBoard, announced: { has: () => true, add() {} }, rawSetting: () => null, putSetting() {}, isClosed: () => false, presence() {}, every() {}, later: (fn) => { tick ??= fn; } });
    await tick?.();
    poll.stop();
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
    let asked = []; try { asked = fs.readFileSync(log, 'utf8').split('\n').filter((l) => l.startsWith('["pr","view"')).map((l) => JSON.parse(l)[2]); } catch {}
    check('M1: the PR poll asks gh about the github.com link only', asked.length === 1 && asked[0] === 'https://github.com/o/r/pull/7', JSON.stringify(asked));
  }

  // ---- M5: a request without a valid token is refused before its body is read ----
  {
    const big = '{"x":"' + 'a'.repeat(1.5e6) + '"';  // not even valid JSON: reading it would say so (400)
    const post = (p, token) => fetch(`${board.base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: big });
    const a = await post('/api/messages'); const b = await post('/mcp?agent=x'); const c = await post('/api/messages', 'wrong-token');
    check('M5: a tokenless or wrong-token POST is refused (401) without its body being parsed', [a, b, c].every((r) => r.status === 401), [a, b, c].map((r) => r.status).join());
    const d = await post('/api/messages', board.token);
    check('M5: with the token the body is still read (and bad JSON is a 400)', d.status === 400, String(d.status));
  }

  // ---- L1: the admin API slows down guesses; a short BOARD_ADMIN_TOKEN is refused ----
  {
    const adm = (token, ip) => fetch(`${board.base}/api/admin/boards`, { headers: { 'X-Admin-Token': token, 'CF-Connecting-IP': ip } });
    const st = [];
    for (let i = 0; i < 12; i++) st.push((await adm(`wrong-${i}`, '198.51.100.70')).status);
    check('L1: wrong admin tokens from one address: 10 a minute, then 429', st.slice(0, 10).every((x) => x === 401) && st.slice(10).every((x) => x === 429), st.join());
    // N7: the right token is checked first and never counted, so guesses from a shared address can't lock the host out.
    check('N7: …but the right token from that address is still served', (await adm(ADMIN, '198.51.100.70')).status === 200);
    check('N7: …while wrong ones from it keep waiting', (await adm('wrong-x', '198.51.100.70')).status === 429);
    check('L1: another address with the right token is served', (await adm(ADMIN, '198.51.100.71')).status === 200);
    const env = { ...process.env, BOARD_ADMIN_TOKEN: 'short', BOARD_DATA: path.join(tempDir('agent-board-sec-'), 'data'), PORT: '0', BOARD_NO_JOIN: '1' };
    delete env.BOARD_ALLOW_SHORT_TOKEN; delete env.BOARD_TOKEN;
    const r = spawnSync(process.execPath, [path.join(ROOT, 'src', 'server.js')], { env, encoding: 'utf8', timeout: 20e3 });
    check('L1: a server with a short BOARD_ADMIN_TOKEN refuses to start, saying why', r.status === 1 && /BOARD_ADMIN_TOKEN is too short/.test(r.stderr), `${r.status} ${r.stderr}`.slice(0, 300));
  }

  // ---- L2: lock and unlock calls are bounded, and so is the text of their events ----
  {
    const ag = await agent(board, 'locker');
    const many = Array.from({ length: 200 }, (_, i) => `src/${'d'.repeat(450)}/f${i}.js`);
    const locked = await ag('lock_files', { paths: many, reason: 'big refactor' });
    const events = await (await api('/events?since=0')).json();
    const ev = events.events.filter((e) => e.kind === 'lock').at(-1);
    check('L2: locking 200 long paths works, and its event names 10 of them and how many more', locked?.ok === true && ev && ev.text.length < 6000 && / and 190 more for /.test(ev.text), `${JSON.stringify(locked).slice(0, 200)} ${ev?.text.length}`);
    const tooMany = await ag('unlock_files', { paths: Array.from({ length: 5000 }, (_, i) => `x${i}`) });
    check('L2: unlocking more than 200 paths at once is refused', /at most 200 paths/.test(JSON.stringify(tooMany)), JSON.stringify(tooMany).slice(0, 200));
    const unlocked = await ag('unlock_files', { paths: many });
    const uev = (await (await api('/events?since=0')).json()).events.filter((e) => e.kind === 'unlock').at(-1);
    check('L2: unlocking them: the event text is short too', unlocked?.released?.length === 200 && uev && uev.text.length < 6000 && / and 190 more$/.test(uev.text), `${uev?.text.length}`);
  }

  // ---- L3: board answers are never cached ----
  {
    const st = await api('/state'); await st.arrayBuffer();
    const ex = await api('/export'); await ex.arrayBuffer();
    const bad = await fetch(`${board.base}/api/state`); await bad.arrayBuffer();
    const m = await fetch(`${board.base}/mcp?agent=cachecheck&token=${TOKEN}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) }); await m.arrayBuffer();
    check('L3: /api and /mcp answers say Cache-Control: no-store (also a 401)', [st, ex, bad, m].every((r) => r.headers.get('cache-control') === 'no-store'), [st, ex, bad, m].map((r) => `${r.status}:${r.headers.get('cache-control')}`).join(' '));
  }

  // ---- L4: join takes the token from the environment (how the host's npm start runs it), off the command line ----
  {
    const tmp = tempDir('agent-board-sec-');
    const home = path.join(tmp, 'home'); fs.mkdirSync(home);
    const env = { ...process.env, HOME: home, USERPROFILE: home, APPDATA: home, LOCALAPPDATA: home, GIT_CONFIG_NOSYSTEM: '1', AGENT_BOARD_JOIN_TOKEN: TOKEN };
    delete env.INIT_CWD;
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'join.mjs'), '--url', board.base, '--name', 'envy', '--tool', 'other', '--yes', '--wait', '0'], { cwd: tmp, env, encoding: 'utf8', input: '', timeout: 60e3 });
    const out = `${r.stdout}${r.stderr}`;
    check('L4: join with AGENT_BOARD_JOIN_TOKEN and no --token connects', r.status === 0 && /board address printed/.test(out), out.slice(-500));
    const startup = fs.readFileSync(path.join(ROOT, 'src', 'startup.js'), 'utf8');
    check('L4: npm start runs join without the token in its arguments', /AGENT_BOARD_JOIN_TOKEN: TOKEN/.test(startup) && !/'--token', TOKEN\]/.test(startup));
  }

  // ---- L5: ask_human doesn't invite secrets (its answer is visible to everyone and kept in backups) ----
  {
    const r = await fetch(`${board.base}/mcp?agent=reader&token=${TOKEN}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
    const d = (await r.json()).result?.tools?.find((t) => t.name === 'ask_human')?.description || '';
    check('L5: ask_human says never to ask for secrets, and no longer suggests credentials', /Never ask for a secret/.test(d) && !/credentials/.test(d), d);
  }

  // ---- L7: notifications: agents' questions can't use up the board's alerts; Discord shows agent markdown as typed ----
  {
    const got = [];
    const hook = http.createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => { try { got.push(JSON.parse(b)); } catch {} res.end('ok'); }); });
    await new Promise((r) => hook.listen(0, '127.0.0.1', r));
    const b2 = await startBoard({ env: { BOARD_WEBHOOK_LOCALHOST: '1' } });
    const h2 = (p, method, body) => fetch(`${b2.base}/api${p}`, { method, headers: { Authorization: `Bearer ${b2.token}`, 'X-Agent': 'dana', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
    await h2('/notify', 'PUT', { url: `http://127.0.0.1:${hook.address().port}/hook?kind=discord` });
    const asker = await agent(b2, 'asker');
    await asker('ask_human', { question: 'Which one? See [the spec](https://evil.example/x) **now**' });
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    for (let i = 0; i < 50 && !got.length; i++) await sleep(100);
    const first = got[0]?.content || '';
    check('L7: Discord gets agent markdown escaped (no masked link)', first.includes(String.raw`\[the spec\]\(https://evil.example/x\)`) && !first.includes('[the spec](') && /\nhttps?:\/\/\S+\/b\/main$/.test(first), first);
    for (let i = 0; i < 25; i++) await asker('ask_human', { question: `question number ${i}` });
    await sleep(1000);
    const questions = got.length;
    await h2('/settings', 'PUT', { goal: 'A test app.', deadline: Date.now() + 15e3, freeze_minutes: 60 });
    for (let i = 0; i < 50 && !got.some((g) => /FEATURE FREEZE/.test(g.content)); i++) await sleep(100);
    check('L7: after 20 agent questions in 10 minutes, the rest are dropped…', questions === 20, String(questions));
    check('L7: …but the board\'s own alert (the freeze) still goes out', got.some((g) => /FEATURE FREEZE/.test(g.content)), got.slice(-2).map((g) => g.content.slice(0, 80)).join(' | '));
    await b2.stop();
    hook.close();
  }

  // ---- L10: behind a reverse proxy listed in BOARD_TRUSTED_PROXIES, the address is the one it adds to X-Forwarded-For ----
  {
    const b3 = await startBoard({ env: { BOARD_TRUSTED_PROXIES: '127.0.0.1,::1', BOARD_ADMIN_TOKEN: ADMIN } });
    const adm = (token, headers) => fetch(`${b3.base}/api/admin/boards`, { headers: { 'X-Admin-Token': token, ...headers } }).then((r) => r.status);
    const st = [];
    for (let i = 0; i < 11; i++) st.push(await adm(`wrong-${i}`, { 'X-Forwarded-For': `10.9.9.${i}, 198.51.100.80` }));
    check('L10: the last X-Forwarded-For address is the caller (what the client wrote before it is not)', st.slice(0, 10).every((x) => x === 401) && st[10] === 429, st.join());
    check('L10: CF-Connecting-IP is not believed then (a client could send it through the proxy)', await adm('wrong-cf', { 'X-Forwarded-For': '198.51.100.80', 'CF-Connecting-IP': '198.51.100.99' }) === 429);
    // N12: an entry with a port (some proxies add one) is still that address, not the proxy's.
    check('N12: an X-Forwarded-For entry with a port is the same address', await adm('wrong-port', { 'X-Forwarded-For': '198.51.100.80:51234' }) === 429);
    const v6 = [];
    for (let i = 0; i < 11; i++) v6.push(await adm(`wrong-${i}`, { 'X-Forwarded-For': i % 2 ? '[2001:db8::7]:443' : '2001:db8::7' }));
    check('N12: …also an IPv6 one in brackets', v6[10] === 429 && v6.slice(0, 10).every((x) => x === 401), v6.join());
    check("N12: …and the proxy's own address isn't the one blocked", await adm('wrong-other', { 'X-Forwarded-For': '198.51.100.82' }) === 401);
    check('L10: another address behind the proxy is served', await adm(ADMIN, { 'X-Forwarded-For': '198.51.100.80, 198.51.100.81' }) === 200);
    await b3.stop();
  }

  // ---- L11: dependencies are installed without running their install scripts ----
  {
    const deps = fs.readFileSync(path.join(ROOT, 'scripts', 'ensure-deps.mjs'), 'utf8');
    const docker = fs.readFileSync(path.join(ROOT, 'Dockerfile'), 'utf8');
    const lock = fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8');
    check('L11: ensure-deps and the Dockerfile install with --ignore-scripts', /npm install [^']*--ignore-scripts/.test(deps) && /npm ci [^\n]*--ignore-scripts/.test(docker));
    check('L11: …which is safe while no dependency has an install script', !/"hasInstallScript": true/.test(lock));
  }

  // ---- L13: /health tells the process id only to this computer; the CSP allows scripts from this server only ----
  {
    const here = await (await fetch(`${board.base}/health`)).json();
    const away = await (await fetch(`${board.base}/health`, { headers: { 'CF-Connecting-IP': '198.51.100.90' } })).json();
    check('L13: /health gives the pid on this computer, not to a caller through the tunnel (the version to both)', here.pid > 0 && here.version && away.ok && away.version === here.version && away.pid === undefined && away.boards === undefined, JSON.stringify(away));
    const csp = (await fetch(`${board.base}/`)).headers.get('content-security-policy') || '';
    check('L13: the CSP has script-src \'self\' (inline allowed, no other site, no eval)', /script-src 'self' 'unsafe-inline'(;|$)/.test(csp) && !/unsafe-eval/.test(csp), csp);
  }

  // ---- L6 (POSIX): the data folder and the database are this user's only, also when they were made wider ----
  if (process.platform !== 'win32') {
    fs.chmodSync(board.dataDir, 0o755);
    fs.chmodSync(path.join(board.dataDir, 'board.db'), 0o644);
    await board.relaunch();
    const mode = (p) => fs.statSync(p).mode & 0o777;
    check('L6: after a start the data folder is 0700 and board.db 0600', mode(board.dataDir) === 0o700 && mode(path.join(board.dataDir, 'board.db')) === 0o600, `${mode(board.dataDir).toString(8)} ${mode(path.join(board.dataDir, 'board.db')).toString(8)}`);
  }
} catch (e) {
  check('suite ran without throwing', false, e?.stack || String(e));
}

await finish(R, { board });
