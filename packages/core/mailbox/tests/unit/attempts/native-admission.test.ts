import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { guestFrame, type LedgerRecord } from '../../../contract/index.ts';
import { nativeAdmission } from '../../../daemon/lib/attempts/native-admission.ts';
import { rig } from './support.ts';

function world() {
  const upstream = rig();
  upstream.ledger.dispose();
  const input: Parameters<typeof nativeAdmission>[0] = {
    ferret: 'invented-recipient',
    clock: fixedClock(),
    row: {
      sendId: 'invented-send',
      acceptedAt: '2026-12-20T00:00:00.000Z',
      acceptedTurn: 0,
      path: 'channel',
      message: 'Invented words.',
      fate: 'accepted',
      senderKind: 'agent',
      from: 'invented-sender',
    },
    harness: {
      processIdentity: async () => {
        throw new Error('identity is read at hand, not admission');
      },
    },
    view: { all: () => [], subscribe: () => () => {} },
    port: {
      deliver: upstream.port.deliver.bind(upstream.port),
      onProof: upstream.port.onProof.bind(upstream.port),
      onSettled: upstream.port.onSettled.bind(upstream.port),
      up: () => true,
      onDrained: () => () => {},
    },
    claude: { connected: ferret => ferret === 'invented-recipient' },
  };
  return input;
}

test('native MCP admission respects the immutable sender and recipient, without reading a process or pane', async () => {
  const input = world();
  expect(await nativeAdmission(input)).toBe('mcp-channel');
  for (const patch of [
    { senderKind: 'human', from: undefined },
    { senderKind: 'daemon', from: undefined, by: { kind: 'ferretry', feature: 'Warden' } },
  ] satisfies Partial<LedgerRecord>[])
    expect(await nativeAdmission({ ...input, row: { ...input.row, ...patch } })).toBeUndefined();
  expect(await nativeAdmission({ ...input, row: { ...input.row, senderKind: 'daemon', from: undefined } })).toBe(
    'mcp-channel',
  );
  expect(await nativeAdmission({ ...input, claude: { connected: () => false } })).toBeUndefined();
  expect(await nativeAdmission({ ...input, claude: undefined })).toBeUndefined();
});

test('no view, host, identity capability or ordinary transport eligibility keeps Mailbox ownership', async () => {
  const input = world();
  expect(await nativeAdmission({ ...input, view: undefined })).toBeUndefined();
  expect(await nativeAdmission({ ...input, port: undefined })).toBeUndefined();
  expect(await nativeAdmission({ ...input, port: { ...input.port!, up: () => false } })).toBeUndefined();
  expect(await nativeAdmission({ ...input, harness: undefined })).toBeUndefined();
  expect(await nativeAdmission({ ...input, harness: {} })).toBeUndefined();
  for (const patch of [{ path: 'revive' }, { passive: true }, { held: true }] satisfies Partial<LedgerRecord>[])
    expect(await nativeAdmission({ ...input, row: { ...input.row, ...patch } })).toBeUndefined();
});

test('a guest’s words are admitted to no native road, whoever the row says they are from', async () => {
  const input = world();
  const message = guestFrame('Anna’s phone', 'hello');
  expect(await nativeAdmission({ ...input, row: { ...input.row, message } })).toBeUndefined();
  const protocol = {
    ...input,
    harness: { ...input.harness, deliveryChannel: async () => 'app-server' as const },
    row: { ...input.row, path: 'native-inline' as const },
  };
  expect(await nativeAdmission(protocol)).toBe('app-server');
  expect(await nativeAdmission({ ...protocol, row: { ...protocol.row, message } })).toBeUndefined();
});

test('app-server follows the current launch channel for human and peer input, while typed waits for stage B', async () => {
  const input = world();
  const protocol = {
    ...input,
    row: { ...input.row, path: 'direct' as const },
    harness: { ...input.harness, deliveryChannel: async () => 'app-server' as const },
  };
  expect(await nativeAdmission(protocol)).toBe('app-server');
  expect(await nativeAdmission({ ...protocol, row: { ...protocol.row, senderKind: 'human', from: undefined } })).toBe(
    'app-server',
  );
  expect(
    await nativeAdmission({ ...protocol, harness: { ...input.harness, deliveryChannel: async () => 'typed' } }),
  ).toBeUndefined();
  expect(await nativeAdmission({ ...protocol, harness: input.harness })).toBeUndefined();
});
