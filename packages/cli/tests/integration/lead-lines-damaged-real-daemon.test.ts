import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import should from 'should';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/** WHAT THE BOARD KEEPS BESIDE ITS TASKS IS A REMINDER (docs/board.md "Only a lead moves a task", "A merge wakes the lead"): a file of it that nobody can read takes nothing of the Board along. */

setDefaultTimeout(120_000);

let daemon: RealDaemon;
beforeAll(async () => {
  daemon = await bootRealDaemon(
    [{ id: 'f1', mode: 'auto' }],
    { 'state/board/lead-news.json': '{ not json', 'state/board/pulls.json': '{ not json' },
    { workOn: 'work: on\n' },
  );
});
afterAll(async () => await daemon?.dispose());

const ran = async (who: string, ...args: string[]) => {
  const done = await daemon.fy(who, args);
  expect(done.code, done.err).toBe(0);
  return done.json as { readonly task: { readonly id: string; readonly work?: { readonly stage: string } } };
};

describe('a daemon that starts with a damaged list of lead lines and of pull requests', () => {
  it('should have its Board on, and a lead should move its task', async () => {
    const ask = ['--kind', 'feature', '--ask', 'Make the kitchen clock green.', '--ask-source', 'the owner'];
    const { id } = (await ran('owner', 'task', 'new', 'Kitchen clock', ...ask, '--assignee', 'f1', '--json')).task;
    await daemon.fy('f1', ['task', 'triage', id, '--kind', 'make', '--size', 'tiny', '--risk', 'low']);
    await daemon.fy('f1', ['task', 'stage', id, 'done', '--reason', 'it is green']);
    should((await ran('owner', 'task', 'show', id, '--json')).task.work?.stage).equal('done');
  });

  it('should let a ferret follow a pull request all the same', async () => {
    const url = 'https://github.com/pebble/garden/pull/7';
    const done = await daemon.fy('f1', ['notice', 'follow', url, '--on', 'merged', '--json']);
    should(done.code).equal(0, done.err);
    should(JSON.stringify(done.json)).containEql(url);
  });
});
