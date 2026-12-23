/**
 * The browser entry for the Pack page's shots and its speed numbers: the REAL `createPanel` over a SCRIPTED machine and FAKE data
 * (invented names, no daemon, no real ferret).
 *
 *   ?long=1 (very long names)  ?n=<own helpers>  ?deep=1 (helpers with their own helpers, one three levels down)  ?above=<0..2>  ?empty=1
 *   ?big=<members> (a pack of that many ferrets under six leads: the speed scene)  ?col=<px> (the column the page is drawn in)
 *   ?view=graph|list  ?open=all  ?theme=<family>-<mode>  ?style=<id>  ?palette=<id>  ?mode=light|dark
 */
import { type DaemonReach, ScreenHrefProvider } from '@ferretry/app';
import { noteClientDaemon } from '@ferretry/app/testing/settings-shell';
import { Profiler } from 'react';
import type { Instant } from '@ferretry/std';
import { createRoot } from 'react-dom/client';
import type { PackAncestorRow, PackEvents, PackRow, PackSelfRow, PackTable } from '../../../../contract/index.ts';
import { createPanel } from '../../../../app/views/pack-panel.tsx';

const params = new URLSearchParams(window.location.search);
const html = document.documentElement;
html.dataset.style = params.get('style') ?? 'paint';
html.dataset.palette = params.get('palette') ?? 'watercolour';
html.dataset.mode = params.get('mode') ?? 'light';
html.dataset.theme = `${html.dataset.palette}-${html.dataset.mode}`;
document.body.style.margin = '0';
// The app stylesheet fixes html and body to the window and clips what overflows: a picture of the whole page needs it to grow.
const grow = document.createElement('style');
grow.textContent =
  'html, body, #root { height: auto !important; overflow: visible !important; min-height: 0 !important; }';
document.head.append(grow);

const minutes = (m: number): Instant => new Date(Date.now() - m * 60_000).toISOString() as Instant;
const NAMES =
  'tomi nadia ines odo wren pia kai lou abe ula rex bo cy dee eli fay gus hal ivy jo kit lea moe nell oz pru quin ross sia tess uma vic wes xan yara zed'.split(
    ' ',
  );
const SAID = [
  'Two migration orders are safe: backfill first, or dual-write first? I need your call.',
  'Fixed 2 of 3 failing webhook tests. The retry-signature test still fails on 5 s clock skew.',
  'Draft is up: idempotency-key table plus migration. Idle until the tests are green.',
  'Reviewed the change: 2 nits, 0 blockers. Approved.',
  'May I delete the old table?',
];
const spend = (turns: number, cost: number) => ({
  inputTokens: turns * 410_000,
  outputTokens: turns * 9_000,
  cachedInputTokens: turns * 300_000,
  turns,
  costUsd: cost,
});
const row = (i: number, parent: string, state: PackRow['state'], extra: Partial<PackRow> = {}): PackRow => ({
  id: `f-${NAMES[i % NAMES.length]}${i}`,
  name: `${NAMES[i % NAMES.length]}${i >= NAMES.length ? i : ''}`,
  depth: 1,
  parent,
  model: i % 3 === 0 ? 'claude-opus-5-5' : i % 3 === 1 ? 'claude-sonnet-5-5' : 'claude-haiku-5-5',
  state,
  ferretState: state === 'ended' ? 'stopped' : 'working',
  spend: spend(3 + (i % 8), 0.4 + (i % 9) * 0.55),
  context: { percent: 20 + ((i * 17) % 70), basis: state === 'ended' ? 'last' : 'now' },
  last: { at: minutes(1 + i), source: 'note', text: SAID[i % SAID.length] as string },
  ...extra,
});
const ME: PackSelfRow = {
  id: 'f-mara',
  name: 'mara',
  depth: 0,
  model: 'claude-opus-5-5',
  state: 'running',
  ferretState: 'working',
  spend: spend(9, 8.83),
  context: { percent: 81, basis: 'now' },
};

function makePack(): PackTable {
  const big = Number(params.get('big') ?? 0);
  const rows: PackRow[] = [];
  if (big > 0) {
    const leads = 6;
    for (let i = 0; i < leads; i += 1) rows.push(row(i, 'f-mara', 'running'));
    for (let i = leads; i < big; i += 1) {
      const lead = rows[i % leads] as PackRow;
      rows.push(
        row(i, lead.id, i % 11 === 0 ? 'ended' : i % 13 === 0 ? 'needs-you' : i % 5 === 0 ? 'waiting' : 'running', {
          depth: 2,
        }),
      );
    }
  } else if (params.get('empty') !== '1') {
    const n = Number(params.get('n') ?? 4);
    for (let i = 0; i < n; i += 1)
      rows.push(
        row(i, 'f-mara', i === 0 ? 'needs-you' : i === n - 1 && n > 1 ? 'ended' : i % 3 === 2 ? 'waiting' : 'running'),
      );
    if (params.get('deep') === '1' && n >= 2) {
      const a = rows[1] as PackRow;
      const b = rows[2 % n] as PackRow;
      rows.push(
        row(40, a.id, 'needs-you', { depth: 2 }),
        row(41, a.id, 'running', { depth: 2 }),
        row(42, a.id, 'ended', { depth: 2 }),
      );
      rows.push(row(50, b.id, 'running', { depth: 2 }), row(51, b.id, 'waiting', { depth: 2 }));
      // One long branch: ten helpers under one ferret.
      if (params.get('longbranch') === '1')
        for (let i = 0; i < 10; i += 1) rows.push(row(70 + i, a.id, i % 4 === 0 ? 'waiting' : 'running', { depth: 2 }));
      const c = rows.find(r => r.parent === a.id && r.state === 'running') as PackRow;
      rows.push(row(60, c.id, 'running', { depth: 3 }), row(61, c.id, 'needs-you', { depth: 3 }));
    }
  }
  // A very long name with no space in it, on a helper and on a ferret four levels down.
  if (params.get('long') === '1') {
    for (const r of rows)
      if (r.depth >= 2 || r === rows[0]) r.name = r.depth >= 3 ? 'longnamewithnospace' : 'x'.repeat(49);
  }
  // The daemon lists rows in tree order: a ferret, then everything it started, then its next sibling.
  const inTreeOrder = (list: readonly PackRow[], parent: string): PackRow[] =>
    list.filter(r => r.parent === parent).flatMap(r => [r, ...inTreeOrder(list, r.id)]);
  const ordered = inTreeOrder(rows, 'f-mara');
  const aboveCount = params.get('empty') === '1' ? 2 : Number(params.get('above') ?? 2);
  const ancestors: PackAncestorRow[] = [];
  if (aboveCount >= 1)
    ancestors.push({
      id: 'f-rhea',
      name: 'rhea',
      parent: 'f-ben',
      above: 1,
      model: 'claude-opus-5-5',
      state: 'running',
      ferretState: 'working',
    });
  if (aboveCount >= 2)
    ancestors.unshift({
      id: 'f-ben',
      name: 'ben',
      above: 2,
      model: 'claude-opus-5-5',
      state: 'waiting',
      ferretState: 'idle',
    });
  return {
    root: { id: 'f-mara', name: 'mara' },
    at: minutes(0),
    endedWindowMs: 7_200_000,
    self: { ...ME, parent: aboveCount >= 1 ? 'f-rhea' : undefined } as PackSelfRow,
    rows: ordered,
    ...(ancestors.length === 0 ? {} : { ancestors }),
  } as PackTable;
}
let table = makePack();
/** What the speed test reads: every commit's render time, and a way to change one ferret between two reads. */
const commits: { readonly at: number; readonly ms: number }[] = [];
Object.assign(window, {
  __commits: commits,
  /** Changes one ferret's turns; the panel shows it at its next read (at most ten seconds on). */
  __bump: (id: string) => {
    table = {
      ...table,
      rows: table.rows.map(r =>
        r.id === id && r.spend !== undefined ? { ...r, spend: { ...r.spend, turns: r.spend.turns + 1 } } : r,
      ),
    };
  },
});
const events: PackEvents = {
  root: table.root,
  at: table.at,
  total: 0,
  status: [],
  events: [],
} as unknown as PackEvents;
const client = {
  daemon: 'laptop',
  call: async (route: string) => (route.endsWith('/pack/events') ? events : table),
};
// The shell tells a half which machine its client is for: a helper's name is a link to that machine's page.
noteClientDaemon(client, 'laptop');
const Panel = createPanel(client as never) as unknown as React.ComponentType<{ subject?: string }>;
const href = (daemon: string, _plugin: string, _screen: string, p?: Readonly<Record<string, string>>) =>
  `/d/${daemon}/ferrets/${p?.ferret ?? ''}/chat`;
const col = params.get('col');
const mount = document.getElementById('root');
const reach: DaemonReach | undefined = undefined;
void reach;
if (mount !== null)
  createRoot(mount).render(
    <ScreenHrefProvider href={href}>
      <div
        data-pack-scene=""
        style={{
          background: 'var(--bg)',
          color: 'var(--fg)',
          width: col === null ? '100%' : `${col}px`,
          minHeight: 200,
        }}
      >
        <Profiler id="pack" onRender={(_id, _phase, actual) => commits.push({ at: performance.now(), ms: actual })}>
          <Panel subject="f-mara" />
        </Profiler>
      </div>
    </ScreenHrefProvider>,
  );
