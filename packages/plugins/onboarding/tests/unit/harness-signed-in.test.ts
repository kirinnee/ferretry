import { describe, expect, it } from 'bun:test';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { HarnessView } from '../../contract/index.ts';
import { withoutSignedIn, withSignedIn } from '../../daemon/lib/harnesses.ts';

const AGY: HarnessView = {
  key: 'agy',
  label: 'Antigravity',
  signIn: 'machine',
  install: { found: true, version: '1' },
};
const CODEX: HarnessView = { key: 'codex', label: 'Codex', install: { found: true, version: '1' } };
const runtimeOf = (look: (() => Promise<'yes' | 'no' | 'unknown'>) | undefined) =>
  ({ harnessRuntime: (key: string) => (key === 'agy' ? { signedIn: look } : undefined) }) as unknown as Pick<
    FerretsApi,
    'harnessRuntime'
  >;

describe('withSignedIn', () => {
  it('adds the one fact to a machine tool that offers a look, and nothing else', async () => {
    const out = await withSignedIn(
      [AGY, CODEX],
      runtimeOf(async () => 'yes'),
    );
    expect(out[0]).toEqual({ ...AGY, signedIn: 'yes' });
    expect(out[1]).toEqual(CODEX);
  });
  it('a failing look is unknown', async () => {
    const out = await withSignedIn(
      [AGY],
      runtimeOf(() => Promise.reject(new Error('boom /home/anna'))),
    );
    expect(out[0]).toEqual({ ...AGY, signedIn: 'unknown' });
  });
  it('a slow look is unknown', async () => {
    const out = await withSignedIn(
      [AGY],
      runtimeOf(() => new Promise(() => undefined)),
      20,
    );
    expect(out[0]?.signedIn).toBe('unknown');
  });
  it('no look offered: the view is left as it is', async () => {
    expect(await withSignedIn([AGY], runtimeOf(undefined))).toEqual([AGY]);
  });
});

describe('withoutSignedIn (what a ferret that asks is told)', () => {
  it('drops the look and keeps everything else', () => {
    expect(withoutSignedIn([{ ...AGY, signedIn: 'yes' }, CODEX])).toEqual([AGY, CODEX]);
  });
});
