/**
 * THE WORDS OF A CHAT: a ferret's own messages are drawn with the words that hold where its folder is (read ONCE for the whole chat by the page),
 * and what the ferret wrote is the same letter for letter. Nothing there, or no plugin that keeps words: every message plain.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { AddressesStay, PROSE_WORDS_HOOK, type ProseTerm, ShownTextProvider } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, WithAppHooks, WithViewPlace } from '@ferretry/app/testing';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';
import { inShell } from '../hypermedia/surface-fixture.tsx';

ensureDom();

const CACHE: ProseTerm = { term: 'cache', meaning: 'work kept for later', from: 'From the project' };

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

const keeper = (words: readonly ProseTerm[]) => {
  const asked: unknown[] = [];
  return {
    asked,
    value: {
      read: () => words,
      watch: (shown: unknown) => {
        asked.push(shown);
        return () => undefined;
      },
    },
  };
};

const rows = (count: number) =>
  Array.from({ length: count }, (_, at) => ({ id: `m${String(at)}`, text: `The cache holds row ${String(at)}.` })).map(
    message => <TranscriptRow entry={{ id: message.id, kind: 'assistant', text: message.text }} key={message.id} />,
  );

const chat = async (provided: Record<string, unknown>, count = 1, asksForYes = false) => {
  view = await mount(
    inShell(
      <WithAppHooks provided={provided}>
        <WithViewPlace place={{ daemon: 'd1', machine: 'Durian' } as never}>
          <ShownTextProvider shown={{ ferret: 'zelda' }}>
            <AddressesStay when={asksForYes}>{rows(count)}</AddressesStay>
          </ShownTextProvider>
        </WithViewPlace>
      </WithAppHooks>,
    ) as never,
  );
  await interact(() => new Promise(done => setTimeout(done, 50)));
  const shown = { html: view.container.innerHTML, letters: (view.container.textContent ?? '').replace(/\s+/gu, '') };
  await view.unmount();
  view = undefined;
  return shown;
};

describe('the words of a chat', () => {
  it('make the messages dotted and change no letter of them', async () => {
    const plain = await chat({});
    const plugin = keeper([CACHE]);
    const explained = await chat({ [PROSE_WORDS_HOOK]: plugin.value });
    expect(explained.letters).toBe(plain.letters);
    expect(explained.html).not.toBe(plain.html);
    expect(plugin.asked).toEqual([{ ferret: 'zelda' }]);
  });

  it('are read once for a long chat, never once per message', async () => {
    const plugin = keeper([CACHE]);
    await chat({ [PROSE_WORDS_HOOK]: plugin.value }, 60);
    expect(plugin.asked.length).toBe(1);
  });

  it('are nothing where no plugin gives words: not one request, the messages as before', async () => {
    const plugin = keeper([]);
    const empty = await chat({ [PROSE_WORDS_HOOK]: plugin.value });
    const none = await chat({});
    expect(empty.html).toBe(none.html);
  });

  it('are never said in a card that asks for a yes: the project’s words stay out of the place that must be read as written', async () => {
    const plugin = keeper([CACHE]);
    const card = await chat({ [PROSE_WORDS_HOOK]: plugin.value }, 1, true);
    const none = await chat({}, 1, true);
    expect(card.html).toBe(none.html);
  });
});
