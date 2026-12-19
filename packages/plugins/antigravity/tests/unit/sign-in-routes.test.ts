import { describe, expect, test } from 'bun:test';
import { BodyTooLargeError, type ApiResponse } from '@ferretry/kernel/contract';
import { ANTIGRAVITY_VERSION } from '../../daemon/lib/release.ts';
import { AntigravitySignInFlow, type SignInChild } from '../../daemon/lib/sign-in.ts';
import { spawnSignInChild } from '../../daemon/lib/sign-in-child.ts';
import { antigravitySignInRoutes } from '../../daemon/lib/sign-in-routes.ts';
import manifest from '../../manifest.ts';

const LINK = 'https://accounts.google.com/o/oauth2/auth?access_type=offline&state=abc';

const call = (body?: unknown) =>
  ({
    request: {
      text: async (limit?: number) => {
        const text = JSON.stringify(body ?? {});
        if (limit !== undefined && new TextEncoder().encode(text).byteLength > limit)
          throw new BodyTooLargeError(limit);
        return text;
      },
    },
    params: new Map(),
  }) as never;
const json = (response: ApiResponse) => JSON.parse(response.body) as Record<string, unknown>;

function routes() {
  const written: string[] = [];
  let print: (chunk: string) => void = () => undefined;
  let killed = 0;
  const flow = new AntigravitySignInFlow({
    program: async () => ({ binary: '/pinned/antigravity', version: ANTIGRAVITY_VERSION }),
    spawn: async (_binary, onOutput) => {
      print = onOutput;
      const child: SignInChild = {
        write: value => {
          written.push(value);
          return true;
        },
        kill: () => {
          killed += 1;
        },
        exited: new Promise<number>(() => undefined),
      };
      return child;
    },
    nowMs: () => Date.parse('2026-12-11T06:00:00Z'),
    after: () => () => undefined,
  });
  return {
    table: antigravitySignInRoutes(flow),
    written,
    print: (chunk: string) => print(chunk),
    killed: () => killed,
  };
}

describe('the Antigravity sign-in routes', () => {
  test('start, read, code and cancel answer the one flow, and the answers carry no code', async () => {
    const r = routes();
    expect(json(await r.table['POST /v1/antigravity/sign-in']())).toMatchObject({ state: 'starting' });
    r.print('Select login method:\r\n > 1. Continue with Google\r\n');
    r.print(`${LINK}\r\n`);
    expect(json(await r.table['GET /v1/antigravity/sign-in']())).toMatchObject({
      state: 'awaiting-code',
      verificationUrl: LINK,
    });
    const sent = await r.table['POST /v1/antigravity/sign-in/code'](call({ code: ' 4/0ACode-123 ' }));
    expect(r.written).toEqual(['\r', '4/0ACode-123\r']);
    expect(sent.body).not.toContain('4/0ACode-123');
    expect(json(await r.table['DELETE /v1/antigravity/sign-in']())).toEqual({ state: 'idle' });
    expect(r.killed()).toBe(1);
  });
  test('a code with no sign-in waiting is a 409 with its own code; an empty, extra or huge body is refused', async () => {
    const r = routes();
    const refused = (promise: Promise<unknown>) =>
      promise.then(
        () => undefined,
        (caught: unknown) => caught as { status?: number; code?: string },
      );
    expect(
      await refused(r.table['POST /v1/antigravity/sign-in/code'](call({ code: '4/0AValidCode-123' }))),
    ).toMatchObject({
      status: 409,
      code: 'antigravity_sign_in_not_waiting',
    });
    expect(await refused(r.table['POST /v1/antigravity/sign-in/code'](call({ code: '' })))).toBeDefined();
    expect(
      await refused(r.table['POST /v1/antigravity/sign-in/code'](call({ code: '4/0AValidCode-123', extra: 1 }))),
    ).toBeDefined();
    expect(await refused(r.table['POST /v1/antigravity/sign-in/code'](call({ code: 'x'.repeat(5000) })))).toBeDefined();
  });
  describe('a code that could type anything else into agy is refused at the route and written nowhere', () => {
    const bad: [string, string][] = [
      ['a carriage return', '4/0Abc1234\rsay hi\r'],
      ['a newline', '4/0Abc1234\nsay hi'],
      ['an escape sequence', '4/0Abc1234\u001b[B'],
      ['a ctrl-c', 'ab\u0003cdefghijk'],
      ['a space inside', '4/0Abc 1234567'],
      ['513 characters', 'a'.repeat(513)],
      ['too few characters', '4/0Abc'],
    ];
    for (const [name, code] of bad) {
      test(name, async () => {
        const r = routes();
        await r.table['POST /v1/antigravity/sign-in']();
        r.print('Select login method:\r\n > 1. Continue with Google\r\n');
        r.print(`${LINK}\r\n`);
        const caught = await r.table['POST /v1/antigravity/sign-in/code'](call({ code })).then(
          () => undefined,
          (error: unknown) => error as { message?: string },
        );
        expect(caught).toBeDefined();
        expect(caught?.message ?? '').toContain("doesn't look like a Google sign-in code");
        expect(r.written).toEqual(['\r']);
        expect(json(await r.table['GET /v1/antigravity/sign-in']())).toMatchObject({ state: 'awaiting-code' });
      });
    }
    test('a valid code is written followed by exactly one carriage return', async () => {
      const r = routes();
      await r.table['POST /v1/antigravity/sign-in']();
      r.print('Select login method:\r\n > 1. Continue with Google\r\n');
      r.print(`${LINK}\r\n`);
      await r.table['POST /v1/antigravity/sign-in/code'](call({ code: '4/0AbC_d-E.f~g+h=Ij' }));
      expect(r.written).toEqual(['\r', '4/0AbC_d-E.f~g+h=Ij\r']);
    });
  });
  test('every route is fleet.configure, person-only and never stored', () => {
    const declared = manifest.actions?.routes ?? [];
    expect(declared.map(route => route.key ?? JSON.stringify(route).slice(0, 40)).length).toBe(4);
    for (const route of declared) {
      expect(JSON.stringify(route)).toContain('configure');
      expect(JSON.stringify(route)).toContain('"noStore":true');
    }
  });
});

describe('the pseudo-terminal child', () => {
  const fakeKernel = (record: { program?: string; args?: readonly string[]; options?: unknown }) =>
    ({
      spawn: {
        start: (program: string, args: readonly string[], options: unknown) => {
          Object.assign(record, { program, args, options });
          return {
            stdout: new ReadableStream<Uint8Array>({ start: c => c.close() }),
            stderr: new ReadableStream<Uint8Array>({ start: c => c.close() }),
            write: () => undefined,
            kill: () => undefined,
            exited: Promise.resolve(0),
          };
        },
      },
    }) as never;
  test('runs agy under script with a wide terminal, the machine sign-in home, and a sealed environment', async () => {
    const record: { program?: string; args?: readonly string[]; options?: Record<string, unknown> } = {};
    await spawnSignInChild(fakeKernel(record), '/state/agent-homes/antigravity-sign-in')(
      "/pinned/it's/antigravity",
      () => undefined,
    );
    expect(record.program).toBe('script');
    expect(record.args?.[0]).toBe('-qfec');
    expect(record.args?.[1]).toBe(`stty cols 1000 rows 50; exec '/pinned/it'\\''s/antigravity'`);
    expect(record.options).toMatchObject({
      sealed: true,
      ownGroup: true,
      env: { HOME: '/state/agent-homes/antigravity-sign-in', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' },
    });
  });
  test('what agy prints reaches the flow, stderr is drained, a write that throws is "not written", a kill that throws is quiet', async () => {
    const chunks: string[] = [];
    const calls: string[] = [];
    const kernel = {
      spawn: {
        start: () => ({
          stdout: new ReadableStream<Uint8Array>({
            start: c => {
              c.enqueue(new TextEncoder().encode('Select login'));
              c.close();
            },
          }),
          stderr: new ReadableStream<Uint8Array>({
            start: c => {
              c.enqueue(new TextEncoder().encode('noise'));
              c.close();
            },
          }),
          write: (value: string) => {
            calls.push(value);
            throw new Error('closed');
          },
          kill: (signal: string) => {
            calls.push(signal);
            throw new Error('gone');
          },
          exited: Promise.resolve(null),
        }),
      },
    } as never;
    const child = await spawnSignInChild(kernel, '/home')('/pinned/antigravity', chunk => chunks.push(chunk));
    expect(child.write('x')).toBe(false);
    expect(() => child.kill()).not.toThrow();
    expect(await child.exited).toBe(1);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(chunks.join('')).toBe('Select login');
    expect(calls).toEqual(['x', 'SIGTERM']);
  });
  test("a stream that breaks mid-way is the exit code's to tell, not an error", async () => {
    const broken = () =>
      new ReadableStream<Uint8Array>({
        start: c => c.error(new Error('reset')),
      });
    const kernel = {
      spawn: {
        start: () => ({
          stdout: broken(),
          stderr: broken(),
          write: () => undefined,
          kill: () => undefined,
          exited: Promise.resolve(2),
        }),
      },
    } as never;
    const child = await spawnSignInChild(kernel, '/home')('/pinned/antigravity', () => undefined);
    expect(await child.exited).toBe(2);
    await new Promise(resolve => setTimeout(resolve, 0));
  });
  test('a program path that is not a plain absolute path is refused before anything starts', async () => {
    const record: { program?: string } = {};
    await expect(spawnSignInChild(fakeKernel(record), '/home')('agy; rm -rf /', () => undefined)).rejects.toThrow();
    await expect(spawnSignInChild(fakeKernel(record), '/home')('/a\n/b', () => undefined)).rejects.toThrow();
    expect(record.program).toBeUndefined();
  });
});
