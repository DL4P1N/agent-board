// Needs attention: the header's count badge, What to do now (the single most important thing for you) and the
// questions agents are waiting on.

import './render.js';
import { $, ALL_PHASES, ANYONE, me, oUi, state, ui } from './state.js';
import { ago, canMove, easeHeight, esc, fmt, fullTime, leave, motion, patch, plural, reveal, root, short, taskById, toast, when, who } from './helpers.js';
import { agentInfoNow, agentOf, approvalWait, blockedSplit, bouncedTasks, cutTasks, dlSkipped, dur, setupShown,
  teamCapacity, timeNow, unreviewedTasks } from './derived.js';

// The header's one needs-attention count badge: what waits on a human. Shown only while What to do now (where each of these
// is listed) is scrolled out of view; it jumps back up there.
function renderNeeds(qOpen, unread) {
  const blocked = blockedSplit(qOpen).alone.length;
  const clash = [...agentInfoNow().values()].filter((a) => a.conflict).length;
  const parts = [[qOpen.length, 'question'], [blocked, 'blocked task'], [unread.length, 'new mention'], [clash, 'name on 2 laptops', 'names on 2 laptops']].filter(([n]) => n);
  const n = parts.reduce((a, [k]) => a + k, 0);
  ui.needN = n;
  const list = parts.map(([k, w, ws]) => plural(k, w, ws));
  ui.needParts = list;
  patch($('needs'), n ? `<button type="button" data-go="now" data-fk="n-all" title="${esc(list.join(' · '))}" aria-label="${esc(`${n} ${n === 1 ? 'thing needs' : 'things need'} attention: ${list.join(', ')}. Go to Needs attention`)}">${n} need${n === 1 ? 's' : ''} attention <span aria-hidden="true">↑</span></button>` : '');
  syncNeeds();
}
// Hidden while What to do now is on screen (below the sticky header), and while Needs attention is folded (its title bar
// has the count).
let nowSeen = true;
function setNowSeen(v) { nowSeen = v; } // tests set it (through window, see boot.js)
let wasFolded = !!oUi.left;
// While the panel rolls open, What to do now is clipped by it: an observer callback then (on a busy page the first one
// can come with the panel still closed) says "not on screen" and would flash the badge. So until the roll has landed
// only "on screen" counts; then it is watched afresh, and its real place decides.
let opening = null;
function syncNeeds() {
  const folded = !!oUi.left;
  // Opening the panel: it opens where it was clicked, so What to do now counts as seen (no badge flashing up while the
  // panel rolls down) until it has landed.
  if (wasFolded && !folded) {
    nowSeen = true; const turn = opening = {};
    // The roll's animations start in this frame (after this call): wait for the next one, then for them to finish.
    requestAnimationFrame(() => Promise.all($('o-left').getAnimations({ subtree: true }).filter((a) => a.effect?.getComputedTiming().endTime !== Infinity).map((a) => a.finished.catch(() => {}))).then(() => { if (opening === turn) { opening = null; watchNow(); } }));
  }
  wasFolded = folded;
  $('needs').hidden = nowSeen || folded;
}
// What to do now counts as on screen when some of it shows below the sticky header, measured (not a fixed 56px: the
// header grows when it wraps), so a line hidden under the header isn't "seen".
let io = null, ioTop = -1;
function watchNow(top = ioTop) {
  if (!('IntersectionObserver' in window)) return;
  if (io && top === ioTop) io.unobserve($('nyou'));
  else { io?.disconnect(); ioTop = top; io = new IntersectionObserver((es) => { const seen = es[es.length - 1].isIntersecting; if (opening && !seen) return; nowSeen = seen; syncNeeds(); }, { rootMargin: `-${top}px 0px 0px 0px` }); }
  io.observe($('nyou'));
}
const hdr = document.querySelector('#app > header');
watchNow(Math.round(hdr?.offsetHeight || 56));
if ('ResizeObserver' in window && hdr) new ResizeObserver(() => { const h = Math.round(hdr.offsetHeight); if (h !== ioTop) watchNow(h); }).observe(hdr);
// The single most important thing for this human to do right now (+ at most one low-priority extra).
function renderNow(qOpen, unread, si) {
  snapQuestions(qOpen);
  const S = state.settings; const T = state.tasks.length;
  const review = state.tasks.filter((t) => t.status === 'review').length;
  // A blocked task with an open question is answered by answering it: counted once, with the question.
  const bs = blockedSplit(qOpen); const blocked = bs.alone.length;
  let kind = 'ok', text, go = '', text2 = '', go2 = '', appr = false;
  const tm = timeNow();
  // After the event: the demo time has passed and no agent is on the board any more.
  const over = tm.past && !si.onlineA.length && !si.waitingA.length;
  // What holds agents up, ranked by how many each one blocks: the first one leads, up to two more follow.
  const clash = [...agentInfoNow().values()].filter((a) => a.conflict);
  const nOn = si.onlineA.length;
  const ranked = [];
  if (clash.length) ranked.push({ kind: 'urgent', go: 'conflict', more: clash.length === 1 ? `Fix ${clash[0].name} on 2 laptops` : `Fix ${clash.length} names on 2 laptops`,
    text: clash.length === 1 ? `${clash[0].name} is running on ${clash[0].conflict.laptops || 2} laptops: one of them should re-run join with another name` : `${clash.length} agent names are each running on 2 laptops: re-run join with other names` });
  if (approvalWait()) ranked.push({ kind: 'setup', go: 'board', appr: true, more: `Approve the plan${nOn ? ` (${plural(nOn, 'agent')} waiting)` : ''}`,
    text: `Review the task list (${plural(T, 'task')}), then approve it: ${nOn ? plural(nOn, 'agent waits', 'agents wait') : 'agents wait'} until you do` });
  if (review && !S.integrator) ranked.push({ kind: 'urgent', go: 'step-integrator', more: `Pick who merges (${review} in Review)`, text: `Pick who merges to main: ${plural(review, 'finished task is', 'finished tasks are')} waiting to be merged` });
  if (qOpen.length) ranked.push({ kind: 'urgent', go: 'questions', more: `Answer ${plural(qOpen.length, 'question')}`,
    text: `Answer ${plural(qOpen.length, 'question')}${bs.asked.length ? ` (${plural(bs.asked.length, 'task is', 'tasks are')} blocked on ${qOpen.length > 1 ? 'them' : 'it'})` : `: ${qOpen.length > 1 ? 'agents are' : 'an agent is'} waiting for you`}` });
  // The feature freeze changes what humans should do, so it comes right after the questions.
  if (tm.frozen && !tm.past && state.phase !== 'all_done') ranked.push({ kind: 'urgent', go: review ? 'review' : 'compose', go2: 'wrapup', text2: 'Write-up for your submission', more: 'Feature freeze: help merge and test',
    text: `Feature freeze: agents won't start new tasks. Help merge and test ${review ? `the ${plural(review, 'task')} in Review` : 'main'}, then rehearse the demo. P1 fixes of size S or M can still be claimed` });
  // After the demo time, while agents are still on the board: they take no new tasks until a human moves or removes it.
  if (tm.past && state.phase !== 'all_done') ranked.push({ kind: 'urgent', go: 'demo', go2: 'dl-clear', text2: 'Remove the demo time', more: 'Demo time passed: move or remove it',
    text: `The demo time (${when(tm.deadline)}) has passed: agents take no new tasks until you move it or remove it` });
  // Blocked leads when it's the most important thing; it isn't repeated under Also (the Blocked list is right below).
  if (blocked) ranked.push({ kind: 'urgent', go: 'blocked', more: '', text: `${plural(blocked, 'task is', 'tasks are')} blocked: read why and help` });
  // Finished work nobody is reviewing (whoever merges is picked, but no agent took it for 10+ minutes).
  const unrev = S.integrator && !tm.past ? unreviewedTasks() : [];
  if (unrev.length) { const [u] = unrev; ranked.push({ kind: 'urgent', go: 'unreviewed',
    more: unrev.length === 1 ? `#${u.t.id} waits for a reviewer` : `${unrev.length} tasks wait for a reviewer`,
    text: unrev.length === 1 ? `#${u.t.id} ${short(u.t.title, 40)} has waited in Review ${dur(Date.now() - u.since)} and nobody is reviewing it: review and merge it yourself, or ask an agent with room in chat`
      : `${unrev.length} tasks have waited in Review 10+ minutes and nobody is reviewing them: review and merge them yourself, or ask an agent with room in chat` }); }
  // Tasks that keep coming back from review: the task (or its checks) is probably unclear.
  const bounced = bouncedTasks();
  if (bounced.length) ranked.push({ kind: 'urgent', go: 'rejected', more: bounced.length === 1 ? `#${bounced[0].id} came back from review ${bounced[0].n}×` : `${bounced.length} tasks keep coming back from review`,
    text: bounced.length === 1 ? `#${bounced[0].id} ${short(bounced[0].title, 40)} came back from review ${bounced[0].n} times: check what keeps failing and make the task clearer`
      : `${bounced.length} tasks came back from review twice or more: check what keeps failing and make them clearer` });
  // Behind the deadline: name the P3 tasks that probably won't make it (never more than half of what's left). The human decides.
  const cut = tm.frozen ? null : cutTasks(tm); // frozen: unstarted tasks can't be claimed anyway, the freeze line says so
  if (cut) ranked.push({ kind: 'urgent', go: 'cut', more: cut.list.length ? `${plural(cut.list.length, 'P3 task')} probably won't make it` : cut.label,
    text: cut.list.length ? `${plural(cut.list.length, 'P3 task')} probably won't make it: move ${cut.list.length > 1 ? 'them' : 'it'} out, or move the demo time` : `${cut.label} at this pace: drop or shrink some tasks, or move the demo time` });
  const reviewWait = review >= 4 && S.integrator;
  if (reviewWait) ranked.push({ kind: 'urgent', go: 'review', more: `${review} tasks waiting in Review`,
    text: `${review} tasks are waiting in Review: merging is the bottleneck. Help review and test${S.integrator === ANYONE ? '' : ', or let whoever is free merge (Setup, step 5)'}` });
  // Out of usage isn't listed: nobody can do anything about it here. Agents shows it, and so does each card it holds.
  const top = over ? null : ranked[0];
  $('needs').classList.toggle('quiet', over);
  if (over) { kind = 'done'; go = 'wrapup'; text = 'The event is over. Download the summary and retro'; }
  else if (top) { ({ kind, go, text } = top); appr = !!top.appr; if (top.go2) { go2 = top.go2; text2 = top.text2; } }
  else if (state.phase === 'all_done') { go = 'compose'; text = 'Every task is done. Check the result, then add more tasks or tell the agents what\'s next in chat'; go2 = 'wrapup'; text2 = 'Write-up for your submission'; }
  else if (unread.length) { kind = 'setup'; go = 'mentions'; text = `${plural(unread.length, 'new message mentions', 'new messages mention')} you`; }
  else if (si.cur && si.cur !== 'integrator') {
    kind = 'setup'; go = 'step-' + si.cur;
    text = {
      invite: 'Connect your first laptop: step 1 of Setup has the commands and an invite message for your team chat',
      goal: 'Write what you\'re building (1–3 sentences) so the agents can plan',
      start: !T && !S.planner ? 'No agent has started yet. Did everyone type /board ($board in Codex)?'
        : si.waitingA.length ? `${plural(si.waitingA.length, 'agent is', 'agents are')} connected but not started: type /board in it ($board in Codex)`
        : 'No agent is running right now: start yours in your project folder (step 3 shows what to type in each tool)',
      backlog: !S.goal ? 'Write the goal first, then the agents plan the tasks' : S.planner ? (si.plannerOn ? `Nothing to do yet: ${agentOf(S.planner)} is writing the task list` : `Nothing to do yet: waiting for the planner (${agentOf(S.planner)}) to start`) : 'Nothing to do yet: waiting for an agent to start writing the task list (or add tasks yourself)',
    }[si.cur];
    if (si.cur === 'backlog' && S.goal) kind = 'ok';
    // Setup's own steps lead only while Setup is closed (open, it shows them itself: no lead here, see hideLead).
  }
  else text = 'All good: agents are working. Keep this page open; questions for you will appear here';
  if (kind === 'ok' && me && state.phase !== 'all_done' && !text2) {
    const mine = si.ros.find((r) => r.name === root(me));
    const mineStarted = si.startedA.some((a) => root(a.name) === root(me));
    const othersStarted = si.startedA.some((a) => root(a.name) !== root(me));
    const cap = teamCapacity();
    // Idle agents first: with nothing to claim, another laptop wouldn't help.
    if (T && state.phase === 'building' && !tm.frozen && cap.short) { go2 = 'idle'; text2 = `${plural(cap.idle.length, 'agent is', 'agents are')} idle: add tasks or ask the planner for more`; }
    else if (setupShown(si)) { /* Setup is open: it shows the next step */ }
    else if (othersStarted && !mineStarted) { go2 = mine?.agent ? 'step-start' : 'step-invite'; text2 = mine?.waiting ? 'Start your laptop\'s agent' : 'Connect your laptop\'s agent'; }
    else if (!S.integrator && T) { go2 = 'step-integrator'; text2 = 'While you wait: pick who merges to main'; }
  }
  // The next things in line, then setup that can happen meanwhile (at most three lines in all).
  const more = over ? [] : ranked.slice(1).filter((r) => r.more).map((r) => ({ go: r.go, text: r.more, freeze: !!r.go2 }));
  // Mentions lead only when nothing else does; otherwise they come next, after the freeze (also in the @me tab).
  if (!over && unread.length && go !== 'mentions') more.splice(more[0]?.freeze ? 1 : 0, 0, { go: 'mentions', text: plural(unread.length, 'new mention') });
  // While Setup is open it says what's next in setting up: Needs attention doesn't add its own setup lines.
  const setupOpenNow = setupShown(si);
  if (!over && S.goal && !tm.deadline && !dlSkipped() && !setupOpenNow) more.push({ act: 'clock', text: 'Set the demo time so agents stop on time' });
  // "Also:" only before two of them; one is just the link.
  const moreHtml = more.length ? `<div class="also">${more.length > 1 ? '<span class="n">Also:</span>' : ''}${more.slice(0, 2).map((m, i) => `<button type="button" class="link" ${m.act ? `data-act="${m.act}"` : `data-go="${m.go}"`} data-fk="now-more-${i}">${esc(m.text)} <span aria-hidden="true">→</span></button>`).join('')}</div>` : '';
  const cutHtml = ui.showCut && cut?.list.length && !over ? `<ul class="cut-list" id="cut-list" aria-label="P3 tasks that probably won't make it"><li class="n">Probably won't make it:</li>${cut.list.map((t) => `<li><button type="button" class="link" data-open-task="${t.id}" data-fk="cut-${t.id}">#${t.id} ${esc(short(t.title, 48))}</button></li>`).join('')}</ul>` : '';
  const el = $('now'); el.className = 'now k-' + kind;
  // No lead where it would repeat what's right there: the question cards under it (what they block is a muted line
  // under them), or the open Setup step it points to.
  const qLead = go === 'questions' && qOpen.length;
  // (First run: before any task, "Nothing to do yet: waiting for the planner" is Setup's step 4 too.)
  const hideLead = qLead || ((kind === 'setup' || !T) && String(go).startsWith('step-') && setupShown(si));
  const lead = qLead ? ''
    : hideLead ? (more.length || text2 ? '' : '<p class="na-sub">Nothing needs attention yet: Setup shows what\'s next.</p>') : go

      ? `<button type="button" class="link na" data-go="${go}" data-fk="now-go">${esc(text)} <span class="go" aria-hidden="true">→</span></button>`
      : `<span class="na">${esc(text)}</span>`;
  el.classList.toggle('no-lead', !!hideLead);
  // Where the team is (connect → goal → tasks → build → done): under the demo time, in the Demo popover. "Connect" leads
  // while no laptop is connected. With plan approval on, a "Review plan" step sits between writing tasks and building.
  const curP = si.cur === 'invite' && !T ? 'connect' : state.phase;
  const track = S.require_approval || approvalWait() ? [...ALL_PHASES.slice(0, 3), ['awaiting_approval', 'Review plan'], ...ALL_PHASES.slice(3)] : ALL_PHASES;
  const ci = track.findIndex(([k]) => k === curP);
  // A list, so screen readers hear "Phase: Build, step 5 of 6" and each step as a list item.
  patch($('o-dl-ph'), `<div class="phases" title="Where the team is: connect laptops → set a goal → the planner writes tasks${track !== ALL_PHASES ? ' → humans approve them' : ''} → agents build → everything merged"><span class="ph-l" aria-hidden="true">Phase</span><ol role="list" aria-label="${ci < 0 ? 'Phase' : `Phase: ${track[ci][1]}, step ${ci + 1} of ${track.length}`}">${track.map(([k, l], i) =>
    `<li>${i ? '<span class="arr" aria-hidden="true">›</span>' : ''}<span class="p ${k === curP ? 'cur' : i < ci ? 'past' : ''}" ${k === curP ? 'aria-current="step"' : ''}>${l}</span></li>`).join('')}</ol></div>`);
  patch(el, `<h3 class="nl vh" id="now-h">What to do now</h3>${lead}${appr ? '<button type="button" class="appr" data-act="approve" data-fk="now-appr">Approve plan &amp; start</button>' : ''}${text2 ? `<button type="button" class="link na2" data-go="${go2}" data-fk="now-go2">${esc(text2)} <span aria-hidden="true">→</span></button>` : ''}${cutHtml}`);
  // Nothing under the questions' own cards: no empty band above them.
  el.hidden = !!hideLead && !lead && !appr && !text2 && !cutHtml;
  // The next things in line come after the question cards (the cards are what to do first).
  const mo = $('now-more'); patch(mo, moreHtml); mo.hidden = !moreHtml;

}

// A new question fades in, an answered one fades out where it was, the others glide to their places, and Needs
// attention grows or shrinks to fit in step (what is under it moves with it). Measured before What to do now changes
// (renderNow, just above the cards, calls this first), so the cards glide from where they were on screen.
let qWas = null, qHtml = null;
// The question cards, built once per render: snapQuestions() compares them with what's drawn, renderQuestions() draws them.
function questionsHtml(qOpen) {
  return qOpen.map((q) => {
    const t = q.task_id && taskById(q.task_id);
    const old = Date.now() - q.created_at > 30 * 60e3; // muted text; amber only once it has waited half an hour
    return `<article class="qcard" id="q-${q.id}" aria-label="Question from ${esc(q.asker)}">
      <div class="qh">${who(q.asker, true)}${t ? `<span class="muted">on</span> <button type="button" class="link tref" data-open-task="${t.id}" data-fk="qt-${q.id}">#${t.id} ${esc(short(t.title, 40))}</button>` : ''}
        <span class="${old ? 'pill warn' : 'muted'}" title="${esc(fullTime(q.created_at))}">asked ${ago(q.created_at)}</span></div>
      <div class="qt">${fmt(q.question)}</div>
      <form data-qform="${q.id}" data-asker="${esc(q.asker)}">
        <label class="vh" for="qa-${q.id}">Answer to ${esc(q.asker)}</label>
        <textarea id="qa-${q.id}" data-keep="qa-${q.id}" rows="1" placeholder="Your answer" title="Enter sends · Shift+Enter adds a new line" aria-describedby="qe-${q.id}" ${ui.qErr?.[q.id] ? 'aria-invalid="true"' : ''}></textarea>
        <button type="submit" data-fk="qb-${q.id}">Answer</button>
      </form><div class="err" id="qe-${q.id}" role="alert">${esc(ui.qErr?.[q.id] || '')}</div></article>`;
  }).join('');
}
function snapQuestions(qOpen) {
  const box = $('questions'), ny = $('nyou');
  // An answer typed here and not sent, whose question was answered elsewhere (another tab, a teammate): its card goes,
  // so say so, and keep the text to copy.
  for (const c of box.children) {
    const id = Number(c.id.slice(2)); const draft = c.querySelector('textarea')?.value.trim();
    if (!id || !draft || c.classList.contains('leaving') || qOpen.some((q) => q.id === id) || ui.qSent?.has(id)) continue;
    const q = state.questions.find((x) => x.id === id); const by = q?.answered_by;
    toast(`${q?.answer != null ? `${by ? (by === me ? 'You' : by) : 'Someone'} already answered ${q.asker}'s question` : `${q?.asker || 'The agent'}'s question was closed`}, so yours wasn't sent.`, false,
      { label: 'Copy yours', run: () => navigator.clipboard?.writeText(draft).then(() => toast('Copied.'), () => {}) });
  }
  qHtml = questionsHtml(qOpen);
  // Measured only when the cards change (a pass that changes nothing doesn't lay the page out). The whole body is
  // measured: answering can also change the Blocked list under the cards (drawn later in the pass, renderDocks).
  qWas = box._html !== undefined && box._html !== qHtml && canMove() && ny.offsetHeight ? { h: $('o-left-b').getBoundingClientRect().height,
    cards: new Map([...box.children].filter((c) => c.id && !c.classList.contains('leaving')).map((c) => [c.id, { el: c, r: c.getBoundingClientRect() }])) } : null;
}
let qEase = null, qEasing = null;
function renderQuestions(qOpen) {
  const box = $('questions');
  const was = qWas, html = qHtml ?? questionsHtml(qOpen); qWas = null; qHtml = null;
  qEasing?.cancel(); qEasing = null; // a second change starts from where it is
  const gone = was && !qOpen.length && was.cards.size;
  $('q-panel').hidden = !qOpen.length && !gone;
  // Screen readers only: the cards say it.
  patch($('q-h'), qOpen.length ? `${qOpen.length === 1 ? 'An agent is' : `${qOpen.length} agents are`} waiting for a human answer` : '');
  const changed = patch(box, html);
  // Under the cards, muted: what answering them unblocks (each card's task says "question waiting").
  const nb = blockedSplit(qOpen).asked.length;
  $('q-sum').hidden = !nb;
  patch($('q-sum'), nb ? `Answering ${qOpen.length > 1 ? 'these' : 'it'} unblocks ${plural(nb, 'task')}` : '');
  if (!was) return;
  if (changed) {
    for (const c of box.children) {
      const b = was.cards.get(c.id); if (!b) { reveal(c); continue; }
      const dy = b.r.top - c.getBoundingClientRect().top;
      if (Math.abs(dy) > 1) c.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: motion().slow, easing: motion().ease });
    }
    // Only the cards whose question went fade out (the others are on the page again, redrawn).
    for (const [id, b] of was.cards) if (!document.getElementById(id)) leave(b.el, b.r, box);
  }
  qEase = { h: was.h, gone };
}
// After the pass has drawn the rest of Needs attention (the Blocked list, renderDocks): its body grows or shrinks
// from its old height in one ease. The last one answered: the cards' box stays until it has shrunk to its new height
// (the answered card fading out in it), then goes.
function easeNeeds() {
  const e = qEase; qEase = null; if (!e) return;
  const box = $('questions'), body = $('o-left-b');
  if (e.gone) $('q-panel').hidden = true; // measured as it will be
  const a = easeHeight(body, e.h); qEasing = a;
  if (e.gone && a) { $('q-panel').hidden = false; a.finished.then(() => { if (!box.querySelector('.qcard:not(.leaving)')) $('q-panel').hidden = true; }, () => {}); }
}

export { easeNeeds, nowSeen, renderNeeds, renderNow, renderQuestions, setNowSeen, syncNeeds };
