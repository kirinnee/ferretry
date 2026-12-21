import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { ok, err } from '@ferretry/std';
import { typedAdmission } from '../../../daemon/lib/attempts/typed-admission.ts';

const world = () => ({
  row: {
    sendId: 'invented-send',
    acceptedAt: '2026-12-20T00:00:00.000Z',
    acceptedTurn: 0,
    path: 'native-inline' as const,
    fate: 'accepted' as const,
    senderKind: 'human' as const,
    message: 'Invented words.',
  },
  family: 'claude' as const,
  launch: undefined,
  harness: {
    processIdentity: async () => {
      throw new Error('identity is read at hand, never admission');
    },
    observe: async () => ok({ alive: true, dead: false, promptReady: true, activeWork: false }),
  },
  view: { all: () => [], subscribe: () => () => {} },
  port: { up: () => true },
  clock: fixedClock(),
});

test('a ready Claude pane and a positively typed Codex launch admit without reading process identity', async () => {
  const input = world();
  expect(await typedAdmission(input)).toBe('typed');
  expect(await typedAdmission({ ...input, family: 'codex', launch: 'typed' })).toBe('typed');
  for (const launch of [undefined, 'app-server', 'codex-queue'] as const)
    expect(await typedAdmission({ ...input, family: 'codex', launch })).toBeUndefined();
  expect(await typedAdmission({ ...input, family: undefined })).toBeUndefined();
});

for (const pane of [
  { alive: false },
  { dead: true },
  { promptReady: false },
  { activeWork: true },
  { compacting: true },
  { startupParked: true },
  { typing: true },
  { blockingPrompt: 'Invented dialog' },
  { draft: 'Invented draft' },
  { draft: ' ' },
])
  test(`a pane with ${JSON.stringify(pane)} stays Mailbox-owned at acceptance`, async () => {
    const input = world();
    expect(
      await typedAdmission({
        ...input,
        harness: {
          ...input.harness,
          observe: async () => ok({ alive: true, dead: false, promptReady: true, activeWork: false, ...pane }),
        },
      }),
    ).toBeUndefined();
  });

test('revive, passive, held and actual slash-command payloads keep their existing policy', async () => {
  const input = world();
  for (const patch of [
    { path: 'revive' as const },
    { passive: true as const },
    { held: true },
    { message: ' /invented-command' },
  ])
    expect(await typedAdmission({ ...input, row: { ...input.row, ...patch } })).toBeUndefined();
});

test('missing capability, view or link and failed pane reads never admit typed work', async () => {
  const input = world();
  expect(await typedAdmission({ ...input, view: undefined })).toBeUndefined();
  expect(await typedAdmission({ ...input, port: undefined })).toBeUndefined();
  expect(await typedAdmission({ ...input, port: { up: () => false } })).toBeUndefined();
  expect(await typedAdmission({ ...input, harness: undefined })).toBeUndefined();
  expect(await typedAdmission({ ...input, harness: {} })).toBeUndefined();
  expect(
    await typedAdmission({ ...input, harness: { processIdentity: input.harness.processIdentity } }),
  ).toBeUndefined();
  expect(
    await typedAdmission({
      ...input,
      harness: { ...input.harness, observe: async () => err({ refused: 'no_pane' as const }) },
    }),
  ).toBeUndefined();
  expect(
    await typedAdmission({
      ...input,
      harness: {
        ...input.harness,
        observe: async () => {
          throw new Error('invented read failure');
        },
      },
    }),
  ).toBeUndefined();
});

test('a hung pane read supplies no admission after one second', async () => {
  const input = world();
  const admission = typedAdmission({
    ...input,
    harness: {
      ...input.harness,
      observe: async () => await new Promise<Awaited<ReturnType<typeof input.harness.observe>>>(() => {}),
    },
  });
  await input.clock.advance(1000);
  expect(await admission).toBeUndefined();
});
