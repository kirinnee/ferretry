import { describe, expect, test } from 'bun:test';
import { wardenClientOf } from '../../app/lib/warden-client.ts';
import { WardenStatusViewSchema } from '../../contract/wire.ts';
import { BaseWardenStatusViewSchema } from '../support/base-warden-status-schema.ts';
import { wardenStatus } from '../support/app/warden.ts';

/**
 * A page opened BEFORE an update meets a newer daemon. Where a page reads an answer strictly, one new field makes it refuse the whole
 * answer until a reload. The Warden's status is read loosely, so `ferretNotices` may be sent to everybody without being asked for.
 */
const notice = {
  id: 'A7',
  ferret: 'zoe',
  title: 'Zoe is waiting on a trust prompt',
  why: 'Open its terminal and choose.',
  since: '2026-07-31T10:00:00.000Z',
};
/** What the daemon sends, through its own schema and over the wire. */
const sent = (): Record<string, unknown> =>
  JSON.parse(
    JSON.stringify(WardenStatusViewSchema.parse(wardenStatus({ ferretNotices: [notice] } as never))),
  ) as Record<string, unknown>;

describe('the status answer and a page from before ferretNotices', () => {
  test('should be taken whole by the old shape, with every field that page knows unchanged', () => {
    const answer = sent();
    expect(answer.ferretNotices).toHaveLength(1);
    const read = BaseWardenStatusViewSchema.safeParse(answer);
    expect(read.success).toBe(true);
    const { ferretNotices: _new, ...known } = answer;
    expect(BaseWardenStatusViewSchema.parse(known)).toMatchObject(known);
    expect(read.data).toMatchObject(known);
  });

  test('should be refused by the same shape read strictly: this test can fail', () => {
    expect(BaseWardenStatusViewSchema.strict().safeParse(sent()).success).toBe(false);
  });

  test('should reach the page as it was sent: the app checks no shape on this read', async () => {
    const answer = { ...sent(), aFieldOfTomorrow: true };
    const client = wardenClientOf({ call: async () => answer } as never);
    expect((await client.status()) as unknown).toEqual(answer);
  });
});
