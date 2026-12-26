/** THROWAWAY (website pictures): segment 5, ROUND 5. The REAL "What is left" card of a computer's first page at the new base: the new
 * "all logins together" block (one number per KIND of login and its coming refreshes) and, under "Each login", one bar per sign-in.
 * Four made-up logins; nothing is anyone's real account. */
import { createRoot } from 'react-dom/client';
import { HomeLeftPanel } from '../../../../app/home/home-left-panel.tsx';
import { login, loginList } from '../../../unit/cli/fakes.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
// a made-up Thursday evening; every window refills after it
const NOW = Date.parse('2026-10-29T18:00:00.000Z');
const MIN = 60_000;
const iso = (ms: number): string => new Date(ms).toISOString();
const used = (id: string, label: string, harness: string, five: number, fiveInMin: number, week: number, weekInDays: number) =>
  login({
    id,
    harness,
    harnesses: [harness],
    label,
    email: undefined,
    usage: {
      fiveHour: { usedPercent: five, resetsAt: iso(NOW + fiveInMin * MIN) },
      weekly: { usedPercent: week, resetsAt: iso(NOW + weekInDays * 24 * 60 * MIN) },
    },
  });
// work: 22% of the five hours left, back in 1 h 35 min · team: 38% of the week left, back Saturday · notes: 39% of the five hours left, back in
// 1 h 10 min · codex: 82% of the week left, back Tuesday
const list = loginList(
  used('site-work', 'work', 'claude-code', 78, 95, 41, 3),
  used('site-team', 'team', 'claude-code', 35, 40, 62, 2),
  used('site-notes', 'notes', 'claude-code', 61, 70, 33, 4),
  used('site-codex', 'codex', 'codex', 12, 20, 18, 5),
);
const client = {
  call: async (route: string) => (route.includes('/v1/logins') ? list : {}),
};
const root = document.getElementById('root');
if (root === null) throw new Error('no #root');
// 12 px of air on every side of the card, inside the picture
createRoot(root).render(
  <div data-piece style={{ boxSizing: 'border-box', width: 390, padding: 12, background: 'var(--bg)' }}>
    <HomeLeftPanel client={client as never} now={() => NOW} />
  </div>,
);
