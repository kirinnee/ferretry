/**
 * The ask-buzz ledger over the kernel store's rules (`state/access/ask-buzzes.jsonl`, `format` first, damage reads as
 * damage, the file held in the kernel's own folder): what it keeps across a "restart" (a new ledger over the same folder),
 * what it forgets, how it stays bounded and what it says when the file or the disk fails it.
 */
import { describe, it } from 'bun:test';
import type { StatePort } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import should from 'should';
import { AskBuzzesFile, type AskBuzzRecord } from '../../../../contract/index.ts';
import { ASK_BUZZ_LEDGER_CAP, StateAskBuzzLedger } from '../../../../daemon/adapters/push/state-ask-buzz-ledger.ts';

const AT = instantFromEpochMs(Date.parse('2026-12-09T09:00:00.000Z'));
const line = (n: number): AskBuzzRecord => ({ format: 1, key: `ask:f1:A${n}`, at: AT, kind: 'notice' });

function fixture() {
  const folder = new MemoryStateFolder();
  const state = folder.port([AskBuzzesFile]);
  /** The keys on disk now, read the way a restarted daemon reads them. */
  const onDisk = async () => {
    const keys: string[] = [];
    for await (const record of folder.port([AskBuzzesFile]).lines(AskBuzzesFile)) keys.push(record.key);
    return keys;
  };
  return { folder, state, onDisk, ledger: new StateAskBuzzLedger(state) };
}

describe('StateAskBuzzLedger over the kernel state store', () => {
  it('should remember an appended key, answer from memory, and still know it after a restart', async () => {
    const { ledger, state, onDisk } = fixture();
    should(await ledger.has('ask:f1:A1')).be.false();
    await ledger.append(line(1));
    should(await ledger.has('ask:f1:A1')).be.true();
    should(await onDisk()).eql(['ask:f1:A1']);
    // A restart is a new ledger over the same folder.
    should(await new StateAskBuzzLedger(state).has('ask:f1:A1')).be.true();
  });

  it('should rewrite the file without a forgotten key, and write nothing for a key it never had', async () => {
    const { ledger, folder, onDisk } = fixture();
    await ledger.append(line(1));
    await ledger.append(line(2));
    const before = folder.raw(AskBuzzesFile);
    await ledger.forget('ask:f1:A9');
    should(folder.raw(AskBuzzesFile)).equal(before);
    await ledger.forget('ask:f1:A1');
    should(await onDisk()).eql(['ask:f1:A2']);
    should(await ledger.has('ask:f1:A1')).be.false();
    should(await ledger.has('ask:f1:A2')).be.true();
  });

  it('should keep only the newest keys past the cap, however the writes race', async () => {
    const { ledger, state, onDisk } = fixture();
    for (let n = 0; n < ASK_BUZZ_LEDGER_CAP; n += 1) await state.append(AskBuzzesFile, line(n));
    await Promise.all([ledger.append(line(ASK_BUZZ_LEDGER_CAP)), ledger.append(line(ASK_BUZZ_LEDGER_CAP + 1))]);
    const keys = await onDisk();
    should(keys).have.length(ASK_BUZZ_LEDGER_CAP);
    should(keys[0]).equal('ask:f1:A2');
    should(keys.at(-1)).equal(`ask:f1:A${ASK_BUZZ_LEDGER_CAP + 1}`);
    should(await ledger.has('ask:f1:A0')).be.false();
    should(await ledger.has('ask:f1:A2')).be.true();
  });

  it('should refuse a lookup while the store cannot be read, and read it again once it can', async () => {
    const { ledger, folder, state } = fixture();
    await state.append(AskBuzzesFile, line(1));
    // The store goes away under a first lookup (the process "died" after a write): the ledger cannot testify.
    folder.armCrash();
    await state.append(AskBuzzesFile, line(2)).then(undefined, () => undefined);
    should(folder.crashed).be.true();
    await ledger.has('ask:f1:A1').then(
      () => should.fail(undefined, undefined, 'an unreadable ledger must not answer'),
      error => should(error).be.instanceof(Error),
    );
    // Back, the same ledger reads it again: the failure was not remembered.
    folder.revive();
    should(await ledger.has('ask:f1:A1')).be.true();
  });

  it('should tell its caller a write failed and let the next write through', async () => {
    const { folder } = fixture();
    let failing = true;
    const real = folder.port([AskBuzzesFile]);
    // The disk is the outside edge: the one append that fails is this one.
    const flaky = {
      lines: real.lines.bind(real),
      write: real.write.bind(real),
      append: async (...args: Parameters<StatePort['append']>) => {
        if (failing) throw new Error('disk full');
        return await real.append(...args);
      },
    } as unknown as StatePort;
    const ledger = new StateAskBuzzLedger(flaky);
    await ledger.append(line(1)).then(
      () => should.fail(undefined, undefined, 'the failed write must reach its caller'),
      error => should((error as Error).message).equal('disk full'),
    );
    failing = false;
    await ledger.append(line(2));
    should(await ledger.has('ask:f1:A2')).be.true();
    should(await ledger.has('ask:f1:A1')).be.false();
  });
});
