import assert from 'node:assert/strict';
import test from 'node:test';

import type { SessionTabOwner } from '@/modules/database/index.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  classifyAsideShell,
  classifyToolCall,
  readOpenedTabs,
  readReplBorrows,
  SideViewTracker,
  type AsideCall,
  type ListedTab,
} from '@/modules/side-view/side-view.tracker.js';

// naru (M17, docs/specs/side-view.md §5.2): which Aside tabs a session gets, from tab lists around its calls.

const A = 'A'.repeat(32);
const B = 'B'.repeat(32);
const C = 'C'.repeat(32);
const U = 'D'.repeat(32); // the user's own tab

function tab(id: string, url = `https://example.com/${id.slice(0, 2)}`, active = false): ListedTab {
  return { id, url, title: url, active };
}

const repl = (code = 'await openTab("https://example.com/AA")'): AsideCall => classifyToolCall('mcp__aside__repl', { code })!;
const openedLine = (url: string) => [{ type: 'text', text: `✔︎ Opened a new tab and set it active: tabs[0], page → Example (${url})\n- title: "Example"` }];

function harness(initial: ListedTab[]) {
  let tabs = [...initial];
  /** Rows of the session 's1'; other sessions' rows in `others`. */
  const rows = new Map<string, { owner: SessionTabOwner; closed: boolean; touched: number }>();
  const others = new Map<string, Map<string, SessionTabOwner>>();
  const events: Array<{ sessionId?: string; reason: string; turnStart: boolean; focus: string | null; agent: boolean }> = [];
  let held = false;
  const scenes: string[] = [];
  /** Session 's1' rows in the order their last_active was written (record or touch). */
  const order: string[] = [];
  let clock = 0;
  const tracker = new SideViewTracker({
    listTabs: async () => tabs.map((item) => ({ ...item })),
    recordTab: (sessionId, id, owner) => {
      if (sessionId !== 's1') {
        if (!others.has(sessionId)) others.set(sessionId, new Map());
        others.get(sessionId)!.set(id, owner);
        return;
      }
      const row = rows.get(id);
      if (row) row.closed = false;
      else rows.set(id, { owner, closed: false, touched: 0 });
      order.push(id);
    },
    claimedElsewhere: (sessionId, id) => (sessionId === 's1' ? [...others.values()].some((map) => map.has(id)) : rows.has(id) && !rows.get(id)!.closed),
    releaseElsewhere: (sessionId, id) => {
      if (sessionId === 's1') for (const map of others.values()) map.delete(id);
      else rows.delete(id);
    },
    touchTab: (sessionId, id) => {
      const row = sessionId === 's1' ? rows.get(id) : null;
      if (row) row.touched += 1;
      if (row) order.push(id);
    },
    closeTab: (sessionId, id) => {
      const row = sessionId === 's1' ? rows.get(id) : null;
      if (row) row.closed = true;
    },
    sessionTabIds: (sessionId) => (sessionId === 's1'
      ? new Set([...rows].filter(([, row]) => !row.closed).map(([id]) => id))
      : new Set(others.get(sessionId)?.keys() ?? [])),
    isHeld: () => held,
    announce: (event) => events.push({ ...(event.sessionId !== 's1' ? { sessionId: event.sessionId } : {}), reason: event.reason, turnStart: event.turnStart, focus: event.focus, agent: event.agent }),
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
      await new Promise((resolve) => setImmediate(resolve));
    },
    pollMs: 5,
    capture: async (id) => Buffer.from(id),
    storeScene: (_sessionId, id) => { scenes.push(id); },
  });
  return {
    tracker,
    rows,
    others,
    events,
    scenes,
    order,
    set: (next: ListedTab[]) => { tabs = next; },
    hold: (value: boolean) => { held = value; },
    advance: (ms: number) => { clock += ms; },
  };
}

test('classifies Aside tool calls and shell commands', () => {
  assert.deepEqual(classifyToolCall('mcp__aside__repl', { code: 'await openTab("x")' }), { kind: 'repl', borrowIds: [], borrowActive: false, borrowLast: false, opens: 1, openTargets: [], shell: false });
  assert.deepEqual(classifyToolCall('mcp__aside__repl', { code: 'await gmail.getThread(1, "t")' }), { kind: 'repl', borrowIds: [], borrowActive: false, borrowLast: false, opens: 0, openTargets: [], shell: false });
  assert.deepEqual(classifyToolCall('mcp__aside__exec', { prompt: 'x' }), { kind: 'agent', background: false });
  assert.equal(classifyToolCall('Read', { file_path: '/x' }), null);
  assert.equal(classifyToolCall('Bash', { command: 'ls -la' }), null);
  assert.deepEqual(classifyToolCall('Bash', { command: 'aside exec --json "find flights"', run_in_background: true }), { kind: 'agent', background: true });
  assert.deepEqual(classifyAsideShell('cd /tmp && aside --effort low --json "Open example.org"'), { kind: 'agent', background: false });
  assert.deepEqual(classifyAsideShell('aside repl "console.log(1)"'), { kind: 'repl', borrowIds: [], borrowActive: false, borrowLast: false, opens: 0, openTargets: [], shell: true });
  // The inline code runs past the `;` inside its quotes.
  assert.equal((classifyAsideShell(`cd /x && aside repl "await sleep(1); const p = await openTab('https://a.example/'); console.log(1)" 2>&1 | head`) as { opens: number }).opens, 1);
  // A file written by the same command is not known yet; one that exists is read.
  assert.equal((classifyAsideShell("cat > g1.js <<'EOF'\nawait openTab('u')\nEOF\naside repl --file /nonexistent/g1.js") as { opens: number | null }).opens, null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'side-view-'));
  fs.writeFileSync(path.join(dir, 'g2.js'), 'const t = await gmail.listThreads(1)');
  assert.equal((classifyAsideShell('aside repl --file g2.js', dir) as { opens: number | null }).opens, 0);
  fs.rmSync(dir, { recursive: true, force: true });
  // `aside` must be the command, not an argument or a word in a message.
  assert.equal(classifyAsideShell('grep -rn aside "server/modules"'), null);
  assert.equal(classifyAsideShell('git commit -m "side view: aside \"tabs\" fix"'), null);
  assert.equal(classifyAsideShell('aside guide repl 2>&1 | head -200; aside memory search "x" --json'), null);
  assert.equal(classifyAsideShell('aside skills show gmail'), null);
  assert.deepEqual(classifyAsideShell('timeout 60 aside exec "x"'), { kind: 'agent', background: false });
  // Text that only talks about it: a backticked name in a message, code written by a heredoc.
  assert.equal(classifyAsideShell('git commit -m "side-view: `aside repl` tabs close on exit"'), null);
  assert.equal(classifyAsideShell("cat > body.ts <<'EOF'\n// `aside repl` in a shell closes its tabs\naside repl \"await openTab('x')\"\nconst re = /openTab\\(/;\nEOF\nwc -l body.ts"), null);
  // A real command after the heredoc still counts.
  assert.equal(classifyAsideShell("cat > g.js <<'EOF'\nawait openTab('https://a.example/')\nEOF\naside repl --file g.js")?.kind, 'repl');
  assert.equal(classifyAsideShell('aside session list'), null);
  assert.equal(classifyAsideShell('aside help exec'), null);
  assert.equal(classifyAsideShell('aside --version'), null);
  assert.equal(classifyAsideShell('echo inside the aside folder'), null);
  assert.equal(classifyAsideShell('cat ~/.aside/u/0/x.json'), null);
  assert.deepEqual(classifyAsideShell('/Users/me/.local/bin/aside exec "x"'), { kind: 'agent', background: false });
});

test('reads the tabs a REPL snippet borrows', () => {
  assert.deepEqual(readReplBorrows(`const p = await attachBrowserTab('${A.toLowerCase()}');`), { borrowIds: [A], borrowActive: false, borrowLast: true });
  assert.deepEqual(readReplBorrows(`await attachBrowserTab("tab:${B}")`), { borrowIds: [B], borrowActive: false, borrowLast: true });
  assert.deepEqual(readReplBorrows('await attachActiveBrowserTab()'), { borrowIds: [], borrowActive: true, borrowLast: true });
  assert.deepEqual(readReplBorrows('await attachBrowserTab(id)'), { borrowIds: [], borrowActive: false, borrowLast: false });
  // In code order; an attach after the last openTab is where the snippet ends.
  assert.deepEqual(readReplBorrows(`await attachBrowserTab('${A}'); await attachBrowserTab('${B}')`), { borrowIds: [A, B], borrowActive: false, borrowLast: true });
  assert.equal(readReplBorrows(`await attachBrowserTab('${A}'); await openTab('https://x.example/')`).borrowLast, false);
});

test("a tab that appears across Claude's REPL call is Claude's; the user's tabs never are", async () => {
  const h = harness([tab(U, 'https://mail.example/', true)]);
  const turn = { announced: false };
  await h.tracker.before('t1', 's1', repl(), turn);
  h.set([tab(U, 'https://mail.example/', true), tab(A)]);
  await h.tracker.after('t1', openedLine('https://example.com/AA'));
  assert.deepEqual([...h.rows.keys()], [A]);
  assert.equal(h.rows.get(A)?.owner, 'claude');
  assert.deepEqual(h.scenes, [A]);
  // The side view opens when the tab is there, not when the call starts.
  assert.deepEqual(h.events, [
    { reason: 'work', turnStart: false, focus: null, agent: false },
    { reason: 'tabs', turnStart: true, focus: A, agent: false },
  ]);

  // The second call of the same turn does not open the side view again; a page change moves the focus.
  await h.tracker.before('t2', 's1', repl('await tabs[0].goto("https://example.com/next")'), turn);
  h.set([tab(U, 'https://mail.example/', true), tab(A, 'https://example.com/next')]);
  await h.tracker.after('t2');
  assert.equal(h.events[2].turnStart, false);
  assert.equal(h.events[3].focus, A);
  assert.equal(h.rows.get(A)?.touched, 1);
});

test('a call that puts an old tab back and then attaches another shows the one it ended on', async () => {
  // 2026-11-25: Claude sent its old AWS tab back to Google, then attached the agent's AWS tab.
  // The side view kept showing Google (first attach, touched 1 ms later).
  const h = harness([tab(U, 'https://aws.example/pay'), tab(B, 'https://aws.example/pay')]);
  await h.tracker.before('t0', 's1', repl(`await attachBrowserTab('${U}'); await attachBrowserTab('${B}')`), { announced: false });
  await h.tracker.after('t0', [{ type: 'text', text: 'ok' }]);
  const touchedBefore = h.rows.get(B)!.touched;
  await h.tracker.before('t1', 's1', repl(`const old = await attachBrowserTab('${U}'); await old.goto('https://www.google.com/'); page = await attachBrowserTab('${B}');`), { announced: true });
  h.set([tab(U, 'https://www.google.com/'), tab(B, 'https://aws.example/pay')]);
  await h.tracker.after('t1', [{ type: 'text', text: 'ok' }]);
  assert.equal(h.events.at(-1)?.focus, B);
  // B is touched after U, so it is also the newest tab in the session's list.
  assert.equal(h.rows.get(B)!.touched, touchedBefore + 1);
  assert.deepEqual(h.order.filter((id) => id === U || id === B).slice(-2), [U, B]);
});

test('attachActiveBrowserTab borrows the tab that was active before the call', async () => {
  const h = harness([tab(U, 'https://shop.example/', true), tab(B)]);
  const turn = { announced: false };
  await h.tracker.before('t1', 's1', repl('const p = await attachActiveBrowserTab(); console.log(await snapshot(p))'), turn);
  await h.tracker.after('t1', [{ type: 'text', text: 'Shop' }]);
  assert.equal(h.rows.get(U)?.owner, 'borrowed');
  assert.equal(h.rows.has(B), false);
  assert.equal(h.events.at(-1)?.turnStart, true);
});

test('a closed session tab is marked closed', async () => {
  const h = harness([]);
  await h.tracker.before('t1', 's1', repl(), { announced: false });
  h.set([tab(A)]);
  await h.tracker.after('t1', openedLine('https://example.com/AA'));
  await h.tracker.before('t2', 's1', repl('console.log(1)'), { announced: true });
  h.set([]);
  await h.tracker.after('t2', [{ type: 'text', text: '1' }]);
  assert.equal(h.rows.get(A)?.closed, true);
});

test('an agent run records the tabs it opens while it runs, even if it closes them before it ends', async () => {
  const h = harness([tab(U, 'https://mail.example/', true)]);
  await h.tracker.before('x1', 's1', { kind: 'agent', background: false }, { announced: false });
  assert.equal(h.tracker.agentBusy, true);
  h.set([tab(U, 'https://mail.example/', true), tab(B)]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(h.rows.get(B)?.owner, 'agent');
  // A picture of the agent's tab is kept while it works (it closes the tab itself).
  assert.ok(h.scenes.includes(B));
  h.set([tab(U, 'https://mail.example/', true)]);
  await h.tracker.after('x1');
  assert.equal(h.rows.get(B)?.closed, true);
  assert.equal(h.tracker.agentBusy, false);
  assert.ok(h.events.some((event) => event.agent && event.focus === B));
  // Opened once, when the agent's tab appeared.
  assert.equal(h.events.filter((event) => event.turnStart).length, 1);
  assert.equal(h.events.find((event) => event.turnStart)?.focus, B);
  h.tracker.stop();
});

test('an agent run that opens no tab does not open the side view', async () => {
  const h = harness([tab(U, 'https://mail.example/', true)]);
  await h.tracker.before('x1', 's1', { kind: 'agent', background: false }, { announced: false });
  await new Promise((resolve) => setTimeout(resolve, 20));
  await h.tracker.after('x1');
  assert.equal(h.rows.size, 0);
  assert.equal(h.events.some((event) => event.turnStart), false);
});

test('a REPL call that opens no tab (Gmail, a tab list) opens nothing, even if a tab appears meanwhile', async () => {
  const h = harness([tab(U, 'https://mail.example/', true)]);
  await h.tracker.before('t1', 's1', repl("const t = await gmail.getThread(1, 'thread-f:1'); console.log(t.messages.length)"), { announced: false });
  h.set([tab(U, 'https://mail.example/', true), tab(C, 'https://news.example/')]); // the user opened a tab meanwhile
  await h.tracker.after('t1', [{ type: 'text', text: '3' }]);
  assert.equal(h.rows.size, 0);
  assert.equal(h.events.some((event) => event.turnStart), false);
});

test("two conversations' REPL calls overlap: each keeps only the tab Aside named for it", async () => {
  const h = harness([]);
  // s1 starts a long call; s2 opens its tab while s1's call still runs, and its call ends first.
  await h.tracker.before('a1', 's1', repl('const p = await openTab("https://a.example/"); await sleep(9000)'), { announced: false });
  await h.tracker.before('b1', 's2', repl('const q = await openTab("https://b.example/")'), { announced: false });
  h.set([tab(A, 'https://a.example/'), tab(B, 'https://b.example/')]);
  await h.tracker.after('b1', openedLine('https://b.example/'));
  await h.tracker.after('a1', openedLine('https://a.example/'));
  assert.deepEqual([...h.rows.keys()], [A]);
  assert.deepEqual([...(h.others.get('s2')?.keys() ?? [])], [B]);
});

test('a tab another conversation holds is not taken when the result names no address', async () => {
  const h = harness([]);
  await h.tracker.before('a1', 's1', repl(), { announced: false });
  await h.tracker.before('b1', 's2', repl(), { announced: false });
  h.set([tab(A), tab(B)]);
  await h.tracker.after('b1', openedLine('https://example.com/BB'));
  // s1's result has an "Opened" line without an address it can match.
  await h.tracker.after('a1', [{ type: 'text', text: '✔︎ Opened a new tab and set it active: tabs[0]' }]);
  assert.deepEqual([...h.rows.keys()], [A]);
});

test('a shell `aside repl` whose tab closes when the command exits: caught while it runs, with its picture', async () => {
  const h = harness([tab(U, 'https://mail.example/', true)]);
  const call = classifyToolCall('Bash', { command: `aside repl "const gw = await openTab('https://wiki.example/Gwennen'); await sleep(4000); console.log(1)"` })!;
  assert.equal(call.kind === 'repl' && call.shell, true);
  await h.tracker.before('s1-1', 's1', call, { announced: false });
  h.set([tab(U, 'https://mail.example/', true), tab(A, 'https://wiki.example/Gwennen')]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  h.set([tab(U, 'https://mail.example/', true)]); // the CLI exited and Aside closed its tab
  await h.tracker.after('s1-1', { stdout: '✔︎ Opened a new tab and set it active: tabs[0], page → Gwennen | Wiki (https://wiki.example/Gwennen)\nGwennen', stderr: '' });
  assert.equal(h.rows.get(A)?.owner, 'claude');
  assert.equal(h.rows.get(A)?.closed, true);
  assert.deepEqual(h.scenes, [A]);
  // Shown while it ran (the tab was on the site its code opens), once.
  assert.equal(h.events.filter((event) => event.turnStart).length, 1);
  assert.equal(h.events.findIndex((event) => event.turnStart) < h.events.length - 1, true);
  assert.equal(h.rows.has(U), false);
});

test("a long REPL call shows Claude's tab while it still runs, once it is on the site the code opens", async () => {
  const h = harness([tab(U, 'https://mail.example/', true)]);
  const call = repl("const p = await openTab('https://www.shop.example/item/1'); await sleep(20000); await p.locator('e3').click()");
  assert.deepEqual(call.kind === 'repl' && call.openTargets, ['https://www.shop.example/item/1']);
  await h.tracker.before('t1', 's1', call, { announced: false });
  // First sight: still blank — not yet. A tab the user opens elsewhere meanwhile — never.
  h.set([tab(U, 'https://mail.example/', true), tab(A, 'about:blank'), tab(C, 'https://news.example/')]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(h.events.some((event) => event.turnStart), false);
  // Loaded (redirected inside the site): shown now, before the call ends.
  h.set([tab(U, 'https://mail.example/', true), tab(A, 'https://shop.example/login'), tab(C, 'https://news.example/')]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const opened = h.events.find((event) => event.turnStart);
  assert.equal(opened?.focus, A);
  assert.equal(h.rows.get(A)?.owner, 'claude');
  await h.tracker.after('t1', openedLine('https://www.shop.example/item/1'));
  assert.deepEqual([...h.rows.keys()], [A]);
  assert.equal(h.events.filter((event) => event.turnStart).length, 1);
});

test('reads the addresses a REPL snippet opens', () => {
  const call = classifyToolCall('Bash', { command: `aside repl "const gw = await openTab(\\"https://wiki.example/G\\"); const r = await openTab('https://b.example/x')"` });
  assert.deepEqual(call?.kind === 'repl' && call.openTargets, ['https://wiki.example/G', 'https://b.example/x']);
});

test('reads the tabs a REPL result says it opened', () => {
  assert.equal(readOpenedTabs(undefined), null);
  assert.deepEqual(readOpenedTabs([{ type: 'text', text: 'no tabs' }]), { count: 0, urls: [] });
  assert.deepEqual(
    readOpenedTabs({ content: [{ type: 'text', text: '✔︎ Opened a new tab and set it active: tabs[0], page → A (b) (https://a.example/x?y=(1))\n✔︎ Opened a new tab and set it active: tabs[1], page → B (https://b.example/)\n' }] }),
    { count: 2, urls: ['https://a.example/x?y=(1)', 'https://b.example/'] },
  );
});

test('a second agent run waits for the first one to end', async () => {
  const h = harness([]);
  await h.tracker.before('x1', 's1', { kind: 'agent', background: false }, { announced: false });
  let secondStarted = false;
  const second = h.tracker.before('x2', 's2', { kind: 'agent', background: false }, { announced: false }).then(() => { secondStarted = true; });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(secondStarted, false);
  await h.tracker.after('x1');
  await second;
  assert.equal(secondStarted, true);
  await h.tracker.after('x2');
  h.tracker.stop();
});

test('a call waits while a person holds one of the session tabs', async () => {
  const h = harness([]);
  h.hold(true);
  let started = false;
  const call = h.tracker.before('t1', 's1', repl(), { announced: false }).then(() => { started = true; });
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(started, false);
  h.hold(false);
  await call;
  assert.equal(started, true);
});

test('a background agent run ends by itself when its tabs are gone', async () => {
  const h = harness([]);
  await h.tracker.before('x1', 's1', { kind: 'agent', background: true }, { announced: false });
  await h.tracker.after('x1'); // Bash returned at once; the run goes on
  assert.equal(h.tracker.agentBusy, true);
  h.set([tab(C)]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(h.rows.get(C)?.owner, 'agent');
  h.set([]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(h.rows.get(C)?.closed, true);
  assert.equal(h.tracker.agentBusy, false);
});

test('Aside being off does not stop the call', async () => {
  const tracker = new SideViewTracker({
    listTabs: async () => { throw new Error('off'); },
    recordTab: () => assert.fail('nothing to record'),
    touchTab: () => undefined,
    closeTab: () => undefined,
    sessionTabIds: () => new Set(),
    isHeld: () => false,
    announce: () => undefined,
  });
  await tracker.before('t1', 's1', repl(), { announced: false });
  await tracker.after('t1', openedLine('https://example.com/AA'));
});

// Codex · Gemini (no blocking hook): the "before" list is read when the call already runs (2026-12-16).
test('a call that is not held back still gets the tab it opened before the list was read', async () => {
  const h = harness([tab(U, 'https://mail.example/')]);
  h.advance(10_000);
  await h.tracker.before('t0', 's1', repl('console.log(1)'), { announced: false }, { wait: false });
  await h.tracker.after('t0');
  h.advance(60_000);
  // The tab is already open at the first look.
  h.set([tab(U, 'https://mail.example/'), tab(A)]);
  await h.tracker.before('t1', 's1', repl(), { announced: false }, { wait: false });
  await h.tracker.after('t1', openedLine('https://example.com/AA'));
  assert.deepEqual([...h.rows.keys()], [A]);
  assert.equal(h.events.at(-1)?.focus, A);

  // Redirected elsewhere (a sign-in page): the address Aside names decides. A tab the user opened meanwhile is not taken.
  h.advance(60_000);
  h.set([tab(U, 'https://mail.example/'), tab(A), tab(B, 'https://login.other/'), tab(C, 'https://news.other/')]);
  await h.tracker.before('t2', 's1', repl(), { announced: false }, { wait: false });
  await h.tracker.after('t2', openedLine('https://login.other/'));
  assert.deepEqual([...h.rows.keys()].sort(), [A, B]);
  h.tracker.stop();
});

test('with no earlier list, a call not held back takes only the one tab at the address Aside names', async () => {
  const first = harness([tab(U, 'https://mail.example/'), tab(A)]);
  await first.tracker.before('t1', 's1', repl(), { announced: false }, { wait: false });
  await first.tracker.after('t1', openedLine('https://example.com/AA'));
  assert.deepEqual([...first.rows.keys()], [A]);
  first.tracker.stop();

  // The user has that address open too, or the call closed its own tab: nothing is taken.
  const two = harness([tab(U, 'https://example.com/AA'), tab(A)]);
  await two.tracker.before('t1', 's1', repl(), { announced: false }, { wait: false });
  await two.tracker.after('t1', openedLine('https://example.com/AA'));
  assert.equal(two.rows.size, 0);
  two.tracker.stop();
  const closed = harness([tab(U, 'https://example.com/AA')]);
  await closed.tracker.before('t1', 's1', repl(), { announced: false }, { wait: false });
  await closed.tracker.after('t1', [...openedLine('https://example.com/AA'), { type: 'text', text: '[system] last tab closed. `page` is now null.' }]);
  assert.equal(closed.rows.size, 0);
  closed.tracker.stop();
});

test('shell `aside repl` reads heredoc, piped input, and borrowed tabs', () => {
  const heredoc = classifyAsideShell("aside repl <<'EOF'\nconst p = await openTab('https://docs.example/a');\nEOF");
  assert.deepEqual(heredoc, {
    kind: 'repl',
    borrowIds: [],
    borrowActive: false,
    borrowLast: false,
    opens: 1,
    openTargets: ['https://docs.example/a'],
    shell: true,
  });

  const pipedHeredoc = classifyAsideShell("cat <<'EOF' | aside repl\nawait openTab('https://wiki.example/b')\nEOF");
  assert.deepEqual(pipedHeredoc, {
    kind: 'repl',
    borrowIds: [],
    borrowActive: false,
    borrowLast: false,
    opens: 1,
    openTargets: ['https://wiki.example/b'],
    shell: true,
  });

  const pipedEcho = classifyAsideShell(`echo "await openTab('https://shop.example/c')" | aside repl`);
  assert.equal(pipedEcho?.kind === 'repl' && pipedEcho.opens, 1);
  assert.deepEqual(pipedEcho?.kind === 'repl' && pipedEcho.openTargets, ['https://shop.example/c']);

  const dynamicPipe = classifyAsideShell('node build-script.js | aside repl');
  assert.equal(dynamicPipe?.kind === 'repl' && dynamicPipe.opens, null);

  const shellBorrow = classifyAsideShell(`aside repl "const p = await attachBrowserTab('${A.toLowerCase()}'); await p.click('button')"`);
  assert.deepEqual(shellBorrow?.kind === 'repl' && shellBorrow.borrowIds, [A]);

  const quotedPath = classifyAsideShell(`"/Users/me/.aside/cli/Aside CLI.app/Contents/MacOS/aside" repl <<'EOF'\nawait openTab('https://quoted.example/')\nEOF`);
  assert.equal(quotedPath?.kind === 'repl' && quotedPath.opens, 1);
  assert.deepEqual(quotedPath?.kind === 'repl' && quotedPath.openTargets, ['https://quoted.example/']);

  assert.deepEqual(classifyAsideShell('aside --agent antigravity --title "check" "Open example.com"'), { kind: 'agent', background: false });
});

test('variable URLs and blank openTab + goto still watch and show the tab while running', async () => {
  const fromVar = repl("const url = 'https://var.example/item'; await openTab(url); await sleep(5000)");
  assert.deepEqual(fromVar.kind === 'repl' && fromVar.openTargets, ['https://var.example/item']);

  const fromGoto = repl("const p = await openTab(); await p.goto('https://goto.example/page')");
  assert.deepEqual(fromGoto.kind === 'repl' && fromGoto.openTargets, ['https://goto.example/page']);

  // Dynamic URL (no literal http(s) in code): still shows a newly opened background tab live, never a user's active tab.
  const h = harness([tab(U, 'https://mail.example/', true)]);
  const dynamic = repl('const p = await openTab(buildUrl()); await sleep(5000)');
  assert.deepEqual(dynamic.kind === 'repl' && dynamic.openTargets, []);
  await h.tracker.before('t1', 's1', dynamic, { announced: false });
  h.set([tab(U, 'https://mail.example/', true), tab(C, 'https://user-opened.example/', true), tab(A, 'https://dynamic.example/page', false)]);
  await new Promise((resolve) => setTimeout(resolve, 25));
  const opened = h.events.find((event) => event.turnStart);
  assert.equal(opened?.focus, A);
  assert.equal(h.rows.has(A), true);
  assert.equal(h.rows.has(C), false);
  await h.tracker.after('t1', openedLine('https://dynamic.example/page'));
  h.tracker.stop();
});

test('an unheld agent call (Gemini/Codex) catches a background tab opened just before its first list', async () => {
  const h = harness([tab(U, 'https://mail.example/', true)]);
  h.advance(10_000);
  await h.tracker.before('t0', 's1', repl('console.log(1)'), { announced: false }, { wait: false });
  await h.tracker.after('t0');
  h.advance(60_000);
  // Agent opened background tab B just before naru saw the tool_use; user opened active tab C.
  h.set([tab(U, 'https://mail.example/', false), tab(B, 'https://agent-work.example/', false), tab(C, 'https://user-tab.example/', true)]);
  await h.tracker.before('x1', 's1', { kind: 'agent', background: false }, { announced: false }, { wait: false });
  assert.equal(h.rows.get(B)?.owner, 'agent');
  assert.equal(h.rows.has(C), false);
  assert.equal(h.events.some((event) => event.turnStart && event.agent && event.focus === B), true);
  await h.tracker.after('x1');
  h.tracker.stop();
});

test('an agent run recovers if the initial tab list fails before it starts', async () => {
  let failOnce = true;
  let tabs: ListedTab[] = [tab(U, 'https://mail.example/', true)];
  const rows = new Map<string, SessionTabOwner>();
  const events: Array<{ turnStart: boolean; focus: string | null; agent: boolean }> = [];
  const tracker = new SideViewTracker({
    listTabs: async () => {
      if (failOnce) {
        failOnce = false;
        throw new Error('transient timeout');
      }
      return tabs.map((item) => ({ ...item }));
    },
    recordTab: (_s, id, owner) => { rows.set(id, owner); },
    touchTab: () => undefined,
    closeTab: () => undefined,
    sessionTabIds: () => new Set(rows.keys()),
    isHeld: () => false,
    announce: (e) => events.push({ turnStart: e.turnStart, focus: e.focus, agent: e.agent }),
    pollMs: 5,
  });
  await tracker.before('x1', 's1', { kind: 'agent', background: false }, { announced: false });
  // First poll establishes the baseline (user's tab U is not taken).
  await new Promise((resolve) => setTimeout(resolve, 15));
  assert.equal(rows.size, 0);
  // Next poll catches the tab the agent opens afterwards.
  tabs = [tab(U, 'https://mail.example/', true), tab(B, 'https://agent.example/', false)];
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(rows.get(B), 'agent');
  assert.equal(events.some((event) => event.turnStart && event.agent && event.focus === B), true);
  await tracker.after('x1');
  tracker.stop();
});

test('updateCall starts live watching when Gemini fills REPL code after the initial empty tool_use', async () => {
  const h = harness([tab(U, 'https://mail.example/', true)]);
  const empty = classifyToolCall('mcp__aside__repl', {})!;
  await h.tracker.before('g1', 's1', empty, { announced: false }, { wait: false });
  // Arguments arrive on the next update: watcher starts and catches the tab while still running.
  h.tracker.updateCall('g1', repl("await openTab('https://late.example/page'); await sleep(5000)"));
  h.set([tab(U, 'https://mail.example/', true), tab(A, 'https://late.example/page', false)]);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(h.rows.get(A)?.owner, 'claude');
  assert.equal(h.events.some((event) => event.turnStart && event.focus === A), true);
  await h.tracker.after('g1', openedLine('https://late.example/page'));
  h.tracker.stop();
});

test('clicking or scrolling an already-open session tab opens the side view on a new turn, while Gmail calls still do not', async () => {
  const h = harness([tab(U, 'https://mail.example/', true)]);
  await h.tracker.before('t1', 's1', repl(), { announced: false });
  h.set([tab(U, 'https://mail.example/', true), tab(A, 'https://example.com/AA')]);
  await h.tracker.after('t1', openedLine('https://example.com/AA'));

  // New turn: Gmail call does not reopen the side view even though tab A is still open.
  const gmailTurn = { announced: false };
  await h.tracker.before('t2', 's1', repl("await gmail.getThread(1, 'x')"), gmailTurn);
  await h.tracker.after('t2', [{ type: 'text', text: 'ok' }]);
  assert.equal(gmailTurn.announced, false);

  // New turn: clicking on the existing page reopens the side view even without URL/title change.
  const clickTurn = { announced: false };
  await h.tracker.before('t3', 's1', repl("await page.click('button.submit')"), clickTurn);
  await h.tracker.after('t3', [{ type: 'text', text: 'clicked' }]);
  assert.equal(clickTurn.announced, true);
  assert.equal(h.events.at(-1)?.turnStart, true);
  assert.equal(h.events.at(-1)?.focus, A);
  h.tracker.stop();
});

test('a non-page REPL call does not open the side view when an old session tab title changes on its own', async () => {
  const h = harness([tab(U, 'https://mail.example/', true)]);
  await h.tracker.before('t1', 's1', repl(), { announced: false });
  h.set([tab(U, 'https://mail.example/', true), { id: A, url: 'https://example.com/AA', title: 'Inbox', active: false }]);
  await h.tracker.after('t1', openedLine('https://example.com/AA'));

  // New turn: Gmail API call does not touch any browser tab, even if tab A's title changes (unread badge).
  const turn = { announced: false };
  await h.tracker.before('t2', 's1', repl("await gmail.listThreads(1)"), turn);
  h.set([tab(U, 'https://mail.example/', true), { id: A, url: 'https://example.com/AA', title: '(1) Inbox', active: false }]);
  await h.tracker.after('t2', [{ type: 'text', text: '[]' }]);
  assert.equal(turn.announced, false);
  assert.equal(h.events.at(-1)?.turnStart, false);
  h.tracker.stop();
});

test('a short-lived tab that is already closed by after() does not pop open a new side view', async () => {
  const h = harness([tab(U, 'https://mail.example/', true)]);
  const turn = { announced: false };
  // Opened and closed inside the same call before any watcher poll fires.
  await h.tracker.before('t1', 's1', repl('const p = await openTab("https://quick.example/"); await closeTab(p)'), turn);
  await h.tracker.after('t1', openedLine('https://quick.example/'));
  assert.equal(turn.announced, false);
  assert.equal(h.events.some((event) => event.turnStart), false);
  h.tracker.stop();
});

test('a dynamic piped shell REPL with unknown code does not hijack unrelated background tabs early', async () => {
  const h = harness([tab(U, 'https://mail.example/', true)]);
  const call = classifyToolCall('Bash', { command: 'node run-gmail.js | aside repl' })!;
  assert.equal(call.kind === 'repl' && call.opens, null);
  const turn = { announced: false };
  await h.tracker.before('p1', 's1', call, turn);
  h.set([tab(U, 'https://mail.example/', true), tab(C, 'https://other-work.example/', false)]);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(turn.announced, false);
  assert.equal(h.events.some((event) => event.turnStart), false);
  await h.tracker.after('p1', { stdout: 'done', stderr: '' });
  assert.equal(h.rows.size, 0);
  h.tracker.stop();
});
