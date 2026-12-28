/** THROWAWAY LOOK: the real Status block over the real credits functions, with invented logins and climbs. */
import { StatusMakers } from '@ferretry/app/ui';
import { creditsOf, quotaTogether } from '@ferretry/plugin-logins/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { createRoot } from 'react-dom/client';
import { burnViews, creditViews } from '../../../../app/features/status/status-section.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const NOW = Date.parse('2026-12-28T20:00:00.000Z');
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ZONE = 'America/Los_Angeles';
const iso = (ms: number) => new Date(ms).toISOString() as never;
const usage = (used: number, reset: number) => ({ fiveHour: {}, weekly: { usedPercent: used, resetsAt: iso(reset) } });
const claude = (id: string, plan: string | undefined, used: number, reset: number) => {
  const base = sampleLogin(id, { store: 'ferretry', label: id, usage: usage(used, reset) });
  return { ...base, status: { ...base.status, planType: plan } };
};
const codex = (id: string, plan: string | undefined, used: number, reset: number) => {
  const base = sampleLogin(id, { harness: 'codex', harnesses: ['codex'], store: 'ferretry', label: id, usage: usage(used, reset) });
  return { ...base, status: { ...base.status, planType: plan } };
};
// Hand sums. Claude: ada Ultra 10, 40 used = 6 left; bea Ultra 10, 70 used = 3 left; cal Max 5, 20 used = 4 left; dan plan unknown (apart).
// Total 25, left 13, 52 %. Back: Tue 12:00 PM = ada 4 + cal 1 = 5 (20 %); Wed 12:00 PM = bea 7 (28 %).
// Codex: eve Plus 50 used = 0.5 of 1 left, back 0.5 (50 %); fay Pro: size not known, apart.
const logins = [
  claude('ada', 'ultra', 40, NOW + DAY),
  claude('bea', 'ultra', 70, NOW + 2 * DAY),
  claude('cal', 'max', 20, NOW + DAY),
  claude('dan', undefined, 10, NOW + DAY),
  codex('eve', 'plus', 50, NOW + DAY),
  codex('fay', 'pro', 10, NOW + DAY),
] as never[];
const together = quotaTogether(logins, NOW, ZONE);
const credits = creditsOf(logins, NOW, ZONE);
// Climbs in points (10 points = 1 credit): 5 points 30 min ago, 20 two hours ago, 40 a day ago, 70 three days ago.
const rises = [
  { at: NOW - HOUR / 2, points: 5 },
  { at: NOW - 2 * HOUR, points: 20 },
  { at: NOW - 26 * HOUR, points: 40 },
  { at: NOW - 3 * DAY, points: 70 },
];
const burn = burnViews(
  { format: 1, makers: [{ kind: 'claude', rises, unknownSize: ['dan'], held: 2.5, since: NOW - 10 * DAY }] } as never,
  credits,
  NOW,
  ZONE,
);
(window as unknown as { __CREDITS__: unknown }).__CREDITS__ = credits.map(kind => ({ id: kind.id, line: kind.line, back: kind.back.map(b => b.words) }));
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <main style={{ maxWidth: 1_056, margin: '0 auto', padding: 12, background: 'var(--bg)', color: 'var(--fg)' }}>
      <StatusMakers burn={burn} credits={creditViews(credits)} kinds={together.kinds} rows={together.rows} />
    </main>,
  );
