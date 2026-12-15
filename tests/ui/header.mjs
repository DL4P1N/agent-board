// Header, connection state, "What to do now", Start here and the online count (UX review 2026-11-10:
// WB-1, WB-3, WB-4, WB-5, WB-6, ONB-2, ONB-3, ONB-4, ONB-9, ER-1, ER-2, ER-3).
// Starts its own throwaway board. Run all suites with: npm test
import path from 'node:path';
import { startBoard, launchBrowser, shotsDir, finish, rest as restB, Client, StreamableHTTPClientTransport } from '../helpers.mjs';

const board = await startBoard();
const BASE = board.base;
const out = shotsDir('header');
const results = [];
const check = (n, ok, x = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${n}${x !== '' ? ' — ' + x : ''}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rest = (who, p, method, body) => restB(board, who, p, method, body);
// An agent; extra adds query parameters (laptop=… to fake a second laptop); host reaches the board at another address.
async function agent(name, extra = {}, host = '') {
  const q = new URLSearchParams({ agent: name, token: 'testtok', ...extra });
  const c = new Client({ name: 'claude-code', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${host ? `http://${host}:${board.port}` : BASE}/mcp?${q}`)));
  return async (tool, args = {}) => { const r = await c.callTool({ name: tool, arguments: args }); const t = r.content[0].text; try { return JSON.parse(t); } catch { return t; } };
}
const db = async (fn) => { const { DatabaseSync } = await import('node:sqlite'); const d = new DatabaseSync(path.join(board.dataDir, 'board.db')); try { fn(d); } finally { d.close(); } };
const ageAgent = (name, min) => db((d) => d.prepare("UPDATE presence_v2 SET last_seen = ? WHERE name = ? AND kind = 'agent'").run(Date.now() - min * 60e3, name));

const browser = await launchBrowser({ headless: true, defaultViewport: { width: 1440, height: 900 } });
const errors = [];
try {
  const page = await browser.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('dialog', (d) => { errors.push('native dialog: ' + d.message()); d.dismiss(); });
  const txt = (sel) => page.$eval(sel, (e) => e.innerText.replace(/\s+/g, ' ')).catch(() => '');
  const reload = async () => { await page.evaluate(() => load()); await sleep(250); };
  await page.evaluateOnNewDocument(() => { try { localStorage.setItem('board-token', 'testtok'); localStorage.setItem('board-name', 'dana'); } catch {} });
  await page.goto(BASE + '/');
  await page.waitForFunction(() => document.getElementById('conn').classList.contains('live'), { timeout: 5000 });
  await sleep(300);

  // ---- ONB-4: on first load the goal step is in view, and the strip says it can be set meanwhile ----
  const goalTop = await page.$eval('#step-goal', (e) => e.getBoundingClientRect().top);
  check('ONB-4 first load at 1440×900: step 2 is above the fold', goalTop < 900 - 40, Math.round(goalTop));
  check('ONB-4 while Setup is open, Needs attention adds nothing of its own (no lead, no "Write the goal" line)', !(await page.$('#nyou .also')) && !(await page.$('#now .na')) && !/Write the goal/.test(await txt('#nyou')), await txt('#nyou'));
  await page.screenshot({ path: `${out}/h-first-load.png` });

  // ---- ONB-3: Rotate token… is out of step 1, under Board security; step 1 links to it ----
  check('ONB-3 no rotate button inside step 1', !(await page.$('#step-invite [data-fk="rot"]')));
  check('ONB-3 rotate button under Board security', !!(await page.$('#board-sec [data-fk="rot"]')) && /Board security/.test(await txt('#board-sec')));
  check('ONB-3 step 1 says nothing about laptops while none is connected, and has no "Link leaked?" line', !/Laptops connected|None yet|Link leaked/.test(await txt('#step-invite')), await txt('#step-invite'));


  // ---- ONB-2 / U5: step 2 is one form (goal, repo, demo time) with one Save ----
  await page.click('[data-fk="sh-goal"]'); await sleep(300);
  const form = await page.evaluate(() => { const f = $('goal-in')?.form; return { one: !!f && f === $('repo-in')?.form && f === $('dl-in')?.form && f === $('fz-in')?.form, submits: f ? f.querySelectorAll('button[type=submit]').length : 0, all: document.querySelectorAll('#step-goal button[type=submit]').length, dl: $('dl-in')?.value }; });
  check('U5 step 2: the goal, the repo and the demo time are one form with one Save (a suggested demo time filled in)', form.one && form.submits === 1 && form.all === 1 && !!form.dl, JSON.stringify(form));
  await page.type('#repo-in', 'https://github.com/team/vote');
  await page.type('#goal-in', 'A voting app. Demo: submit, vote, leaderboard.');
  await page.keyboard.press('Enter'); await page.keyboard.press('Enter'); // twice: sent once
  await page.waitForFunction(() => /^Saved\./m.test(document.getElementById('toasts').innerText), { timeout: 5000 });
  await sleep(400);
  const saved = (await rest('dana', '/state')).settings;
  check('U5 Enter saves the goal, the typed repo and the demo time together', /voting app/.test(saved.goal) && saved.repo === 'https://github.com/team/vote' && Number(saved.deadline) > Date.now(), JSON.stringify({ g: saved.goal, r: saved.repo, d: saved.deadline }));
  check('J1 Enter twice while saving: one settings change in the feed', await page.evaluate(() => state.events.filter((e) => e.kind === 'settings').length) === 1, await page.evaluate(() => state.events.filter((e) => e.kind === 'settings').map((e) => e.text).join(' | ')));
  check('U5 saved: step 2 shows the goal, repo and demo time with one Edit', await page.evaluate(() => !$('goal-in') && document.querySelectorAll('#step-goal [data-act="goal-edit"]').length === 1 && /team\/vote/.test($('step-goal').innerText) && /Demo:/.test($('step-goal').innerText)));
  // No demo time: the field is left empty and Save keeps it that way; with Setup closed the strip then doesn't ask for it.
  await page.click('[data-act="goal-edit"]'); await sleep(200);
  await page.click('[data-fk="dl-clear"]');
  // Removing it is the board's choice too (M10 of round 5b): the field empties and no time is suggested again.
  const rm = await page.waitForFunction(() => !Number(state.settings.deadline) && state.settings.no_deadline === '1' && $('dl-in')?.value === '' && !document.querySelector('[data-fk="dl-skip"]'), { timeout: 5000 }).then(() => true, () => false);
  check('ONB-2 "Remove the demo time" empties the field and suggests none again', rm);
  await rest('dana', '/settings', 'PUT', { no_deadline: '' }); await page.evaluate(() => load());
  await page.waitForFunction(() => !!document.querySelector('[data-fk="dl-skip"]'), { timeout: 5000 });
  await page.click('[data-fk="dl-skip"]'); await sleep(300);
  check('ONB-2 "No demo time" empties the field', await page.evaluate(() => $('dl-in').value === '' && state.settings.no_deadline === '1'));
  await page.click('[data-fk="goal-save"]'); await sleep(500);
  check('ONB-2 saved without a demo time', !Number((await rest('dana', '/state')).settings.deadline) && /no demo time/.test(await txt('#step-goal')), await txt('#step-goal'));
  await rest('dana', '/settings', 'PUT', { no_deadline: '' });
  await page.evaluate(() => { localStorage.setItem('board-setup', 'closed'); ui.forceSetup = false; return load(); }); await sleep(200);
  check('ONB-2 Setup closed, no demo time: the strip asks for it', /Set the demo time so agents stop on time/.test(await txt('#nyou .also')), await txt('#nyou'));
  await page.click('#nyou .also [data-act="clock"]'); await sleep(400);
  check('ONB-2 the hint opens the demo time under the Demo chip, focus in its field', await page.evaluate(() => document.activeElement?.id === 'o-dl-in' && !$('o-dl').hidden));
  await page.keyboard.press('Escape');

  // ---- drafts: typed in a popover or in Setup's step 2 and not saved, it comes back when that opens again; Cancel drops it ----
  await page.click('#clock'); await sleep(300);
  await page.$eval('#o-fz-in', (e) => { e.value = '45'; });
  await page.keyboard.press('Escape'); await sleep(200);
  await page.click('#clock'); await sleep(300);
  check('drafts: the Demo popover closed unsaved, opened again with the freeze minutes as typed', await page.evaluate(() => $('o-fz-in')?.value === '45'));
  await page.click('[data-fk="o-dl-cancel"]'); await sleep(200);
  await page.click('#clock'); await sleep(300);
  check('drafts: the Demo popover\'s Cancel drops them', await page.evaluate(() => $('o-fz-in')?.value !== '45' && $('o-fz-in').value === $('o-fz-in').defaultValue));
  await page.keyboard.press('Escape'); await sleep(200);
  await page.click('#goal-btn'); await sleep(200);
  await page.click('#o-goal [data-act="o-goal-edit"]'); await sleep(200);
  await page.type('#o-goal-in', ' Draft words.');
  await page.evaluate(() => document.body.click()); await sleep(200);
  check('(the Goal popover closes on a click elsewhere)', await page.evaluate(() => !ui.oGoal));
  await page.click('#goal-btn'); await sleep(200);
  check('drafts: the Goal popover dismissed unsaved, opened again in its form with the words as typed', await page.evaluate(() => / Draft words\.$/.test($('o-goal-in')?.value || '')));
  await page.click('[data-fk="o-goal-cancel"]'); await sleep(200);
  await page.click('#o-goal [data-act="o-goal-edit"]'); await sleep(200);
  check('drafts: the Goal popover\'s Cancel drops the draft', await page.evaluate(() => $('o-goal-in')?.value === state.settings.goal));
  await page.keyboard.press('Escape'); await sleep(200);
  await page.click('#topbar [data-act="setup-open"]'); await sleep(400);
  await page.evaluate(() => { if (!document.querySelector('#step-goal .step-b')) document.querySelector('[data-fk="sh-goal"]').click(); }); await sleep(200);
  await page.click('#step-goal [data-act="goal-edit"]'); await sleep(200);
  await page.$eval('#repo-in', (e) => { e.value = 'https://github.com/team/vote-draft'; });
  await page.click('[data-fk="s-x"]'); await sleep(400);
  check('(Setup closed)', await page.evaluate(() => $('setup').hidden && !$('repo-in')));
  await page.click('#topbar [data-act="setup-open"]'); await sleep(400);
  check('drafts: Setup closed and opened again, step 2 has the repo as typed', await page.evaluate(() => $('repo-in')?.value === 'https://github.com/team/vote-draft'), await page.evaluate(() => $('repo-in')?.value));
  await page.click('#step-goal [data-act="goal-cancel"]'); await sleep(200);
  await page.click('#step-goal [data-act="goal-edit"]'); await sleep(200);
  check('drafts: step 2\'s Cancel drops it', await page.evaluate(() => $('repo-in')?.value === 'https://github.com/team/vote'), await page.evaluate(() => $('repo-in')?.value));
  await page.click('#step-goal [data-act="goal-cancel"]'); await sleep(200);
  await page.click('[data-fk="s-x"]'); await sleep(400);

  // ---- WB-6: the online count leaves out agents that are out of usage or offline ----
  const ann = await agent('ann'); const bea = await agent('bea'); const cid = await agent('cid');
  for (const a of [ann, bea, cid]) await a('board_status');
  const t1 = await ann('create_task', { title: 'Scaffold' });
  const t2 = await ann('create_task', { title: 'API' });
  await cid('claim_task', { id: t2.id }); // a recent claim event: used to count cid online by itself
  await ann('claim_task', { id: t1.id }); // working: holds a task (an agent with none needs work, however busy its calls)
  await rest('dana', '/agents/bea', 'PATCH', { limited: true });
  await ageAgent('cid', 25);
  await page.evaluate(() => { localStorage.setItem('board-setup', 'closed'); }); await reload();
  const oc = await txt('#o-right-sub'); const ocTip = await page.$eval('#o-right-sub', (e) => e.title);
  check('WB-6 Agents title bar: the agents working of those that can work ("1 of 1 working", out of usage apart), its tooltip says it in full (what the team can run, "1 online · 1 out of usage · 1 offline")', /^1 of 1 working$/.test(oc.trim()) && /^1 of 1 agent working · team can run \d+ tasks? at once · 2 running/.test(ocTip) && ocTip.includes('\n1 online · 1 out of usage · 1 offline.'), oc + ' | ' + ocTip);
  await rest('dana', '/agents/bea', 'PATCH', { limited: false });

  // ---- WB-3: plan approval outranks a question; the question follows under "Also" ----
  await rest('dana', '/settings', 'PUT', { require_approval: true });
  await ann('ask_human', { question: 'Which colour?', task_id: t1.id });
  // An agent without a laptop id is told apart by its address: this machine reached over IPv4 and over IPv6 (as
  // "localhost" is, either way per connection) is one laptop, not a name clash that would lead the strip.
  for (const host of ['127.0.0.1', '[::1]']) await agent('ann', {}, host).then((a) => a('board_status'));
  await reload();
  check('WB-3 approval leads the strip', /^Review the task list \(2 tasks\), then approve it/.test(await txt('#now .na')), await txt('#now'));
  check('WB-3 the question is the next line (under the question cards)', /Answer 1 question/.test(await txt('#nyou .also')) && await page.evaluate(() => !!($('q-panel').compareDocumentPosition($('now-more')) & Node.DOCUMENT_POSITION_FOLLOWING)), await txt('#nyou .also'));
  check('WB-3 at most three lines', await page.$$eval('#nyou .also button', (b) => b.length) <= 2);
  await page.screenshot({ path: `${out}/h-ranked.png` });
  await rest('dana', '/settings', 'PUT', { plan_approved: true });

  // ---- WB-5: the same name on two laptops leads the strip ----
  await agent('dup', { laptop: 'aaa' }).then((a) => a('board_status'));
  await agent('dup', { laptop: 'bbb' }).then((a) => a('board_status'));
  await reload();
  check('WB-5 name clash leads the strip', /^dup is running on 2 laptops/.test(await txt('#now .na')) && await page.$eval('#now', (e) => e.classList.contains('k-urgent')), await txt('#now'));
  check('WB-5 the question still shows under Also', /Answer 1 question/.test(await txt('#nyou .also')), await txt('#nyou .also'));
  await page.click('#now [data-go="conflict"]'); await sleep(400);
  check('WB-5 the line opens the person with the clash', await page.evaluate(() => !!document.activeElement?.closest('#people')));

  // ---- ONB-9: with a demo time set the header stays on one row (1440 and 1366) ----
  await rest('dana', '/settings', 'PUT', { deadline: Date.now() + 3 * 3600e3, freeze_minutes: 60 });
  await reload();
  for (const w of [1440, 1366]) {
    await page.setViewport({ width: w, height: 900 }); await sleep(300);
    const hd = await page.evaluate(() => { const h = document.querySelector('#app > header'); const c = $('clock').getBoundingClientRect(); const g = $('goal-btn').getBoundingClientRect(); const r = $('roles-btn').getBoundingClientRect(); const tr = $('topbar').getBoundingClientRect(); return { h: h.offsetHeight, tb: $('topbar').offsetHeight, same: Math.abs(c.top - g.top) < 4 && Math.abs(r.top - g.top) < 4 && r.width > 0, inside: [...$('topbar').querySelectorAll('.tbc')].every((x) => x.getBoundingClientRect().right <= tr.right + 0.5), clock: /Demo in/.test($('clock').textContent), noHeaderClock: !document.querySelector('#app > header #clock') }; });
    check(`ONB-9 ${w}px: one header row, and the top bar's chips (goal, demo time, Roles, Setup) on one row, nothing past its edge`, hd.clock && hd.same && hd.inside && hd.noHeaderClock && hd.h < 70 && hd.tb < 56, JSON.stringify(hd));
    await page.screenshot({ path: `${out}/h-header-${w}.png`, clip: { x: 0, y: 0, width: w, height: 120 } });
  }
  await page.setViewport({ width: 1440, height: 900 }); await sleep(200);

  // ---- ER-3: a slow save says so ----
  await page.setRequestInterception(true);
  page.on('request', (r) => { if (r.method() === 'POST' && /\/api\/tasks$/.test(r.url())) setTimeout(() => r.continue().catch(() => {}), 1600); else r.continue().catch(() => {}); });
  await page.evaluate(() => document.activeElement?.blur());
  await page.click('#new-task-btn'); await sleep(300);
  await page.type('#td-name', 'Slow network task');
  await page.click('#td-save'); await sleep(1000);
  const busy = await page.evaluate(() => ({ btn: $('td-save').textContent, saving: $('conn').hasAttribute('data-saving'), after: getComputedStyle($('conn'), '::after').content }));
  check('ER-3 the button says Creating… while it waits', busy.btn === 'Creating…', busy.btn);
  check('ER-3 the header says Saving… after a moment', busy.saving && /Saving/.test(busy.after), JSON.stringify(busy));
  // Done: the dialog closes, the board loads the new task, then the button gets its label back (a load on a busy
  // machine can take longer than a fixed pause).
  check('ER-3 done: label and header back to normal', await page.waitForFunction(() => !$('task-dlg').open && $('td-save').textContent === 'Create task' && !$('conn').hasAttribute('data-saving'), { timeout: 5000 }).then(() => true, () => false),
    await page.evaluate(() => JSON.stringify({ open: $('task-dlg').open, btn: $('td-save').textContent, saving: $('conn').hasAttribute('data-saving') })));
  await page.setRequestInterception(false); page.removeAllListeners('request');

  // ---- WB-1 / ER-1: losing the server shows under the header even when scrolled ----
  // One column (a narrow window), so the page itself scrolls: on a laptop the board scrolls beside the rails.
  await page.setViewport({ width: 960, height: 700 }); await sleep(200);
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await sleep(200);
  await board.stop();
  await page.waitForFunction(() => !$('downbar').hidden, { timeout: 15000 }).catch(() => {});
  const down = await page.evaluate(() => { const h = document.querySelector('#app > header').getBoundingClientRect(); const b = $('downbar').getBoundingClientRect(); return { shown: !$('downbar').hidden, hb: Math.round(h.bottom), bt: Math.round(b.top), scrolled: scrollY > 100, tint: document.querySelector('#app > header').classList.contains('down') }; });
  check('WB-1 scrolled: the red bar sits right under the header', down.shown && down.scrolled && Math.abs(down.bt - down.hb) <= 2, JSON.stringify(down));
  check('WB-1 the header turns red too', down.tint);
  await page.screenshot({ path: `${out}/h-down-scrolled.png` });
  await board.relaunch();
  await page.waitForFunction(() => $('conn').classList.contains('live'), { timeout: 20000 }).catch(() => {});
  check('WB-1 back: bar hidden, header normal', await page.evaluate(() => $('downbar').hidden && !document.querySelector('#app > header').classList.contains('down')));
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.setViewport({ width: 1440, height: 900 });

  // ---- WB-4: after the demo, with nobody on the board, the page says the event is over ----
  // The API refuses a past demo time: set one a second ahead and let it pass.
  await rest('dana', '/settings', 'PUT', { deadline: Date.now() + 1000 });
  await new Promise((r) => setTimeout(r, 1500));
  for (const n of ['ann', 'bea', 'cid', 'dup']) await ageAgent(n, 120);
  await reload();
  check('WB-4 "The event is over"', /^The event is over\. Download the summary and retro/.test(await txt('#now .na')) && await page.$eval('#now', (e) => e.classList.contains('k-done')), await txt('#now'));
  check('WB-4 needs badges are muted', await page.$eval('#needs', (e) => e.classList.contains('quiet')));
  await page.screenshot({ path: `${out}/h-event-over.png` });

  // ---- U6: the name button opens the sign-in form with a way back (Back to the board, Esc), the token masked ----
  for (const how of ['Esc', 'Back to the board']) {
    await page.click('#me-btn');
    const g = await page.evaluate(() => ({ gate: !$('gate').hidden, back: !!$('g-back')?.offsetWidth, masked: $('g-token').type === 'password' && $('g-token').value === 'testtok' }));
    check(`U6 the name button opens the sign-in form with "Back to the board", the token masked (${how})`, g.gate && g.back && g.masked, JSON.stringify(g));
    if (how === 'Esc') await page.keyboard.press('Escape'); else await page.click('#g-back');
    const ok = await page.waitForFunction(() => $('gate').hidden && !$('app').hidden && $('conn').classList.contains('live'), { timeout: 8000 }).then(() => true, () => false);
    check(`U6 ${how} goes back to the board, live again, focus on the name button`, ok && await page.evaluate(() => document.activeElement === $('me-btn')));
  }

  // ---- E3: rotating the token doesn't sign out the host: a load sent with the old token meanwhile (401) goes again ----
  {
    const rp = await (await browser.createBrowserContext()).newPage();
    rp.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
    await rp.evaluateOnNewDocument(() => {
      try { localStorage.setItem('board-token', 'testtok'); localStorage.setItem('board-name', 'dana'); } catch {}
      // The test board's token can't rotate (BOARD_TOKEN): the rotation is played here, 500ms on its way, and /api/state
      // answers 401 token_rotated meanwhile, as the server does for a request sent with the retired token.
      const f = window.fetch.bind(window); window.__old401 = 0; let mid = false;
      const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
      window.fetch = async (u, o) => {
        const url = String(u);
        if (/\/api\/token\/rotate$/.test(url)) { mid = true; await new Promise((r) => setTimeout(r, 500)); mid = false; return json({ token: 'testtok' }); }
        if (mid && /\/api\/state(\?|$)/.test(url)) { window.__old401++; return json({ error: 'bad or missing token', reason: 'token_rotated' }, 401); }
        return f(u, o);
      };
    });
    await rp.goto(BASE + '/');
    await rp.waitForFunction(() => $('conn').classList.contains('live'), { timeout: 8000 });
    await rp.evaluate(() => { ui.rotateArm = true; if ($('setup').hidden) document.querySelector('[data-act="setup-open"]')?.click(); render(); });
    await rp.waitForSelector('[data-fk="rot-yes"]', { timeout: 5000 });
    await rp.evaluate(() => { document.querySelector('[data-fk="rot-yes"]').click(); setTimeout(() => load(), 100); }); // a live event's load, mid-rotation
    await rp.waitForFunction(() => [...document.querySelectorAll('#toasts .toast')].some((t) => /Token rotated/.test(t.textContent)) || !$('gate').hidden, { timeout: 8000 }).catch(() => {});
    const r = await rp.evaluate(() => ({ old401: window.__old401, gate: !$('gate').hidden, app: !$('app').hidden }));
    check('E3 a load that got 401 during this page\'s own rotation waits for the new token and goes again: the host stays signed in', r.old401 > 0 && !r.gate && r.app, JSON.stringify(r));
    await rp.browserContext().close();
  }

  // ---- ER-2: a token rotation sends open pages to the sign-in with the reason ----
  // The test board's token comes from BOARD_TOKEN (can't rotate), so the server's 401s are played here:
  // with the reason the server sends after a rotation, and as a plain 401 from an older server.
  await page.setRequestInterception(true);
  let reason = '';
  page.on('request', (r) => { if (/\/api\//.test(r.url()) && /Bearer (testtok|oldtok)$/.test(r.headers().authorization || '')) r.respond({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'bad or missing token', ...(reason ? { reason } : {}) }) }); else r.continue().catch(() => {}); });
  const CHANGED = 'The board\'s link changed. Ask the host for the new link.';
  const REJECTED = 'That token was rejected. Ask the host for the board link.';
  reason = 'token_rotated';
  await page.evaluate(() => load()).catch(() => {});
  await page.waitForFunction(() => !$('gate').hidden, { timeout: 8000 }).catch(() => {});
  check('ER-2 open page, 401 with reason token_rotated: "The board\'s link changed…"', await page.evaluate((m) => !$('gate').hidden && $('g-err').textContent === m, CHANGED), await txt('#g-err'));
  reason = '';
  await page.evaluate(() => { $('gate').hidden = true; $('app').hidden = false; $('g-err').textContent = ''; return load(); }).catch(() => {});
  await page.waitForFunction(() => !$('gate').hidden, { timeout: 8000 }).catch(() => {});
  check('ER-2 open page, plain 401: "That token was rejected. Ask the host for the board link."', await page.evaluate((m) => !$('gate').hidden && $('g-err').textContent === m, REJECTED), await txt('#g-err'));
  await page.evaluate(() => { $('g-err').textContent = ''; return fetchExport('json'); }).catch(() => {});
  check('ER-2 export download, plain 401: says the token was rejected', await page.$eval('#g-err', (e) => e.textContent) === REJECTED, await txt('#g-err'));
  reason = 'token_rotated';
  await page.evaluate(() => { $('g-err').textContent = ''; return fetchExport('json'); }).catch(() => {});
  check('ER-2 export download, rotated 401: says the link changed', await page.$eval('#g-err', (e) => e.textContent) === CHANGED, await txt('#g-err'));
  reason = 'token_rotated';
  await page.$eval('#g-token', (e) => { e.value = 'oldtok'; }); await page.click('#g-go'); await sleep(400);
  check('ER-2 sign-in with a rotated token says the link changed', await page.$eval('#g-err', (e) => e.textContent) === 'The board\'s link changed. Ask the host for the new link.', await txt('#g-err'));
  reason = '';
  await page.click('#g-go'); await sleep(400);
  check('ER-2 sign-in with a wrong token: "That token was rejected. Ask the host…"', await page.$eval('#g-err', (e) => e.textContent) === REJECTED, await txt('#g-err'));
} catch (e) { results.push('CRASH ' + e.stack); }
check('no page errors or native dialogs', errors.length === 0, errors.join(' | '));
await finish(results, { browser, board });
