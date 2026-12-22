import { expect, test } from 'bun:test';
import { ApiError } from '@ferretry/kernel/contract';
import { type AccountingTranscriptBytes, HarnessTranscriptReplaced } from '../../../../contract/index.ts';
import { additivesFixture } from './additives-fixture.ts';

const BYTES = new TextEncoder().encode('{"a":1}\n{"b":2}\n');

test('the trusted fork boundary survives restart reads and is bound to the assigned conversation', async () => {
  const f = additivesFixture();
  f.harness.bytes.set(f.id, BYTES);
  const record = f.registry.get(f.id)!;
  f.registry.put({
    ...record,
    harnessConversation: 'fork-conversation',
    spendFrom: { conversation: 'fork-conversation', offset: 7 },
  });
  const seam = (await f.service.harness(f.id))!;
  const copied: AccountingTranscriptBytes | undefined = await seam.transcriptBytes!();
  expect(copied?.spendFromOffset).toBe(7);
  f.registry.put({ ...f.registry.get(f.id)!, harnessConversation: 'other-conversation' });
  const reassigned: AccountingTranscriptBytes | undefined = await seam.transcriptBytes!();
  expect(reassigned?.spendFromOffset).toBeUndefined();
});

test('a trusted fork start persists its receipt; ordinary start admission cannot establish one', async () => {
  for (const trusted of [false, true]) {
    const f = additivesFixture({ empty: true });
    f.harness.hasConversation = async () => true;
    const started = await f.service.start(
      { folder: '/work', harness: 'claude-code', harnessConversation: 'fork-conversation', by: 'owner' },
      { kind: 'person' },
      trusted ? { conversationInPool: true, spendFromOffset: 7 } : { spendFromOffset: 7 },
    );
    expect(started.ok).toBe(true);
    expect(f.registry.get(f.id)?.spendFrom).toEqual(
      trusted ? { conversation: 'fork-conversation', offset: 7 } : undefined,
    );
  }
});

test('G162: the seam surfaces the bytes its ferret’s harness proved, bound to that ferret', async () => {
  const f = additivesFixture();
  f.harness.bytes.set(f.id, BYTES);
  const seam = (await f.service.harness(f.id))!;
  const handle = await seam.transcriptBytes!();
  expect(handle).toBeDefined();
  expect(handle!.format).toBe('claude');
  expect(handle!.size).toBe(BYTES.length);
  expect(await handle!.read(0, 7)).toEqual(BYTES.slice(0, 7));
  // Short only where the file ends.
  expect(await handle!.read(BYTES.length - 3, 100)).toEqual(BYTES.slice(-3));
  expect(await handle!.stat()).toEqual({ size: BYTES.length, mtimeMs: handle!.mtimeMs });
  // Bound: the harness is asked about the seam's own ferret, and the seam takes no ferret argument.
  expect(f.harness.bytesAsked).toEqual([f.id]);
  expect(seam.transcriptBytes!.length).toBe(0);
});

test('G162: the handle names no path', async () => {
  const f = additivesFixture();
  f.harness.bytes.set(f.id, BYTES);
  const handle = (await (await f.service.harness(f.id))!.transcriptBytes!())!;
  expect(Object.keys(handle).sort()).toEqual([
    'close',
    'file',
    'format',
    'mtimeMs',
    'ownerCreatedAt',
    'read',
    'size',
    'stat',
  ]);
  expect(handle.file).not.toContain('/');
});

test('G162: a ferret whose harness proves no transcript has no bytes (undefined, not a throw)', async () => {
  const f = additivesFixture();
  const seam = (await f.service.harness(f.id))!;
  expect(await seam.transcriptBytes!()).toBeUndefined();
});

test('G162: a harness that offers no transcriptBytes opens a seam WITHOUT the method, so Conversation reads its entries', async () => {
  // Answering undefined would read as "no transcript proved yet", and Conversation would refuse every read of an
  // entries-only ferret (OpenCode, Copilot, Kiro, Antigravity, the ACP harnesses) as unproved.
  const f = additivesFixture();
  f.harness.bytes.set(f.id, BYTES);
  (f.harness as { transcriptBytes: unknown }).transcriptBytes = undefined;
  const seam = (await f.service.harness(f.id))!;
  expect(seam.transcriptBytes).toBeUndefined();
  expect('transcriptBytes' in seam).toBe(false);
});

test('G162: a harness that stops offering bytes after the seam opened yields undefined, not a throw', async () => {
  const f = additivesFixture();
  f.harness.bytes.set(f.id, BYTES);
  const seam = (await f.service.harness(f.id))!;
  (f.harness as { transcriptBytes: unknown }).transcriptBytes = undefined;
  expect(await seam.transcriptBytes!()).toBeUndefined();
});

test('G162: a harness that is off when the seam opens keeps the method, which answers 503', async () => {
  const f = additivesFixture();
  f.ports.harness = () => undefined;
  const seam = (await f.service.harness(f.id))!;
  const failure = await seam.transcriptBytes!().catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(ApiError);
  expect((failure as ApiError).status).toBe(503);
});

test('G162: a harness plugin that is off is a 503 plugin_unavailable', async () => {
  const f = additivesFixture();
  const seam = (await f.service.harness(f.id))!;
  f.ports.harness = () => undefined;
  const failure = await seam.transcriptBytes!().catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(ApiError);
  expect((failure as ApiError).status).toBe(503);
  expect((failure as ApiError).code).toBe('plugin_unavailable');
});

test('G162: a replaced file rejects HarnessTranscriptReplaced and stat answers undefined', async () => {
  const f = additivesFixture();
  f.harness.bytes.set(f.id, BYTES);
  const handle = (await (await f.service.harness(f.id))!.transcriptBytes!())!;
  f.harness.bytes.set(f.id, new TextEncoder().encode('{"c":3}\n'));
  await expect(handle.read(0, 4)).rejects.toBeInstanceOf(HarnessTranscriptReplaced);
  expect(await handle.stat()).toBeUndefined();
});
