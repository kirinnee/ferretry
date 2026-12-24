import { describe, expect, test } from 'bun:test';
import { type CausesRead, leadResume, resumeRefused, type StoppedLead } from '../../../daemon/lib/work/lead-resume.ts';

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

  test('one resume for each yes: the same version never again, a new version once more', () => {
    expect(leadResume(lead({ resumedFor: 2 }))).toMatchObject({ do: 'ask', why: expect.stringContaining('once') });
    expect(leadResume(lead({ resumedFor: 1 }))).toEqual({ do: 'resume' });
  });

  test('a login that is out waits and says why, and is not asked about', () => {
    expect(leadResume(lead({ loginOut: LOGIN }))).toEqual({
      do: 'wait',
      why: `its lead cannot start now: ${LOGIN}`,
    });
  });

  test('the owner’s own stop is never undone, also when the login is out', () => {
    const stopped = lead({ ended: 'stopped', causes: read(STARTED, OWNER_STOP) });
    expect(leadResume(stopped)).toMatchObject({ do: 'ask', why: expect.stringContaining('you stopped its lead') });
    expect(leadResume({ ...stopped, loginOut: LOGIN })).toMatchObject({ do: 'ask' });
  });

  test('a budget stopped it: it waits while its login is out, then goes on', () => {
    const budget = lead({ ended: 'stopped', causes: read(STARTED, fact('stop', { kind: 'plugin', id: 'usage' })) });
    expect(leadResume({ ...budget, loginOut: LOGIN })).toMatchObject({ do: 'wait' });
    expect(leadResume(budget)).toEqual({ do: 'resume' });
  });

  test('a brake of the Warden, or of a plugin nobody expects here, is asked about, also when the login is out', () => {
    for (const [actor, said] of [
      [{ kind: 'warden' }, 'the Warden stopped its lead'],
      [{ kind: 'plugin', id: 'relocate' }, 'relocate stopped its lead'],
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
      lead({ causes: { kind: 'absent' } }),
      lead({ causes: { kind: 'damaged', causes: [STARTED, OWN_END], unreadable: 1 } }),
      lead({ ended: 'stopped', causes: read(STARTED) }),
      lead({ ended: 'stopped', causes: read() }),
    ];
    for (const each of doubts)
      expect(leadResume(each)).toMatchObject({ do: 'ask', why: expect.stringContaining('nobody can tell by whom') });
  });

  test('one that is gone, or that refuses to go on, is asked about', () => {
    expect(leadResume(lead({ ended: 'gone' }))).toMatchObject({ do: 'ask', why: expect.stringContaining('gone') });
    expect(resumeRefused({ code: 'folder', reason: 'its folder is gone' })).toEqual({
      do: 'ask',
      why: 'its lead could not be started again: its folder is gone',
    });
  });

  test('a resume refused for its login waits', () => {
    expect(resumeRefused({ code: 'login_unavailable', reason: 'it is signed out' })).toEqual({
      do: 'wait',
      why: 'its lead cannot start now: it is signed out',
    });
    expect(resumeRefused({ code: 'refused', reason: 'paused' }, LOGIN)).toMatchObject({ do: 'wait' });
    expect(resumeRefused({ code: 'refused', reason: 'cut off' })).toMatchObject({ do: 'ask' });
  });
});
