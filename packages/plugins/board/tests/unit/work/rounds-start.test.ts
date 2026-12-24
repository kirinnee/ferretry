import { describe, expect, test } from 'bun:test';
import { type Task, type WorkBlock, workSpecOf } from '../../../contract/index.ts';
import { roundsKeyOf, roundsStart, type RoundsStartFacts } from '../../../daemon/lib/work/rounds-start.ts';
import type { WorkTask } from '../../../daemon/lib/work/to-scheduler.ts';
import { NOW } from '../../support/board.ts';
import { workTask } from '../../support/work.ts';

const OWNER = { kind: 'owner' } as const;
const LIMITED = { kind: 'owner', via: 'limited-device' } as const;
const FERRET = { kind: 'ferret', name: 'lanie', ferret: 'lanie-1' } as const;
const REPEATS = '## Goal\nCheck it.\n\n## Repeats\n- Loop: L1\n- When: every night\n- At most: 1 a day\n';

const READY: RoundsStartFacts = {
  parent: false,
  holder: 'nobody',
  lead: true,
  questions: 0,
  run: 'none',
  switchedOn: '2020-01-01T00:00:00.000Z',
};

const task = (
  over: {
    readonly via?: 'owner' | 'lead' | 'none' | undefined;
    readonly markdown?: string;
    readonly work?: Partial<WorkBlock>;
    readonly said?: unknown;
    readonly saidVersion?: number;
    readonly saidVia?: 'owner' | 'lead';
    readonly moved?: unknown;
    readonly dropped?: boolean;
  } = {},
): WorkTask => {
  const via = 'via' in over ? over.via : 'owner';
  const approved =
    via === undefined
      ? undefined
      : via === 'none'
        ? { via, at: NOW }
        : { via, at: NOW, by: via === 'owner' ? 'owner' : 'lanie-1' };
  const event = (seq: number, body: object) => ({ seq, at: NOW, laneId: 'x', ...body });
  return workTask(
    {
      spec: workSpecOf({ version: 2, markdown: over.markdown ?? '## Goal\nMake it.\n', approved } as never),
      ...over.work,
    },
    {
      history: [
        event(1, { actor: OWNER, type: 'created' }),
        ...(over.said === null
          ? []
          : [
              event(2, {
                actor: over.said ?? OWNER,
                type: 'spec-approved',
                version: over.saidVersion ?? 2,
                via: over.saidVia ?? 'owner',
              }),
            ]),
        event(3, { actor: over.moved ?? OWNER, type: 'staged', from: 'spec', to: 'work' }),
      ] as unknown as Task['history'],
      ...(over.dropped === true ? { dropped: { at: NOW, reason: 'x' } as never } : {}),
    },
  ) as WorkTask;
};

const why = (each: WorkTask, facts: Partial<RoundsStartFacts> = {}): string => {
  const said = roundsStart(each, { ...READY, ...facts });
  return said.start ? `starts version ${String(said.version)}` : said.why;
};

describe('may the rounds of a task start by themselves', () => {
  test('a make task at work with the owner’s own yes and nothing in its way: yes, for the version it holds', () => {
    expect(roundsStart(task(), READY)).toEqual({ start: true, version: 2 });
  });

  test('its lead may hold it, a helper that works on it is left alone', () => {
    expect(why(task(), { holder: 'lead' })).toBe('starts version 2');
    expect(why(task(), { holder: 'helper' })).toBe('a helper works on it');
  });

  test('only the owner’s own yes, on this version, from a device that may start ferrets', () => {
    expect(why(task({ via: undefined }))).toContain('no yes yet');
    expect(why(task({ via: 'lead' }))).toContain('not approved by the owner');
    expect(why(task({ via: 'none' }))).toContain('not approved by the owner');
    expect(why(task({ said: LIMITED, moved: FERRET }))).toContain('its ferret starts it');
    // the host's own key is what a ferret uses that leaves its credential out
    expect(why(task({ said: { kind: 'owner', via: 'admin-token' } }))).toBe(
      'approved with fy on this computer: say yes on the agenda, or its ferret starts it',
    );
    // the summary beside the spec says the owner, the record says who it really was
    expect(why(task({ said: FERRET, saidVia: 'lead' }))).toBe('its plan was not approved by the owner');
    expect(why(task({ said: FERRET }))).toBe('its plan was not approved by the owner');
    expect(why(task({ said: null }))).toContain('nothing records who approved');
    expect(why(task({ saidVersion: 1 }))).toContain('nothing records who approved');
    expect(why(task({ moved: LIMITED }))).toContain('may not start ferrets');
    expect(why(task({ moved: FERRET }))).toBe('starts version 2');
  });

  test('a yes from a limited device counts once the owner starts the task from a full one, from that moment on', () => {
    const at = (ms: number): string => new Date(Date.parse(NOW) + ms).toISOString();
    const limited = task({ said: LIMITED, moved: OWNER });
    const later = {
      ...limited,
      history: limited.history.map(each => (each.seq === 3 ? { ...each, at: at(5) } : each)),
    } as WorkTask;
    expect(why(later)).toBe('starts version 2');
    // the switch went on after the yes and before the owner's start
    expect(why(later, { switchedOn: at(2) })).toBe('starts version 2');
    expect(why(later, { switchedOn: at(6) })).toContain('older than the switch');
    // the host's key, a ferret and another limited device lift nothing, and neither does a start before the yes
    for (const moved of [{ kind: 'owner', via: 'admin-token' }, FERRET, LIMITED])
      expect(why(task({ said: LIMITED, moved }))).toContain('its ferret starts it');
    const before = {
      ...limited,
      history: limited.history.map(each => (each.seq === 2 ? { ...each, seq: 4 } : each)),
    } as WorkTask;
    expect(why(before)).toContain('its ferret starts it');
  });

  test('a yes from before the switch went on starts nothing, and neither does a time nobody can read', () => {
    const at = (ms: number): string => new Date(Date.parse(NOW) + ms).toISOString();
    expect(why(task(), { switchedOn: at(-1) })).toBe('starts version 2');
    expect(why(task(), { switchedOn: at(1) })).toContain('older than the switch');
    // the same instant proves nothing: it is an old yes
    expect(why(task(), { switchedOn: NOW })).toContain('older than the switch');
    expect(why(task(), { switchedOn: 'unknown' })).toContain('older than the switch');
  });

  test('once for each version: what ended never starts again by itself, a new version does', () => {
    expect(why(task({ work: { selfStart: { ran: 2 } } }))).toContain('already had its rounds');
    expect(why(task({ work: { selfStart: { ran: 1 } } }))).toBe('starts version 2');
    expect(why(task(), { run: 'had' })).toContain('already had its rounds');
  });

  test('the owner’s "Leave it" holds for its version only, and "Go on" holds nothing back', () => {
    const pick = (version: number, said: 'leave' | 'go-on') =>
      task({ work: { selfStart: { pick: { version, nth: 1, about: 'start', said, at: NOW as never } } } });
    expect(why(pick(2, 'leave'))).toContain('you chose to leave it');
    expect(why(pick(1, 'leave'))).toBe('starts version 2');
    expect(why(pick(2, 'go-on'))).toBe('starts version 2');
  });

  test('an open question holds it back, and what could not be read is never taken as nothing', () => {
    expect(why(task(), { waitsFor: 'a block on it is still open' })).toBe('a block on it is still open');
    expect(why(task(), { questions: 1 })).toBe('a question about it is open');
    expect(why(task(), { questions: 3 })).toBe('3 questions about it are open');
    expect(why(task(), { questions: 'unknown' })).toContain('could not be read');
    expect(why(task(), { run: 'unknown' })).toContain('could not be read');
    // that nobody can say is another thing than that something stands in the way
    for (const facts of [{ questions: 'unknown' }, { run: 'unknown' }] as const)
      expect(roundsStart(task(), { ...READY, ...facts })).toMatchObject({ start: false, unread: true });
    expect(roundsStart(task(), { ...READY, questions: 1 })).not.toHaveProperty('unread');
    const listed = task();
    const { markdown: _text, ...spec } = listed.work.spec as NonNullable<WorkBlock['spec']>;
    expect(why({ ...listed, work: { ...listed.work, spec } })).toBe('the text of its plan was not read');
  });

  test('it needs a lead: nobody else would be told, and no ferret is started without a parent', () => {
    expect(why(task(), { lead: false })).toBe('it has no ferret');
  });

  test('the lasting task of a loop is no work, readable or not', () => {
    expect(why(task({ markdown: REPEATS }))).toContain('it repeats');
    expect(why(task({ markdown: '## Goal\nx\n\n## Repeats\nnow and then\n' }))).toContain('it repeats');
  });

  test('any other kind, stage or shape is not its business', () => {
    expect(why(task({ work: { kind: 'watch' } }))).toContain('only a make task');
    expect(why(task({ work: { stage: 'spec' } }))).toBe('it is not at work');
    expect(why(task({ work: { stage: 'stalled', resumeTo: 'work' } }))).toBe('it is not at work');
    expect(why(task({ dropped: true }))).toBe('it is not at work');
    expect(why(task(), { parent: true })).toContain('tasks under it');
    const ownerHold = { at: NOW } as never;
    expect(why(task({ work: { ownerHold } }))).toContain('your choice on the agenda');
  });

  test('the same task and version is the same start', () => {
    expect(roundsKeyOf('F12', 3)).toBe('work-rounds:F12:v3');
  });
});
