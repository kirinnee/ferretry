import { expect, test } from 'bun:test';
import {
  MCP_WRAPPER_ATTEMPT_MAX_MS,
  type McpTokenBindingEvidence,
  type McpTokenBindingsFile,
  mcpOAuthSecretNames,
} from '../../contract/index.ts';
import { TokenLaunchBindings, tokenBindingSubject } from '../../daemon/lib/token-bindings.ts';
import type { McpLaunchSubject } from '../../daemon/lib/launch-parts.ts';
import type { WrapperLaunch } from '../../daemon/lib/wrapper/launch.ts';

const names = mcpOAuthSecretNames('linear', 'https://mcp.example.test/mcp');
const subject = { ferret: 'f1', harness: 'claude-code', folder: '/work' } as McpLaunchSubject;
const bindings = { [names.variable]: names.access };
const launch = (launchId = 'one', launchedAt = 11): WrapperLaunch => ({ id: 'f1', subject, launchId, launchedAt });
const row = (attempt = 'a', at = 10, previous?: string): McpTokenBindingEvidence => ({
  ferret: 'f1',
  attempt,
  at,
  previous,
  subject: tokenBindingSubject(subject),
  bindings,
});
function world() {
  let file: McpTokenBindingsFile = { format: 2, evidence: [] };
  let broken = false;
  let writes = 0;
  const state = {
    read: async () => file,
    write: async (next: McpTokenBindingsFile) => {
      if (broken) throw new Error('disk');
      writes++;
      file = structuredClone(next);
    },
  };
  return {
    service: new TokenLaunchBindings(state),
    restart: () => new TokenLaunchBindings(state),
    file: () => file,
    writes: () => writes,
    fail: (value: boolean) => {
      broken = value;
    },
  };
}

test('reads derive committed helper access from saved preparation across restart without any post-launch write', async () => {
  const w = world();
  await w.service.prepared(row(), []);
  expect([...(await w.restart().committed(launch()))]).toEqual(Object.entries(bindings));
  expect(w.writes()).toBe(1);
  for (const current of [
    undefined,
    { id: 'f1' },
    { ...launch(), subject: undefined },
    { ...launch(), launchId: undefined },
    { ...launch(), launchedAt: undefined },
    { ...launch(), id: 'other' },
    launch('one', 9),
    launch('one', 10 + MCP_WRAPPER_ATTEMPT_MAX_MS + 1),
    { ...launch(), subject: { ...subject, folder: '/elsewhere' as McpLaunchSubject['folder'] } },
  ])
    expect([...(await w.service.committed(current))]).toEqual([]);
  expect([...(await w.service.committed(launch('one', 10 + MCP_WRAPPER_ATTEMPT_MAX_MS)))]).toEqual(
    Object.entries(bindings),
  );
});

test('a prepared but never launched replacement cannot change the running helper, including same-millisecond preparation', async () => {
  const w = world();
  await w.service.prepared(row(), []);
  await w.service.prepared({ ...row('b', 12, 'one'), bindings: {} }, [launch()]);
  expect([...(await w.restart().committed(launch()))]).toEqual(Object.entries(bindings));
  expect([...(await w.service.committed(launch('two', 13)))]).toEqual([]);
  await w.service.prepared(row('c', 13, 'two'), [launch('two', 13)]);
  expect([...(await w.service.committed(launch('two', 13)))]).toEqual([]);
  expect([...(await w.service.committed(launch('three', 14)))]).toEqual(Object.entries(bindings));
});

test('failed save fences older evidence in memory; restart residual is bounded by subject and launch window', async () => {
  const w = world();
  await w.service.prepared(row(), []);
  w.fail(true);
  await expect(w.service.prepared({ ...row('b', 12, 'one'), bindings: {} }, [launch()])).rejects.toThrow('disk');
  expect([...(await w.service.committed(launch('two', 13)))]).toEqual([]);
  // The still-running launch is untouched by a replacement's failed preparation save.
  expect([...(await w.service.committed(launch()))]).toEqual(Object.entries(bindings));
  expect([...(await w.restart().committed(launch('two', 13)))]).toEqual(Object.entries(bindings)); // Declared restart gap.
  expect([...(await w.restart().committed(launch('two', 10 + MCP_WRAPPER_ATTEMPT_MAX_MS + 1)))]).toEqual([]);
  w.fail(false);
  await w.service.prepared(row('c', 14, 'two'), [launch('two', 13)]);
  expect([...(await w.service.committed(launch('three', 15)))]).toEqual(Object.entries(bindings));
});

test('one write per completed preparation prunes old evidence and gone ferrets; empty initial bindings need no write', async () => {
  const w = world();
  await w.service.prepared({ ...row(), bindings: {} }, []);
  expect(w.writes()).toBe(0);
  await w.service.prepared(row(), []);
  await w.service.prepared(row('b', 12, 'one'), [launch()]);
  await w.service.prepared(row('c', 14, 'two'), [launch('two', 13)]);
  expect(w.file().evidence.map(row => row.attempt)).toEqual(['b', 'c']);
  await w.service.prepared({ ...row(), ferret: 'other' }, [launch('one', 0)]); // Unknown launch keeps candidates.
  expect(w.file().evidence.map(row => row.attempt)).toEqual(['b', 'c', 'a']);
  await w.service.prepared(row('d', 16, 'three'), []);
  expect(w.file().evidence.map(row => row.attempt)).toEqual(['d']);
});

test('serialized preparations preserve the running row and newest evidence wins ties', async () => {
  const w = world();
  await w.service.prepared(row(), []);
  await Promise.all([
    w.service.prepared(row('b', 12, 'one'), [launch()]),
    w.service.prepared({ ...row('c', 12, 'one'), bindings: {} }, [launch()]),
  ]);
  expect([...(await w.service.committed(launch()))]).toEqual(Object.entries(bindings));
  expect([...(await w.restart().committed(launch('two', 13)))]).toEqual([]);
});

test('a runtime change on a running launch never revokes its helper; ferret, harness and folder still bind it', async () => {
  const w = world();
  const other = { ...subject, runtime: 'renamed' } as McpLaunchSubject;
  expect(tokenBindingSubject(other)).toBe(tokenBindingSubject({ ...subject, runtime: 'work' } as McpLaunchSubject));
  await w.service.prepared(row(), []);
  expect([...(await w.service.committed({ ...launch(), subject: other }))]).toEqual(Object.entries(bindings));
  for (const changed of [{ ferret: 'f2' }, { harness: 'codex' }, { folder: '/elsewhere' }])
    expect(tokenBindingSubject({ ...subject, ...changed } as McpLaunchSubject)).not.toBe(tokenBindingSubject(subject));
});

test('the last SAVED matching row answers, not the newest clock value, and pruning follows the same order', async () => {
  const w = world();
  await w.service.prepared(row('a', 10), []); // launch one (gateway off): carries a token
  // The clock steps back; launch two (gateway on) is prepared at 7 and carries none.
  await w.service.prepared({ ...row('b', 7, 'one'), bindings: {} }, [launch('one', 11)]);
  expect([...(await w.service.committed(launch('one', 11)))]).toEqual(Object.entries(bindings));
  expect([...(await w.service.committed(launch('two', 12)))]).toEqual([]);
  expect([...(await w.restart().committed(launch('two', 12)))]).toEqual([]);
  await w.service.prepared({ ...row('c', 13, 'two'), bindings: {} }, [launch('two', 12)]);
  expect(w.file().evidence.map(saved => saved.attempt)).toEqual(['b', 'c']);
});

test('an unfinished newer preparation never answers for the launch it was prepared beside, even with a stepped-back clock', async () => {
  const w = world();
  await w.service.prepared(row('a', 10), []);
  await w.service.prepared({ ...row('b', 5, 'one'), bindings: {} }, [launch('one', 11)]); // saved later, clock earlier
  expect([...(await w.service.committed(launch('one', 11)))]).toEqual(Object.entries(bindings));
});

test('a failed save fences older evidence from the launches that follow it, whatever the clock says', async () => {
  const w = world();
  await w.service.prepared(row('a', 10), []);
  w.fail(true);
  await expect(w.service.prepared({ ...row('b', 5, 'one'), bindings: {} }, [launch('one', 11)])).rejects.toThrow(
    'disk',
  );
  expect([...(await w.service.committed(launch('one', 11)))]).toEqual(Object.entries(bindings));
  expect([...(await w.service.committed(launch('two', 12)))]).toEqual([]);
  w.fail(false);
  await w.service.prepared(row('c', 6, 'two'), [launch('two', 12)]);
  expect([...(await w.service.committed(launch('two', 12)))]).toEqual([]); // c is for the launch AFTER two
  expect([...(await w.service.committed(launch('three', 14)))]).toEqual(Object.entries(bindings));
  await w.service.prepared({ ...row('d', 6, 'three'), bindings: {} }, [launch('three', 14)]);
  expect([...(await w.service.committed(launch('four', 15)))]).toEqual([]);
});

const none = (attempt: string, at: number, previous: string): McpTokenBindingEvidence => ({
  ...row(attempt, at, previous),
  bindings: {},
});

test('two failed saves in a row: the second never lifts the first fence', async () => {
  const w = world();
  await w.service.prepared(row('a', 10), []);
  w.fail(true);
  await w.service.prepared(none('b', 12, 'one'), [launch('one', 11)]).catch(() => 0);
  expect([...(await w.service.committed(launch('two', 13)))]).toEqual([]);
  expect([...(await w.service.committed(launch('one', 11)))]).toEqual(Object.entries(bindings));
  await w.service.prepared(none('c', 14, 'two'), [launch('two', 13)]).catch(() => 0);
  expect([...(await w.service.committed(launch('two', 13)))]).toEqual([]);
  expect([...(await w.service.committed(launch('three', 15)))]).toEqual([]);
});

test('a second failure while the same launch still runs keeps what that launch was allowed', async () => {
  const w = world();
  await w.service.prepared(row('a', 10), []);
  w.fail(true);
  await w.service.prepared(none('b', 12, 'one'), [launch('one', 11)]).catch(() => 0);
  await w.service.prepared(none('c', 13, 'one'), [launch('one', 11)]).catch(() => 0);
  expect([...(await w.service.committed(launch('one', 11)))]).toEqual(Object.entries(bindings));
  expect([...(await w.service.committed(launch('two', 14)))]).toEqual([]);
});

test('a row saved between two failures answers only for the launch that ran with it, never for the one whose save failed', async () => {
  const w = world();
  await w.service.prepared(row('a', 10), []);
  w.fail(true);
  await w.service.prepared(none('b', 12, 'one'), [launch('one', 11)]).catch(() => 0);
  w.fail(false);
  await w.service.prepared(row('c', 14, 'two'), [launch('two', 13)]);
  expect([...(await w.service.committed(launch('two', 13)))]).toEqual([]); // two's own save (b) had failed
  expect([...(await w.service.committed(launch('three', 15)))]).toEqual(Object.entries(bindings));
  w.fail(true);
  await w.service.prepared(none('d', 16, 'three'), [launch('three', 15)]).catch(() => 0);
  expect([...(await w.service.committed(launch('three', 15)))]).toEqual(Object.entries(bindings));
  expect([...(await w.service.committed(launch('four', 17)))]).toEqual([]);
});
