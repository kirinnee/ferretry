import { expect, test } from 'bun:test';
import trash from '../../cli/verbs/trash.verb.ts';
import { verbContext } from '../../cli/verbs/context.ts';

for (const json of [false, true])
  test(`fy rm prints retained paths and each refusal (JSON ${json})`, async () => {
    const out: string[] = [];
    const err: string[] = [];
    const calls: unknown[] = [];
    const answer = {
      moved: [{ path: '/work/sub/a', trash: '/work/.fy-trash/batch/sub/a' }],
      refused: [{ path: '/work/sub/dirty', reason: 'commit or stash it first' }],
    };
    const context = verbContext({
      env: { PWD: '/work/sub' },
      io: { out: (s: string) => out.push(s), err: (s: string) => err.push(s) },
      client: {
        call: async (...args: unknown[]) => {
          calls.push(args);
          return answer;
        },
      },
    } as never);
    const code = await trash.build(context)['rm <paths...>']({ args: ['a', 'dirty'], options: { json } } as never);
    expect(code).toBe(1);
    expect(calls).toEqual([
      [
        'POST /v1/worktrees/trash',
        {
          body: { paths: ['/work/sub/a', '/work/sub/dirty'] },
          headers: { 'x-fy-request-id': expect.stringMatching(/^[0-9a-f-]{36}$/u) },
        },
      ],
    ]);
    if (json) expect(JSON.parse(out.join(''))).toEqual(answer);
    else {
      expect(out.join('')).toContain('/work/.fy-trash/batch/sub/a');
      expect(err.join('')).toContain('Refused /work/sub/dirty: commit or stash it first');
    }
  });
test('an empty refusal list succeeds, and a daemon refusal is reported without pretending to move a path', async () => {
  const output: string[] = [];
  let refuse = false;
  const context = verbContext({
    env: { PWD: '/work' },
    io: { out: (s: string) => output.push(s), err: (s: string) => output.push(s) },
    client: {
      call: async () => {
        if (refuse) throw new Error('not your work folder');
        return { moved: [], refused: [] };
      },
    },
  } as never);
  const run = trash.build(context)['rm <paths...>'];
  expect(await run({ args: ['a'], options: {} } as never)).toBe(0);
  refuse = true;
  expect(await run({ args: ['a'], options: {} } as never)).toBe(1);
  expect(output.join('')).toContain('not your work folder');
});

test('an uncertain move names its batch and exits nonzero without calling the move refused', async () => {
  const output: string[] = [];
  const context = verbContext({
    env: { PWD: '/work' },
    io: { out: (text: string) => output.push(text), err: (text: string) => output.push(text) },
    client: {
      call: async () => ({
        moved: [],
        refused: [],
        uncertain: [
          {
            path: '/work/a',
            trash: '/work/.fy-trash/batch/a',
            reason: 'The source is gone; check /work/.fy-trash/batch.',
          },
        ],
      }),
    },
  } as never);
  expect(await trash.build(context)['rm <paths...>']({ args: ['a'], options: {} } as never)).toBe(1);
  expect(output.join('')).toContain('Unconfirmed /work/a');
  expect(output.join('')).toContain('/work/.fy-trash/batch');
  expect(output.join('')).not.toContain('Refused');
});

test('fy rm takes -r and -f, from habit, and says they are not needed', async () => {
  const { default: actions } = await import('../../manifest/actions/91-trash.actions.ts');
  const rm = actions.cli?.find(entry => entry.verb === 'rm <paths...>');
  const flags = rm?.options?.map(option => [option.flag, option.help]);
  expect(flags).toContainEqual(['-r', 'accepted, not needed']);
  expect(flags).toContainEqual(['-f', 'accepted, not needed']);
  expect(flags).toContainEqual(['-rf', 'accepted, not needed']);
});
