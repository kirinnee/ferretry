import { afterEach, describe, expect, it } from 'bun:test';
import type { Mounted } from '@ferretry/app/testing';
import { CopyRun, type RunPorts } from '../../../app/features/copy/copy-run.ts';
import {
  bundleOf,
  DESK,
  dropped,
  FILE,
  HERE,
  OPEN,
  offerOf,
  SEAL,
  scripted,
  stepUp,
} from '../../support/app/copy-fixtures.ts';
import { buttonByText, click, openPanel, q, settle, onFixtureClock } from '../../support/app/copy-world.tsx';

onFixtureClock();

/** A copy closed while it was being saved, then opened again: what it says must not depend on a new read of this machine's accounts. */

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const ROWS = [{ id: 'BANK', title: 'My bank · alice', seed: true }];
const SAVED = { importId: offerOf().importId, sourceDaemonId: HERE, imported: [], kept: [] };

/** This machine's list answers once (for the ticks) and then ends as `after` does. */
const readsOnce = (after: () => Error) => {
  let reads = 0;
  return async () => {
    reads += 1;
    if (reads > 1) throw after();
    return ROWS;
  };
};

/** Ticks the one account and its codes, presses 1 and 2, and closes the panel while the save is on its way. */
async function closedWhileSaving(mine: () => Promise<unknown>) {
  const answer = Promise.withResolvers<unknown>();
  const accounts = { ids: ['BANK'], seeds: true, nonce: 'n', ciphertext: 'c' };
  const opened = await openPanel({
    viaButton: true,
    hooks: {
      [HERE]: { 'vault.copy-accounts': { list: mine } },
      [DESK]: { 'vault.copy-accounts': { list: async () => ROWS } },
    },
    here: { [SEAL]: { bundle: bundleOf({ names: [], accounts }), names: [], accounts: ['BANK'] } },
    target: {
      [OPEN]: offerOf({ names: [], expiresAt: new Date(Date.now() + 300_000).toISOString() }),
      [FILE]: () => answer.promise,
    },
  });
  mounted = opened.mounted;
  await click(q('[data-copy-open]'));
  await click(q('[data-copy-machine] button'));
  await click(q('[data-copy-row="BANK"] input'));
  await click(q('[data-copy-seeds] input'));
  await click(buttonByText('Next'));
  await click(q('[data-copy-press="1"] button'));
  await click(q('[data-copy-press="2"] button'));
  expect(q('[data-copy-press="2"]')?.textContent).toContain('Keep this page open until it is saved.');
  await click(buttonByText('Close'));
  return answer;
}

describe('a copy that was closed while saving', () => {
  it.each([
    ['fails', dropped],
    ['wants a passkey', stepUp],
  ])(
    'names the account it finds on the other machine when this machine’s own list %s on reopening',
    async (_how, error) => {
      const answer = await closedWhileSaving(readsOnce(error as () => Error));
      answer.reject(dropped());
      await settle();
      await click(q('[data-copy-open]'));
      expect(q('[data-copy-readback-accounts]')?.textContent).toContain('My bank · alice');
      await click(buttonByText('Check again'));
      expect(q('[data-copy-readback-accounts]')?.textContent).toContain('My bank · alice');
    },
  );

  it('says the account’s title and its 2FA codes on the done step in the same case', async () => {
    const answer = await closedWhileSaving(readsOnce(dropped as () => Error));
    answer.resolve({ ...SAVED, accounts: { imported: ['BANK'], skipped: [] } });
    await settle();
    await click(q('[data-copy-open]'));
    const said = q('[data-copy-result]')?.textContent ?? '';
    expect(said).toContain('My bank · alice');
    expect(said).toContain('2FA');
  });
});

it('a run dropped while the other machine’s unlock is open sends nothing once it is unlocked', async () => {
  const unlocked = Promise.withResolvers<void>();
  const press: RunPorts['press'] = async act => {
    await unlocked.promise;
    return await act();
  };
  const target = scripted({ [OPEN]: offerOf() });
  const here = scripted({ [SEAL]: { bundle: bundleOf(), names: ['API_KEY'] } });
  const run = new CopyRun(
    { here, target, press, ends: { picked: DESK, pickedName: 'Home Desk', here: HERE }, now: () => 0 },
    { names: ['API_KEY'] },
  );
  const sending = run.send();
  run.drop();
  unlocked.resolve();
  await sending;
  expect([...target.calls, ...here.calls]).toEqual([]);
});
