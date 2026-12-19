import { describe, expect, test } from 'bun:test';
import type { AgendaRead } from '@ferretry/core-asks/contract/v2';
import { SPLIT_YES, splitAgendaTitle } from '../../../contract/index.ts';
import type { BoardCaller } from '../../../daemon/lib/board/index.ts';
import { type SplitFacts, splitRefusal } from '../../../daemon/lib/work/split-rules.ts';

const owner: BoardCaller = { kind: 'owner' };
const lead: BoardCaller = { kind: 'ferret', ferret: 'lead' };
const from = { id: 'A1', state: 'open', lead: 'lead', title: 'Big topic' } as const;
const to = { id: 'A2', state: 'open', lead: 'lead', title: 'Small topic' } as const;
const task = (
  id: string,
  topicAsk: string | undefined = 'A1',
  parent: SplitFacts['named'][number]['parent'] = null,
) => ({
  id,
  parent,
  topicAsk,
});

const agenda = (
  over: Partial<AgendaRead['agenda']> = {},
  reply: unknown | null = { by: 'device:phone', answer: { effect: 'choose', choice: SPLIT_YES, version: 1 } },
  closedAs: AgendaRead['closedAs'] | null = 'answered',
  topic = 'A1',
): AgendaRead =>
  ({
    id: 'A5',
    etag: 'A5.v2',
    state: 'answered',
    waiting: 'owner',
    topic,
    action: { type: 'got-it' },
    ...(closedAs === null ? {} : { closedAs }),
    agenda: {
      title: splitAgendaTitle(from.title, to.title),
      topic,
      premise: 'p',
      context: '',
      whereWeAre: 'w',
      rounds: [
        {
          action: { type: 'got-it' },
          after: 'a',
          ...(reply === null ? {} : { reply: { at: '2026-12-18T00:00:00.000Z', ...(reply as object) } }),
        },
      ],
      links: { tasks: ['F1', 'F2'], artifacts: [] },
      ...over,
    },
  }) as never;

const facts = (over: Partial<SplitFacts> = {}): SplitFacts => ({
  caller: lead,
  from,
  to,
  named: [task('F1'), task('F2')],
  onTo: [],
  agenda: agenda(),
  ...over,
});

describe('when a split may move tasks', () => {
  test('the lead may with the owner’s yes in the agenda that asked', () => {
    expect(splitRefusal(facts())).toBeNull();
  });

  test('the owner may with no agenda at all', () => {
    expect(splitRefusal(facts({ caller: owner, agenda: undefined }))).toBeNull();
    expect(splitRefusal(facts({ caller: { kind: 'owner', via: 'admin-token' }, agenda: undefined }))).toBeNull();
  });

  test('a move without the yes is refused for a ferret', () => {
    expect(splitRefusal(facts({ agenda: undefined }))).toMatchObject({ code: 'forbidden' });
    expect(splitRefusal(facts({ agenda: undefined }))?.message).toContain(splitAgendaTitle(from.title, to.title));
  });

  test('only the owner’s answer counts, and only the option Split', () => {
    const notSplit = splitRefusal(
      facts({ agenda: agenda({}, { by: 'device:phone', answer: { effect: 'choose', choice: 'not-now' } }) }),
    );
    expect(notSplit?.message).toContain('has not said yes');
    expect(
      splitRefusal(facts({ agenda: agenda({}, { by: 'lead', answer: { effect: 'choose', choice: SPLIT_YES } }) }))
        ?.message,
    ).toContain('has not said yes');
    expect(splitRefusal(facts({ agenda: agenda({}, { by: 'host', answer: { effect: 'done' } }) }))?.message).toContain(
      'has not said yes',
    );
    expect(splitRefusal(facts({ agenda: agenda({}, null) }))?.message).toContain('has not said yes');
    expect(splitRefusal(facts({ agenda: agenda({}, undefined, null) }))?.message).toContain('has not said yes');
    expect(
      splitRefusal(
        facts({ agenda: agenda({}, { by: 'host', answer: { effect: 'choose', choice: SPLIT_YES } }, 'dismissed') }),
      )?.message,
    ).toContain('has not said yes');
  });

  test('the agenda must have asked THIS split, on this topic, showing these tasks', () => {
    expect(splitRefusal(facts({ agenda: agenda({}, undefined, 'answered', 'A9') }))?.message).toContain(
      'was asked on ^A9',
    );
    expect(splitRefusal(facts({ agenda: agenda({ title: 'Split Big topic into Elsewhere?' }) }))?.message).toContain(
      'did not ask to split',
    );
    expect(splitRefusal(facts({ named: [task('F1'), task('F3')] }))?.message).toContain('&F3 was not among');
  });

  test('the yes holds only for the agenda as it was answered: a write since, or no proof of the version, is no yes', () => {
    const at = (etag: string, state = 'answered') => ({ ...agenda(), etag, state }) as AgendaRead;
    // answered at v1: the answer made v2; any other write after it makes v3 and more
    expect(splitRefusal(facts({ agenda: at('A5.v2') }))).toBeNull();
    for (const etag of ['A5.v3', 'A5.v9', 'A5.v1'])
      expect(splitRefusal(facts({ agenda: at(etag) }))?.message).toContain('changed after the owner said yes');
    // retention archives an answered agenda (one more version): that is still the answered agenda
    expect(splitRefusal(facts({ agenda: at('A5.v3', 'archived') }))).toBeNull();
    expect(splitRefusal(facts({ agenda: at('A5.v2', 'archived') }))?.message).toContain('changed after');
    expect(splitRefusal(facts({ agenda: at('A5.v4', 'archived') }))?.message).toContain('changed after');
    // an etag with no version, or an answer that names none, proves nothing
    expect(splitRefusal(facts({ agenda: at('A5') }))?.message).toContain('changed after');
    const unversioned = agenda({}, { by: 'device:phone', answer: { effect: 'choose', choice: SPLIT_YES } });
    expect(splitRefusal(facts({ agenda: unversioned }))?.message).toContain('changed after');
  });

  test('another ferret, a helper or the daemon may not, even with a yes', () => {
    for (const caller of [{ kind: 'ferret', ferret: 'other' }, { kind: 'daemon' }] as BoardCaller[])
      expect(splitRefusal(facts({ caller }))).toMatchObject({ code: 'forbidden' });
    expect(splitRefusal(facts({ to: { ...to, lead: 'other' } }))).toMatchObject({ code: 'forbidden' });
    expect(splitRefusal(facts({ from: { ...from, lead: undefined } }))).toMatchObject({ code: 'forbidden' });
  });

  test('the same topic, an archived target, a child, a stray task and a task on another topic are refused for the owner too', () => {
    expect(splitRefusal(facts({ caller: owner, to: from }))?.message).toContain('ANOTHER topic');
    expect(splitRefusal(facts({ caller: owner, to: { ...to, state: 'archived' } }))?.message).toContain('archived');
    expect(splitRefusal(facts({ caller: owner, named: [task('F1', undefined, { id: 'F9' })] }))?.message).toContain(
      'inside another task',
    );
    expect(splitRefusal(facts({ caller: owner, named: [task('F1', 'A7')] }))?.message).toContain('is not on ^A1');
    expect(splitRefusal(facts({ caller: owner, onTo: ['F1', 'F8'] }))?.message).toContain('already holds &F8');
  });

  test('a task that is already on the target is part of the same split (a retry)', () => {
    expect(splitRefusal(facts({ named: [task('F1', 'A2'), task('F2')], onTo: ['F1'] }))).toBeNull();
  });
});
