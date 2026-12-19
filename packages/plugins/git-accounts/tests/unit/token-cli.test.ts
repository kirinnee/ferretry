/** P14: `fy git account add --token` reads the token at a hidden prompt (never an argument, never echoed) and sends it once. */
import { describe, expect, test } from 'bun:test';
import type { PluginClient } from '@ferretry/kernel/manifest';
import cli from '../../cli/index.ts';
import { GITHUB_NEW_TOKEN_URL } from '../../contract/index.ts';

const TOKEN = `ghp_${'k9Pw'.repeat(9)}`;

function run(options: {
  readonly promptHidden?: (question: string) => Promise<string | undefined>;
  readonly call?: (route: string, init?: unknown) => Promise<unknown>;
  readonly verbOptions?: Record<string, string | boolean>;
}) {
  const calls: Array<{ route: string; init: unknown }> = [];
  const out: string[] = [];
  const err: string[] = [];
  const client = {
    call: async (route: string, init?: unknown) => {
      calls.push({ route, init });
      return await (options.call?.(route, init) ??
        Promise.resolve({ accountId: 'github-1', login: 'synthetic', scopes: ['repo'], replaced: false }));
    },
  } as unknown as PluginClient;
  const half = cli.build?.({
    manifest: cli.manifest,
    client,
    io: { out: text => void out.push(text), err: text => void err.push(text), isTty: true },
    ...(options.promptHidden === undefined ? {} : { promptHidden: options.promptHidden }),
  });
  const verb = async () =>
    await half?.verbs['git account add']?.({ args: [], options: { token: true, ...(options.verbOptions ?? {}) } });
  return { verb, calls, out, err };
}

describe('fy git account add --token', () => {
  test('asks at a hidden prompt, sends the token once in the body, and prints no token', async () => {
    const asked: string[] = [];
    const world = run({
      promptHidden: async question => {
        asked.push(question);
        return TOKEN;
      },
    });
    expect(await world.verb()).toBe(0);
    expect(asked).toEqual(['GitHub token (hidden; press Enter when done): ']);
    expect(world.calls).toEqual([
      {
        route: 'POST /v1/git-accounts/:provider/token',
        init: { params: { provider: 'github' }, body: { token: TOKEN, replace: false } },
      },
    ]);
    expect(world.out.join('\n')).toContain('Connected synthetic (github-1) with a token.');
    expect(`${world.out.join('\n')}\n${world.err.join('\n')}`).not.toContain(TOKEN);
    // The pre-filled link is shown before the prompt, so the person can make a token with the right scopes.
    expect(world.err.join('\n')).toContain(GITHUB_NEW_TOKEN_URL);
  });

  test('with no terminal there is no way to type it: refused, and nothing is asked of the daemon', async () => {
    const world = run({});
    expect(await world.verb()).toBe(1);
    expect(world.err.join('\n')).toContain('terminal');
    expect(world.calls).toEqual([]);
  });

  test('an empty answer connects nothing', async () => {
    const world = run({ promptHidden: async () => '' });
    expect(await world.verb()).toBe(1);
    expect(world.calls).toEqual([]);
  });

  test('--replace is sent as replace: true; a refusal prints its sentence, and "already connected" says how to replace', async () => {
    const refusal = Object.assign(new Error('@synthetic is already connected by sign-in. Replace it.'), {
      code: 'already_connected',
    });
    const world = run({
      promptHidden: async () => TOKEN,
      verbOptions: { replace: true },
      call: async () => {
        throw refusal;
      },
    });
    expect(await world.verb()).toBe(1);
    expect((world.calls[0]?.init as { body: { replace: boolean } } | undefined)?.body.replace).toBe(true);
    expect(world.err.join('\n')).toContain('already connected');
    expect(world.err.join('\n')).toContain('--replace');
    expect(`${world.out.join('\n')}\n${world.err.join('\n')}`).not.toContain(TOKEN);
  });

  test('a token account disconnects with "delete the token on GitHub too" and the token list, not the apps page', async () => {
    const out: string[] = [];
    const account = {
      id: 'github-1',
      provider: 'github',
      host: 'github.com',
      hostUserId: '1',
      login: 'synthetic',
      scopes: [],
      keys: {},
      createdAt: '2026-11-19T00:00:00.000Z',
      connectedBy: 'token',
    };
    const client = {
      call: async (route: string) =>
        route === 'GET /v1/git-accounts'
          ? [account]
          : {
              id: 'github-1',
              removed: true,
              keysLeftOnProvider: [],
              gpgUploadsToCheck: [],
              revokeAt: 'https://github.com/settings/tokens',
              connectedBy: 'token',
            },
    } as unknown as PluginClient;
    const half = cli.build?.({
      manifest: cli.manifest,
      client,
      io: { out: text => void out.push(text), err: () => {}, isTty: false },
    });
    expect(await half?.verbs['git account rm']?.({ args: ['synthetic'], options: {} })).toBe(0);
    expect(out.join('\n')).toContain('delete the token there too');
    expect(out.join('\n')).toContain('https://github.com/settings/tokens');
    expect(out.join('\n')).not.toContain('settings/applications');
  });
});
