/** A ferret's own Requests stand between the messages of its chat, in the order they were raised, and a Request that is over is one quiet line. */
import { afterEach, expect, test } from 'bun:test';
import type { FerretRequest } from '@ferretry/core-asks/contract/v2';
import { ensureDom, mount, type Mounted } from '@ferretry/app/testing';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';

ensureDom();
let view: Mounted | undefined;
afterEach(async () => {
  try {
    await view?.unmount();
  } finally {
    view = undefined;
  }
});

const START = Date.parse('2026-12-28T10:00:00.000Z');
const minute = (n: number): number => START + n * 60_000;
const said = (id: string, at: number): TranscriptEntry => ({
  id,
  kind: 'user',
  text: `Invented ${id}`,
  records: [id],
  at: minute(at),
});
const over = (n: number, at: number): FerretRequest => ({
  id: `A${String(n)}` as FerretRequest['id'],
  title: `Ask ${String(n)}`,
  at: new Date(minute(at)).toISOString() as FerretRequest['at'],
  state: 'ended',
  ended: { said: 'no', at: new Date(minute(at + 1)).toISOString() as FerretRequest['at'] },
});

test('a Request that is over lies after the message that was last there when it was raised, as one line with no button', async () => {
  view = await mount(
    <Transcript
      daemonId="d"
      entries={[said('a', 1), said('b', 5), said('c', 9)]}
      requests={{ rows: { requests: [over(1, 6)], more: false }, refresh: () => undefined }}
      sessionId="s"
    />,
  );
  const lines = [...view.container.querySelectorAll('[data-chat-request]')];
  expect(lines).toHaveLength(1);
  expect(lines[0]?.textContent).toContain('Ask 1');
  expect(lines[0]?.textContent).toContain('Not allowed');
  expect(lines[0]?.querySelector('button')).toBeNull();
  // The row right above it is the message that was last there when it was raised.
  expect(lines[0]?.previousElementSibling?.textContent).toContain('Invented b');
  // And the next message that came after it follows it.
  expect(lines[0]?.nextElementSibling?.textContent).toContain('Invented c');
});

test('with no read yet, or none to draw, the chat is as it was', async () => {
  view = await mount(<Transcript daemonId="d" entries={[said('a', 1)]} sessionId="s" />);
  expect(view.container.querySelector('[data-chat-request]')).toBeNull();
});
