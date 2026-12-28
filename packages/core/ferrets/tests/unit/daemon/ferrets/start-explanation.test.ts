import { describe, expect, test } from 'bun:test';
import { FerretEndCauseSchema, START_EXPLAINED_MAX } from '../../../../contract/index.ts';
import { START_REASON_NOT_KEPT, startExplanation } from '../../../../daemon/lib/ferrets/start-explanation.ts';

/** Why a start failed, as the stopped record keeps it: the answer's own sentence, unless it names something of this computer. Made-up words only. */
const FOLDER = '/work/my garden';
const keep = (reason: string, folder: string | undefined = FOLDER) => startExplanation({ reason }, folder).explained;

describe('the sentence a failed start leaves on its record', () => {
  test.each([
    'the login team has ended; sign it in again',
    'tmux is missing on this computer, and no ferret can start without it. Settings, Computer tools installs it.',
    'the runner could not be reached on this machine (`fy doctor` names a missing program and/or how to get it), then try again',
    `${FOLDER}/.claude/settings.json is outside what Ferretry may read, so this ferret did not start`,
    `the work folder is gone: ${FOLDER}`,
  ])('is kept as it was answered: %s', reason => {
    expect(keep(reason)).toBe(reason);
  });

  test.each([
    ['a file of a secret', 'the token file /home/someone/.keys/team.token could not be read'],
    ['a file under the home', 'the file ~/.keys/team could not be read'],
    ['a file beside it', "the file '../keys/team' could not be read"],
    ['a file in brackets', 'the sign-in could not be read (/srv/keys/team)'],
    ['a file right behind a comma', 'could not read a.json,/srv/keys/team'],
    ['a folder that only begins like its own', 'the file /work/my gardener/key could not be read'],
    ['a way out of its own folder', `${FOLDER}/../keys/team could not be read`],
    ['a file of its own and one of another', `${FOLDER}/a.json points at /srv/keys/team`],
    ['a name of a secret', 'unknown secrets: TOKEN'],
    ['a limited secret', 'this program may not use the secret it names'],
    ['a variable', 'the login sets TEAM_API_KEY, which Ferretry keeps for itself'],
    ['a variable with its value', 'the login sets KEY=made-up'],
    ['a reference', 'the login names ${KEY}, which is not there'],
  ])('is not kept when it names %s: a fixed one says where to read it', (_what, reason) => {
    expect(keep(reason)).toBe(START_REASON_NOT_KEPT);
  });

  test("without a folder of its own every path counts, and the root is nobody's own", () => {
    expect(startExplanation({ reason: '/work/a could not be read' }, undefined).explained).toBe(START_REASON_NOT_KEPT);
    expect(keep('/work/a could not be read', '/')).toBe(START_REASON_NOT_KEPT);
  });

  test('a cut never leaves half an emoji, wherever it falls', () => {
    for (const before of ['', 'x']) {
      const kept = keep(`${before}${'🌱'.repeat(START_EXPLAINED_MAX)}`) ?? '';
      expect(kept.isWellFormed()).toBe(true);
      expect(kept.length).toBeLessThanOrEqual(START_EXPLAINED_MAX);
      expect(kept.length).toBeGreaterThan(START_EXPLAINED_MAX - 3);
      expect(kept.endsWith('🌱…')).toBe(true);
    }
  });

  test('a sentence too long for the record is cut to fit and says so; an empty one is none', () => {
    const long = 'word '.repeat(100);
    const kept = keep(long) ?? '';
    expect(kept.length).toBeLessThanOrEqual(START_EXPLAINED_MAX);
    expect(kept.endsWith('word…') || kept.endsWith('…')).toBe(true);
    expect(startExplanation({ reason: '  ' }, FOLDER)).toEqual({});
    for (const explained of [kept, START_REASON_NOT_KEPT])
      expect(FerretEndCauseSchema.safeParse({ kind: 'start_failed', explained }).success).toBe(true);
  });
});
