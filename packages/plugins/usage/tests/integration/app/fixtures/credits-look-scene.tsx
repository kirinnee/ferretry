/** THROWAWAY LOOK: the real Status block and Home glance over the real credits functions, invented logins and climbs; ?case=claude|codexpro|mixed. */
import { StatusMakers, StatusMakersGlance } from '@ferretry/app/ui';
import { creditsOf, creditViews, quotaTogether } from '@ferretry/plugin-logins/contract';
import { sampleLogin } from '@ferretry/plugin-logins/contract/testing';
import { createRoot } from 'react-dom/client';
import { burnViews } from '../../../../app/features/status/status-section.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const which = params.get('case') ?? 'claude';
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
const CLAUDE_SIZED = [claude('ada', 'ultra', 40, NOW + DAY), claude('bea', 'ultra', 70, NOW + 2 * DAY), claude('cal', 'max', 20, NOW + DAY)];
const CASES = {
  // Claude with sizes only.
  claude: CLAUDE_SIZED,
  // Codex Pro only: Pro 100 and Pro 500, no size of ours.
  codexpro: [codex('fay', 'prolite', 10, NOW + DAY), codex('gus', 'promax', 35, NOW + 2 * DAY)],
  // Mixed: Claude with sizes and one of unknown plan, Codex Plus (1 credit) and Codex Pro 200 apart.
  // A small login: Codex Plus used 39 % of its one credit in 24 hours (3.9 points over 12 hours).
  small: [codex('eve', 'plus', 61, NOW + DAY)],
  // A day with nothing used at all: a full Plus week, no climbs.
  empty: [codex('eve', 'plus', 0, NOW + DAY)],
  mixed: [...CLAUDE_SIZED, claude('dan', undefined, 10, NOW + DAY), codex('eve', 'plus', 50, NOW + DAY), codex('fay', 'pro', 10, NOW + DAY)],
} as const;
const logins = CASES[which as keyof typeof CASES] as never[];
const together = quotaTogether(logins, NOW, ZONE);
const credits = creditsOf(logins, NOW, ZONE);
const rises = [
  { at: NOW - HOUR / 2, points: 5 },
  { at: NOW - 2 * HOUR, points: 20 },
  { at: NOW - 26 * HOUR, points: 40 },
  { at: NOW - 3 * DAY, points: 70 },
];
const apart = [
  { at: NOW - HOUR, points: 3 },
  { at: NOW - 30 * HOUR, points: 12 },
];
const SMALL = Array.from({ length: 12 }, (_, index) => ({ at: NOW - (index * 2 + 1) * HOUR + 60_000, points: index === 3 ? 1.3 : 0.2 }));
// The seven whole days before today also held 3.5 points (0.35 credits) each: the speed of the sentence is taken from those, not from today.
const EARLIER = Array.from({ length: 7 }, (_, index) => ({ at: NOW - (index + 1) * DAY - 6 * HOUR, points: 3.5 }));
const makers = which === 'small' || which === 'empty' ? [{ kind: 'chatgpt', rises: which === 'empty' ? [] : [...SMALL, ...EARLIER], sized: ['eve'], unknownSize: [], apart: [], held: 0.1, since: NOW - 10 * DAY }] : [
  ...(which === 'codexpro'
    ? []
    : [
        {
          kind: 'claude',
          rises,
          sized: ['ada', 'bea', 'cal'],
          unknownSize: which === 'mixed' ? ['dan'] : [],
          apart: which === 'mixed' ? apart : [],
          held: 2.5,
          since: NOW - 10 * DAY,
        },
      ]),
  ...(which === 'claude'
    ? []
    : [
        {
          kind: 'chatgpt',
          rises: which === 'mixed' ? [{ at: NOW - 3 * HOUR, points: 2 }] : [],
          sized: which === 'mixed' ? ['eve'] : [],
          unknownSize: which === 'mixed' ? ['fay'] : ['fay', 'gus'],
          apart,
          held: which === 'mixed' ? 0.1 : 0,
          since: NOW - 10 * DAY,
        },
      ]),
];
const burn = burnViews({ format: 1, makers } as never, credits, NOW, ZONE);
const pages = creditViews(credits);
(window as unknown as { __CREDITS__: unknown }).__CREDITS__ = credits.map(kind => ({ id: kind.id, line: kind.line, back: kind.back.map(b => b.words) }));
const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <main style={{ maxWidth: 1_056, margin: '0 auto', padding: 12, background: 'var(--bg)', color: 'var(--fg)' }}>
      <h2 data-look="status">Status</h2>
      <StatusMakers burn={burn} credits={pages} kinds={together.kinds} rows={together.rows} />
      <h2 data-look="home" style={{ marginTop: 24 }}>Home</h2>
      <div style={{ maxWidth: 360 }} data-look-home="">
        <StatusMakersGlance kinds={together.kinds} credits={pages} to="/status" />
      </div>
    </main>,
  );
