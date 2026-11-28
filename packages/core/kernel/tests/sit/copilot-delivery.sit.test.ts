import { expect, test } from 'bun:test';
import { TmuxPaneDelivery } from '../../../../plugins/terminals/daemon/adapters/tmux/pane-delivery.ts';
import { TmuxController } from '../../../../plugins/terminals/daemon/lib/tmux/controller.ts';
import { FakeTmuxServer } from '../../../../plugins/terminals/tests/integration/daemon/support/fake-tmux-server.ts';
import { copilotScreen } from '../../../../plugins/copilot/daemon/lib/screen.ts';

const SESSION = 'fy-copilot-1';
const TASK = 'Read the ticket and open a draft pull request';

/** The production controller and pane delivery over a modelled pane that draws Copilot's synthetic composer. */
function pane() {
  const server = new FakeTmuxServer();
  server.transcript = 'GitHub Copilot v1.0.114';
  const controller = new TmuxController(server, undefined, copilotScreen);
  const delivery = new TmuxPaneDelivery(controller, async ms => server.advance(ms), {
    windowMs: 1,
    stalledWindowMs: 1,
    submitAttempts: 1,
    readinessAttempts: 1,
  });
  return { server, controller, delivery };
}

const enters = (server: FakeTmuxServer) => server.calls.filter(call => call.at(-1) === 'Enter').length;

test('the empty Copilot composer is ready and the controller proves it', async () => {
  const { controller, delivery } = pane();
  expect((await controller.state(SESSION)).promptReady).toBe(true);
  await delivery.waitReady(SESSION);
});

test('the assigned first turn is typed, read back from the filled composer and submitted once', async () => {
  const { server, controller, delivery } = pane();
  await delivery.deliver(SESSION, TASK);
  expect(server.submitted).toEqual([TASK]);
  expect(enters(server)).toBe(1);
  // The submitted frame no longer shows the task in a composer: nothing is left to submit again.
  expect((await controller.state(SESSION)).screen?.composer?.text).not.toBe(TASK);
});

test('the filled frame reads as exactly the typed task, and as not ready for another one', async () => {
  const { server, controller } = pane();
  server.composer = TASK;
  const state = await controller.state(SESSION);
  expect(state.screen?.composer).toEqual({ text: TASK, placeholder: false, pasted: false });
  expect(state.promptReady).toBe(false);
});

test('a task with non-ASCII text is still read back and submitted', async () => {
  const { server, delivery } = pane();
  await delivery.deliver(SESSION, 'Fix the “tab” bug — then report');
  expect(server.submitted).toEqual(['Fix the “tab” bug — then report']);
});

test('a person’s draft already in the composer is never typed over or submitted', async () => {
  const { server, delivery } = pane();
  server.composer = 'half a question';
  await expect(delivery.deliver(SESSION, TASK)).rejects.toThrow('did not become ready');
  expect(server.composer).toBe('half a question');
  expect(server.calls.some(call => call.includes('-l'))).toBe(false);
  expect(enters(server)).toBe(0);
});

test('a frame the reader cannot place types nothing', async () => {
  const { server, delivery } = pane();
  server.transcript = 'something else entirely';
  await expect(delivery.deliver(SESSION, TASK)).rejects.toThrow('did not become ready');
  expect(server.calls.some(call => call.includes('-l'))).toBe(false);
});
