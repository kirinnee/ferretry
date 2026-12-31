/** A refused `gh` or push says that a person may let it through, and what their yes leads to (docs/bypass.md). */
import { describe, expect, test } from 'bun:test';
import type { AuditActor, AuditDraft } from '@ferretry/core-gate/contract';
import { ferretStanding, ownerStanding } from '@ferretry/core-gate/contract/testing';
import type { PersonWouldPass } from '@ferretry/kernel/contract';
import { GhRunner } from '../../daemon/features/gh-run/gh-runner.ts';
import { ghRoutes } from '../../daemon/features/gh-run/routes.ts';
import { PUSH_PASS_MS, PushPasses } from '../../daemon/features/push-check/passes.ts';
import { gitSshRoutes } from '../../daemon/features/push-check/routes.ts';
import { GhRunAnswerSchema, type GhRow, type GitRunSpec, START_RULES } from '../../contract/index.ts';
import { GitSshAnswerSchema, GitSshAskAnswerSchema } from '../../contract/ssh.ts';
import { account, gitSshCheck, other, project, refused } from '../support/push-check-world.ts';
import { unusedAsking } from '../support/unused-asking.ts';
import { fakeCheckouts } from './fake-checkouts.ts';

const ACTOR = { kind: 'ferret' } as unknown as AuditActor;
const OWNER: AuditActor = { kind: 'host' };
const MAIN = { ref: 'refs/heads/main', from: 'a'.repeat(40), to: 'b'.repeat(40) };
const PUSH = (repository = 'acme/other') => ['git@github.com', `git-receive-pack '${repository}'`];

describe('gh', () => {
  const world = () => {
    const runs: GitRunSpec[] = [];
    const opened: (readonly GhRow[])[] = [];
    const asked: string[] = [];
    const pass = {} as never;
    const runner = new GhRunner({
      commonDirectory: fakeCheckouts([project]),
      rules: () => START_RULES,
      accounts: {
        list: async () => [account, other],
        run: async (_id: unknown, spec: GitRunSpec) => {
          runs.push(spec);
          return { exitCode: 0, stdout: 'made', stderr: '' };
        },
        api: async () => ({ status: 500, body: null }),
      } as never,
      consent: { refusal: async () => undefined } as never,
      asking: {
        ...unusedAsking,
        letThrough: (_account, _argv, rows) => {
          opened.push(rows);
          return pass;
        },
      },
      help: async () => ({ exitCode: 0, stdout: '', stderr: '' }),
      projects: async () => [project],
      workFolder: async () => '/work',
      audit: async () => {},
      holdsSecret: async text => text.includes('kept-in-the-vault'),
    });
    const said = async (...argv: string[]) =>
      await runner.run(
        { actor: ACTOR, ferret: 'mine', wouldPass: command => asked.push(command) },
        { cwd: '/work', argv },
      );
    return { runner, runs, opened, asked, said, pass };
  };

  test.each([
    ['a closed row', ['project', 'item-add', '1'], 'project item-add'],
    ['a repository of another project', ['pr', 'comment', '3', '-R', 'acme/other', '--body', 'x'], 'pr comment'],
    ['a merge that skips the rules of the repository', ['pr', 'merge', '3', '--admin', '--squash'], 'pr merge'],
  ])('%s may be asked for', async (_name, argv, command) => {
    const w = world();
    expect(await w.said(...argv)).toHaveProperty('refused');
    expect(w.asked).toEqual([command]);
    expect(w.runs).toEqual([]);
  });

  test.each([
    ['a command this gh has for nobody', ['auth', 'token']],
    ['a way of writing it that has another form', ['pr', 'list', '--jq', '.x', '--template', 'y']],
    ['a text that holds a kept secret', ['pr', 'comment', '3', '--body', 'x kept-in-the-vault']],
    ['the same for a row that is closed', ['project', 'item-add', '1', '--url', 'kept-in-the-vault']],
    [
      'the same in the repository of another project',
      ['pr', 'comment', '3', '-R', 'acme/other', '--body', 'kept-in-the-vault'],
    ],
  ])('%s is not worth asking for: the sentence says what to do', async (_name, argv) => {
    const w = world();
    expect(await w.said(...argv)).toHaveProperty('refused');
    expect(w.asked).toEqual([]);
  });

  test('a yes never sends out a text that holds a kept secret', async () => {
    const w = world();
    const answer = await w.runner.run(
      { actor: ACTOR, letThrough: true },
      { cwd: '/work', argv: ['pr', 'comment', '3', '--body', 'kept-in-the-vault'] },
    );
    expect(answer).toHaveProperty('refused');
    expect(w.runs).toEqual([]);
  });

  /** The door of the pane's `gh`, called by the ferret, and what it says a yes would do. */
  const asked = async (argv: readonly string[]) => {
    const w = world();
    const yes: PersonWouldPass[] = [];
    const call = (standing: object) =>
      ({
        request: { text: async () => JSON.stringify({ cwd: '/work', argv }) },
        params: new Map(),
        ...standing,
      }) as never;
    const no = await ghRoutes(w.runner, {} as never)['POST /v1/git-accounts/gh/run'](
      call({ ...ferretStanding('mine' as never), wouldPass: (given: PersonWouldPass) => yes.push(given) }),
    );
    expect(JSON.parse(no.body)).toHaveProperty('refused');
    return { ...w, yes, press: async (standing: object) => await (yes[0] as PersonWouldPass).run(call(standing)) };
  };

  test('the door names the yes: behind the right to set up Git accounts, the same command runs as the person, its rows open for that one run', async () => {
    const argv = ['project', 'item-add', '1'];
    const w = await asked(argv);
    expect(w.yes).toEqual([
      {
        act: 'to run “gh project item-add”',
        words: 'It runs once, as the GitHub account of this folder.',
        capability: { capability: 'secrets', axis: 'configure' } as never,
        longest: 1_000,
        run: expect.any(Function),
      },
    ]);
    expect(w.runs).toEqual([]);
    const done = await w.press(ownerStanding());
    expect(JSON.parse(done.body)).toEqual({ exitCode: 0, stdout: 'made', stderr: '' });
    expect(w.opened).toEqual([['project']]);
    expect(w.runs).toHaveLength(1);
    expect(w.runs[0]).toMatchObject({ forFerret: false, args: argv, pass: w.pass });
  });

  test.each([
    [false, true, 'device-not-granted'],
    [true, false, 'granted'],
  ])(
    'a yes to a merge asks what the person’s own merge asks (granted %p, passkey %p): nothing is sent',
    async (allowed, passkey, refusal) => {
      const w = await asked(['pr', 'merge', '3', '--admin', '--squash']);
      const answer = await w.press({
        ...ownerStanding(),
        governance: { governed: true, decide: () => ({ allowed, refusal }) },
        claimStepUp: () => passkey,
      });
      expect(answer.status).toBe(403);
      expect(w.runs).toEqual([]);
    },
  );
});

describe('a push', () => {
  const world = (
    verdict: object = { allowed: false, sentence: 'no' },
    overwrites: () => Promise<boolean> = async () => false,
  ) => {
    let now = 1_000;
    const audits: AuditDraft[] = [];
    const asked: string[] = [];
    const check = gitSshCheck([project], {
      passes: new PushPasses(() => now),
      decidePush: async () => verdict as never,
      overwrites,
      audit: async draft => void audits.push(draft),
    });
    return {
      check,
      asked,
      audits,
      later: (ms: number) => {
        now += ms;
      },
      push: async (argv = PUSH()) => await check.check('mine', { argv }, act => asked.push(act)),
      ask: async (argv: readonly string[], to = 'b'.repeat(40)) =>
        await check.ask('mine', { ...MAIN, argv: [...argv], to }, ACTOR, act => asked.push(act)),
    };
  };

  test('to a repository of no project: it may be asked for, a yes lets exactly that push through, once', async () => {
    const w = world();
    expect(await w.push()).toEqual({ refused });
    expect(w.asked).toEqual(['to push to acme/other']);
    await w.check.letThrough('mine', PUSH(), OWNER);
    expect(await w.push(PUSH('acme/third'))).toHaveProperty('refused');
    expect(await w.push()).toMatchObject({ program: '/usr/bin/ssh', pushed: true });
    expect(await w.push()).toEqual({ refused });
  });

  test('a yes to push to another repository says nothing about its default branch: that one is judged as everywhere', async () => {
    const w = world({ allowed: false, reason: 'never', sentence: 'never here' });
    await w.check.letThrough('mine', PUSH(), OWNER);
    expect(await w.push()).toMatchObject({ protect: ['refs/heads/main'] });
    expect(await w.ask(PUSH(), '0'.repeat(40))).toEqual({ refused: 'Refused: never here' });
    expect(w.asked).toEqual(['to delete main of acme/other']);
  });

  test.each([
    ['a push that only adds', async () => false, 'b', 'to push to main of acme/app'],
    ['one that overwrites', async () => true, 'b', 'to overwrite main of acme/app'],
    [
      'one nobody could read',
      () => Promise.reject(new Error('no git')),
      'b',
      'to push to main of acme/app, and it may overwrite it',
    ],
    ['a delete', async () => false, '0', 'to delete main of acme/app'],
  ])('%s is named for what it does to the branch', async (_name, overwrites, to, words) => {
    const w = world({ allowed: false, reason: 'never', sentence: 'never here' }, overwrites);
    await w.ask(PUSH('acme/app'), to.repeat(40));
    expect(w.asked).toEqual([words]);
  });

  test('the yes ends after ten minutes, and is for that ferret alone', async () => {
    const w = world();
    await w.check.letThrough('mine', PUSH(), OWNER);
    w.later(PUSH_PASS_MS + 1);
    expect(await w.push()).toEqual({ refused });
    await w.check.letThrough('another', PUSH(), OWNER);
    expect(await w.push()).toEqual({ refused });
  });

  test('another Git host is reached with the computer’s own ssh, as it was typed, after a yes', async () => {
    const w = world();
    const argv = ['git@git.example', "git-upload-pack 'garden/beds'"];
    expect(await w.push(argv)).toHaveProperty('refused');
    expect(w.asked).toEqual(['to reach another Git host over ssh']);
    await w.check.letThrough('mine', argv, OWNER);
    expect(await w.push(argv)).toEqual({ program: '/usr/bin/ssh', argv });
  });

  test('to a branch the project closed for ferrets: the yes covers the question of that very push, and it is written down', async () => {
    const w = world({ allowed: false, reason: 'never', sentence: 'never here' });
    const argv = PUSH('acme/app');
    expect(await w.push(argv)).toMatchObject({ protect: ['refs/heads/main'] });
    expect(await w.ask(argv)).toEqual({ refused: 'Refused: never here' });
    expect(w.asked).toEqual(['to push to main of acme/app']);
    await w.check.letThrough('mine', argv, OWNER, MAIN);
    await w.push(argv);
    // Another commit, or a delete, is another act: it is judged as if nobody had said yes.
    expect(await w.ask(argv, 'c'.repeat(40))).toHaveProperty('refused');
    expect(await w.ask(argv, '0'.repeat(40))).toHaveProperty('refused');
    expect(await w.ask(argv)).toEqual({ allowed: true });
    expect(w.audits.at(-1)).toMatchObject({ detail: { command: 'git push', consent: 'owner-yes', ferret: 'mine' } });
    w.later(PUSH_PASS_MS);
    expect(await w.ask(argv)).toEqual({ refused: 'Refused: never here' });
  });

  test.each(['helper', 'consent', undefined])(
    'a no of the kind %p is not asked past: a lead decides, or the owner has it already',
    async reason => {
      const w = world({ allowed: false, reason, sentence: 'wait' });
      expect(await w.ask(PUSH('acme/app'))).toEqual({ refused: 'Refused: wait' });
      expect(w.asked).toEqual([]);
    },
  );

  /** The two questions of the ssh helper, called by the ferret, and what they say a yes would do. */
  const door = async (which: 'check' | 'ask', verdict?: object) => {
    const w = world(verdict);
    const argv = which === 'check' ? PUSH() : PUSH('acme/app');
    const yes: PersonWouldPass[] = [];
    const routes = gitSshRoutes(w.check);
    const call = {
      request: { text: async () => JSON.stringify(which === 'check' ? { argv } : { argv, ...MAIN }) },
      params: new Map(),
      ...ferretStanding('mine' as never),
      wouldPass: (given: PersonWouldPass) => yes.push(given),
    } as never;
    const no = await routes[`POST /v1/git-accounts/ssh/${which}`](call);
    expect(JSON.parse(no.body)).toHaveProperty('refused');
    return { ...w, argv, yes: yes[0] as PersonWouldPass, person: { params: new Map(), ...ownerStanding() } as never };
  };

  test('a yes at the door lets that push of that ferret through once, is written down as the person’s, and says what the ferret does next', async () => {
    const w = await door('check');
    expect(w.yes).toMatchObject({
      act: 'to push to acme/other',
      capability: { capability: 'secrets', axis: 'configure' } as never,
      longest: 1_000,
    });
    expect(await w.push()).toHaveProperty('refused');
    const told = await w.yes.run(w.person);
    expect(JSON.parse(told.body).told).toBe('Run the same command again within 10 minutes: it goes through once.');
    expect(w.audits).toMatchObject([
      { actor: { kind: 'host' }, outcome: 'succeeded', detail: { ferret: 'mine', consent: 'owner-yes' } },
    ]);
    expect(await w.push()).toMatchObject({ pushed: true });
    expect(await w.push()).toHaveProperty('refused');
  });

  test('a yes to a change of the default branch holds that very change', async () => {
    const w = await door('ask', { allowed: false, reason: 'never', sentence: 'never here' });
    expect(w.yes).toMatchObject({ act: 'to push to main of acme/app', longest: 2_000 });
    await w.yes.run(w.person);
    await w.push(w.argv);
    expect(await w.ask(w.argv, 'c'.repeat(40))).toHaveProperty('refused');
    expect(await w.ask(w.argv)).toEqual({ allowed: true });
  });

  test('a yes that can not be written down opens nothing', async () => {
    const check = gitSshCheck([project], {
      passes: new PushPasses(() => 1_000),
      audit: () => Promise.reject(new Error('the log is full')),
    });
    await expect(check.letThrough('mine', PUSH(), OWNER)).rejects.toThrow('the log is full');
    expect(await check.check('mine', { argv: PUSH() })).toEqual({ refused });
  });

  test('the bounds are those of the two answers', () => {
    const fits = (schema: { safeParse(value: unknown): { success: boolean } }, length: number) =>
      schema.safeParse({ refused: 'x'.repeat(length) }).success;
    expect([fits(GhRunAnswerSchema, 1_000), fits(GhRunAnswerSchema, 1_001)]).toEqual([true, false]);
    expect([fits(GitSshAnswerSchema, 1_000), fits(GitSshAnswerSchema, 1_001)]).toEqual([true, false]);
    expect([fits(GitSshAskAnswerSchema, 2_000), fits(GitSshAskAnswerSchema, 2_001)]).toEqual([true, false]);
  });
});
