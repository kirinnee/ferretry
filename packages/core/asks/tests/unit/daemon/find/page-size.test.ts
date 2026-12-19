import { afterAll, expect, test } from 'bun:test';
import { ASK_ROW_MAX_BYTES, type RaiseInput } from '../../../../contract/v2/index.ts';
import { asksRig } from '../../../support/daemon/asks-db-rig.ts';
import { readerOf, seed } from '../../../support/daemon/find-rig.ts';

const rig = await asksRig();
afterAll(async () => await rig.dispose());

const worst =
  (idLength: number) =>
  (n: number): Partial<RaiseInput> => ({
    title: 't'.repeat(240),
    why: 'w'.repeat(2_000),
    about: { kind: 'ferret', ref: `r${'x'.repeat(idLength - 1)}` },
    from: `${'f'.repeat(idLength - 1)}${String.fromCharCode(97 + n)}`,
    raisedBy: 'agent',
    urgency: 3,
  });

test('25 worst-case summary rows with real-sized ids: every row at most 512 B and the page at most 16 KiB', async () => {
  await seed(rig, 30, worst(40));
  const page = await readerOf(rig).find('plugin-a', { limit: 25 });
  expect(page.rows).toHaveLength(25);
  expect(page.next).not.toBeNull();
  for (const row of page.rows) expect(Buffer.byteLength(JSON.stringify(row))).toBeLessThanOrEqual(ASK_ROW_MAX_BYTES);
  expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(16 * 1024);
});

test('even with 128-character ids (the schema’s longest) the first page of 25 stays under 16 KiB', async () => {
  const isolated = await asksRig();
  try {
    await seed(isolated, 25, worst(128));
    const page = await readerOf(isolated).find('plugin-a', { limit: 25 });
    expect(page.rows).toHaveLength(25);
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThanOrEqual(16 * 1024);
  } finally {
    await isolated.dispose();
  }
});
