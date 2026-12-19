import { describe, expect, it } from 'bun:test';
import {
  CausesAnswerSchema,
  ladderStepOf,
  latestStop,
  stepChip,
  stoppedChip,
  stoppedWords,
} from '../../../app/features/warden/ferret-why-model.ts';

const cause = (actor: Record<string, unknown>, reason = 'x', act = 'stop') =>
  CausesAnswerSchema.parse({ causes: [{ at: '2026-12-19T10:00:00.000Z', act, actor, reason }] }).causes[0]!;

describe('stoppedWords: who stopped it, per cause actor', () => {
  it('says "Stopped by you" for the owner, whatever the reason', () => {
    expect(stoppedWords(cause({ kind: 'owner' }, 'for lunch'))).toBe('Stopped by you');
  });

  it('says "Stopped by the Warden: <reason>" for the Warden, and drops a missing reason', () => {
    expect(stoppedWords(cause({ kind: 'warden' }, 'no answer after a nudge and an interrupt'))).toBe(
      'Stopped by the Warden: no answer after a nudge and an interrupt',
    );
    expect(stoppedWords(cause({ kind: 'warden' }, 'no reason was given'))).toBe('Stopped by the Warden');
    expect(stoppedWords(cause({ kind: 'warden' }, '  '))).toBe('Stopped by the Warden');
  });

  it('names the other actors plainly', () => {
    expect(stoppedWords(cause({ kind: 'ferret', id: 'mvuc7tsf-0c3d50df' }))).toBe('Stopped by another ferret');
    expect(stoppedWords(cause({ kind: 'plugin', id: 'projects' }))).toBe('Stopped by projects');
    expect(stoppedWords(cause({ kind: 'plugin' }))).toBe('Stopped by a plugin');
    expect(stoppedWords(cause({ kind: 'daemon' }))).toBe('Stopped by the daemon');
    expect(stoppedWords(cause({ kind: 'reboot' }))).toBe('Stopped by a restart');
  });

  it('warns only when the Warden acted alone', () => {
    expect(stoppedChip(cause({ kind: 'warden' })).tone).toBe('warn');
    expect(stoppedChip(cause({ kind: 'owner' })).tone).toBe('pend');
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
