/**
 * A PICTURE IN A QUEUED MESSAGE IS A PICTURE — this must never break again.
 *
 * The queue page draws the owner's queued messages and offers Edit. A queued message that carries a file names it in a
 * list under the words (`Attached files — open them from these paths:`), so the row must draw the words and the file,
 * never the path; Edit shows only the words and puts the list back unchanged when it saves, so no edit ever loses a file;
 * a text that only LOOKS like the list is words, edited as words. The first moment (a message only this device holds) draws
 * its picture from the ids the outbox already has, so nothing jumps when the machine's own record comes.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import type { ReactTestInstance, ReactTestRenderer } from 'react-test-renderer';
import { ensureDom, render, run, runAsync } from '@ferretry/app/testing';
import { QueueEditRequestSchema } from '@ferretry/core-mailbox/contract';
import { readOwnMessageFiles } from '../../../../app/chat/own-message-files.ts';
import { QueuePageView, type QueueRowHandlers } from '../../../../app/queue/queue-page.tsx';
import { outboxRowOf, type QueueGroup, queueRowOf } from '../../../../app/queue/queue-view.ts';

ensureDom();

let mounted: ReactTestRenderer | undefined;
afterEach(() => {
  mounted?.unmount();
  mounted = undefined;
});

const LIST = '\n\nAttached files — open them from these paths:\n';
const own = (id: string, name: string, mime = 'image/png') =>
  `- /home/owner/.ferretry/state/sessions/s1/attachments/${id}/${name} (${mime})`;
const WITH_PICTURE = `Check the invented button${LIST}${own('att_1', 'invented.png')}`;

const queued = (id: string, text: string, attachmentIds: readonly string[]) =>
  queueRowOf('d1', 's1', 'Casen', {
    id,
    sender: 'human',
    text,
    state: 'queued',
    enqueuedAt: '2026-10-30T10:00:01.000Z',
    revision: 1,
    attachmentIds,
  } as never);

const group = (rows: QueueGroup['rows']): QueueGroup => ({
  key: 'd1/s1',
  daemonId: 'd1',
  machine: 'Laptop',
  ferretId: 's1',
  ferret: 'Casen',
  rows,
});

const handlers = (log: string[]): QueueRowHandlers => ({
  // What the machine stores is the schema's answer: it trims an edited text (QueueEditRequestSchema), so every Save goes through it.
  edit: async (row, text) => {
    log.push(`${row.id}\u0000${QueueEditRequestSchema.parse({ text }).text}`);
  },
  cancel: async () => undefined,
});

const view = (rows: QueueGroup['rows'], log: string[] = []) => {
  mounted = render(
    <QueuePageView
      groups={[group(rows)]}
      handlers={handlers(log)}
      loading={false}
      onOpenFerret={() => undefined}
      showMachine={false}
      title="Queue — Casen"
    />,
  );
  return mounted.root;
};

const text = (node: ReactTestInstance): string =>
  node.children.map(child => (typeof child === 'string' ? child : text(child))).join('');
const buttons = (root: ReactTestInstance, label: string) => root.findAll(n => n.type === 'button' && text(n) === label);
const rowOf = (root: ReactTestInstance, id: string) => root.findByProps({ 'data-queue-row': id });
const pictures = (node: ReactTestInstance) => node.findAll(n => n.props.className === 'fy-handoff-files');

describe('a picture in a queued message is a picture', () => {
  test('the row draws the words and the picture, never the list or a path', () => {
    const root = view([queued('q1', WITH_PICTURE, ['att_1'])]);
    const row = rowOf(root, 'q1');
    const shown = text(row);
    expect(shown).toContain('Check the invented button');
    expect(shown).not.toContain('Attached files');
    expect(shown).not.toContain('/sessions/');
    expect(pictures(row).length).toBeGreaterThan(0);
  });

  test('a send record with an EMPTY list of ids takes the rule for no record: the path is this ferret’s own', () => {
    const row = rowOf(view([queued('q1', WITH_PICTURE, [])]), 'q1');
    expect(text(row)).not.toContain('/sessions/');
    expect(pictures(row).length).toBeGreaterThan(0);
  });

  test('Edit shows only the words, and saving puts the list back unchanged: no edit loses a file', async () => {
    const log: string[] = [];
    const root = view([queued('q1', WITH_PICTURE, ['att_1'])], log);
    run(() => buttons(rowOf(root, 'q1'), 'Edit')[0]?.props.onClick());
    const box = () => rowOf(root, 'q1').findByType('textarea');
    expect(box().props.value).toBe('Check the invented button');
    run(() => box().props.onChange({ target: { value: '  Check the other button  ' } }));
    await runAsync(async () => buttons(rowOf(root, 'q1'), 'Save')[0]?.props.onClick());
    expect(log).toEqual([`q1\u0000Check the other button${LIST}${own('att_1', 'invented.png')}`]);
  });

  test('an edit to empty words with a file still sends the file', async () => {
    const log: string[] = [];
    const root = view([queued('q1', WITH_PICTURE, ['att_1'])], log);
    run(() => buttons(rowOf(root, 'q1'), 'Edit')[0]?.props.onClick());
    run(() =>
      rowOf(root, 'q1')
        .findByType('textarea')
        .props.onChange({ target: { value: '   ' } }),
    );
    expect(buttons(rowOf(root, 'q1'), 'Save')[0]?.props.disabled).toBe(false);
    await runAsync(async () => buttons(rowOf(root, 'q1'), 'Save')[0]?.props.onClick());
    expect(log).toEqual([`q1\u0000${LIST.trimStart()}${own('att_1', 'invented.png')}`]);
  });

  test('a text that only LOOKS like the list is words: shown whole, edited as words, nothing added', async () => {
    const lookalike = `See this${LIST}- /tmp/screens/shot.png (image/png)`;
    const log: string[] = [];
    const root = view([queued('q1', lookalike, [])], log);
    expect(text(rowOf(root, 'q1'))).toContain('/tmp/screens/shot.png');
    expect(pictures(rowOf(root, 'q1'))).toHaveLength(0);
    run(() => buttons(rowOf(root, 'q1'), 'Edit')[0]?.props.onClick());
    const box = () => rowOf(root, 'q1').findByType('textarea');
    expect(box().props.value).toBe(lookalike);
    run(() => box().props.onChange({ target: { value: 'plain words now' } }));
    await runAsync(async () => buttons(rowOf(root, 'q1'), 'Save')[0]?.props.onClick());
    expect(log).toEqual(['q1\u0000plain words now']);
  });

  test('the first moment: a message only this device holds draws its picture from the ids the outbox has', () => {
    const entry = {
      id: 'o1',
      format: 1,
      daemonId: 'd1',
      ferretId: 's1',
      message: 'thank you',
      attachmentIds: ['att_1'],
      uploaded: [{ id: 'att_1', name: 'invented.png', type: 'image/png' }],
      files: [],
      now: false,
      createdAt: '2026-10-30T10:00:05.000Z',
      seq: 1,
    };
    const row = rowOf(view([outboxRowOf('Casen', entry as never)]), 'o1');
    expect(text(row)).toContain('thank you');
    expect(pictures(row).length).toBeGreaterThan(0);
  });

  test('words out, then words in again: the machine trims the list alone, and the list is still a list', async () => {
    // First edit: empty the words. The machine stores the trimmed text, "Attached files …" with no blank line before it.
    const log: string[] = [];
    const first = view([queued('q1', WITH_PICTURE, ['att_1'])], log);
    run(() => buttons(rowOf(first, 'q1'), 'Edit')[0]?.props.onClick());
    run(() =>
      rowOf(first, 'q1')
        .findByType('textarea')
        .props.onChange({ target: { value: '' } }),
    );
    await runAsync(async () => buttons(rowOf(first, 'q1'), 'Save')[0]?.props.onClick());
    const stored = (log[0] ?? '').split('\u0000')[1] ?? '';
    expect(stored.startsWith('Attached files')).toBe(true);
    mounted?.unmount();
    // Second edit, of what the machine kept: words again.
    const root = view([queued('q1', stored, ['att_1'])], log);
    const row = rowOf(root, 'q1');
    expect(text(row)).not.toContain('Attached files');
    expect(pictures(row).length).toBeGreaterThan(0);
    run(() => buttons(row, 'Edit')[0]?.props.onClick());
    run(() =>
      rowOf(root, 'q1')
        .findByType('textarea')
        .props.onChange({ target: { value: 'look here' } }),
    );
    await runAsync(async () => buttons(rowOf(root, 'q1'), 'Save')[0]?.props.onClick());
    const again = (log[1] ?? '').split('\u0000')[1] ?? '';
    expect(again).toBe(`look here${LIST}${own('att_1', 'invented.png')}`);
    // Read back, it is the words and one file: not a glued line with a path.
    const read = readOwnMessageFiles(again, { ferretId: 's1', attachmentIds: ['att_1'] });
    expect(read?.message).toBe('look here');
    expect(read?.attachments).toHaveLength(1);
  });

  test('long words fold behind Show more, and the files stand under the fold, always whole', () => {
    const long = Array.from({ length: 40 }, (_, line) => `line ${line} of the invented words`).join('\n');
    const root = view([queued('q1', `${long}${LIST}${own('att_1', 'invented.png')}`, ['att_1'])]);
    const row = rowOf(root, 'q1');
    expect(row.findAllByProps({ 'data-queue-clamped': '' }).length).toBeGreaterThan(0);
    const folded = row.findByProps({ 'data-queue-body': '' });
    expect(pictures(folded)).toHaveLength(0);
    expect(pictures(row).length).toBeGreaterThan(0);
  });
});

describe('the very first frame on the queue page', () => {
  test('a message whose picture is not uploaded yet draws the picture from its own bytes', async () => {
    const original = URL.createObjectURL;
    URL.createObjectURL = () => 'blob:test/first-frame';
    URL.revokeObjectURL = () => undefined;
    try {
      const entry = {
        id: 'o1',
        format: 1,
        daemonId: 'd1',
        ferretId: 's1',
        message: 'thank you',
        attachmentIds: [],
        files: [{ name: 'invented.png', type: 'image/png', blob: new Blob(['png'], { type: 'image/png' }) }],
        now: false,
        createdAt: '2026-10-30T10:00:05.000Z',
        seq: 1,
      };
      const row = rowOf(view([outboxRowOf('Casen', entry as never)]), 'o1');
      await runAsync(async () => undefined);
      expect(text(row)).toContain('thank you');
      expect(pictures(row).length).toBeGreaterThan(0);
    } finally {
      URL.createObjectURL = original;
    }
  });
});
