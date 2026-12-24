import { describe, expect, test } from 'bun:test';
import type { FerretEndCause } from '@ferretry/core-ferrets/contract';
import {
  type CausesRead,
  endedAs,
  leadResume,
  resumeRefused,
  stopOf,
  type StoppedLead,
} from '../../../daemon/lib/work/lead-resume.ts';

type CauseFact = Extract<CausesRead, { readonly kind: 'read' }>['causes'][number];
const fact = (act: 'start' | 'stop' | 'revive', actor: object): CauseFact =>
  ({ at: '2026-12-20T10:00:00.000Z', act, actor, bootId: 'b1' }) as CauseFact;
const read = (...causes: CauseFact[]): CausesRead => ({ kind: 'read', causes });
const STARTED = fact('start', { kind: 'owner' });
const OWN_END = fact('stop', { kind: 'ferret', id: 'lanie-1' });
const OWNER_STOP = fact('stop', { kind: 'owner' });

const lead = (over: Partial<StoppedLead> = {}): StoppedLead => ({
  version: 2,
  ended: 'completed',
  causes: read(STARTED, OWN_END),
  ...over,
});
const LOGIN = 'its login is out of quota until 3 PM';

describe('a stopped lead of a task whose rounds may start', () => {
  test('one that ended by itself, crashed, or was tidied away by a ferret, the board or a restart is resumed', () => {
    expect(leadResume(lead())).toEqual({ do: 'resume' });
    expect(leadResume(lead({ ended: 'crashed', causes: read(STARTED) }))).toEqual({ do: 'resume' });
    for (const actor of [{ kind: 'ferret', id: 'other-1' }, { kind: 'plugin', id: 'board' }, { kind: 'reboot' }])
      expect(leadResume(lead({ ended: 'stopped', causes: read(STARTED, fact('stop', actor)) }))).toEqual({
        do: 'resume',
      });
  });

  test('every way a ferret can end, with nobody’s stop on record: only one left in its own terminal is asked about', () => {
    const ways: Record<FerretEndCause['kind'], 'resume' | 'ask'> = {
      completed: 'resume',
      tmux_crashed: 'resume',
      terminal_gone: 'resume',
      signal: 'resume',
      agent_crashed: 'resume',
      start_failed: 'resume',
      login_ended: 'resume',
      clean_exit: 'ask',
      // a stop always says who: one that does not may be the owner's
      stopped: 'ask',
    };
    for (const [kind, wanted] of Object.entries(ways)) {
      const ended = endedAs(kind as FerretEndCause['kind']);
      for (const causes of [read(STARTED), { kind: 'absent' } as const])
        expect([kind, leadResume(lead({ ended, causes })).do]).toEqual([kind, wanted]);
    }
    expect(leadResume(lead({ ended: endedAs('clean_exit'), causes: read(STARTED) }))).toMatchObject({
      why: expect.stringContaining('closed in its own terminal'),
    });
    expect(endedAs(undefined)).toBe('unknown');
  });

  test('done with its plan, and ended by itself, its own lead or the daemon: resumed, nobody is asked', () => {
    for (const ended of [endedAs('completed'), endedAs('stopped'), endedAs('clean_exit')])
      for (const actor of [{ kind: 'ferret', id: 'lanie-1' }, { kind: 'ferret', id: 'its-lead' }, { kind: 'daemon' }])
        expect(leadResume(lead({ ended, causes: read(STARTED, fact('stop', actor)) }))).toEqual({ do: 'resume' });
  });

  test('one resume for each yes: the same version never again, a new version once more', () => {
    const back = read(STARTED, OWN_END, fact('revive', { kind: 'plugin', id: 'board' }), OWN_END);
    const at = '2026-12-20T09:59:00.000Z';
    expect(leadResume(lead({ causes: back, resumed: { version: 2, at } }))).toMatchObject({
      do: 'ask',
      why: expect.stringContaining('once'),
    });
    expect(leadResume(lead({ causes: back, resumed: { version: 1, at } }))).toEqual({ do: 'resume' });
  });

  test('a resume that was written down and never came to it is made after all', () => {
    const resumed = { version: 2, at: '2026-12-20T10:00:00.001Z' };
    expect(leadResume(lead({ resumed }))).toEqual({ do: 'resume' });
    // a record that cannot say so counts as made
    expect(leadResume(lead({ resumed, causes: { kind: 'absent' } }))).toMatchObject({ do: 'ask' });
  });

  test('the owner’s "Go on" answers what was before it, and nothing after it', () => {
    const before = '2026-12-20T10:00:00.001Z';
    const same = '2026-12-20T10:00:00.000Z';
    const stopped = lead({ ended: 'stopped', causes: read(STARTED, fact('stop', { kind: 'warden' })) });
    expect(leadResume({ ...stopped, goOn: before })).toEqual({ do: 'resume' });
    expect(leadResume({ ...stopped, goOn: same })).toMatchObject({ do: 'ask' });
    expect(leadResume({ ...stopped, goOn: before, loginOut: LOGIN })).toMatchObject({ do: 'wait' });
    expect(leadResume(lead({ ended: 'stopped', causes: { kind: 'unavailable' }, goOn: before }))).toEqual({
      do: 'resume',
    });
    expect(leadResume(lead({ ended: 'gone', goOn: before }))).toMatchObject({ do: 'ask', about: 'gone' });
  });

  test('the owner’s own stop holds whatever came after it, "Go on" and other stops too: only they can start it', () => {
    const later = '2026-12-20T10:00:00.001Z';
    for (const causes of [read(STARTED, OWNER_STOP), read(STARTED, OWNER_STOP, OWN_END)])
      expect(leadResume(lead({ ended: 'stopped', causes, goOn: later }))).toMatchObject({ do: 'ask', about: 'own' });
  });

  test('"I start it myself" waits for the owner, also when nothing can be read, until they have started it', () => {
    const said = '2026-12-20T09:59:00.000Z';
    const wait = { do: 'wait', why: 'it waits for you to start its ferret', open: true };
    expect(leadResume(lead({ ended: 'stopped', causes: read(OWNER_STOP), mine: said }))).toEqual(wait as never);
    expect(leadResume(lead({ causes: { kind: 'unavailable' }, mine: said }))).toEqual(wait as never);
    const started = read(OWNER_STOP, fact('revive', { kind: 'owner' }), OWN_END);
    expect(leadResume(lead({ causes: started, mine: said }))).toEqual({ do: 'resume' });
    expect(leadResume(lead({ causes: started, mine: '2026-12-20T10:00:00.000Z' }))).toEqual(wait as never);
  });

  test('the press on Start waits until its ferret is up; after its time it is asked about again, under the time of that press', () => {
    const at = '2026-12-20T09:59:00.000Z';
    const stopped = lead({ ended: 'stopped', causes: read(OWNER_STOP) });
    expect(leadResume({ ...stopped, pressed: { at, late: false } })).toEqual({
      do: 'wait',
      why: 'its ferret is being started',
    });
    expect(leadResume({ ...stopped, pressed: { at, late: true } })).toMatchObject({
      do: 'ask',
      about: 'own',
      code: 'not-up',
      at,
    });
    const started = read(OWNER_STOP, fact('revive', { kind: 'owner' }), OWN_END);
    for (const late of [false, true])
      expect(leadResume(lead({ causes: started, pressed: { at, late } }))).toEqual({ do: 'resume' });
    // stopped once more after it came up: that stop is a trouble of its own
    const again = read(fact('revive', { kind: 'owner' }), fact('stop', { kind: 'warden' }));
    expect(leadResume(lead({ ended: 'stopped', causes: again, pressed: { at, late: true } }))).toMatchObject({
      code: 'warden',
    });
  });

  test('whoever stopped it, or nobody can tell: only the owner’s own start helps', () => {
    for (const actor of [{ kind: 'owner' }, { kind: 'warden' }, { kind: 'plugin', id: 'relocate' }])
      expect(leadResume(lead({ ended: 'stopped', causes: read(STARTED, fact('stop', actor)) }))).toMatchObject({
        do: 'ask',
        about: 'own',
      });
    for (const over of [{ causes: { kind: 'unavailable' } }, { ended: 'closed', causes: read(STARTED) }] as const)
      expect(leadResume(lead(over))).toMatchObject({ do: 'ask', about: 'own' });
    expect(stopOf({ ended: 'completed', causes: read(STARTED, OWN_END) })).toBeUndefined();
    expect(stopOf({ ended: 'stopped', causes: read(OWNER_STOP) })).toMatchObject({
      code: 'your-stop',
      at: OWNER_STOP.at,
    });
  });

  test('a question says when its stop was, so a second one is another question', () => {
    const later = { ...fact('stop', { kind: 'warden' }), at: '2026-12-20T11:00:00.000Z' } as CauseFact;
    const first = lead({ ended: 'stopped', causes: read(STARTED, fact('stop', { kind: 'warden' })) });
    expect(leadResume(first)).toMatchObject({ code: 'warden', at: '2026-12-20T10:00:00.000Z' });
    expect(leadResume({ ...first, causes: read(STARTED, later) })).toMatchObject({ code: 'warden', at: later.at });
    expect(leadResume(lead({ ended: 'gone', causes: { kind: 'absent' } }))).not.toHaveProperty('at');
  });

  test('a login that is out waits and says why, and is not asked about', () => {
    expect(leadResume(lead({ loginOut: LOGIN }))).toEqual({
      do: 'wait',
      why: `its ferret cannot start now: ${LOGIN}`,
    });
  });

  test('the owner’s own stop is never undone, also when the login is out', () => {
    const stopped = lead({ ended: 'stopped', causes: read(STARTED, OWNER_STOP) });
    expect(leadResume(stopped)).toMatchObject({ do: 'ask', why: expect.stringContaining('you stopped its ferret') });
    expect(leadResume({ ...stopped, loginOut: LOGIN })).toMatchObject({ do: 'ask' });
  });

  test('a budget stopped it: it waits while its login is out, then goes on', () => {
    const budget = lead({ ended: 'stopped', causes: read(STARTED, fact('stop', { kind: 'plugin', id: 'usage' })) });
    expect(leadResume({ ...budget, loginOut: LOGIN })).toMatchObject({ do: 'wait' });
    expect(leadResume(budget)).toEqual({ do: 'resume' });
  });

  test('a brake of the Warden, or of a plugin nobody expects here, is asked about, also when the login is out', () => {
    for (const [actor, said] of [
      [{ kind: 'warden' }, 'the Warden stopped its ferret'],
      [{ kind: 'plugin', id: 'relocate' }, 'relocate stopped its ferret'],
    ] as const) {
      const stopped = lead({ ended: 'stopped', causes: read(STARTED, fact('stop', actor)) });
      expect(leadResume(stopped)).toMatchObject({ do: 'ask', why: expect.stringContaining(said) });
      expect(leadResume({ ...stopped, loginOut: LOGIN })).toMatchObject({ do: 'ask' });
    }
  });

  test('an owner’s stop the owner took back themselves stands no more', () => {
    const revived = read(STARTED, OWNER_STOP, fact('revive', { kind: 'owner' }), OWN_END);
    expect(leadResume(lead({ causes: revived }))).toEqual({ do: 'resume' });
  });

  test('in doubt who stopped it, it is read as the owner', () => {
    const doubts: readonly StoppedLead[] = [
      lead({ causes: { kind: 'unavailable' } }),
      lead({ ended: 'stopped', causes: { kind: 'absent' } }),
      lead({ causes: { kind: 'damaged', causes: [STARTED, OWN_END], unreadable: 1 } }),
      lead({ ended: 'stopped', causes: read(STARTED) }),
      lead({ ended: 'unknown', causes: read(STARTED) }),
      lead({ ended: 'stopped', causes: read() }),
    ];
    for (const each of doubts)
      expect(leadResume(each)).toMatchObject({ do: 'ask', why: expect.stringContaining('it is not known by whom') });
  });

  test('one that is gone, or that refuses to go on, is asked about', () => {
    expect(leadResume(lead({ ended: 'gone' }))).toMatchObject({ do: 'ask', why: expect.stringContaining('gone') });
    expect(resumeRefused({ code: 'folder', reason: 'its folder is gone' })).toEqual({
      do: 'ask',
      why: 'its ferret could not be started again: its folder is gone',
      about: 'own',
      code: 'resume-refused',
    });
  });

  test('a resume refused for its login waits', () => {
    expect(resumeRefused({ code: 'login_unavailable', reason: 'it is signed out' })).toEqual({
      do: 'wait',
      why: 'its ferret cannot start now: it is signed out',
    });
    expect(resumeRefused({ code: 'refused', reason: 'paused' }, LOGIN)).toMatchObject({ do: 'wait' });
    expect(resumeRefused({ code: 'refused', reason: 'cut off' })).toMatchObject({ do: 'ask' });
  });
});
