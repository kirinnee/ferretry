import { afterEach, describe, expect, test } from 'bun:test';
import type { ReactElement } from 'react';
import type { StreamSnapshot } from '../../../contract/index.ts';
import { KeptWords, shownWords } from '../../../app/components/kept-words.tsx';
import type { VoiceStreamHandle } from '../../../app/lib/stream/voice-stream.ts';
import { voiceModeSlots } from '../../../app/lib/voice-mode/slots.tsx';
import { VoiceClientProvider, type VoicePluginClient } from '../../../app/shell-voice.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/** The "Not sent: “…” · Send · Drop" line the machine's kept words come back as. */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NONCE = 'aaaaaaaaaaaaaaaa';
const snapshot = (patch: Partial<StreamSnapshot> = {}): StreamSnapshot => ({
  v: 1,
  state: 'listening',
  nonce: NONCE,
  turn: 2,
  ...patch,
});

const rig = (answer: (route: string, init: unknown) => unknown = () => ({ state: 'sent' })) => {
  const calls: { route: string; params: unknown; body: unknown }[] = [];
  let listener: ((snapshot: StreamSnapshot) => void) | undefined;
  const stream = {
    onSnapshot: (next: (snapshot: StreamSnapshot) => void) => {
      listener = next;
      return () => {
        listener = undefined;
      };
    },
  } as unknown as VoiceStreamHandle;
  const client = {
    call: async (route: string, init?: { params?: unknown; body?: unknown }) => {
      calls.push({ route, params: init?.params, body: init?.body });
      return (await Promise.resolve(answer(route, init))) as never;
    },
  } as unknown as VoicePluginClient;
  const tree = (): ReactElement => (
    <VoiceClientProvider client={client}>
      <KeptWords ferretId="ferret-1" machine="desk" state="listening" stream={stream} end={() => undefined} />
    </VoiceClientProvider>
  );
  return { calls, tree, offer: (s: StreamSnapshot) => interact(() => listener?.(s)) };
};

const q = (selector: string): Element | null => mounted?.container.querySelector(selector) ?? null;
const button = (name: string): HTMLButtonElement =>
  [...(mounted?.container.querySelectorAll('button') ?? [])].find(b => b.textContent === name) as HTMLButtonElement;

describe('the kept-words line', () => {
  test('nothing is drawn until the machine offers words; then "Not sent: “…”" with Send and Drop', async () => {
    const r = rig();
    mounted = await mount(r.tree());
    expect(q('[data-voice-mode-kept]')).toBeNull();
    await r.offer(snapshot({ kept: { streamId: 's1', turn: 1, offset: 0, total: 15, text: 'check the build' } }));
    expect(q('[data-voice-mode-kept]')?.textContent).toContain('Not sent: “check the build”');
    expect(button('Send')).toBeDefined();
    expect(button('Drop')).toBeDefined();
  });

  test('pieces put together: nothing shows until the last piece is in', async () => {
    const r = rig();
    mounted = await mount(r.tree());
    await r.offer(snapshot({ kept: { streamId: 's1', turn: 1, offset: 0, total: 15, text: 'check ' } }));
    expect(q('[data-voice-mode-kept]')).toBeNull();
    await r.offer(snapshot({ kept: { streamId: 's1', turn: 1, offset: 6, total: 15, text: 'the build' } }));
    expect(q('[data-voice-mode-kept]')?.textContent).toContain('check the build');
  });

  test('Send asks the machine for THIS turn and ferret, then the line goes; the words never leave this component', async () => {
    const r = rig();
    mounted = await mount(r.tree());
    await r.offer(snapshot({ kept: { streamId: 's1', turn: 1, offset: 0, total: 5, text: 'hello' } }));
    await interact(() => button('Send').click());
    await interact(() => Promise.resolve());
    expect(r.calls).toEqual([
      {
        route: 'POST /v1/voice/kept/:turn/send',
        params: { turn: '1' },
        body: { ferretId: 'ferret-1', streamId: 's1' },
      },
    ]);
    expect(q('[data-voice-mode-kept]')).toBeNull();
  });

  test('Drop asks the machine to forget them, and the line goes', async () => {
    const r = rig(() => ({ state: 'dropped' }));
    mounted = await mount(r.tree());
    await r.offer(snapshot({ kept: { streamId: 's1', turn: 3, offset: 0, total: 5, text: 'hello' } }));
    await interact(() => button('Drop').click());
    await interact(() => Promise.resolve());
    expect(r.calls.map(c => c.route)).toEqual(['POST /v1/voice/kept/:turn/drop']);
    expect(q('[data-voice-mode-kept]')).toBeNull();
  });

  test('a refused Send says why and KEEPS the words, so a second tap is possible', async () => {
    const r = rig(() => {
      throw Object.assign(new Error('The machine could not hand that message to the ferret.'), { status: 502 });
    });
    mounted = await mount(r.tree());
    await r.offer(snapshot({ kept: { streamId: 's1', turn: 1, offset: 0, total: 5, text: 'hello' } }));
    await interact(() => button('Send').click());
    await interact(() => Promise.resolve());
    expect(q('[data-voice-mode-kept-problem]')?.textContent).toContain('could not hand that message');
    expect(q('[data-voice-mode-kept]')?.textContent).toContain('hello');
  });

  test('a 404 (ten minutes passed, or the machine restarted) clears the line: nothing is left to offer', async () => {
    const r = rig(() => {
      throw Object.assign(new Error('Nothing is kept for that turn any more.'), { status: 404 });
    });
    mounted = await mount(r.tree());
    await r.offer(snapshot({ kept: { streamId: 's1', turn: 1, offset: 0, total: 5, text: 'hello' } }));
    await interact(() => button('Send').click());
    await interact(() => Promise.resolve());
    expect(q('[data-voice-mode-kept]')).toBeNull();
  });

  test('M1: Send names the stream that offered the words, and a "kept_changed" 409 clears the stale line', async () => {
    const r = rig(() => {
      throw Object.assign(new Error('Those words are not the ones that were offered.'), {
        status: 409,
        code: 'kept_changed',
      });
    });
    mounted = await mount(r.tree());
    await r.offer(snapshot({ kept: { streamId: 'streamX', turn: 1, offset: 0, total: 1, text: 'A' } }));
    await interact(() => button('Send').click());
    await interact(() => Promise.resolve());
    expect(r.calls[0]?.body).toEqual({ ferretId: 'ferret-1', streamId: 'streamX' });
    expect(q('[data-voice-mode-kept]')).toBeNull();
  });

  test('a send that is merely in progress (409, another code) keeps the line', async () => {
    const r = rig(() => {
      throw Object.assign(new Error('That message is being sent.'), { status: 409, code: 'send_in_progress' });
    });
    mounted = await mount(r.tree());
    await r.offer(snapshot({ kept: { streamId: 'streamX', turn: 1, offset: 0, total: 1, text: 'A' } }));
    await interact(() => button('Send').click());
    await interact(() => Promise.resolve());
    expect(q('[data-voice-mode-kept]')?.textContent).toContain('A');
  });

  test('a long line is cut for display at a word, with an ellipsis; Send still sends all of it', () => {
    const long = Array.from({ length: 80 }, (_, index) => `word${index}`).join(' ');
    const shown = shownWords(long);
    expect(shown.length).toBeLessThan(long.length);
    expect(shown.endsWith('…')).toBe(true);
    expect(shown.endsWith(' …')).toBe(false);
    expect(shownWords('short')).toBe('short');
  });

  test('the line is registered in the panel’s belowStatus slot, and nowhere else', () => {
    expect(voiceModeSlots.belowStatus.entries().map(entry => entry.id)).toContain('kept-words');
    expect(voiceModeSlots.banner.entries().map(entry => entry.id)).not.toContain('kept-words');
  });
});
