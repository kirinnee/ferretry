import { expect, test } from 'bun:test';
import verbs from '../../../cli/verbs/trash.verb.ts';
import { verbContext } from '../../../cli/verbs/context.ts';
import manifest from '../../../manifest.ts';

/**
 * `fy rm` posts to a route the kernel guards with `x-fy-request-id` (`idempotent: { via: 'kernel' }`): without the header
 * the daemon answers 400 `this request must carry x-fy-request-id` and nothing is moved, every time. The client below
 * refuses a call the way the kernel does, so a verb that forgets the header fails here as it failed on the machine.
 */
const REQUIRED = 'x-fy-request-id';
function world() {
  const out: string[] = [];
  const errors: string[] = [];
  const sent: { route: string; init: { body?: unknown; headers?: Record<string, string> } | undefined }[] = [];
  const ctx = verbContext({
    manifest,
    env: { PWD: '/work' },
    client: {
      call: async (route, init) => {
        sent.push({ route, init: init as never });
        const id = (init as { headers?: Record<string, string> } | undefined)?.headers?.[REQUIRED];
        if (id === undefined || id === '') throw new Error(`this request must carry ${REQUIRED}`);
        return { moved: [{ path: '/work/a', trash: '/trash/a' }], refused: [] } as never;
      },
      subscribe: () => () => {},
    },
    io: { out: line => out.push(line), err: line => errors.push(line), isTty: false },
  });
  const handlers = verbs.build(ctx);
  return { out, errors, sent, rm: (args: string[]) => handlers['rm <paths...>']({ args, options: {} }) };
}

test('fy rm sends a request id, so the daemon accepts the move', async () => {
  const w = world();
  expect(await w.rm(['a'])).toBe(0);
  expect(w.errors).toEqual([]);
  expect(w.out.join('')).toContain('/work/a → /trash/a');
  expect(w.sent).toHaveLength(1);
  expect(w.sent[0]?.route).toBe('POST /v1/worktrees/trash');
  expect(w.sent[0]?.init?.headers?.[REQUIRED]).toMatch(/^[0-9a-f-]{36}$/u);
});

test('each fy rm is its own act: a second run sends a different id', async () => {
  const w = world();
  await w.rm(['a']);
  await w.rm(['a']);
  expect(w.sent[0]?.init?.headers?.[REQUIRED]).not.toBe(w.sent[1]?.init?.headers?.[REQUIRED]);
});
