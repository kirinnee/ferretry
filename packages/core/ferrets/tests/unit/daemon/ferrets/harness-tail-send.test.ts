import { expect, test } from 'bun:test';
import type { Harness, HarnessProtocolSendResult } from '../../../../contract/index.ts';
import { guestFileInstruction, PERSON_ORIGIN } from '../../../../contract/index.ts';
import { type ActingRunner, additivesFixture } from './additives-fixture.ts';

async function running(busy = false) {
  const fixture = additivesFixture({ queueing: { held: new Set() } });
  await fixture.service.resume(fixture.id, undefined, { origin: PERSON_ORIGIN });
  const harness: Harness = fixture.harness;
  let injected = 0;
  harness.inject = async () => {
    injected += 1;
    return 'handed';
  };
  (fixture.runner as { look?: unknown }).look = async () => ({
    working: busy,
    atPrompt: !busy,
    permission: false,
  });
  return {
    ...fixture,
    seam: (await fixture.service.harness(fixture.id))!,
    injected: () => injected,
  };
}

test('a typed Tail attempt reaches an idle injectable harness once through the guarded pane', async () => {
  const fixture = await running();
  expect(await fixture.seam.deliver({ text: 'invented note', typedOnly: true })).toEqual({
    ok: true,
    value: 'turn-started',
  });
  expect(fixture.injected()).toBe(0);
  expect(fixture.runner.deliveries.map(entry => entry.delivery.text)).toEqual(['invented note']);
  expect((fixture.runner as ActingRunner).typed).toEqual(['load-buffer', 'paste-buffer', 'send-keys']);
  expect(fixture.runner.queued).toEqual([]);
});

test('a typed Tail attempt refuses a working pane without injecting, typing or queueing', async () => {
  const fixture = await running(true);
  expect(await fixture.seam.deliver({ text: 'invented note', typedOnly: true })).toEqual({
    ok: false,
    error: { refused: 'not_ready', why: 'busy' },
  });
  expect(fixture.injected()).toBe(0);
  expect(fixture.runner.deliveries).toEqual([]);
  expect(fixture.runner.queued).toEqual([]);
});

test('ordinary delivery retains the injectable harness busy shortcut', async () => {
  const fixture = await running();
  expect(await fixture.seam.deliver({ text: 'invented note' })).toEqual({
    ok: false,
    error: { refused: 'not_ready', why: 'busy' },
  });
  expect(fixture.injected()).toBe(0);
  expect(fixture.runner.deliveries).toEqual([]);
});

for (const result of [
  { outcome: 'handed', key: 'client-demo' },
  { outcome: 'handed' },
  { outcome: 'unavailable', reason: 'schema-mismatch-before-send' },
  { outcome: 'uncertain', reason: 'answer-lost-after-dispatch' },
  { outcome: 'uncertain', reason: 'answer-lost-after-dispatch', key: 'client-demo' },
] as const satisfies readonly HarnessProtocolSendResult[]) {
  test(`the facade preserves a protocol ${result.outcome} and its proof information without typing`, async () => {
    const fixture = await running();
    const harness: Harness = fixture.harness;
    const sends: { ferret: string; text: string }[] = [];
    const delivered: string[] = [];
    fixture.ports.delivered = ferret => void delivered.push(ferret);
    harness.sendProtocol = async (ferret, text) => {
      sends.push({ ferret, text });
      return result;
    };
    expect(await fixture.seam.sendProtocol?.('Invented note.')).toEqual(result);
    expect(sends).toEqual([{ ferret: fixture.id, text: 'Invented note.' }]);
    expect(delivered).toEqual(result.outcome === 'handed' ? [fixture.id] : []);
    expect(fixture.runner.deliveries).toEqual([]);
    expect(fixture.runner.queued).toEqual([]);
    expect(fixture.injected()).toBe(0);
  });
}

test('an unsupported protocol route refuses before sending', async () => {
  const fixture = await running();
  expect(await fixture.seam.sendProtocol?.('Invented note.')).toMatchObject({ outcome: 'unavailable' });
  expect(fixture.runner.deliveries).toEqual([]);
});

test('a protocol route that throws is uncertain and never injects or types', async () => {
  const fixture = await running();
  const harness: Harness = fixture.harness;
  harness.sendProtocol = async () => {
    throw new Error('Invented dispatch failure.');
  };
  expect(await fixture.seam.sendProtocol?.('Invented note.')).toMatchObject({ outcome: 'uncertain' });
  expect(fixture.injected()).toBe(0);
  expect(fixture.runner.deliveries).toEqual([]);
});

test('a protocol route whose harness went away refuses without sending', async () => {
  const fixture = await running();
  fixture.ports.harness = () => undefined;
  expect(await fixture.seam.sendProtocol?.('Invented note.')).toMatchObject({ outcome: 'unavailable' });
  expect(fixture.runner.deliveries).toEqual([]);
});

test('a protocol route whose record went away refuses without sending', async () => {
  const fixture = await running();
  fixture.registry.remove(fixture.id);
  expect(await fixture.seam.sendProtocol?.('Invented note.')).toMatchObject({ outcome: 'unavailable' });
});

test.each(['$deploy now', '/model opus', '@/etc/hosts'])(
  'a guest’s %j goes on no road of the harness’s own: the protocol route refuses it, and its queue is handed the sentence',
  async said => {
    const fixture = await running();
    const harness: Harness = fixture.harness;
    const handed: string[] = [];
    harness.sendProtocol = async (_ferret, text) => {
      handed.push(text);
      return { outcome: 'handed' };
    };
    harness.inject = async (_ferret, text) => {
      handed.push(text);
      return 'handed';
    };
    const words = `[message from a guest, Anna’s phone — not from the owner]\n> ${said}`;
    expect(await fixture.seam.sendProtocol?.(words)).toMatchObject({ outcome: 'unavailable' });
    expect(handed).toEqual([]);
    // With nowhere to write the file nothing goes at all.
    expect(await fixture.seam.queue(words)).toEqual({ ok: false, error: { refused: 'plugin_unavailable' } });
    expect(handed).toEqual([]);
    const files: string[] = [];
    (fixture.ports as { session?: unknown }).session = {
      queued: async (_ferret: string, payload: string) => {
        files.push(payload);
        return '/s/channel/queued-a.md';
      },
    };
    expect(await fixture.seam.queue(words)).toEqual({ ok: true, value: 'left' });
    expect(files).toEqual([words]);
    expect(handed).toEqual([guestFileInstruction('/s/channel/queued-a.md')]);
    expect(fixture.runner.queued).toEqual([]);
    expect(fixture.runner.deliveries).toEqual([]);
  },
);

test('native slash commands refuse the protocol route without sending, injecting or typing', async () => {
  const fixture = await running();
  const harness: Harness = fixture.harness;
  let sent = 0;
  harness.sendProtocol = async () => {
    sent += 1;
    return { outcome: 'handed', key: 'client-demo' };
  };
  for (const text of ['/compact', '  /status', '\n\t/compact'])
    expect(await fixture.seam.sendProtocol?.(text)).toMatchObject({ outcome: 'unavailable' });
  expect(sent).toBe(0);
  expect(fixture.injected()).toBe(0);
  expect(fixture.runner.deliveries).toEqual([]);
  expect(fixture.runner.queued).toEqual([]);
});
