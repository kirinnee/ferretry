import { createRoot } from 'react-dom/client';
import type { RulesClient } from '../../../../app/features/asks/rules-api.ts';
import { RulesPanel } from '../../../../app/features/asks/rules-panel.tsx';

/** Throwaway scene (never in a PR): made-up rules, a scripted route. `?view=none|three|long|damaged` `?post=ok|fail` `?theme=`. */
const params = new URLSearchParams(location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const view = params.get('view') ?? 'three';
const post = params.get('post') ?? 'ok';

const RLO = '\u202e';
const ZWSP = '\u200b';
const owners = { id: 'R1', words: 'Stop asking me before small fixes.', at: '2026-12-24T22:30:00.000Z', writtenBy: 'ferret', source: 'owner-message' };
const noteA = { id: 'R2', words: 'Answer in plain words, short lines, no jargon.', at: '2026-12-24T23:05:00.000Z', writtenBy: 'ferret', source: 'ferret-note' };
const noteB = { id: 'R3', words: 'Keep the notes short and put the answer first.', at: '2026-12-25T01:40:00.000Z', writtenBy: 'ferret', source: 'ferret-note' };
const ended = [
  { id: 'R4', words: 'Use feet in the reports.', at: '2026-12-23T18:00:00.000Z', writtenBy: 'ferret', source: 'ferret-note', endedAt: '2026-12-24T01:00:00.000Z', endedBy: 'owner', dropped: true },
  { id: 'R5', words: 'Always greet me first.', at: '2026-12-23T19:00:00.000Z', writtenBy: 'ferret', source: 'owner-message', endedAt: '2026-12-24T02:00:00.000Z', endedBy: 'owner', replacedBy: 'R1' },
];
// 238 characters: a long sentence, one 70-character unbroken word, a zero-width space and a right-to-left override that flips what follows.
const longWords = `Never ${'x'.repeat(70)} start a reply with an apology, and keep every answer to the point${ZWSP}, short, plain, one idea per line, and say what you did first.${RLO} read this part backwards please`.slice(0, 238);
const longRule = { id: 'R1', words: longWords, at: '2026-12-24T22:30:00.000Z', writtenBy: 'ferret', source: 'owner-message' };

const lists: Record<string, unknown> = {
  none: { inForce: [], ended: [] },
  three: { inForce: [owners, noteA, noteB], ended },
  long: { inForce: [longRule, noteA], ended },
  damaged: { inForce: [], damaged: 'the rules file could not be read (it is damaged, or newer than this program) and was left as it is' },
};
const now = (lists[view] ?? lists.three) as { inForce: unknown[] };
const client: RulesClient = {
  subscribe: (() => () => undefined) as RulesClient['subscribe'],
  call: (async (route: string, options?: { body?: unknown }) => {
    if (route.startsWith('GET')) return now;
    if (post === 'fail') throw Object.assign(new Error('a rule is one sentence, 240 characters at most: the owner’s own words, only the part that is the rule'), { code: 'rule_too_long' });
    const body = options?.body as { action: string; id: string; words?: string };
    const next = now.inForce.map(rule => {
      const r = rule as { id: string };
      return r.id === body.id && body.action === 'replace' ? { ...(rule as object), words: body.words, at: '2026-12-25T02:10:00.000Z', writtenBy: 'owner' } : rule;
    });
    return { inForce: body.action === 'drop' ? now.inForce.filter(rule => (rule as { id: string }).id !== body.id) : next };
  }) as RulesClient['call'],
};
createRoot(document.getElementById('root') as HTMLElement).render(
  <main className="mx-auto flex min-w-0 max-w-[720px] flex-col gap-2 p-2">
    <p className="m-0 text-cell text-muted">Ferret f1 · its page</p>
    <RulesPanel client={client} ferret="f1" />
  </main>,
);
