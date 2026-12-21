import { describe, expect, test } from 'bun:test';
import { ferret, owner, testHost } from '@ferretry/kernel/testing';
import { ferretId } from '@ferretry/core-ferrets/contract/testing';
import { CODEX_LAUNCH_SETTINGS, CODEX_ROLLOUTS, CodexPort } from '../../contract/index.ts';
import daemon from '../../daemon/index.ts';

/** A machine: `which codex` answers with `path` (or nothing); every other program fails. */
function machine(options: { readonly path?: string }) {
  const asked: string[] = [];
  const spawn = async (program: string, args: readonly string[]) => {
    asked.push([program, ...args].join(' '));
    const done = (exitCode: number, stdout = '') => ({ exitCode, signal: null, stdout, stderr: '' });
    if (program === 'printenv') return done(0, args[0] === 'HOME' ? '/home/kirin\n' : '/usr/bin\n');
    if (program === 'uname') return done(0, 'Linux\n');
    if (program === 'which') return options.path === undefined ? done(1) : done(0, `${options.path}\n`);
    if (program === 'test') return done(options.path === undefined ? 1 : 0);
    if (program === 'realpath') return done(0, `${args[0] ?? ''}\n`);
    if (program === 'readlink') return done(1);
    return done(1);
  };
  return { asked, spawn };
}

const npmLatest = async () =>
  new Response(JSON.stringify({ version: '0.145.0' }), { headers: { 'content-type': 'application/json' } });

describe('codex daemon half', () => {
  test('the recorded launch is read-only: the route, the identity and the position, from missing, older or damaged records', async () => {
    const { spawn } = machine({});
    const host = await testHost({ plugins: [daemon], spawn, fetch: npmLatest });
    try {
      const read = host.provided(CodexPort).recordedLaunch;
      expect(read).toBeDefined();
      const id = ferretId('f1');
      expect(await read?.(id)).toBeUndefined();
      const launchId = '0d3c1d3e-6b0f-4a55-9b53-8d7a6f4a2c11';
      const began = { conversation: 'conv-1', position: 4096 };
      // The binding is written first and names the newest launch: a record is that launch's only when the ids agree.
      const bind = (bound: string | undefined) =>
        host.state('codex').plant(
          CODEX_ROLLOUTS,
          JSON.stringify({
            format: 1,
            home: '/h',
            baseline: [],
            ...(bound === undefined ? {} : { launchId: bound }),
          }),
          id,
        );
      bind(launchId);
      for (const [channel, rollout] of [
        ['typed', began],
        ['protocol', began],
        ['typed', { position: 0 }],
        ['typed', undefined],
        [undefined, began],
        [undefined, undefined],
      ] as const) {
        const raw = JSON.stringify({
          format: 1,
          launchId,
          sections: { 'permission-mode': 'a'.repeat(64), 'fixed-layer': 'b'.repeat(64), settings: 'c'.repeat(64) },
          ...(channel === undefined ? {} : { channel }),
          ...(rollout === undefined ? {} : { rollout }),
        });
        host.state('codex').plant(CODEX_LAUNCH_SETTINGS, raw, id);
        // Ids and numbers only: nothing else of the record (sections, runtime, paths) leaves.
        expect(await read?.(id)).toEqual({
          ...(channel === undefined ? {} : { channel }),
          launchId,
          ...(rollout === undefined ? {} : { rollout }),
        });
        expect(host.state('codex').raw(CODEX_LAUNCH_SETTINGS, id)).toBe(raw);
      }
      // A record is not served for a launch the binding does not name (its own commit failed: an earlier launch's is left).
      host.state('codex').plant(
        CODEX_LAUNCH_SETTINGS,
        JSON.stringify({
          format: 1,
          launchId,
          channel: 'typed',
          sections: { 'permission-mode': 'a'.repeat(64), 'fixed-layer': 'b'.repeat(64), settings: 'c'.repeat(64) },
        }),
        id,
      );
      bind('1b4e28ba-2fa1-41d2-883f-0016d3cca427');
      expect(await read?.(id)).toBeUndefined();
      bind(undefined);
      expect(await read?.(id)).toBeUndefined();
      bind(launchId);
      expect(await read?.(id)).toEqual({ channel: 'typed', launchId });
      // A record with no launch id (an older one) proves no launch.
      host.state('codex').plant(
        CODEX_LAUNCH_SETTINGS,
        JSON.stringify({
          format: 1,
          channel: 'typed',
          sections: { 'permission-mode': 'a'.repeat(64), 'fixed-layer': 'b'.repeat(64), settings: 'c'.repeat(64) },
        }),
        id,
      );
      expect(await read?.(id)).toBeUndefined();
      host.state('codex').plant(CODEX_LAUNCH_SETTINGS, '{broken', id);
      expect(await read?.(id)).toBeUndefined();
    } finally {
      await host.stop();
    }
  });

  test('the update view says plainly that codex is not on this machine', async () => {
    const { spawn } = machine({});
    const host = await testHost({ plugins: [daemon], spawn, fetch: npmLatest });

    const response = await host.request('GET', '/v1/codex/update', { as: owner() });

    expect(response.status).toBe(200);
    const view = response.json<{
      harness: string;
      location: { state: string };
      installed: unknown;
      available: boolean;
    }>();
    expect(view.harness).toBe('codex');
    expect(view.location.state).toBe('absent');
    expect(view.installed).toBeNull();
    expect(view.available).toBe(false);
  });

  test('the update view finds codex where the host says it is, and records what discovery found', async () => {
    const { spawn } = machine({ path: '/opt/bin/codex' });
    const host = await testHost({ plugins: [daemon], spawn, fetch: npmLatest });

    const response = await host.request('GET', '/v1/codex/update', { as: owner() });

    expect(response.status).toBe(200);
    const view = response.json<{ location: { state: string; path: string; rule: string } }>();
    expect(view.location).toMatchObject({ state: 'located', path: '/opt/bin/codex', rule: 'inherited environment' });
    const found = await host.provided(CodexPort).discovery();
    expect(found?.location).toMatchObject(view.location);
  });

  test('a ferret may not start an update, and nothing is run for it', async () => {
    const { spawn, asked } = machine({ path: '/opt/bin/codex' });
    const host = await testHost({ plugins: [daemon], spawn, fetch: npmLatest });

    const response = await host.request('POST', '/v1/codex/update', { body: {}, as: ferret('f1') });

    expect(response.status).toBe(403);
    expect(response.json<{ code: string }>().code).toBe('owner_only');
    expect(asked.filter(line => line.startsWith('npm') || line.startsWith('brew'))).toEqual([]);
  });

  test('a body that is not an update request is refused with a 400', async () => {
    const { spawn } = machine({ path: '/opt/bin/codex' });
    const host = await testHost({ plugins: [daemon], spawn, fetch: npmLatest });

    const response = await host.request('POST', '/v1/codex/update', { body: { target: 5 }, as: owner() });

    expect(response.status).toBe(400);
    expect(response.json<{ code: string }>().code).toBe('invalid_request');
  });

  test('an update with no codex to update is a 409 that names why', async () => {
    const { spawn } = machine({});
    const host = await testHost({ plugins: [daemon], spawn, fetch: npmLatest });

    const response = await host.request('POST', '/v1/codex/update', { body: {}, as: owner() });

    expect(response.status).toBe(409);
    expect(response.json<{ code: string }>().code).toBe('harness_update_not_located');
  });
});
