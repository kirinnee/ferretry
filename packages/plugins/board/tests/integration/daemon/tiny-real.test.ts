import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { appendFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AskAnsweredV2 } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withAgendas } from '@ferretry/core-asks/contract/v2/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { Instant } from '@ferretry/std';
import { definePlugin, implementDaemon } from '@ferretry/kernel/manifest';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { RoundRoles } from '../../../contract/index.ts';
import { triage } from '../../unit/work/fixtures.ts';
import { as, boot, makeTask } from './harness.ts';

/** A tiny task of the owner's, from a real commit in a real folder to the owner's press, over the real Board half. */
let parent = '';
let made = 0;
beforeAll(async () => {
  parent = await realpath(await mkdtemp(join(tmpdir(), 'fy-tiny-')));
});
afterAll(async () => {
  await rm(parent, { recursive: true, force: true });
});

const run = async (program: string, args: readonly string[], env: Readonly<Record<string, string>> = {}) => {
  const child = Bun.spawn([program, ...args], {
    stdout: 'pipe',
    stderr: 'pipe',
    env: { PATH: process.env.PATH ?? '', ...env },
  });
  const [stdout, stderr] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  return { stdout, stderr, exitCode: await child.exited, signal: null };
};

const world = async (before: Readonly<Record<string, string>> = {}, worked = false) => {
  made += 1;
  const folder = join(parent, String(made));
  await mkdir(join(folder, 'src'), { recursive: true });
  const git = async (...args: readonly string[]): Promise<string> => {
    const identity = { NAME: 'Test', EMAIL: 'test@example.test' };
    const done = await run('git', ['-C', folder, ...args], {
      HOME: parent,
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_NAME: identity.NAME,
      GIT_AUTHOR_EMAIL: identity.EMAIL,
      GIT_COMMITTER_NAME: identity.NAME,
      GIT_COMMITTER_EMAIL: identity.EMAIL,
    });
    if (done.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${done.stderr}`);
    return done.stdout.trim();
  };
  await git('init', '-q', '-b', 'main');
  for (const [path, text] of Object.entries(before)) await writeFile(join(folder, path), text);
  if (Object.keys(before).length > 0) {
    await git('add', '-A');
    await git('commit', '-q', '-m', 'before the task');
  }
  const rounds = implementDaemon(
    definePlugin({
      id: 'rounds',
      title: 'Rounds (fake)',
      version: '5.0.0',
      api: 5,
      core: false,
      kinds: [],
      hooks: { takes: [{ hook: RoundRoles }] },
    }),
    {
      build: () => ({ hooks: { 'board.round-roles': () => [{ id: 'rounds', item: { liveRoles: async () => [] } }] } }),
    },
  );
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f1'), folder });
  const talk = fakeConversation({ now: () => new Date().toISOString() as Instant });
  if (worked) {
    const call = { id: 'c1', name: 'Edit', input: { file_path: '/elsewhere/big.ts' } };
    talk.setEvents(ferretId('f1'), [{ kind: 'tool-call', role: 'assistant', call } as never]);
  }
  const base = await boot({
    store: new StubAsksV2Store(),
    uses: { conversation: talk },
    through: withAgendas,
    realFerrets: { plugins: [rounds] as never, fakes: { ferrets } },
    spawn: async (program, args, options) => await run(program, args, options?.env as Record<string, string>),
  });
  const { id } = await makeTask(base.host);
  // His ask, called tiny by its ferret: the Board itself moves it to work with the quick mark.
  await base.store.write(id as never, async current => ({
    task: {
      ...(current as object),
      work: { kind: 'make', stage: 'triage', topic: { ferret: 'f1', id: 'A7' } },
    } as never,
    result: undefined,
  }));
  const triaged = await base.host.request('POST', `/v1/board/tasks/${id}/triage`, {
    body: { triage: triage({ size: 'tiny' }) },
    headers: as('ferret:f1'),
  });
  expect(triaged.status === 200 ? 'ok' : triaged.body).toBe('ok');
  const commit = async (path: string, lines: number, text = 'a line'): Promise<string> => {
    await appendFile(join(folder, path), `${text}\n`.repeat(lines));
    await git('add', '-A');
    await git('commit', '-q', '-m', `change ${path}`);
    return (await git('rev-parse', 'HEAD')).slice(0, 10);
  };
  const say = async (stage: string, reason?: string) =>
    await base.host.request('POST', `/v1/board/tasks/${id}/stage`, {
      body: { stage, ...(reason === undefined ? {} : { reason }) },
      headers: as('ferret:f1'),
    });
  const task = async () => await base.store.get(id as never);
  const items = () => base.everyAsk().filter(ask => ask.raiseKey?.startsWith(`board.tiny:${id}:`));
  const press = async (choice?: string) => {
    const [item] = items();
    if (item === undefined) throw new Error('there is no item');
    await base.ownerAnswer(item.id, choice, undefined, 'host', 'click-1');
    const answer = base.asks.answers.filter(each => each.ask === item.id).at(-1);
    for (let twice = 0; twice < 2; twice += 1) {
      base.host.emit(AskAnsweredV2, { ask: item.id as never, answerId: answer?.answerId as never, raiser: 'board' });
      await base.host.settle();
    }
  };
  return { ...base, id, folder, git, commit, say, task, items, press };
};

describe('a tiny task judged by its real change', () => {
  test('a small committed change is built with one item that says what changed; Got it finishes it', async () => {
    const w = await world();
    expect((await w.task())?.work).toMatchObject({ stage: 'work', triage: { quick: true } });
    const sha = await w.commit('src/badge.ts', 8);
    const said = await w.say('built');
    expect(said.status === 200 ? 'ok' : said.body).toBe('ok');
    await w.say('built');
    expect((await w.task())?.work?.stage).toBe('built');
    expect(w.items()).toHaveLength(1);
    const [item] = w.items();
    expect(item?.title).toBe('Small change done: Badge colour');
    expect(item?.why).toBe('8 lines in 1 file. Nobody else looked at it.');
    expect(item?.context).toContain('8 lines in 1 file. The names are on the task.');
    expect(JSON.stringify((await w.task())?.history)).toContain(
      `what the owner is asked about: files: src/badge.ts; commits: ${sha}`,
    );
    expect((await w.say('done')).body).toContain('a Got it there finishes it');
    await w.press('got-it');
    expect((await w.task())?.work?.stage).toBe('done');
    await w.host.stop();
  });

  test('Have it reviewed sends it back to its spec for a plan and the rounds', async () => {
    const w = await world();
    await w.commit('src/badge.ts', 3);
    await w.say('built');
    await w.press('review');
    expect((await w.task())?.work).toMatchObject({ stage: 'spec', triage: { size: 'small' } });
    await w.host.stop();
  });

  test('twenty lines, or one line of a sign-in file, go back to the spec with the reason and no item', async () => {
    for (const [path, lines, why] of [
      ['src/slug.js', 20, 'it changed 20 lines in 1 file'],
      ['src/login.js', 1, 'it touches sign-in or access'],
      ['src/store.js', 1, 'it touches stored data'],
    ] as const) {
      const w = await world();
      await w.commit(path, lines);
      const refused = await w.say('built');
      expect(refused.status).toBe(409);
      expect(refused.body).toContain(why);
      expect(refused.body).toContain('has no plan the owner said yes to');
      expect(refused.body).toContain(`fy task spec ${w.id} --file`);
      expect((await w.task())?.work?.stage).toBe('spec');
      expect(w.items()).toHaveLength(0);
      await w.host.stop();
    }
  });

  test('one line about a password in a file with a harmless name is not tiny, told by the line and by the function it stands in', async () => {
    const said = await world();
    await said.commit('src/app.js', 1, 'const ok = user.password === given;');
    const byLine = await said.say('built');
    expect(byLine.body).toContain('speaks of');
    expect(byLine.body).not.toContain('=== given');
    expect((await said.task())?.work?.stage).toBe('spec');
    await said.host.stop();

    const inside = await world({
      'src/app.js': 'function login(user) {\n  let a = 1;\n  let b = 2;\n  let c = 3;\n  return true;\n}\n',
    });
    await writeFile(
      join(inside.folder, 'src/app.js'),
      'function login(user) {\n  let a = 1;\n  let b = 2;\n  let c = 3;\n  return false;\n}\n',
    );
    await inside.git('commit', '-q', '-a', '-m', 'flip it');
    expect((await inside.say('built')).body).toContain('it touches sign-in or access');
    await inside.host.stop();
  });

  test('work in a worktree of its own is asked for, and judged once it is linked', async () => {
    const w = await world({ README: 'x\n' }, true);
    const tree = join(parent, `tree-${w.id}`);
    await w.git('worktree', 'add', '-q', '-b', 'mine', tree);
    await writeFile(join(tree, 'big.ts'), 'x\n'.repeat(200));
    // The owner has a file open in the first folder.
    await writeFile(join(w.folder, 'notes.md'), 'his line\n');
    const inTree = async (...args: readonly string[]) => await w.git('-C', tree, ...args);
    await inTree('add', '-A');
    await inTree('commit', '-q', '-m', 'two hundred lines');
    // A ferret links the last commit, and the last one is a single line.
    await writeFile(join(tree, 'small.ts'), 'x\n');
    await inTree('add', '-A');
    await inTree('commit', '-q', '-m', 'one line');
    const sha = await inTree('rev-parse', 'HEAD');
    const asked = await w.say('built');
    expect(asked.status).toBe(409);
    expect(asked.body).toContain(`fy task link ${w.id} --commit`);
    expect((await w.task())?.work?.stage).toBe('work');
    const linked = await w.host.request('POST', `/v1/board/tasks/${w.id}`, {
      body: { action: 'link', commit: sha },
      headers: as('ferret:f1'),
    });
    expect(linked.status === 200 ? 'ok' : linked.body).toBe('ok');
    expect((await w.say('built')).body).toContain('201 lines in 2 files');
    expect((await w.task())?.work?.stage).toBe('spec');
    await w.host.stop();
  });

  test('a file the owner edited meanwhile is asked about once, never judged, and named to him', async () => {
    const w = await world();
    await w.commit('src/badge.ts', 2);
    // His own edit, far over the limit and not committed.
    await appendFile(join(w.folder, 'src/notes.ts'), 'his line\n'.repeat(200));
    expect((await w.say('built')).body).toContain('Is any of it yours?');
    expect((await w.say('built')).status).toBe(200);
    const [item] = w.items();
    expect(item?.why).toBe('2 lines in 1 file. Nobody else looked at it.');
    expect(item?.context).toContain('perhaps by somebody else: 1 file.');
    expect(JSON.stringify((await w.task())?.history)).toContain('not committed: src/notes.ts');
    await w.host.stop();
  });

  test('a change that is not committed is not finished: the ferret is told to commit its own files by name, or that none is its own', async () => {
    const w = await world();
    await appendFile(join(w.folder, 'src/badge.ts'), 'a line\n');
    const refused = await w.say('built');
    expect(refused.status).toBe(409);
    expect(refused.body).toContain('Commit the ones YOU changed, by name');
    expect((await w.task())?.work?.stage).toBe('work');
    expect(w.items()).toHaveLength(0);
    await w.host.stop();
  });

  test('a change that grew after the question is refused a Got it, and the end of the turn takes the item back', async () => {
    const w = await world();
    await w.commit('src/badge.ts', 2);
    await w.say('built');
    await w.commit('src/badge.ts', 30);
    const [item] = w.items();
    const refused = await w.ownerAnswer(item?.id ?? '', 'got-it', undefined, 'host', 'click-1').then(
      () => 'taken',
      (error: unknown) => String(error),
    );
    expect(refused).toContain('grew after this question was asked');
    expect((await w.task())?.work?.stage).toBe('built');
    await w.observe('turn.ended', { ferret: 'f1' });
    expect((await w.task())?.work?.stage).toBe('spec');
    expect(w.items()[0]?.state).not.toBe('open');
    await w.host.stop();
  });

  test('with nothing changed its ferret has to say so, and the owner reads that it is only its word', async () => {
    const w = await world();
    expect((await w.say('built')).body).toContain('no change of yours was committed');
    expect((await w.say('built', 'nothing changed')).status).toBe(200);
    expect(w.items()[0]?.why).toContain('Its ferret says it changed no file');
    // One press only, a plain Got it: it finishes the task like the other one.
    expect(w.items()[0]?.options ?? []).toHaveLength(0);
    await w.press();
    expect((await w.task())?.work?.stage).toBe('done');
    await w.host.stop();
  });
});
