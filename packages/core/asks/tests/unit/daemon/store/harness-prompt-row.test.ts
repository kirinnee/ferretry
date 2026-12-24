/**
 * A list row says it is a ferret's wait on a harness prompt (`harnessPrompt: true` and `harnessPromptKind`, the card its chat draws), made from the raise key by the ONE
 * rule (`harnessPromptKindOfKey`), so a chat surface that has only rows (the Agenda line) can leave that wait out. Over the REAL
 * store and over the stub that stands in for it.
 */
import { afterAll, expect, test } from 'bun:test';
import { StubAsksV2Store } from '../../../../contract/testing/v2.ts';
import { AskRowSchema, type RaiseInput } from '../../../../contract/v2/index.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

const rigs: AsksRig[] = [];
afterAll(async () => {
  for (const rig of rigs) await rig.dispose();
});

const hash = 'b'.repeat(40);
const task = (title: string): RaiseInput => ({
  kind: 'task',
  title,
  why: 'Answer it in its console window.',
  raisedBy: 'daemon',
});
const KEYS = {
  dialog: `conversation.prompt:p:dialog:${hash}:0123456789abcdef`,
  permission: `conversation.prompt:p:permission:${hash}:fedcba9876543210`,
  question: `conversation.prompt:p:prompt:${hash}:0123456789abcdef`,
  bare: `conversation.prompt:p:dialog:${hash}`,
  warden: 'f.mxkpfrbl-1dcb94eb.warden-dialog:abc123',
  other: 'budget.paid-call-blocked:1',
} as const;

const flagged = (
  rows: readonly {
    readonly title: string;
    readonly harnessPrompt?: true | undefined;
    readonly harnessPromptKind?: 'permission' | 'dialog' | undefined;
    readonly harnessPromptId?: string | undefined;
  }[],
) =>
  Object.fromEntries(
    rows.map(row => [
      row.title,
      row.harnessPrompt === true ? `true:${row.harnessPromptKind}:${row.harnessPromptId}` : undefined,
    ]),
  );

test('the real store flags a dialog or permission wait, and no other ask', async () => {
  const rig = await asksRig({});
  rigs.push(rig);
  const view = rig.service().view('conversation');
  for (const [name, key] of Object.entries(KEYS))
    await view.raise(task(name), { requestId: `r-${name}`, raiseKey: key, mode: 'standing' });
  await view.raise(task('plain'), { requestId: 'r-plain' });

  const page = await view.find({ state: ['open'] });

  expect(flagged(page.rows)).toEqual({
    dialog: 'true:dialog:0123456789abcdef',
    permission: 'true:permission:fedcba9876543210',
    question: undefined,
    bare: 'true:dialog:undefined',
    warden: 'true:dialog:abc123',
    other: undefined,
    plain: undefined,
  });
  for (const row of page.rows) expect(AskRowSchema.safeParse(row).success).toBe(true);
});

test('the stub flags them the same way', async () => {
  const view = new StubAsksV2Store().view('conversation');
  for (const [name, key] of Object.entries(KEYS))
    await view.raise(task(name), { requestId: `r-${name}`, raiseKey: key, mode: 'standing' });

  const page = await view.find({ state: ['open'] });

  expect(flagged(page.rows)).toEqual({
    dialog: 'true:dialog:0123456789abcdef',
    permission: 'true:permission:fedcba9876543210',
    question: undefined,
    bare: 'true:dialog:undefined',
    warden: 'true:dialog:abc123',
    other: undefined,
  });
});
