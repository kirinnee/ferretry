/** The owner's item about a design, as it is raised: its words hold the owner's rules with the worst a task and a design can bring. */
import { expect, test } from 'bun:test';
import { agendaTexts, checkItemWords, checkNoticeWords } from '@ferretry/core-asks/contract/v2/testing';
import type { TaskId } from '../../../contract/index.ts';
import { doorTo } from '../../support/old-item.ts';
import { AsksDesignAsks } from '../../../daemon/adapters/design-asks.ts';
import type { DesignItem } from '../../../daemon/lib/work/design-ports.ts';
import { boardTask } from '../../support/board.ts';

interface Raised {
  readonly input: {
    readonly agenda: {
      readonly title: string;
      readonly premise: string;
      readonly context: string;
      readonly rounds: { readonly action: { readonly options: { readonly detail: string }[] } }[];
    };
    readonly tabs: { readonly id: string; readonly body: string }[];
  };
  readonly raiseKey?: string;
}

const F1 = 'F1' as TaskId;
const LONG = 'A garden with a name that goes on and on and on, far past what the title of anything may say';
const worst = (kind: 'make' | 'find-out'): DesignItem => ({
  task: boardTask({ id: F1, title: LONG, work: { kind, stage: 'discovery' } }),
  topic: { ferret: 'lead', id: 'A7' },
  version: 12,
  inForce: 11,
  body: {
    content: {
      pages: Array.from({ length: 100 }, (_, at) => ({
        id: `p${String(at)}`,
        title: LONG,
        group: LONG.slice(0, 60),
        sha: 'a'.repeat(64),
        bytes: 1,
      })),
      pictures: [],
    },
    reasons: [
      { code: 'new-decision', text: 'x' },
      { code: 'mix-idea', text: 'x' },
    ],
    decisions: Array.from({ length: 40 }, () => ({ page: 'p0', words: LONG.repeat(4) })),
  },
});
const world = (rows: Readonly<Record<string, string>> = {}, consumed = true, closeReason?: string) => {
  const raised: Raised[] = [];
  const notes: string[] = [];
  const asks = {
    raiseAgenda: async (input: Raised['input'], meta: { raiseKey?: string }) => void raised.push({ input, ...meta }),
    find: async ({ state, keyPrefix }: { state: string[]; keyPrefix?: string }) => ({
      rows:
        keyPrefix === undefined
          ? Object.entries(rows).flatMap(([id, at]) => (state.includes(at) ? [{ id, state: at }] : []))
          : [],
    }),
    show: async () => ({ version: 4, closeReason }),
    closeIfRevision: async (_id: string, _version: number, { note }: { note: string }) => {
      notes.push(note);
      return { consumed };
    },
  } as unknown as ConstructorParameters<typeof AsksDesignAsks>[0];
  return { raised, notes, adapter: new AsksDesignAsks(asks, doorTo(asks as never)) };
};

test.each([
  ['make', 'Its ferret writes the spec from it.'],
  ['find-out', 'the design is its result'],
] as const)('the item of a %s: short, plain, and what Approve does', async (kind, does) => {
  const { raised, adapter } = world();
  // A design in force already: Approve then only says which one counts.
  await adapter.raise(worst(kind));
  const { inForce: _inForce, ...first } = worst(kind);
  await adapter.raise(first);
  const [later, asked] = raised;
  for (const each of [later, asked]) {
    if (each === undefined) throw new Error('nothing was raised');
    const { agenda, tabs } = each.input;
    checkNoticeWords({ title: agenda.title, why: agenda.premise, context: agenda.context });
    checkItemWords(agendaTexts(agenda as never));
    expect(agenda.title.length).toBeLessThanOrEqual(50);
    expect(tabs.map(tab => tab.id)).toEqual(['pages']);
    expect(each.raiseKey).toBe('board.design:F1:v12');
  }
  expect(later?.input.agenda.rounds[0]?.action.options[0]?.detail).toBe('This version counts from now on.');
  expect(asked?.input.agenda.rounds[0]?.action.options[0]?.detail).toContain(does);
});

test('taking it back: an answer of the owner’s comes first, a long reason is cut at a word', async () => {
  const taken = world({ A1: 'open' });
  expect(await taken.adapter.takeBack(F1, 1, 'less water '.repeat(200))).toBe('taken');
  expect(taken.notes[0]?.length).toBeLessThanOrEqual(1_000);
  expect(taken.notes[0]).toMatch(/(?:less|water)…$/u);
  expect(await world({ A1: 'open' }, false).adapter.takeBack(F1, 1, 'x')).toBe('busy');
  expect(await world({ A1: 'answered' }).adapter.takeBack(F1, 1, 'x')).toBe('busy');
  expect(await world().adapter.takeBack(F1, 1, 'x')).toBe('none');
});

test.each([
  ['open', undefined, []],
  ['answered', 'approved', []],
  ['answered', 'not-now', []],
  ['dismissed', 'withdrawn', []],
  ['dismissed', 'superseded', ['board.design:F1:v12:after-A10']],
])('the same version raised again, when its last item is %s (%s)', async (state, reason, keys) => {
  const { raised, adapter } = world({ A9: 'dismissed', A10: state }, true, reason);
  await adapter.raise(worst('make'));
  expect(raised.map(each => each.raiseKey)).toEqual(keys as string[]);
});
