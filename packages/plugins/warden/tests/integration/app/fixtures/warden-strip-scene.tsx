/** The Warden strip with Warden's own sweep stuck, and with a late daemon, as a person sees it. Fake data. */
import { createRoot } from 'react-dom/client';
import { WardenStrip } from '../../../../app/features/warden/warden-strip.tsx';
import type { WardenStatusView } from '../../../../app/wire.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const NOW = Date.parse('2026-12-21T22:00:00.000Z');
const base = {
  config: {
    enabled: true,
    layers: { rules: true, jev: false, llm: false },
    accounts: [],
  },
  lastSweepAt: '2026-12-21T21:40:00.000Z',
  flags: [],
  fingerprint: 'fp',
  triage: {
    jev: { configured: false, active: false, reason: 'configured' },
    llm: { configured: false, active: false, reason: 'configured' },
  },
  investigations: [],
  actions: [],
  blessings: [],
} as unknown as WardenStatusView;

const rows: readonly { readonly name: string; readonly selfWatch?: WardenStatusView['selfWatch'] }[] = [
  { name: 'older daemon (no field)' },
  {
    name: 'silent',
    selfWatch: {
      state: 'silent',
      sentence: 'No Warden sweep has finished for 18 min since 13:42 PST; restart the daemon if it stays.',
    },
  },
  {
    name: 'failing',
    selfWatch: {
      state: 'failing',
      sentence: 'The last 3 Warden sweeps all failed, since 13:50 PST; restart the daemon if it stays.',
    },
  },
  {
    name: 'overloaded',
    selfWatch: {
      state: 'overloaded',
      sentence: 'Warden is late because the daemon is overloaded; it should catch up by itself.',
    },
  },
];

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <main style={{ padding: 16 }}>
      {rows.map(row => (
        <section key={row.name} aria-label={row.name}>
          <h2>{row.name}</h2>
          <WardenStrip status={{ ...base, selfWatch: row.selfWatch }} now={NOW} />
        </section>
      ))}
    </main>,
  );
