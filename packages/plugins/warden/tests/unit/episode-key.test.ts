import { describe, it } from 'bun:test';
import should from 'should';
import { WARDEN_EPISODE_KEY } from '../../contract/index.ts';
import { episodeFingerprint } from '../../daemon/adapters/index.ts';
import { wardenState } from '../support/kernel.ts';

/**
 * The key the command prompts' episodes are kept under: random, made once, kept in the Warden's own `0600` state file, and
 * never a bare hash of what it covers.
 */

const bytes = (fill: number) => () => new Uint8Array(32).fill(fill);

describe('the episode key', () => {
  it('is made once and kept: the same text gives the same digest, now and after a restart', async () => {
    const state = wardenState();
    const first = episodeFingerprint(state, bytes(1));
    const digest = await first('Bash\u0000ls\u0000Do you want to proceed?');
    should(digest).match(/^[0-9a-f]{32}$/u);
    should(await first('Bash\u0000ls\u0000Do you want to proceed?')).equal(digest);
    // A new process finds the key already there: its own random bytes are not used.
    const restarted = episodeFingerprint(state, bytes(2));
    should(await restarted('Bash\u0000ls\u0000Do you want to proceed?')).equal(digest);
  });

  it('is its own on every machine: another key gives another digest, and the digest is not the text', async () => {
    const a = episodeFingerprint(wardenState(), bytes(1));
    const b = episodeFingerprint(wardenState(), bytes(2));
    should(await a('ls')).not.equal(await b('ls'));
    should(await a('ls')).not.equal(await a('ls '));
  });

  it('is kept in its own file, as 64 hex characters of a fresh random key', async () => {
    const state = wardenState();
    await episodeFingerprint(state, bytes(0xab))('ls');
    const stored = await state.read(WARDEN_EPISODE_KEY);
    should(stored).eql({ ok: true, value: { format: 1, key: 'ab'.repeat(32) } });
  });

  it('uses the real random source by default, and two machines do not share a key', async () => {
    const a = episodeFingerprint(wardenState());
    const b = episodeFingerprint(wardenState());
    should(await a('ls')).not.equal(await b('ls'));
  });

  it('fails (and does not remember the failure) when the state cannot be written', async () => {
    const state = wardenState();
    let broken = true;
    const flaky = {
      ...state,
      update: async (...args: Parameters<typeof state.update>) =>
        broken ? { ok: false as const, error: { sentence: 'the disk is full' } } : await state.update(...args),
    } as never;
    const mac = episodeFingerprint(flaky, bytes(3));
    await mac('ls').then(
      () => should.fail('expected a refusal', 'a throw'),
      (error: unknown) => should(String(error)).match(/the disk is full/u),
    );
    broken = false;
    should(await mac('ls')).match(/^[0-9a-f]{32}$/u);
  });
});
