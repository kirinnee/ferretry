/**
 * The browser entry for FIND: the REAL `FindPage` over a scripted engine answer (parsed by the contract's schema, as the real
 * client does), with fake data only.
 *
 *   ?style=<style>&palette=<palette>&mode=light|dark
 *   ?case=results | many | first-run | no-match | indexing | offline | failed-list | live | partial | review
 *
 * `phone-copy`: this machine cannot be reached and the joined registry did not answer: its rows come from the copies saved on this phone (one item saved, one only listed).
 * `live`: registries this browser joined are read too (one answers, one is late), so their rows sit among the machine's. `partial`: rows beside "still indexing".
 * `review`: Download on an item of this machine's own registry, through the REAL open path (the owner's own signed export).
 *
 * `window.__shifts()` is the layout shift the page has seen since it first drew its rows: loading a page must add none.
 */
import { DaemonCallError } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { AddressedFind } from '../../../unit/app/support/find-addressed.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { findClient, item, list, page } from '../../../unit/app/support/find-fake.ts';
import { fakeClient } from '../../../unit/app/support/registry-client.ts';
import { fakeMembers, okAttempt, sharedItemFixture } from '../../../unit/app/support/shared-screens.ts';
import type { RegistryFindItem } from '../../../../contract/index.ts';

const params = new URLSearchParams(window.location.search);
const html = document.documentElement;
html.dataset.style = params.get('style') ?? 'studio';
html.dataset.palette = params.get('palette') ?? 'studio';
html.dataset.mode = params.get('mode') ?? 'light';
html.dataset.theme = `${html.dataset.palette}-${html.dataset.mode}`;

const CASE = params.get('case') ?? 'results';
const TOTAL = CASE === 'many' ? 5_000 : CASE === 'partial' || CASE === 'live' ? 12 : 120;
const SIZE = 50;

const KINDS = ['skill', 'mcp', 'tool', 'plugin'] as const;
const NAMES = ['pdf-forms', 'jq', 'ripgrep', 'postgres', 'github', 'figma', 'browser', 'notes', 'calendar', 'fetch'];
const mcp = { id: 'mcp', name: 'MCP Registry', type: 'public' } as const;
const team = { id: 'team', name: 'Team tools', type: 'joined' } as const;
const mine = { id: 'mine', name: 'Mine', type: 'yours' } as const;

const row = (n: number): RegistryFindItem => {
  const from = CASE === 'review' ? mine : n % 3 === 0 ? mcp : n % 3 === 1 ? mine : team;
  return item(n + 1, {
    kind: KINDS[n % 4] as RegistryFindItem['kind'],
    name: `${NAMES[n % NAMES.length]}-${String(n)}`,
    summary:
      n % 5 === 0
        ? 'A deliberately long line of text that a list wrote about this item, so that it has to wrap on a phone and still read well beside its button and its badges.'
        : `Does thing ${String(n)}`,
    version: `1.${String(n % 9)}.0`,
    list: from,
    signed: from.type !== 'public',
    installed: n % 7 === 0,
    update: n % 14 === 0,
    screens: n % 11 === 0,
  });
};

const lists =
  CASE === 'failed-list'
    ? [
        list('mine'),
        { ...list('mcp'), state: 'late' as const, readAt: new Date(Date.now() - 3 * 3_600_000).toISOString() },
        {
          id: 'team',
          name: 'Team tools',
          type: 'joined' as const,
          state: 'failed' as const,
          note: 'It did not answer.',
        },
      ]
    : [list('mine'), list('mcp'), { id: 'team', name: 'Team tools', type: 'joined' as const, state: 'ready' as const }];

const everything = Array.from({ length: TOTAL }, (_, n) => row(n));

const shared = await sharedItemFixture();
const skillEntry = shared.entries.find(entry => entry.kind === 'skill');

const fake = findClient(
  call => {
    if (CASE === 'offline') return new Error('network');
    if (CASE === 'phone-copy') return new DaemonCallError(0, 'carrier', 'closed', undefined, true);
    if (CASE === 'first-run') return page([], { lists: [] });
    if (CASE === 'indexing') return page([], { indexing: true });
    if (CASE === 'partial') return page(everything, { lists, indexing: true });
    const q = call.query.get('q') ?? '';
    const kind = call.query.get('kind');
    const matches = everything.filter(
      entry =>
        (q === '' || entry.name.includes(q.toLowerCase())) &&
        (kind === null || entry.kind === kind) &&
        call.query.get('installed') !== 'true',
    );
    const at = Number(call.query.get('cursor') ?? '0');
    const slice = matches.slice(at, at + SIZE);
    if (CASE === 'failed-list' && slice.length > 0)
      return page(slice, { lists, ...(at + SIZE < matches.length ? { next: String(at + SIZE) } : {}) });
    return page(slice, { lists, ...(at + SIZE < matches.length ? { next: String(at + SIZE) } : {}) });
  },
  // A row of this machine's own registry opens through the owner's own export: the engine names the registry and the item.
  () => ({
    item: everything[0],
    open: {
      sheet: 'shared-item',
      publisher: shared.identity.daemonId,
      registryId: shared.view.registryId,
      itemId: skillEntry?.itemId,
    },
  }),
);

if (CASE === 'offline') Object.defineProperty(navigator, 'onLine', { value: false, configurable: true });

const install = fakeClient({ 'GET /v1/registry-installs': () => ({ installs: [] }) });

let shifts = 0;
let watching = false;
(window as unknown as { __shifts: () => number }).__shifts = () => shifts;
(window as unknown as { __watch: () => void }).__watch = () => {
  if (watching) return;
  watching = true;
  shifts = 0;
  new PerformanceObserver(entries => {
    for (const entry of entries.getEntries()) {
      const shift = entry as unknown as { value: number; hadRecentInput: boolean };
      if (!shift.hadRecentInput) shifts += shift.value;
    }
  }).observe({ type: 'layout-shift', buffered: false });
};

// The registries this browser has joined: none, except in `live`, where one answers and one is late.
const never = new Promise<never>(() => undefined);
// What the phone's saved copy shows: the list as last checked 3 hours ago, with only the skill's body saved.
const savedAttempt = okAttempt({
  registries: [
    {
      ...shared.view,
      offline: true,
      saved: {
        signed: shared.view.signed!,
        checkedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
        savedAt: new Date(Date.now() - 3 * 3_600_000).toISOString(),
        size: 1_000,
        itemIds: skillEntry === undefined ? [] : [skillEntry.itemId],
      },
    },
  ],
});
const { members } = fakeMembers({
  list: async () =>
    CASE === 'live'
      ? [
          { daemonId: 'pub1', ownLabel: 'Studio', status: 'active' } as never,
          { daemonId: 'slow', ownLabel: 'Design lab', status: 'active' } as never,
        ]
      : CASE === 'phone-copy'
        ? [{ daemonId: 'pub1', ownLabel: 'Studio', status: 'active' } as never]
        : [],
  browse: async given =>
    CASE === 'phone-copy' ? savedAttempt : given.daemonId === 'slow' ? await never : okAttempt(shared.browse),
  savedBrowse: async () => savedAttempt,
}) as unknown as { members: unknown };

const root = document.getElementById('root');
if (root === null) throw new Error('❌ the find scene has no #root');
createRoot(root).render(
  <AddressedFind
    client={fake.client}
    members={members as never}
    exportOwn={async () => shared.opened.file}
    liveTimeoutMs={1_500}
    machines={[{ connection: daemonConnection({ daemonId: 'alpha' }), name: 'Studio laptop' }]}
    installHost={{ createClient: install.factory as never, projects: [{ name: 'app', path: '/work/app' }] }}
    onAddRegistry={() => undefined}
    debounceMs={50}
    pollMs={100_000}
  />,
);
