import { expect, test } from 'bun:test';
import { err, ok } from '@ferretry/std';
import type { FerretHarness, FerretId, FormKeyOnly } from '@ferretry/core-ferrets/contract';
import { FakeFerrets } from '@ferretry/core-ferrets/contract/testing';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { createWardenRemedies } from '../../daemon/remedies.ts';
import { wardenAsks } from '../support/asks.ts';

const DIALOG = 'Do you trust the files in this folder?\n❯ 1. Yes, proceed\n  2. No, exit';

/**
 * A pane of Warden's own tests: no other package's code. The guard of its one key is the runner's contract, "a key goes in only
 * while the pane still shows what the last observation judged": a dialog drawn after that observation takes the key away.
 */
function pane() {
  const state = { modal: undefined as string | undefined, keyCalls: 0, observed: 0, sent: [] as string[] };
  const harness = {
    observe: async () => {
      state.observed++;
      const seen = ok({ alive: true, dead: false, activeWork: true });
      // The pane changes AFTER this observation, before the key obtains its guarded binding.
      state.modal = DIALOG;
      return seen;
    },
    form: {
      keyOnly: async (key: string, only: FormKeyOnly) => {
        state.keyCalls++;
        if (!(await only.confirm())) return err({ refused: 'confirmation_declined' as const, reason: 'declined' });
        if (state.modal !== undefined) return err({ refused: 'confirmation_declined' as const, reason: 'dialog' });
        state.sent.push(key);
        return ok(undefined);
      },
    },
  };
  return { state, harness: harness as unknown as FerretHarness };
}

test('R5: the escape is refused when a dialog is drawn after the final observation, before the key is bound', async () => {
  const ferrets = new FakeFerrets();
  const id = 'fern' as FerretId;
  ferrets.add({ id });
  const world = pane();
  const api = Object.assign(ferrets, { harness: async () => world.harness });
  const acts: string[] = [];
  const { asks } = wardenAsks();
  const { remedies } = createWardenRemedies({
    ferrets: api,
    conversation: fakeConversation(),
    asks,
    nowMs: () => Date.parse('2026-12-20T01:00:00Z'),
    launchKey: async () => 'launch-1',
    acted: (_id, act, outcome) => {
      acts.push(`${act}:${outcome}`);
    },
  });
  expect(await remedies.interrupt(id, { launch: 'launch-1', confirm: async () => true })).toEqual({ pressed: false });
  expect(world.state.observed).toBe(1);
  expect(world.state.keyCalls).toBe(1);
  expect(world.state.sent).toEqual([]);
  expect(world.state.modal).toBe(DIALOG);
  expect(acts).toEqual([]);
});
