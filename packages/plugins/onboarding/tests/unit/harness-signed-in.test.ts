import { describe, expect, it } from 'bun:test';
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { HarnessView } from '../../contract/index.ts';
import { fixedClock } from '@ferretry/kernel/testing';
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
      fixedClock(),
    );
    expect(out[0]).toEqual({ ...AGY, signedIn: 'yes' });
    expect(out[1]).toEqual(CODEX);
  });
  it('a failing look is unknown', async () => {
    const out = await withSignedIn(
      [AGY],
      runtimeOf(() => Promise.reject(new Error('boom /home/anna'))),
      fixedClock(),
    );
    expect(out[0]).toEqual({ ...AGY, signedIn: 'unknown' });
  });
  it('a look that never answers is unknown after 1.5 s of the kernel clock, not before', async () => {
    const clock = fixedClock();
    let out: readonly HarnessView[] | undefined;
    const done = withSignedIn(
      [AGY],
      runtimeOf(() => new Promise(() => undefined)),
      clock,
    ).then(views => {
      out = views;
    });
    await clock.advance(1499);
    expect(out).toBeUndefined();
    await clock.advance(1);
    await done;
    expect(out?.[0]?.signedIn).toBe('unknown');
  });
  it('a quick look leaves no timer behind', async () => {
    const clock = fixedClock();
    const out = await withSignedIn(
      [AGY],
      runtimeOf(async () => 'no'),
      clock,
    );
    expect(out[0]?.signedIn).toBe('no');
    expect(clock.pending()).toBe(0);
    await clock.advance(5000);
    expect(out[0]?.signedIn).toBe('no');
  });
  it('a failing look leaves no timer behind either', async () => {
    const clock = fixedClock();
    await withSignedIn(
      [AGY],
      runtimeOf(() => Promise.reject(new Error('boom'))),
      clock,
    );
    expect(clock.pending()).toBe(0);
  });
  it('no look offered: the view is left as it is', async () => {
    expect(await withSignedIn([AGY], runtimeOf(undefined), fixedClock())).toEqual([AGY]);
  });
});

describe('withoutSignedIn (what a ferret that asks is told)', () => {
  it('drops the look and keeps everything else', () => {
    expect(withoutSignedIn([{ ...AGY, signedIn: 'yes' }, CODEX])).toEqual([AGY, CODEX]);
  });
});
