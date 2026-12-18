import { describe, expect, test } from 'bun:test';
import { passiveReceipt, passiveText } from '../../daemon/lib/passive-lead.ts';
import type { SendRecord } from '../../contract/stores.ts';
import { retractedText, strandablePointer, strandableText } from '../../contract/index.ts';

const receipt = passiveReceipt('incident', 'notice', '2026-12-18T18:00:00.000Z');
describe('passive lead inbox', () => {
  test('one atomic ledger append is the confirmed receipt, without an accepted-before-key window', () => {
    expect(receipt).toMatchObject({ sendId: 'incident', passive: true, fate: 'delivered', senderKind: 'daemon' });
    expect(receipt.matchText).toBeUndefined();
    expect(strandablePointer(receipt)).toBeUndefined();
    expect(strandableText(receipt)).toBeUndefined();
    expect(retractedText(receipt, [receipt])).toBeUndefined();
  });
  test('the next independently requested turn carries each pending notice once', () => {
    const next = passiveText('owner work', [receipt]);
    expect(next.text).toContain('notice');
    expect(next.notices).toEqual(['incident']);
    const normal: SendRecord = { ...receipt, passive: undefined, sendId: 'normal', passiveNotices: next.notices };
    expect(passiveText('next work', [receipt, normal])).toEqual({ text: 'next work', notices: [] });
    expect(passiveText('retry work', [receipt, { ...normal, fate: 'withdrawn' }]).notices).toEqual(['incident']);
    expect(passiveText('retry work', [receipt, { ...normal, fate: 'cancelled' }]).notices).toEqual(['incident']);
  });
  test('a failed normal acceptance leaves the report available; a legacy nonpassive row is never an inbox receipt', () => {
    expect(passiveText('work', [{ ...receipt, passive: undefined }])).toEqual({ text: 'work', notices: [] });
    expect(passiveText('retry', [receipt]).notices).toEqual(['incident']);
  });
});
