import { describe, expect, it } from 'bun:test';
import {
  CausesAnswerSchema,
  ladderStepOf,
  latestStop,
  stepChip,
  stoppedBy,
  stoppedChip,
  stoppedWords,
} from '../../../app/features/warden/ferret-why-model.ts';

const MINE = 'mvuc7tsf-0c3d50df';
const LEAD = 'mvuc7tsl-99999999';
const me = { ferret: MINE, parent: LEAD };

const cause = (actor: Record<string, unknown>, reason = 'x', act = 'stop') =>
  CausesAnswerSchema.parse({ causes: [{ at: '2026-12-19T10:00:00.000Z', act, actor, reason }] }).causes[0]!;

describe('stoppedWords: who stopped it, per cause actor', () => {
  it('says "Stopped by you" for the owner, whatever the reason', () => {
    expect(stoppedWords(cause({ kind: 'owner' }, 'for lunch'), me)).toBe('Stopped by you');
  });

  it('says "Stopped by the Warden: <reason>" for the Warden, and drops a missing reason', () => {
    expect(stoppedWords(cause({ kind: 'warden' }, 'no answer after a nudge and an interrupt'), me)).toBe(
      'Stopped by the Warden: no answer after a nudge and an interrupt',
    );
    expect(stoppedWords(cause({ kind: 'warden' }, 'no reason was given'), me)).toBe('Stopped by the Warden');
    expect(stoppedWords(cause({ kind: 'warden' }, '  '), me)).toBe('Stopped by the Warden');
  });

  it('calls a ferret that ended on its own word "Finished", calm, never "another ferret"', () => {
    const self = cause({ kind: 'ferret', id: MINE }, 'done');
    expect(stoppedWords(self, me)).toBe('Finished');
    expect(stoppedWords(self, { ferret: MINE })).toBe('Finished');
    expect(stoppedChip(self, me).tone).toBe('pend');
    expect(stoppedBy(self, me)).toBe('self');
  });

  it('says "Stopped by its lead" for the ferret that started it', () => {
    const byLead = cause({ kind: 'ferret', id: LEAD });
    expect(stoppedWords(byLead, me)).toBe('Stopped by its lead');
    expect(stoppedBy(byLead, me)).toBe('ferret');
  });

  it('names any other ferret as another ferret, with or without a lead on record', () => {
    const byOther = cause({ kind: 'ferret', id: 'mvuc7tsg-11111111' });
    expect(stoppedWords(byOther, me)).toBe('Stopped by another ferret');
    expect(stoppedWords(byOther, { ferret: MINE })).toBe('Stopped by another ferret');
    expect(stoppedWords(cause({ kind: 'ferret' }), { ferret: MINE })).toBe('Stopped by another ferret');
    expect(stoppedBy(byOther, me)).toBe('ferret');
  });

  it("says a spend limit stopped it when Usage did, and gives any other plugin's reason beside its name", () => {
    const usage = cause(
      { kind: 'plugin', id: 'usage' },
      'login spend limit: "bud" is past its hard limit of $0.10 this day on this machine',
    );
    expect(stoppedWords(usage, me)).toBe('Stopped by a spend limit');
    expect(stoppedBy(usage, me)).toBe('plugin');
    // The same actor with no reason is still a spend limit: the words come from who it was.
    expect(stoppedWords(cause({ kind: 'plugin', id: 'usage' }, 'no reason was given'), me)).toBe(
      'Stopped by a spend limit',
    );
    expect(stoppedWords(cause({ kind: 'plugin', id: 'projects' }, 'its folder was removed'), me)).toBe(
      'Stopped by projects: its folder was removed',
    );
    expect(stoppedWords(cause({ kind: 'plugin', id: 'projects' }, 'no reason was given'), me)).toBe(
      'Stopped by projects',
    );
    expect(stoppedWords(cause({ kind: 'plugin', id: 'projects' }, '  '), me)).toBe('Stopped by projects');
    expect(stoppedWords(cause({ kind: 'plugin' }, 'no reason was given'), me)).toBe('Stopped by a plugin');
    expect(stoppedWords(cause({ kind: 'plugin' }, 'its folder was removed'), me)).toBe(
      'Stopped by a plugin: its folder was removed',
    );
  });

  it('names the other actors plainly', () => {
    expect(stoppedWords(cause({ kind: 'daemon' }), me)).toBe('Stopped by the daemon');
    expect(stoppedWords(cause({ kind: 'reboot' }), me)).toBe('Stopped by a restart');
  });

  it('warns only when the Warden acted alone', () => {
    expect(stoppedChip(cause({ kind: 'warden' }), me).tone).toBe('warn');
    expect(stoppedChip(cause({ kind: 'owner' }), me).tone).toBe('pend');
  });
});

describe('latestStop', () => {
  it('is the newest stop, ignoring starts and revives, and none when it was never stopped', () => {
    const answer = CausesAnswerSchema.parse({
      causes: [
        { at: '2026-12-19T09:00:00.000Z', act: 'stop', actor: { kind: 'owner' }, reason: 'a' },
        { at: '2026-12-19T09:30:00.000Z', act: 'revive', actor: { kind: 'owner' }, reason: 'b' },
        { at: '2026-12-19T10:00:00.000Z', act: 'stop', actor: { kind: 'warden' }, reason: 'c' },
        { at: '2026-12-19T10:05:00.000Z', act: 'start', actor: { kind: 'daemon' }, reason: 'd' },
      ],
    });
    expect(latestStop(answer.causes)?.actor.kind).toBe('warden');
    expect(latestStop([])).toBeUndefined();
  });
});

describe('ladderStepOf and stepChip: the live step, per step', () => {
  const rows = [
    { ferret: 'mvuc7tsf-0c3d50df', step: 'checking' },
    { ferret: 'mvuc7tsg-11111111', step: 'nudged', since: '2026-12-19T10:00:00.000Z' },
    { ferret: 'mvuc7tsh-22222222', step: 'interrupted' },
  ];

  it('finds each ferret’s own step and none for a ferret that is on no step', () => {
    expect(ladderStepOf(rows, 'mvuc7tsf-0c3d50df')).toBe('checking');
    expect(ladderStepOf(rows, 'mvuc7tsg-11111111')).toBe('nudged');
    expect(ladderStepOf(rows, 'mvuc7tsh-22222222')).toBe('interrupted');
    expect(ladderStepOf(rows, 'mvuc7tsi-33333333')).toBeUndefined();
  });

  it('says what a login that was not renewed is waiting on', () => {
    const login = [{ ferret: 'a', step: 'login_waiting' }];
    expect(stepChip(ladderStepOf(login, 'a')!).label).toBe('Login lapsed: waiting on sign-in request');
    expect(stepChip('login_lapsed').label).toBe('Login lapsed: not renewed');
    expect(stepChip('login_renewed').label).toBe('Login renewed: retry not sent');
    expect(stepChip('login_ended').label).toBe('Login ended');
  });

  it('reads an absent or malformed list as no step, never a guess', () => {
    expect(ladderStepOf(undefined, 'a')).toBeUndefined();
    expect(ladderStepOf([{ ferret: 'a', step: 'killed' }], 'a')).toBeUndefined();
  });

  it('says each step in one plain word', () => {
    expect(stepChip('checking')).toMatchObject({ label: 'Checking', busy: true });
    expect(stepChip('nudged').label).toBe('Nudged');
    expect(stepChip('interrupted')).toMatchObject({ label: 'Interrupted', tone: 'err' });
  });
});
