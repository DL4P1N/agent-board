// Accessibility and phone checks: live announcements, one Tab stop per column, phase-track list,
// 12px minimum text, badges that wrap, a jump-to-chat button and 32px touch targets.
// Starts its own throwaway board. Run all suites with: npm test
import { startBoard, launchBrowser, shotsDir, finish, seed, rest, agent } from '../helpers.mjs';

const board = await startBoard();
const out = shotsDir('a11y');
const results = [];
const check = (n, ok, x = '') => results.push(`${ok ? 'PASS' : 'FAIL'} ${n}${x !== '' ? ' — ' + x : ''}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = (page, fn, arg, timeout = 5000) => page.waitForFunction(fn, { timeout, polling: 100 }, arg).then(() => true).catch(() => false);
const errors = [];
const browser = await launchBrowser({ headless: true, defaultViewport: { width: 1440, height: 1000 } });

try {
  const ids = await seed(board);
  // UM11: an agent with a very long name (the server allows 64 characters).
  const longA = await agent(board, 'bartholomew-maximilian-wolfeschlegelsteinhausen-junior-claude'); await longA('board_status');
  const page = await browser.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => m.type() === 'error' && !/Failed to load resource|ERR_CONNECTION|EventSource/i.test(m.text()) && errors.push('console: ' + m.text()));
  page.on('dialog', (d) => { errors.push('native dialog: ' + d.message()); d.dismiss(); });
  await page.evaluateOnNewDocument(() => { try { localStorage.setItem('board-token', 'testtok'); localStorage.setItem('board-name', 'dana'); } catch {} });
  await page.goto(board.base + '/');
  await page.waitForFunction(() => document.getElementById('conn').classList.contains('live') && document.querySelectorAll('.card').length > 5, { timeout: 8000 });
  await sleep(300);
  // Every suite runs with a mouse, as on CI, also on a touch-screen laptop and after setViewport (launchBrowser).
  await page.setViewport({ width: 1400, height: 1000 });
  const mouse = await page.evaluate(() => matchMedia('(pointer: fine) and (hover: hover)').matches && !matchMedia('(any-pointer: coarse)').matches);
  await page.setViewport({ width: 1440, height: 1000 });
  check('the browser has a mouse ((pointer: fine), hover), also after setViewport', mouse && await page.evaluate(() => matchMedia('(pointer: fine) and (hover: hover)').matches));

  // ---- A11Y-4: phase track is a labelled list ----
  const ph = await page.evaluate(() => {
    const ol = document.querySelector('.phases ol');
    return ol && { label: ol.getAttribute('aria-label'), lis: ol.querySelectorAll(':scope > li').length, cur: ol.querySelector('li [aria-current="step"]')?.textContent, labelHidden: document.querySelector('.phases .ph-l')?.getAttribute('aria-hidden') };
  });
  check('A11Y-4 phase track is an <ol> with "Phase: X, step n of m"', !!ph && /^Phase: .+, step \d+ of \d+$/.test(ph.label) && ph.lis >= 5 && ph.label.includes(ph.cur) && ph.labelHidden === 'true', JSON.stringify(ph));

  // ---- A11Y-3: nothing under 12px in pills and feed times ----
  const fs = await page.evaluate(() => Math.min(...[...document.querySelectorAll('.pill, .ev time, .card .mv')].map((e) => parseFloat(getComputedStyle(e).fontSize))));
  check('A11Y-3 pills, feed times and Move… are at least 12px', fs >= 12, fs + 'px');

  // ---- A11Y-2: one Tab stop per column ----
  const stops = await page.evaluate(() => {
    const cols = [...document.querySelectorAll('#board .col')].filter((c) => c.querySelector('.card'));
    return { cols: cols.length, perCol: cols.map((c) => c.querySelectorAll('.card[tabindex="0"]').length), stray: [...document.querySelectorAll('#board .card[tabindex="-1"]')].filter((c) => [...c.querySelectorAll('button, a[href]')].some((b) => b.tabIndex >= 0)).length };
  });
  check('A11Y-2 exactly one card per column is a Tab stop', stops.perCol.every((n) => n === 1), JSON.stringify(stops));
  check('A11Y-2 other cards\' buttons and links are out of the Tab order', stops.stray === 0, stops.stray);
  const openCol = await page.evaluate(() => [...document.querySelectorAll('#col-open .card')].map((c) => c.dataset.id));
  await page.focus(`.card[data-id="${openCol[0]}"]`);
  await page.keyboard.press('ArrowDown');
  const after = await page.evaluate(() => ({ id: document.activeElement?.dataset.id, ti: document.activeElement?.tabIndex }));
  check('A11Y-2 ArrowDown moves to the next card, which becomes the Tab stop', after.id === openCol[1] && after.ti === 0 && await page.$eval(`.card[data-id="${openCol[0]}"]`, (c) => c.tabIndex === -1), JSON.stringify(after));
  await page.keyboard.press('Tab');
  check('A11Y-2 Tab from the current card reaches its own Move…', await page.evaluate((id) => document.activeElement?.dataset.move === id, openCol[1]));
  await page.keyboard.down('Shift'); await page.keyboard.press('Tab'); await page.keyboard.up('Shift');
  await page.keyboard.press('ArrowRight');
  check('A11Y-2 ArrowRight moves to the next column', await page.evaluate(() => document.activeElement?.closest('.col')?.id !== 'col-open' && document.activeElement?.classList.contains('card')));
  await page.keyboard.press('Enter'); await sleep(250);
  check('A11Y-2 Enter on a card opens its dialog', await page.evaluate(() => $('task-dlg').open));
  await page.keyboard.press('Escape'); await sleep(200);
  // The current card survives a live re-render.
  await page.focus(`.card[data-id="${openCol[1]}"]`);
  await rest(board, 'bob', '/messages', 'POST', { text: 're-render please' });
  await until(page, () => /re-render please/.test(document.getElementById('feed').innerText));
  check('A11Y-2 current card stays the Tab stop after a live update', await page.$eval(`.card[data-id="${openCol[1]}"]`, (c) => c.tabIndex === 0));
  // Tab walk through the board: one stop per column plus the current card's controls, far fewer than before.
  const walk = await page.evaluate(() => [...document.querySelectorAll('#board [tabindex], #board button, #board a[href]')].filter((e) => e.tabIndex >= 0 && e.offsetParent).length);
  const cardsN = await page.evaluate(() => document.querySelectorAll('#board .card').length);
  check('A11Y-2 board Tab stops fewer than the number of cards plus their buttons', walk < cardsN * 2, `${walk} stops for ${cardsN} cards`);

  // ---- A11Y-1: mentions and blocked tasks are announced, politely and throttled ----
  check('A11Y-1 activity region is polite', await page.$eval('#activity-live', (a) => a.getAttribute('aria-live') === 'polite'));
  check('A11Y-1 history on load is not read out', (await page.$eval('#activity-live', (a) => a.textContent)) === '');
  await page.evaluate(() => { ACT_GAP = 3000; });
  await rest(board, 'chen', '/messages', 'POST', { text: '@dana the colours are ready' });
  await until(page, () => /chen mentioned you/.test(document.getElementById('activity-live').textContent));
  const a1 = await page.$eval('#activity-live', (a) => a.textContent);
  check('A11Y-1 a mention of me is announced', /chen mentioned you: @dana the colours are ready/.test(a1), a1);
  await rest(board, 'chen', `/tasks/${ids.lb.id}`, 'PATCH', { status: 'blocked' });
  await rest(board, 'bob', '/messages', 'POST', { text: '@dana one more thing' });
  await until(page, (id) => /one more thing/.test(document.getElementById('feed').innerText) && !!document.querySelector(`#col-blocked .card[data-id="${id}"]`), ids.lb.id);
  check('A11Y-1 throttled: nothing new within the gap', (await page.$eval('#activity-live', (a) => a.textContent)) === a1);
  await until(page, () => /^2 updates\./.test(document.getElementById('activity-live').textContent), undefined, 6000);
  const a2 = await page.$eval('#activity-live', (a) => a.textContent);
  check('A11Y-1 after the gap, the queued updates are announced together', /^2 updates\./.test(a2) && new RegExp(`#${ids.lb.id} is blocked`).test(a2) && /bob mentioned you/.test(a2), a2);

  // ---- U8: the message box comes before the feed's links in the Tab order (a PR link in the feed is a Tab stop) ----
  await rest(board, 'chen', '/messages', 'POST', { text: 'Opened https://github.com/team/vote/pull/49 and https://github.com/team/vote/pull/50 for review' });
  await until(page, () => document.querySelectorAll('#feed a[href*="/pull/"]').length >= 2);
  await page.evaluate(() => document.querySelector('#tabs [data-tab="direct"]').focus());
  await page.keyboard.press('Tab');
  check('U8 Tab from Activity\'s filters goes to the message box, before the feed and its links', await page.evaluate(() => document.activeElement === $('msg')), await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80)));
  const order = await page.evaluate(() => { const r = $('feed').getBoundingClientRect(), m = $('msg').getBoundingClientRect(); return { feedAbove: r.bottom <= m.top + 1 }; });
  check('U8 the feed is still drawn above the message box', order.feedAbove, JSON.stringify(order));

  await page.screenshot({ path: `${out}/desktop.png` });
  check('U13 with a mouse, the chat hint names the keys', /Shift\+Enter/.test(await page.$eval('#chat-hint', (e) => e.innerText)));
  check('MO-2 no Chat button on desktop', await page.$eval('#tochat', (b) => getComputedStyle(b).display === 'none'));

  // ---- UM10: a filled button's focus ring shows against its own fill ----
  const fr = await page.evaluate(() => { const e = document.querySelector('#nyou form button[type=submit], [data-fk^="qb-"]'); if (!e) return null; e.focus(); const cs = getComputedStyle(e); const r = { vis: e.matches(':focus-visible'), ring: cs.outlineColor, fill: cs.backgroundColor, style: cs.outlineStyle, off: parseFloat(cs.outlineOffset) }; e.blur(); return r; });
  check('UM10 a filled button (Answer) has a focus ring that differs from its fill, drawn inside', !!fr && fr.vis && fr.style !== 'none' && fr.ring !== fr.fill && fr.off < 0, JSON.stringify(fr));
  // ---- H2 (round 5b): the unfilled controls without a class (the view switch, Activity's tabs, the Table view's sort
  // headings, a toast's button) keep a ring that shows against what is behind them, in every kind of theme ----
  const ringCheck = () => page.evaluate(() => {
    const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    const rgb = (c) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3]]; };
    const lum = ([r, g, b]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    // What the ring is drawn on: the button's own fill, or the first painted box under it.
    const bgOf = (e) => { for (let n = e; n; n = n.parentElement) { const c = rgb(getComputedStyle(n).backgroundColor); if (c[3] > 200) return c; } return rgb(getComputedStyle(document.body).backgroundColor); };
    const els = { 'view switch (on)': document.querySelector('#viewtog [aria-pressed="true"]'), 'view switch (off)': document.querySelector('#viewtog [aria-pressed="false"]'),
      'feed tab': document.querySelector('#tabs [data-tab]:not([aria-pressed="true"])'), 'sort heading': document.querySelector('#tasktable [data-tsort]'), 'toast button': document.querySelector('#toasts .toast button') };
    const res = {};
    for (const [k, e] of Object.entries(els)) {
      if (!e) { res[k] = 'missing'; continue; }
      e.focus({ preventScroll: true }); const cs = getComputedStyle(e);
      res[k] = e.matches(':focus-visible') && cs.outlineStyle !== 'none' ? Math.round(ratio(rgb(cs.outlineColor), bgOf(e)) * 10) / 10 : 'no ring';
      e.blur();
    }
    return res;
  });
  await page.evaluate(() => { document.querySelector('#viewtog [data-view="table"]').click(); document.getElementById('toasts').replaceChildren(); toast('#1 moved to Review', false, { label: 'Undo', run() {} }); });
  for (const th of ['dark', 'light', 'contrast', 'paper', 'synthwave', 'candy']) {
    await page.evaluate((t) => setTheme(t), th); await sleep(80);
    const rc = await ringCheck();
    check(`H2 ${th}: unfilled controls (view switch, feed tab, sort heading, toast button) have a focus ring of 3:1 or more against what is behind it`, Object.values(rc).every((v) => typeof v === 'number' && v >= 3), JSON.stringify(rc));
  }
  await page.evaluate(() => { setTheme('auto'); document.querySelector('#viewtog [data-view="columns"]').click(); document.getElementById('toasts').replaceChildren(); });
  // ---- UM13: Ctrl+Z runs the Undo of the toast showing, outside a text field ----
  await page.evaluate((id) => { document.getElementById('toasts').replaceChildren(); moveTask(taskById(id), 'blocked'); }, ids.vote.id);
  await until(page, () => !!document.querySelector('#toasts [data-undo]'));
  await until(page, (id) => !!document.querySelector(`#col-blocked .card[data-id="${id}"]`), ids.vote.id);
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
  const back = await until(page, (id) => !document.querySelector(`#col-blocked .card[data-id="${id}"]`), ids.vote.id);
  const vs = (await rest(board, 'dana', '/state')).tasks.find((t) => t.id === ids.vote.id)?.status;
  check('UM13 Ctrl+Z while the Undo toast shows undoes the move', back && vs !== 'blocked' && await page.evaluate(() => !document.querySelector('#toasts .toast:not(.out) [data-undo]')), vs);
  await sleep(800); await page.evaluate(() => document.getElementById('toasts').replaceChildren());


  // ---- Roles and states of the 2026-12-15 accessibility review ----
  // An agent row opens its details under it: it is expanded (and names the details it controls), not pressed.
  const rowAt = () => page.evaluate(() => { const b = document.querySelector('[data-o-agent]'); const d = $('o-det'); return { name: b?.dataset.oAgent, exp: b?.getAttribute('aria-expanded'), ctl: b?.getAttribute('aria-controls'), pressed: b?.hasAttribute('aria-pressed'), det: !!d && b.closest('li').contains(d) }; });
  const r0 = await rowAt();
  await page.evaluate(() => document.querySelector('[data-o-agent]').click());
  await until(page, () => document.querySelector('[data-o-agent]')?.getAttribute('aria-expanded') === 'true');
  const r1 = await rowAt();
  await page.evaluate(() => document.querySelector('[data-o-agent]').click());
  await until(page, () => document.querySelector('[data-o-agent]')?.getAttribute('aria-expanded') === 'false');
  const r2 = await rowAt();
  check('an agent row is a disclosure: collapsed, then expanded with aria-controls on the details under it, then collapsed again (never aria-pressed)', r0.exp === 'false' && !r0.ctl && r1.exp === 'true' && r1.ctl === 'o-det' && r1.det && r2.exp === 'false' && !r2.ctl && !r2.det && !r0.pressed && !r1.pressed, JSON.stringify([r0, r1, r2]));

  // A card's name is what it says (no "Press Enter to open" in it: that is its description), and it holds an Open button
  // a screen reader's browse mode can list and click, out of the Tab order (the card stays the one Tab stop).
  const cid = openCol[1];
  const cardH = await page.$(`.card[data-id="${cid}"]`);
  const ax = await page.accessibility.snapshot({ root: cardH, interestingOnly: false });
  const ob = await page.evaluate((id) => { const b = document.querySelector(`.card[data-id="${id}"] > button.ob`); return b && { label: b.getAttribute('aria-label'), ti: b.tabIndex, w: b.getBoundingClientRect().width, title: taskById(id).title }; }, Number(cid));
  check('a task card: its name has no instructions, "Press Enter to open" is its description', !!ax && /^#\d+ /.test(ax.name) && !/Press Enter/.test(ax.name) && ax.description === 'Press Enter to open', JSON.stringify(ax && { role: ax.role, name: ax.name, description: ax.description }));
  check('a task card holds a hidden Open button named after it, out of the Tab order', !!ob && ob.label === `Open #${cid} ${ob.title}` && ob.ti === -1 && ob.w <= 1, JSON.stringify(ob));
  await page.focus(`.card[data-id="${cid}"] > button.ob`);
  const obRing = await page.evaluate((id) => getComputedStyle(document.querySelector(`.card[data-id="${id}"]`)).outlineStyle, cid);
  await page.keyboard.press('Enter');
  const obOpen = await until(page, (id) => $('task-dlg').open && document.getElementById('td-name').value === taskById(id).title, Number(cid));
  check('the hidden Open button (focused as a screen reader would) rings its card and opens the task', obOpen && obRing !== 'none', obRing);
  await page.keyboard.press('Escape'); await until(page, () => !$('task-dlg').open);

  // The chat box is a combobox for the @ names: expanded (with the picked name active) only while the list shows.
  const cbx = () => page.evaluate(() => { const m = $('msg'); return { role: m.getAttribute('role'), exp: m.getAttribute('aria-expanded'), ctl: m.getAttribute('aria-controls'), act: m.getAttribute('aria-activedescendant'), list: !$('msg-ac').hidden, lb: $('msg-ac').getAttribute('role') }; });
  await page.focus('#msg'); const c0 = await cbx();
  await page.keyboard.type('@'); await until(page, () => !$('msg-ac').hidden);
  await page.keyboard.press('ArrowDown'); const c1 = await cbx();
  const c1ok = c1.act && await page.evaluate((id) => document.getElementById(id)?.getAttribute('aria-selected') === 'true', c1.act);
  await page.keyboard.press('Escape'); await until(page, () => $('msg-ac').hidden); const c2 = await cbx();
  await page.evaluate(() => { $('msg').value = ''; $('msg').blur(); });
  check('the chat box is a combobox controlling the @ list: collapsed, expanded with the selected name active while it shows, collapsed after Esc', c0.role === 'combobox' && c0.ctl === 'msg-ac' && c0.lb === 'listbox' && c0.exp === 'false' && !c0.list && c1.exp === 'true' && c1.list && c1ok && c2.exp === 'false' && !c2.act && !c2.list, JSON.stringify([c0, c1, c2]));

  // A column's heading reads "Open, 5 tasks": no space before the comma.
  const colH = await page.evaluate(() => [...document.querySelectorAll('#board .col h3')].map((h) => h.closest('.col').id));
  const colNames = [];
  for (const id of colH) { const n = await page.accessibility.snapshot({ root: await page.$(`#${id} h3`), interestingOnly: false }); colNames.push(n?.name); }
  check('column headings read "Open, 5 tasks" (no space before the comma)', colNames.length >= 4 && colNames.every((n) => /^[A-Z][\w ]*\w, \d+ tasks?$/.test(n || '')), JSON.stringify(colNames));

  // The 3D room's name counts the agents in it and the hands up; it follows the board (a name, not a live region).
  const room = () => page.evaluate(() => { const on = [...document.querySelectorAll('[data-o-agent]:not(.off)')].map((b) => b.dataset.oAgent); const ask = new Set(state.questions.filter((q) => !q.answer).map((q) => q.asker.split('/')[0].toLowerCase())); return { label: $('office-scene').getAttribute('aria-label'), live: $('office-scene').getAttribute('aria-live'), n: on.length, hands: on.filter((n) => ask.has(n)).length }; });
  const roomName = (r) => `3D office: ${r.n} agent${r.n === 1 ? '' : 's'} in the room${r.hands ? `, ${r.hands} waiting on a question` : ''}. The Agents panel lists the same agents`;
  const rm0 = await room();
  const lq = await longA('ask_human', { question: 'Which font for the leaderboard?' });
  await until(page, () => state.questions.some((q) => !q.answer && /Which font/.test(q.question)));
  await until(page, (l) => $('office-scene').getAttribute('aria-label') !== l, rm0.label);
  const rm1 = await room();
  check('the 3D room is named with who is in it and how many wait on a question, and follows the board (no live region)', rm0.label === roomName(rm0) && rm1.label === roomName(rm1) && rm1.hands === rm0.hands + 1 && !rm0.live, JSON.stringify([rm0, rm1]));
  await rest(board, 'dana', `/questions/${lq.id ?? lq.question_id}/answer`, 'POST', { answer: 'The usual one' });
  await until(page, () => !state.questions.some((q) => !q.answer && /Which font/.test(q.question)));

  // "Correct it" after an answer: its button names F8 (the key to the newest toast), and the toast stays past its 8 s
  // while focus is still in the questions (moved on to the next one), then goes soon after focus leaves them.
  await page.evaluate(() => document.getElementById('toasts').replaceChildren());
  const qa = await page.evaluate(() => { const t = document.querySelector('#q-panel textarea'); return t && t.id; });
  await page.focus('#' + qa); await page.keyboard.type('Blue, please'); await page.keyboard.press('Enter');
  await until(page, () => !!document.querySelector('#toasts .toast:not(.out) button[aria-keyshortcuts="F8"]'));
  const ct = await page.evaluate(() => { const b = document.querySelector('#toasts .toast:not(.out) button[aria-keyshortcuts="F8"]'); return b && { text: b.textContent, kb: b.querySelector('.kb')?.textContent, inQ: !!document.activeElement?.closest('#q-panel') }; });
  await sleep(9500);
  const stays = await page.evaluate(() => ({ toast: !!document.querySelector('#toasts .toast:not(.out) button[aria-keyshortcuts="F8"]'), inQ: !!document.activeElement?.closest('#q-panel') }));
  await page.evaluate(() => document.activeElement?.blur());
  const goes = await until(page, () => !document.querySelector('#toasts .toast:not(.out) button[aria-keyshortcuts="F8"]'), undefined, 3000);
  check('"Correct it" names F8 and stays past its 8 s while focus is in the questions, then goes once focus leaves', !!ct && ct.text === 'Correct it (F8)' && ct.kb === ' (F8)' && ct.inQ && stays.toast && stays.inQ && goes, JSON.stringify({ qa, ct, stays, goes }));

  // Focus comes back to what opened it after Esc: Setup, the Goal, Demo and Roles popovers, Ctrl+K (from a card),
  // a card's Move… menu and New task. (All right at the 2026-12-15 review: these lock it in.)
  const focusId = () => page.evaluate(() => { const e = document.activeElement; return e === document.body ? 'body' : e.dataset.fk || e.id || e.tagName; });
  const fb = [];
  if (await page.evaluate(() => !$('setup').hidden)) { await page.click('[data-fk="s-open"]'); await until(page, () => $('setup').hidden); }
  await page.focus('[data-fk="s-open"]'); await page.keyboard.press('Enter');
  const suOpen = await until(page, () => !$('setup').hidden);
  await page.keyboard.press('Escape'); await until(page, () => $('setup').hidden);
  fb.push(['Setup', suOpen && await page.evaluate(() => $('setup').hidden), await focusId(), 's-open']);
  for (const [what, id, fk] of [['the Goal popover', 'goal-btn', 'tb-goal'], ['the Demo popover', 'clock', 'tb-clock'], ['the Roles popover', 'roles-btn', 'tb-roles']]) {
    await page.focus('#' + id); await page.keyboard.press('Enter');
    const pop = await until(page, () => [...document.querySelectorAll('.o-pop')].some((x) => !x.hidden));
    await page.keyboard.press('Escape'); await until(page, () => ![...document.querySelectorAll('.o-pop')].some((x) => !x.hidden));
    fb.push([what, pop, await focusId(), fk]);
  }
  const kc = openCol[0];
  await page.focus(`.card[data-id="${kc}"]`);
  await page.keyboard.down('Control'); await page.keyboard.press('k'); await page.keyboard.up('Control');
  const palOpen = await until(page, () => $('pal-in') && document.activeElement === $('pal-in'));
  await page.keyboard.press('Escape'); await until(page, () => document.activeElement !== $('pal-in'));
  fb.push(['Ctrl+K', palOpen, await focusId(), `card-${kc}`]);
  await page.focus(`[data-move="${kc}"]`); await page.keyboard.press('Enter');
  const mvOpen = await until(page, (id) => !!document.querySelector(`.card[data-id="${id}"] .mvmenu`), kc);
  await page.keyboard.press('Escape'); await until(page, () => !document.querySelector('.mvmenu'));
  fb.push(['Move…', mvOpen, await focusId(), `mv-${kc}`]);
  await page.focus('#new-task-btn'); await page.keyboard.press('Enter');
  const ntOpen = await until(page, () => $('task-dlg').open);
  await page.keyboard.press('Escape'); await until(page, () => !$('task-dlg').open);
  await sleep(100); // the dialog puts focus back after its close event
  fb.push(['New task', ntOpen, await focusId(), 'new-task-btn']);
  for (const [what, opened, got, want] of fb) check(`Esc from ${what} brings focus back to what opened it`, opened && got === want, JSON.stringify({ opened, got, want }));

  // ---- Accessibility lows of the 2026-11-24 real-use review ----
  // A long title opens showing its start.
  const longT = await rest(board, 'dana', '/tasks', 'POST', { title: 'A very long task title that keeps going on and on about the voting widget and its leaderboard and the rate limit and the colours, until it ends HERE' });
  await until(page, (id) => !!taskById(id), longT.id);
  await page.evaluate((id) => openTask(id), longT.id); await page.waitForSelector('#task-dlg[open]'); await sleep(200);
  const lt = await page.evaluate(() => ({ focus: document.activeElement?.id, sel: $('td-name').selectionStart, left: $('td-name').scrollLeft }));
  check('a long title opens showing its start (caret at 0, not scrolled to its end)', lt.focus === 'td-name' && lt.sel === 0 && lt.left === 0, JSON.stringify(lt));
  await page.keyboard.press('Escape'); await sleep(200);
  // Esc in a direct thread's message box goes back to the threads.
  await page.evaluate(() => document.querySelector('#tabs [data-tab="direct"]').click()); await sleep(200);
  await page.evaluate(() => document.querySelector('.dmrow')?.click()); await sleep(200);
  const inDm = await page.evaluate(() => !!ui.dm);
  await page.focus('#msg'); await page.keyboard.press('Escape'); await sleep(200);
  check('Esc in a direct thread\'s message box goes back to the list of threads', inDm && await page.evaluate(() => !ui.dm), String(inDm));
  await page.evaluate(() => document.querySelector('#tabs [data-tab="all"]').click()); await sleep(200);
  // Windows High Contrast: cards keep an edge.
  await page.emulateMediaFeatures([{ name: 'forced-colors', value: 'active' }]); await sleep(100);
  const fc = await page.evaluate(() => ({ card: getComputedStyle(document.querySelector('.card')).borderTopStyle, mq: matchMedia('(forced-colors: active)').matches }));
  await page.emulateMediaFeatures([{ name: 'forced-colors', value: 'none' }]);
  check('forced colours (High Contrast): cards keep a drawn edge', fc.mq && fc.card === 'solid', JSON.stringify(fc));

  // ---- Phone: badges, chat button, touch targets ----
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.evaluate(() => window.scrollTo(0, 0)); await sleep(400);
  const hdr = await page.evaluate(() => ({ ov: document.documentElement.scrollWidth - innerWidth, clipped: [...document.querySelectorAll('#needs button')].filter((b) => b.offsetWidth && b.getBoundingClientRect().right > innerWidth).map((b) => b.textContent), hidden: $('needs').hidden }));
  // One "need attention" badge, hidden while What to do now is on screen: no third header row on a phone.
  check('MO-1 phone: no badge row in the header while What to do now is on screen, nothing cut off', hdr.hidden && !hdr.clipped.length, JSON.stringify(hdr));
  check('phone: no horizontal overflow at 390px', hdr.ov <= 0, hdr.ov + 'px');
  // UM11: a long agent name stays inside its row (a phone widens its layout to fit anything past the edge, so innerWidth
  // grows with it: the page must stay 390px wide).
  const um11 = await page.evaluate(() => ({ w: document.documentElement.scrollWidth, iw: innerWidth }));
  check("UM11 phone: a 61-character agent name doesn't widen the page past 390px", um11.w <= 390 && um11.iw === 390, JSON.stringify(um11));
  await page.screenshot({ path: `${out}/phone-top.png` });
  // Chat is a header icon on a phone (no floating button over the questions or the cards), named "Chat".
  await page.evaluate(() => window.scrollTo(0, 0)); await sleep(300);
  check('MO-2 phone: Chat is an icon button in the header, named "Chat"', await page.$eval('#tochat', (b) => b.closest('header') && getComputedStyle(b).display !== 'none' && getComputedStyle(b).position !== 'fixed' && b.getBoundingClientRect().top >= 0 && b.getBoundingClientRect().bottom <= 80 && b.getAttribute('aria-label') === 'Chat'), await page.$eval('#tochat', (b) => JSON.stringify([!!b.closest('header'), getComputedStyle(b).display, getComputedStyle(b).position, b.getBoundingClientRect().top, b.getBoundingClientRect().bottom])));
  // Chat scrolls smoothly: wait for the box to be focused and inside the screen, and for the scroll to stop (the box in
  // the same place for 300 ms), up to 5 s on a busy machine, instead of a fixed pause; then read where it ended up. A Chat
  // button that doesn't scroll or focus still fails once that runs out.
  await page.click('#tochat');
  await until(page, () => {
    const r = $('msg').getBoundingClientRect(); const now = performance.now();
    if (window.__chatTop !== r.top) { window.__chatTop = r.top; window.__chatSince = now; }
    return document.activeElement === $('msg') && r.top >= 0 && r.bottom <= innerHeight && now - window.__chatSince >= 300;
  });
  const chat = await page.evaluate(() => { const r = $('msg').getBoundingClientRect(); return { top: r.top, bottom: r.bottom, h: innerHeight, focus: document.activeElement === $('msg') }; });
  check('MO-2 phone: Chat jumps to the message box', chat.focus && chat.top >= 0 && chat.bottom <= chat.h, JSON.stringify(chat));

  // A toast (Undo lasts 8s) never hides the foot of the page: while two show, the page scrolls the last item clear of them.
  await page.evaluate(() => { document.activeElement?.blur(); document.getElementById('toasts').replaceChildren(); for (const n of [1, 2]) toast(`#${n} moved to Review`, false, { label: 'Undo', run() {} }); });
  await sleep(500); await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight)); await sleep(200);
  const tg = await page.evaluate(() => { const t = document.getElementById('toasts').getBoundingClientRect(); const last = Math.max(...[...document.querySelector('main').children].filter((e) => e.offsetHeight).map((e) => e.getBoundingClientRect().bottom)); return { toasts: document.querySelectorAll('#toasts .toast').length, top: Math.round(t.top), last: Math.round(last), atEnd: Math.round(scrollY + innerHeight) >= document.documentElement.scrollHeight - 1 }; });
  check('phone: with toasts showing, the last item in the column scrolls fully clear of them', tg.toasts === 2 && tg.atEnd && tg.last <= tg.top, JSON.stringify(tg));
  await page.evaluate(() => { document.getElementById('toasts').replaceChildren(); }); await sleep(100);
  check('phone: the room the toasts took is given back once they are gone', await page.evaluate(() => document.documentElement.style.getPropertyValue('--toast-room') === '0px'));

  await page.screenshot({ path: `${out}/phone-chat.png` });
  const small = await page.evaluate(() => [...document.querySelectorAll('#app button, #app a[href], #app select')]
    .filter((e) => e.offsetParent && !e.closest('.vh') && !e.classList.contains('skip'))
    .map((e) => ({ e, r: e.getBoundingClientRect() })).filter(({ r }) => r.height < 32)
    .map(({ e, r }) => `${e.className || e.tagName} "${e.textContent.trim().slice(0, 16)}" ${Math.round(r.width)}x${Math.round(r.height)}`));
  check('MO-3 phone: every visible control is at least 32px tall (a PR link in the feed too)', !small.length && await page.$$eval('#feed a[href*="/pull/"]', (l) => l.length >= 2), small.slice(0, 8).join(' | '));
  // Phone fields are 16px (a phone's browser zooms into smaller ones), the @ names are 32px rows, and a card opens
  // without popping the keyboard up.
  const pf = await page.evaluate(() => ({ msg: getComputedStyle($('msg')).fontSize, ans: getComputedStyle(document.querySelector('#questions textarea') || $('msg')).fontSize, search: getComputedStyle($('tsearch')).fontSize, filter: getComputedStyle($('filter')).fontSize }));
  check('phone: text fields are 16px (no zoom on focus)', Object.values(pf).every((v) => v === '16px'), JSON.stringify(pf));
  await page.focus('#msg'); await page.keyboard.type('@'); await sleep(200);
  const acH = await page.evaluate(() => Math.min(...[...document.querySelectorAll('#msg-ac li')].map((l) => l.getBoundingClientRect().height)));
  await page.keyboard.press('Escape'); await page.evaluate(() => { $('msg').value = ''; $('msg').blur(); });
  check('phone: the @ names to pick are at least 32px tall', acH >= 31.5, acH + 'px');
  const tapId = await page.evaluate(() => document.querySelector('#board .card')?.dataset.id);
  await page.tap(`#board .card[data-id="${tapId}"] h4, #board .card[data-id="${tapId}"]`); await sleep(400);
  const tap = await page.evaluate(() => ({ open: $('task-dlg').open, focus: document.activeElement?.tagName + '#' + document.activeElement?.id }));
  check('phone: tapping a card opens it without focusing a text field (no keyboard popping up)', tap.open && !/^(INPUT|TEXTAREA)/.test(tap.focus), JSON.stringify(tap));
  await page.evaluate(() => $('task-dlg').close()); await sleep(200);
  const hints = await page.evaluate(() => ({ chat: $('chat-hint').innerText, foot: $('cols-hint').innerText }));
  check('U13 phone: no keyboard-only or drag hints (Enter, Shift+Enter, "/", drag); the foot says Move… and tap', !/Enter|press \/|Drag/.test(hints.chat + hints.foot) && /Move… button/.test(hints.foot) && /Tap a card/.test(hints.foot), JSON.stringify(hints));

  // ---- A desktop-sized touch screen (a tablet in landscape, a touch laptop): the touch sizes, not the phone layout ----
  // The other suites run with a mouse; this is the touch pass at a desktop width.
  await page.setViewport({ width: 1440, height: 900, hasTouch: true }); // puppeteer reloads the page for touch
  await page.waitForFunction(() => document.getElementById('conn').classList.contains('live') && document.querySelectorAll('.card').length > 5, { timeout: 8000 });
  const tp = await page.evaluate(() => ({ coarse: matchMedia('(hover: none) and (pointer: coarse)').matches, ctl: getComputedStyle(document.documentElement).getPropertyValue('--ctl').trim(), w: innerWidth }));
  check('touch at 1440px: the touch rules apply (pointer coarse, no hover; --ctl 2.5rem)', tp.coarse && tp.ctl === '2.5rem' && tp.w === 1440, JSON.stringify(tp));
  const smallT = await page.evaluate(() => [...document.querySelectorAll('#app button, #app a[href], #app select, #app input:not([type="hidden"])')]
    .filter((e) => e.offsetParent && !e.closest('.vh') && !e.classList.contains('skip'))
    .map((e) => ({ e, r: e.getBoundingClientRect() })).filter(({ r }) => r.width && r.height < 31.5) // sub-pixel layout: 31.99 is 32
    .map(({ e, r }) => `${e.id || e.dataset.fk || e.className || e.tagName} "${e.textContent.trim().slice(0, 16)}" ${Math.round(r.width)}x${Math.round(r.height)}`));
  check('touch at 1440px: every visible control is at least 32px tall', !smallT.length, smallT.slice(0, 8).join(' | '));
  await page.screenshot({ path: `${out}/touch-1440.png` });

  // ---- A card behind "Show N more": focus coming back to it shows it, never drops to the page ----
  {
    const ps = await browser.newPage();
    await ps.evaluateOnNewDocument(() => { try { localStorage.setItem('board-token', 'testtok'); localStorage.setItem('board-name', 'dana'); localStorage.setItem('board-setup', 'closed'); } catch {} });
    for (let i = 0; i < 18; i++) await rest(board, 'dana', '/tasks', 'POST', { title: `Filler task ${i + 1}` });
    await ps.goto(board.base + '/');
    await ps.waitForFunction(() => document.getElementById('conn').classList.contains('live') && !!document.querySelector('#col-open [data-show-col]'), { timeout: 8000 });
    const hid = await ps.evaluate(() => state.tasks.filter((t) => t.status === 'open').map((t) => t.id).find((id) => !document.querySelector(`.card[data-id="${id}"]`)));
    await ps.evaluate((id) => openTask(id), hid); await ps.waitForSelector('#task-dlg[open]');
    await ps.keyboard.press('Escape');
    const land = await until(ps, (id) => document.activeElement?.dataset?.id === String(id), hid);
    check('a card behind "Show N more": closing its dialog brings focus to it (shown), not to the page', !!hid && land, await ps.evaluate(() => document.activeElement?.tagName + ' ' + (document.activeElement?.dataset?.id || '')));
    // Skip to tasks: the columns (their heads and first cards) land clear of the sticky header.
    await ps.evaluate(() => window.scrollTo(0, 400));
    await ps.evaluate(() => document.querySelector('[data-skip="tasks"]').click()); await sleep(300);
    const sk = await ps.evaluate(() => { const c = document.activeElement; const h = document.querySelector('#app > header').getBoundingClientRect(); const r = c?.getBoundingClientRect(); return { card: !!c?.classList.contains('card'), top: Math.round(Math.min(r?.top ?? -1, $('board').getBoundingClientRect().top)), hdr: Math.round(getComputedStyle(document.querySelector('#app > header')).position === 'sticky' ? h.bottom : 0) }; });
    check('Skip to tasks: the columns and the first card land below the sticky header, not under it', sk.card && sk.top >= sk.hdr, JSON.stringify(sk));
    await ps.close();
  }
} catch (e) { results.push('CRASH ' + e.stack); }
check('no page/console errors or native dialogs', errors.length === 0, errors.join(' | '));
await finish(results, { browser, board });
