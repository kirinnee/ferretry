import { expect, test } from 'bun:test';
import { PERSON_ORIGIN } from '@ferretry/core-ferrets/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { additivesFixture } from '../../../../core/ferrets/tests/unit/daemon/ferrets/additives-fixture.ts';
import { subject as tmuxWorld } from '../../../terminals/tests/integration/daemon/tmux/runner-world.ts';
import { createWardenRemedies } from '../../daemon/remedies.ts';
import { wardenAsks } from '../support/asks.ts';

const DIALOG = 'Do you trust the files in this folder?\n❯ 1. Yes, proceed\n  2. No, exit';

test('R5: real keyOnly and TmuxRunner refuse a dialog drawn after the final observation before key binding', async () => {
  const f = additivesFixture();
  await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
  const tmux = tmuxWorld();
  tmux.replace({ session: 'fy-f-fern' });
  tmux.server.working = true;
  tmux.server.transcript = 'line one\nline two\nline three\nthe last frame';
  f.registry.put({ ...f.registry.get(f.id)!, state: 'working', handle: tmux.handle });
  f.ports.runner = () => tmux.runner;
  f.ports.after = () => () => {};
  const observe = tmux.runner.observe.bind(tmux.runner);
  let observed = 0;
  tmux.runner.observe = async (...args) => {
    const seen = await observe(...args);
    expect(seen?.blockingPrompt).toBeUndefined();
    expect(seen).toMatchObject({ alive: true, dead: false, activeWork: true });
    expect(seen?.draft).toBeUndefined();
    observed++;
    // The pane changes AFTER observe's frame, before formKey obtains its guarded binding.
    // Keep the cursor row unchanged: a cursor-move refusal must not hide the prompt bug.
    tmux.server.transcript = 'the last frame';
    tmux.server.modal = DIALOG;
    return seen;
  };
  let keyCalls = 0;
  const key = tmux.runner.formKey.bind(tmux.runner);
  tmux.runner.formKey = async (...args) => {
    keyCalls++;
    await key(...args);
  };
  const acts: string[] = [];
  const { asks } = wardenAsks();
  const { remedies } = createWardenRemedies({
    ferrets: f.api,
    conversation: fakeConversation(),
    asks,
    nowMs: () => Date.parse('2026-12-20T01:00:00Z'),
    launchKey: async () => tmux.handle,
    acted: (_id, act, outcome) => {
      acts.push(`${act}:${outcome}`);
    },
  });
  expect(await remedies.interrupt(f.id, { launch: tmux.handle, confirm: async () => true })).toEqual({
    pressed: false,
  });
  expect(observed).toBe(1);
  expect(keyCalls).toBe(1);
  expect(tmux.server.calls.filter(call => call[0] === 'send-keys')).toEqual([]);
  expect(tmux.server.modal).toBe(DIALOG);
  expect(acts).toEqual([]);
});
