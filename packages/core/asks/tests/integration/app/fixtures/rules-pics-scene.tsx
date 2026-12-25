import { createRoot } from 'react-dom/client';
import type { RulesClient } from '../../../../app/features/asks/rules-api.ts';
import { RulesPanel } from '../../../../app/features/asks/rules-panel.tsx';

/** Pictures of "Rules you gave": made-up rules, a scripted route. `?view=none|three|twenty|failed` and `?theme=`. */
const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'three';

const three = [
  { id: 'R1', words: 'Stop asking me before small fixes.', at: '2026-12-24T22:30:00.000Z', writtenBy: 'ferret', source: 'owner-message' },
  { id: 'R2', words: 'Always use metric in the reports.', at: '2026-12-24T23:05:00.000Z', writtenBy: 'owner' },
  { id: 'R3', words: 'Answer in plain words, short lines, no jargon, and never start with a long apology before the answer itself.', at: '2026-12-25T01:40:00.000Z', writtenBy: 'ferret', source: 'ferret-note' },
];
const twenty = Array.from({ length: 20 }, (_, index) => ({
  id: `R${String(index + 1)}`,
  words: `Rule number ${String(index + 1)}: ${index % 3 === 0 ? 'a short one.' : 'a somewhat longer standing rule that wraps onto a second line on a phone.'}`,
  at: new Date(Date.UTC(2026, 11, 24, 18, index * 7)).toISOString(),
  writtenBy: index % 4 === 1 ? 'owner' : 'ferret',
  ...(index % 4 === 1 ? {} : { source: index % 2 === 0 ? 'owner-message' : 'ferret-note' }),
}));
const calls: { route: string; body?: unknown }[] = [];
const client: RulesClient = {
  subscribe: (() => () => undefined) as RulesClient['subscribe'],
  call: (async (route: string, options?: { body?: unknown }) => {
    calls.push({ route, body: options?.body });
    if (route.startsWith('GET')) return { inForce: view === 'none' ? [] : view === 'twenty' ? twenty : three };
    if (view === 'failed') throw new Error('A rule is one sentence, 240 characters at most: the owner’s own words, only the part that is the rule.');
    const body = options?.body as { action: string; id: string; words?: string };
    const now = view === 'twenty' ? twenty : three;
    return { inForce: body.action === 'drop' ? now.filter(rule => rule.id !== body.id) : now };
  }) as RulesClient['call'],
};
createRoot(document.getElementById('root') as HTMLElement).render(
  <main className="mx-auto flex min-w-0 max-w-[720px] flex-col gap-2 p-2">
    <p className="m-0 text-cell text-muted">Ferret f1 · its page</p>
    <RulesPanel client={client} ferret="f1" />
  </main>,
);
