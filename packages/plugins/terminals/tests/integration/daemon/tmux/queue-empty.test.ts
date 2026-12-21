import { expect, test } from 'bun:test';
import { ComposerActs } from '../../../../daemon/adapters/tmux/composer-acts.ts';
import { TmuxController } from '../../../../daemon/lib/tmux/controller.ts';
import { FakeTmuxServer } from '../support/fake-tmux-server.ts';

const observe = (pane: FakeTmuxServer) =>
  new ComposerActs(new TmuxController(pane), 'fy-invented', async () => undefined).observe();

test('one whole idle frame positively names an empty queue', async () => {
  const pane = new FakeTmuxServer();
  expect((await observe(pane)).queueEmpty).toBe(true);
});

test('a paused Codex queue is present even while its prompt is ready', async () => {
  const pane = new FakeTmuxServer();
  pane.transcript = 'Invented output.\n• Queued follow-up inputs\n  ↳ Invented queued words.';
  expect((await observe(pane)).queueEmpty).toBe(false);
});

test('a shortened queue or a wholly clipped entry never supplies an empty-queue fact', async () => {
  const pane = new FakeTmuxServer();
  for (const transcript of [
    'Invented output.\n• Queued follow-up inputs\n  ↳ Invented visible words.\n  +3 more',
    `• Queued follow-up inputs\n  ↳ Invented words.\n${'    Invented wrapped continuation.\n'.repeat(35)}`,
  ]) {
    pane.transcript = transcript;
    expect((await observe(pane)).queueEmpty).toBeUndefined();
  }
});

test('draft, dialog, dead pane and failed capture never count as an empty input', async () => {
  const pane = new FakeTmuxServer();
  pane.composer = 'Invented draft.';
  expect((await observe(pane)).queueEmpty).toBeUndefined();
  pane.composer = '';
  pane.modal = 'Do you trust the files in this folder?\n❯ 1. Yes, proceed\n  2. No, exit';
  expect((await observe(pane)).queueEmpty).toBeUndefined();
  pane.modal = undefined;
  pane.dead = true;
  expect((await observe(pane)).queueEmpty).toBeUndefined();
  pane.dead = false;
  const port = {
    execute: async (argv: readonly string[], stdin?: string) =>
      argv[0] === 'capture-pane'
        ? { code: 1, stdout: '', stderr: 'invented capture failure' }
        : await pane.execute(argv, stdin),
  };
  expect(
    (await new ComposerActs(new TmuxController(port), 'fy-invented', async () => undefined).observe()).queueEmpty,
  ).toBeUndefined();
});

test('a custom harness reader without a queue fact stays unknown even at an empty prompt', async () => {
  const pane = new FakeTmuxServer();
  const controller = new TmuxController(pane, undefined, {
    key: 'invented',
    read: () => ({ working: false, atPrompt: true, composer: { text: '', placeholder: true, pasted: false } }),
  });
  expect(
    (await new ComposerActs(controller, 'fy-invented', async () => undefined).observe()).queueEmpty,
  ).toBeUndefined();
});
