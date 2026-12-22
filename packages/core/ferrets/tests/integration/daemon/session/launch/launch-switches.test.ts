import { afterEach, describe, expect, test } from 'bun:test';
import { fakeChildEnvironmentValues } from '@ferretry/core-vault/contract/testing';
import type { RunSpec } from '../../../../../contract/index.ts';
import { liveSession } from '../../../../support/daemon/live-session.ts';

/** The real launch pipeline hands the runner its mode defaults and the owner's current section switches. */
const worlds: Awaited<ReturnType<typeof liveSession>>[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.close();
});
async function launch(mode: 'auto' | 'interactive', switches: Readonly<Record<string, string>>) {
  const world = await liveSession();
  worlds.push(world);
  world.ports.launchParts = () => [{ parts: async () => [{ kind: 'env', env: switches }] }];
  const environments: Readonly<Record<string, string>>[] = [];
  const start = world.runner.start.bind(world.runner);
  world.runner.start = async (spec: RunSpec) => {
    const env = fakeChildEnvironmentValues(spec.env);
    if (env === undefined) throw new Error('the fake Vault must resolve the child environment');
    environments.push(env);
    return await start(spec);
  };
  await world.start({ options: { mode } });
  return { world, environments };
}
const sections = (env: Readonly<Record<string, string>> | undefined) => ({
  FY_HYPERMEDIA: env?.FY_HYPERMEDIA,
  FY_PACK: env?.FY_PACK,
});

describe('the switches FerretsService launches the runner with', () => {
  test.each([
    ['interactive', { FY_HYPERMEDIA: '1', FY_PACK: '1' }],
    ['auto', { FY_HYPERMEDIA: '0', FY_PACK: '1' }],
  ] as const)('launches %s with its mode defaults and Pack setting', async (mode, expected) => {
    const { environments } = await launch(mode, { FY_SESSION_MODE: mode, FY_PACK: '1' });
    expect(environments).toHaveLength(1);
    expect(sections(environments[0])).toEqual(expected);
    expect(environments[0]?.FY_SESSION_MODE).toBe(mode);
  });
  test('the owner section switches override the mode defaults in either direction', async () => {
    const off = await launch('interactive', { FY_HYPERMEDIA: '0', FY_PACK: '0' });
    const on = await launch('auto', { FY_HYPERMEDIA: '1', FY_PACK: '1' });
    expect(sections(off.environments[0])).toEqual({ FY_HYPERMEDIA: '0', FY_PACK: '0' });
    expect(sections(on.environments[0])).toEqual({ FY_HYPERMEDIA: '1', FY_PACK: '1' });
  });
  test('the record keeps an interactive launch interactive despite an inherited auto mode', async () => {
    const { environments } = await launch('interactive', { FY_SESSION_MODE: 'auto', FY_PACK: '1' });
    expect(environments[0]?.FY_SESSION_MODE).toBe('interactive');
  });
  test('an auto launch is auto when the contributed environment is silent', async () => {
    const { environments } = await launch('auto', {});
    expect(environments[0]?.FY_SESSION_MODE).toBe('auto');
  });
});
