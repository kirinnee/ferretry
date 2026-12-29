/** What a person chose for each GitHub row: the file, what a change loosens, a broken file, and who the rows bind. */
import { describe, expect, test } from 'bun:test';
import {
  closedRow,
  damagedWords,
  GH_ROWS,
  type GhRow,
  type GhRules,
  GitAccountsConfigSchema,
  ghRulesOf,
  gitAccountsLoosens,
  onlyLooks,
  START_RULES,
} from '../../contract/index.ts';
import { judgeGh } from '../../daemon/features/gh-run/gh-policy.ts';
import { ghWriteRefusal } from '../../daemon/features/push-check/gh-write.ts';
import { checkGhArgs } from '../../daemon/lib/gh-guard.ts';
import { ghLookFrom, ghRulesFrom } from '../../daemon/lib/gh-rules.ts';
import { account, project } from '../support/push-check-world.ts';

const config = (acts: Record<string, string> = {}) => GitAccountsConfigSchema.parse({ acts });
const rules = (rows: GhRules['rows'], damaged = false): GhRules => ({ rows, damaged });
const WRITING = (Object.keys(GH_ROWS) as GhRow[]).filter(row => !onlyLooks([row]));
const LOOKING = (Object.keys(GH_ROWS) as GhRow[]).filter(row => onlyLooks([row]));

describe('the acts key', () => {
  test('is empty by default, takes a row at a word, and keeps the file strict', () => {
    expect(config().acts).toEqual({});
    expect(config({ release: 'off', workflow: 'ask', gist: 'on' }).acts).toEqual({
      release: 'off',
      workflow: 'ask',
      gist: 'on',
    });
    for (const bad of [{ release: 'sometimes' }, { nonsense: 'on' }, { work: 'ON' }])
      expect(GitAccountsConfigSchema.safeParse({ acts: bad }).success, JSON.stringify(bad)).toBe(false);
  });

  test('Delete has no On, and merge has no row in the file yet: each is refused with a sentence', () => {
    expect(config({ delete: 'ask' }).acts).toEqual({ delete: 'ask' });
    const deleting = GitAccountsConfigSchema.safeParse({ acts: { delete: 'on' } });
    expect(deleting.success).toBe(false);
    expect(JSON.stringify(deleting.error?.issues)).toContain('cannot be set to On');
    for (const merge of ['off', 'ask', 'on']) {
      const merging = GitAccountsConfigSchema.safeParse({ acts: { merge } });
      expect(merging.success, merge).toBe(false);
      expect(JSON.stringify(merging.error?.issues)).toContain('decided by its own gate');
    }
  });
});

describe('a change that loosens is judged on the value in effect', () => {
  test('a row moved towards On is held, and says which row and from what to what', () => {
    const held = gitAccountsLoosens(config({ release: 'off' }), config({ release: 'on' }));
    expect(held).toEqual(['"Make or change a release" goes from Off to On for ferrets on GitHub']);
    expect(gitAccountsLoosens(config({ workflow: 'ask' }), config({ workflow: 'on' }))).toHaveLength(1);
    expect(gitAccountsLoosens(config({ gist: 'off' }), config({ gist: 'ask' }))).toHaveLength(1);
  });

  test('a row moved towards Off, or left alone, is not held', () => {
    expect(gitAccountsLoosens(config({ work: 'on' }), config({ work: 'off' }))).toEqual([]);
    expect(gitAccountsLoosens(config({ release: 'off' }), config({ release: 'off' }))).toEqual([]);
    expect(gitAccountsLoosens(undefined, config())).toEqual([]);
  });

  test('the line, the key and the file removed are each held: a row not named stands at its start value', () => {
    const before = config({ work: 'off' });
    // the line gone, the whole key gone, the file gone (the kernel judges a removal against the defaults)
    for (const after of [config({}), GitAccountsConfigSchema.parse({}), config({ release: 'off' })])
      expect(gitAccountsLoosens(before, after), JSON.stringify(after.acts)).toEqual([
        '"Pull requests, issues and CI" goes from Off to On for ferrets on GitHub',
      ]);
  });

  test('a first file that names a row above its start is held; one at or below its start is not', () => {
    expect(gitAccountsLoosens(undefined, config({ release: 'on' }))).toHaveLength(1);
    expect(gitAccountsLoosens(undefined, config({ release: 'ask' }))).toEqual([]);
    expect(gitAccountsLoosens(undefined, config({ release: 'off' }))).toEqual([]);
    // Off to Ask me is a step towards On, so it is held; naming a row at its start value over no file says nothing new.
    expect(gitAccountsLoosens(config({ release: 'off' }), config({ release: 'ask' }))).toHaveLength(1);
  });
});

describe('the rules a run is judged by, from the file and its state', () => {
  const sentence = (row: GhRow) => damagedWords(row);

  test('no file, a held file and a good file: the rows of the file in effect over the start values', () => {
    expect(ghRulesOf(undefined, { state: 'absent', inEffect: false })).toEqual(rules({}));
    expect(ghRulesOf({ release: 'off' }, { state: 'valid', inEffect: true })).toEqual(rules({ release: 'off' }));
    expect(ghRulesOf({ workflow: 'ask' }, { state: 'held', inEffect: true })).toEqual(rules({ workflow: 'ask' }));
  });

  test('a broken file with a last good version: the tighter of it and the start value, row by row', () => {
    const got = ghRulesOf(
      { release: 'off', gist: 'on', work: 'off', workflow: 'on' },
      { state: 'invalid', inEffect: true },
    );
    expect(got.damaged).toBe(false);
    expect(got.rows.release).toBe('off');
    expect(got.rows.work).toBe('off');
    // Looser than the start: held back to the start value (gist starts Off, workflow starts Ask me).
    expect(got.rows.gist).toBe('off');
    expect(got.rows.workflow).toBe('ask');
    // A row nobody named stands at its start.
    expect(got.rows.merge).toBe('ask');
  });

  test('a broken file with nothing in effect is damage: every row that writes is closed, the looking rows stand', () => {
    const damaged = ghRulesOf(undefined, { state: 'invalid', inEffect: false });
    expect(damaged).toEqual(rules({}, true));
    for (const row of WRITING) expect(closedRow([row], damaged), row).toBe(row);
    for (const row of LOOKING) expect(closedRow([row], damaged), row).toBeUndefined();
    // A merge too: its own gate is not what is judged while nothing is known.
    expect(closedRow(['merge'], damaged)).toBe('merge');
    expect(closedRow(['merge'], START_RULES)).toBeUndefined();
    expect(sentence('work')).toContain('config/git-accounts.yaml');
  });

  test('the daemon reads the file in effect AND its state, at the moment it is asked', () => {
    let state = { state: 'valid', inEffect: true } as const as {
      state: 'absent' | 'valid' | 'invalid' | 'held';
      inEffect: boolean;
    };
    let file: ReturnType<typeof config> | undefined = config({ release: 'off' });
    const port = { file: () => file, fileState: () => ({ ...state, sentences: [] }) } as never;
    expect(ghRulesFrom(port)).toEqual(rules({ release: 'off' }));
    file = config({ release: 'off', work: 'off' });
    expect(ghRulesFrom(port).rows.work).toBe('off');
    state = { state: 'invalid', inEffect: false };
    file = undefined;
    expect(ghRulesFrom(port).damaged).toBe(true);
  });

  test('the setting for reading is what the file says now: On, Ask me and Off, and the same function says the new word after the file changes', () => {
    let file: ReturnType<typeof config> | undefined = config({ read: 'on' });
    const port = { file: () => file, fileState: () => ({ state: 'valid', inEffect: true, sentences: [] }) } as never;
    const look = ghLookFrom(port);
    expect(look()).toBe('on');
    file = config({ read: 'ask' });
    expect(look()).toBe('ask');
    file = config({ read: 'off' });
    expect(look()).toBe('off');
  });
});

describe('the guard reads them', () => {
  const off = (...rowsOff: GhRow[]) => rules(Object.fromEntries(rowsOff.map(row => [row, 'off'] as const)));
  const create = ['pr', 'create', '--head', 'b', '--title', 't', '--body', 'x'];
  const view = ['pr', 'view', '1'];

  test('a row set to Off closes the command at the policy, the seam and the fence, for a ferret', () => {
    const rule = off('work');
    expect(judgeGh(create, rule).kind).toBe('refuse');
    expect(() => checkGhArgs(create, rule, true)).toThrow('is not open');
    expect(ghWriteRefusal(create, 'acme/app', project, account, [account], rule)).toContain('is not open');
    // A row that only looks is not the same row.
    expect(judgeGh(view, rule).kind).toBe('run');
    expect(() => checkGhArgs(view, rule, true)).not.toThrow();
  });

  test('the person’s own gh keeps what is there today: the rows do not stop it', () => {
    // The seam is handed the start values for the person.
    expect(() => checkGhArgs(create, START_RULES, false)).not.toThrow();
    expect(judgeGh(create, START_RULES).kind).toBe('run');
  });

  test('Ask me is refused with its sentence until the question exists, On opens, and a row nobody set stands at its start', () => {
    expect(judgeGh(['gist', 'create', 'f'], rules({ gist: 'ask' })).kind).toBe('refuse');
    expect(judgeGh(['gist', 'create', 'f'], rules({ gist: 'on' })).kind).toBe('run');
    expect(judgeGh(['gist', 'create', 'f'], START_RULES).kind).toBe('refuse');
    expect(judgeGh(['release', 'create', 'v1', '--notes', 'x'], rules({ release: 'on' })).kind).toBe('run');
  });

  test('gh api follows the same rows at the seam: a closed row is closed for its API twin, and GraphQL needs every looking row', () => {
    const post = ['api', '-X', 'POST', 'repos/acme/app/pulls', '-f', 'title=t'];
    expect(() => checkGhArgs(post, START_RULES, true)).not.toThrow();
    expect(() => checkGhArgs(post, off('work'), true)).toThrow('is not open');
    // The person's own gh api is as it was.
    expect(() => checkGhArgs(post, off('work'), false)).not.toThrow();
    const query = ['api', 'graphql', '-f', 'query={viewer{login}}'];
    expect(() => checkGhArgs(query, START_RULES, true)).not.toThrow();
    for (const row of LOOKING) expect(() => checkGhArgs(query, off(row), true), row).toThrow('is not open');
    // Damage closes what writes and leaves a read alone.
    const damaged = rules({}, true);
    expect(() => checkGhArgs(post, damaged, true)).toThrow('config/git-accounts.yaml');
    expect(() => checkGhArgs(['api', 'repos/acme/app/pulls'], damaged, true)).not.toThrow();
    expect(judgeGh(create, damaged).kind).toBe('refuse');
    expect(judgeGh(view, damaged).kind).toBe('run');
  });
});
