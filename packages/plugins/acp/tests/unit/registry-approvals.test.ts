import { expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { AcpApprovalNotReady, AcpRegistryApprovals } from '../../daemon/lib/registry-approvals.ts';
import { AcpEntryDirectory } from '../../daemon/lib/harness-directory.ts';
import type { AcpInstalledHarness } from '../../contract/harness-directory.ts';
import type { Harness } from '@ferretry/core-ferrets/contract';

test('a start waits for a reader wired a moment later and then reads live approval every time', async () => {
  const clock = fixedClock();
  const subject = new AcpRegistryApprovals(clock, 20);
  let reads = 0;
  const pending = subject.read();
  await clock.advance(5);
  subject.bind(async () => {
    reads += 1;
    return [];
  });
  expect(await pending).toEqual([]);
  await subject.read();
  expect(reads).toBe(2);
  expect(clock.pending()).toBe(0);
});

test('missing wiring is bounded and says try again; later wiring still works', async () => {
  const clock = fixedClock();
  const subject = new AcpRegistryApprovals(clock, 20);
  const pending = subject.read().catch(error => error);
  await clock.advance(20);
  expect(await pending).toBeInstanceOf(AcpApprovalNotReady);
  expect((await pending).message).toContain('try again');
  subject.bind(async () => []);
  expect(await subject.read()).toEqual([]);
  expect(clock.pending()).toBe(0);
});

test('a thrown reader is no approval and replacing it never keeps the previous result', async () => {
  const subject = new AcpRegistryApprovals(fixedClock());
  subject.bind(async () => {
    throw new Error('registry off or damaged');
  });
  expect(await subject.read()).toEqual([]);
  subject.bind(async () => []);
  expect(await subject.read()).toEqual([]);
});

test('directory approval preserves the specific bounded-wiring refusal', async () => {
  const row = { entry: { key: 'example' } } as AcpInstalledHarness;
  let guard: ((spec: never) => Promise<boolean>) | undefined;
  const subject = new AcpEntryDirectory(
    {
      entries: () => [row],
      read: async () => {
        throw new AcpApprovalNotReady();
      },
    },
    (_entry, approved) => {
      guard = approved;
      return {} as Harness;
    },
  );
  subject.resolve('acp:example');
  await expect(guard?.({} as never)).rejects.toThrow('try again');
});

test('rebinding during the last await cannot return the former reader approval', async () => {
  const subject = new AcpRegistryApprovals(fixedClock());
  expect(subject.isBound()).toBe(false);
  subject.bind(async () => {
    subject.bind(async () => []);
    return [{}] as never;
  });
  expect(subject.isBound()).toBe(true);
  expect(await subject.read()).toEqual([]);
});
