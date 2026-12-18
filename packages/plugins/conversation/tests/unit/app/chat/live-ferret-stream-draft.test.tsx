import { describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useLiveFerretStream } from '../../../../app/chat/live-ferret-stream.ts';
import type { HeldDraft } from '../../../../app/chat/reply-draft.ts';

/** The chat's stream asks for draft frames and applies them: pieces by offset, ends dated, drops clear it. */

interface Handlers {
  onFrame: (data: string | Uint8Array) => void;
  onClose: (reason: unknown, code?: number) => void;
}
const at = '2026-12-17T12:00:00.000Z';
const frame = (draft: Record<string, unknown>, sessionId = 'F1'): string =>
  JSON.stringify({ kind: 'draft', draft: { sessionId, id: 'd1', at, ...draft } });

function setup() {
  const opened: { key: string; query: Record<string, unknown>; handlers: Handlers }[] = [];
  const client = {
    socket: (key: string, _params: unknown, handlers: Handlers, query: Record<string, unknown>) => {
      opened.push({ key, query, handlers });
      return { close: () => {} };
    },
  } as unknown as PluginClient;
  const heard: (HeldDraft | null)[] = [];
  function Chat() {
    useLiveFerretStream(
      client,
      'F1',
      () => {},
      draft => heard.push(draft),
    );
    return <p data-testid="chat">chat</p>;
  }
  return { opened, heard, Chat };
}

describe('the chat stream and reply drafts', () => {
  it('asks for draft frames beside live and transcript, and starts with no draft', async () => {
    const { opened, heard, Chat } = setup();
    const view = await mount(<Chat />);
    try {
      expect(opened).toHaveLength(1);
      expect(opened[0]?.query).toMatchObject({ sessionId: 'F1', live: '1', transcript: '1', draft: '1' });
      expect(heard).toEqual([null]);
    } finally {
      await view.unmount();
    }
  });

  it('holds the draft by applying pieces, ignores what cannot apply, another ferret, and a bad frame', async () => {
    const { opened, heard, Chat } = setup();
    const view = await mount(<Chat />);
    try {
      const { onFrame } = (opened[0] as { handlers: Handlers }).handlers;
      await interact(() => {
        onFrame(frame({ from: 0, text: 'Hello' }));
        onFrame(frame({ from: 5, text: ', world' }));
        onFrame(frame({ from: 99, text: 'missed' }));
        onFrame(frame({ from: 0, text: 'x' }, 'OTHER'));
        onFrame(frame({ from: 'bad', text: 'x' }));
        onFrame(new Uint8Array([1]));
      });
      expect(heard.at(-1)).toEqual({ id: 'd1', text: 'Hello, world' });
      expect(heard).toHaveLength(3);
      await interact(() => onFrame(frame({ end: true })));
      expect(heard.at(-1)).toMatchObject({ id: 'd1', text: 'Hello, world', ended: true });
    } finally {
      await view.unmount();
    }
  });

  it('clears the draft when the stream drops (a new stream starts every draft over)', async () => {
    const { opened, heard, Chat } = setup();
    const view = await mount(<Chat />);
    try {
      const { onFrame, onClose } = (opened[0] as { handlers: Handlers }).handlers;
      await interact(() => onFrame(frame({ from: 0, text: 'Hello' })));
      await interact(() => onClose('lost', 1006));
      expect(heard.at(-1)).toBeNull();
    } finally {
      await view.unmount();
    }
  });
});
