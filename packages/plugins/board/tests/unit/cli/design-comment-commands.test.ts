import { expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import type { DesignComment } from '../../../contract/index.ts';
import {
  ClientDesignCommentGateway,
  DesignCommentController,
  type DesignCommentFlags,
} from '../../../cli/lib/design-comment-commands.ts';

const comment = (number: number, state: DesignComment['state']): DesignComment => ({
  number,
  page: 'rain',
  sha: 'a'.repeat(64),
  version: 2,
  heading: 'Watering',
  quote: 'once\na day',
  says: [{ by: 'owner', words: 'twice', at: '2026-12-28T10:00:00.000Z', sent: true }],
  state,
});
const run = async (held: readonly DesignComment[], flags: DesignCommentFlags = {}, words?: string) => {
  const said: string[] = [];
  const answered: unknown[] = [];
  const controller = new DesignCommentController({
    gateway: {
      list: async () => held,
      answer: async (id, number, text) => {
        answered.push([id, number, text]);
        return comment(number, 'answered');
      },
    },
    binary: 'fy',
    output: { success: line => void said.push(line), diagnostic: () => undefined },
  });
  await controller.comments('&C12', words, flags);
  return { said: said.join('\n'), answered };
};

test('shows the open ones with their place, and how to answer', async () => {
  const { said } = await run([comment(1, 'settled'), comment(3, 'open')]);
  expect(said).toContain('3. &C12/rain, “Watering” (version 2, open)');
  expect(said).toContain('at: “once a day”');
  expect(said).toContain('owner: twice');
  expect(said).toContain('fy task comments C12 --answer <number>');
  expect(said).toContain('1 settled: --all shows them.');
  expect(said).not.toContain('1. &C12');
  expect((await run([comment(1, 'settled')], { all: true })).said).toContain('1. &C12/rain');
  expect((await run([comment(1, 'settled')])).said).toBe('&C12 has no open comment. 1 settled: --all shows them.');
  expect(JSON.parse((await run([comment(3, 'open')], { json: true })).said)).toMatchObject({
    comments: [{ number: 3 }],
  });
});
test('answers one', async () => {
  const { said, answered } = await run([], { answer: '3' }, 'done');
  expect(answered).toEqual([['C12', 3, 'done']]);
  expect(said).toContain('Comment 3 on the design of &C12 is answered');
  expect(JSON.parse((await run([], { answer: '3', json: true }, 'done')).said)).toMatchObject({
    comment: { number: 3 },
  });
});
test('says what is missing', async () => {
  await expect(run([], { answer: 'x' }, 'done')).rejects.toThrow('the number of a comment');
  await expect(run([], { answer: '3' })).rejects.toThrow('say what you did');
  await expect(run([], {}, 'done')).rejects.toThrow('--answer <number>');
});

test('the gateway asks for the task and the comment that are named', async () => {
  const calls: unknown[] = [];
  const client = {
    call: async (route: string, init: unknown) => {
      calls.push([route.split(' ')[0], init]);
      return route.startsWith('GET') ? { comments: [comment(3, 'open')] } : { comment: comment(3, 'answered') };
    },
  } as unknown as PluginClient;
  const gateway = new ClientDesignCommentGateway(client);
  expect(await gateway.list('C12')).toEqual([comment(3, 'open')]);
  expect(await gateway.answer('C12', 3, 'done')).toEqual(comment(3, 'answered'));
  expect(calls).toEqual([
    ['GET', { params: { taskId: 'C12' } }],
    ['POST', { params: { taskId: 'C12', number: '3' }, body: { words: 'done' } }],
  ]);
});
