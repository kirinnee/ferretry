/**
 * THE ARROW OVER AN ITEM (Kirin, 2026-12-26: "the send button of the composer covers it"): it sends the item's fields, the typed words and the files
 * in one press. Awake with one field filled and an empty box; asleep with nothing at all; Enter never sends a form nobody touched.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  composerQuoteTarget,
  publishRequestFeed,
  type RequestCard,
  RequestAlongProvider,
  RequestHere,
  STOOD_STILL,
  useComposerDraft,
  writeMdComposePref,
} from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, must, WithSlotPanels } from '@ferretry/app/testing';
import { extrasOf } from '../../../../app/composer/answer-extras.ts';
import type { FormFields } from '../../../../app/composer/app-draft-note.tsx';
import { forgetAttachmentShelves } from '../../../../app/composer/attachment-shelf.ts';
import { Composer } from '../../../../app/composer/composer.tsx';
import { DaemonDraftStore, type DraftStorage } from '../../../../app/composer/drafts.ts';
import type { PendingAttachment } from '../../../../app/composer/pending-attachments.tsx';
import { type AboutItem, clientAbout, daemonConnection, daemonFerretScope } from '../../../../app/composer/seam.ts';
import { withClient } from '../../../support/app/composer-host.tsx';

ensureDom();

class MemoryStorage implements DraftStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const daemon = daemonConnection('d-extras');
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  forgetAttachmentShelves();
  writeMdComposePref('on');
});

const ID = 'att_0123456789abcdef0123456789abcdef';
const scene = async (formFields: FormFields | undefined, about?: AboutItem, arrowAnswers = true) => {
  writeMdComposePref('off');
  let answered = 0;
  const messages: unknown[] = [];
  const api = {
    send: async (_ferret: string, request: unknown) => {
      messages.push(request);
      return {} as never;
    },
  };
  mounted = await mount(
    withClient(
      <Composer
        api={
          about === undefined
            ? api
            : clientAbout(
                api,
                () => [],
                () => about,
              )
        }
        daemon={daemon}
        draftSlot="A5"
        draftStore={new DaemonDraftStore(new MemoryStorage())}
        ferretId="zoe"
        formFields={formFields}
        {...(arrowAnswers ? { onFormSend: () => (answered += 1) } : {})}
        uploadAttachment={async file =>
          ({
            id: ID,
            filename: file.name,
            mime: file.type,
            size: file.size,
            createdAt: '2026-12-26T00:00:00.000Z',
          }) as never
        }
      />,
    ),
  );
  const { container } = mounted;
  const arrow = () => must(container.querySelector<HTMLButtonElement>('[data-composer-send]'), 'the arrow');
  const enter = async () =>
    await interact(() =>
      must(container.querySelector('textarea'), 'the box').dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Enter', ctrlKey: true, bubbles: true, cancelable: true }),
      ),
    );
  return {
    container,
    arrow,
    enter,
    answered: () => answered,
    messages,
    target: () => must(composerQuoteTarget(daemonFerretScope(daemon, 'zoe', 'A5')), 'the box as others reach it'),
  };
};

const write = async (s: Awaited<ReturnType<typeof scene>>, words: string) => {
  const box = must(s.container.querySelector('textarea'), 'the box');
  await interact(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box, words);
    box.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

describe('the arrow over an item with fields', () => {
  test('asleep with no field, no word and no file; a press and Enter send nothing', async () => {
    const s = await scene('empty');
    expect(s.arrow().disabled).toBe(true);
    await s.enter();
    expect(s.answered()).toBe(0);
  });

  test('one field filled: awake over an empty box, and a press or Enter answers once, never as a message', async () => {
    const s = await scene('filled');
    expect(s.arrow().disabled).toBe(false);
    await interact(() => s.arrow().click());
    expect(s.answered()).toBe(1);
    await s.enter();
    expect(s.answered()).toBe(2);
    expect(s.messages).toEqual([]);
  });

  test('filled from before and untouched: a press sends it, Enter in the empty box does not', async () => {
    const s = await scene('before');
    await s.enter();
    expect(s.answered()).toBe(0);
    expect(s.arrow().disabled).toBe(false);
    await interact(() => s.arrow().click());
    expect(s.answered()).toBe(1);
  });
});

describe('what stands beside the words', () => {
  test('a file is said by its token and leaves the box with the answer', async () => {
    const s = await scene('empty');
    const input = must([...s.container.querySelectorAll<HTMLInputElement>('input[type="file"]')].at(-1), 'the picker');
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [new File(['x'], 'bed.png', { type: 'image/png' })],
    });
    await interact(() => input.dispatchEvent(new Event('change', { bubbles: true })));
    await interact(async () => await new Promise(resolve => setTimeout(resolve, 20)));
    expect(s.target().holdsMore?.()).toBe(true);
    expect(s.target().extras?.()).toEqual({ words: 'File: %attachment:0123456789/picture-1-bed.png' });
    await interact(() => s.target().clearExtras?.());
    expect(s.target().holdsMore?.()).toBe(false);
  });

  const entry = (over: Partial<PendingAttachment>): PendingAttachment => ({
    localId: 'l1',
    file: new File([], 'bed.png'),
    status: 'ready',
    ...over,
  });
  test('one still on its way, one that failed and a place not found yet each hold the answer with a sentence; another device’s file goes', () => {
    expect(extrasOf([entry({ status: 'uploading' })], null)).toEqual({
      wait: 'A file is still uploading. Send again in a moment.',
    });
    expect(extrasOf([entry({ status: 'failed' })], null)).toHaveProperty('wait');
    expect(extrasOf([], { kind: 'locating' })).toHaveProperty('wait');
    expect(
      extrasOf([entry({ localId: `shared:${ID}` }), entry({ localId: `shared:${ID.replace('0', '9')}` })], null),
    ).toEqual({
      words: 'Files: %attachment:0123456789/bed.png %attachment:9123456789/bed.png',
    });
  });

  test('words put into the box from outside can be taken out with one press, until they are edited', async () => {
    const s = await scene('empty');
    await interact(() =>
      s.target().replaceDraft('Which seeds?\nBasil', {
        focus: false,
        note: 'From an earlier question, not sent yet.',
        takeOut: 'Take it out',
      }),
    );
    expect(s.target().draft()).toContain('Basil');
    await interact(() =>
      must(s.container.querySelector<HTMLElement>('[data-composer-take-out]'), 'the way out').click(),
    );
    expect(s.target().draft()).toBe('');
    expect(s.container.querySelector('[data-composer-app-note]')).toBeNull();
  });

  test('said again over words that already stand there, the way out puts back what stood there before them', async () => {
    const s = await scene('empty');
    const line = { focus: false, note: 'From an earlier question, not sent yet.', takeOut: 'Take it out' };
    await interact(() => s.target().replaceDraft('Hello\n\nWhich seeds?\nBasil', { focus: false }));
    await interact(() => s.target().replaceDraft('Hello\n\nWhich seeds?\nBasil', { ...line, before: 'Hello' }));
    await interact(() =>
      must(s.container.querySelector<HTMLElement>('[data-composer-take-out]'), 'the way out').click(),
    );
    expect(s.target().draft()).toBe('Hello');
  });
});

describe('the words that go with an answer he presses', () => {
  const ITEM: AboutItem = {
    item: {
      id: 'A5',
      title: 'The seed bed',
      questions: [
        {
          question: 'May I dig it?',
          choices: [
            { id: 'approve', label: 'Approve' },
            { id: 'not-now', label: 'Not now' },
          ],
        },
      ],
    },
    needsPress: true,
  };
  const textOf = (message: unknown): string => (message as { readonly message: string }).message;

  test('stay in the box until the answer counted, then go once, and say what he pressed', async () => {
    const s = await scene(undefined, ITEM);
    await write(s, 'only the left side');
    const follow = must(s.target().messageWith?.({ choice: 'approve' }), 'the message');
    expect([s.messages, s.target().draft()]).toEqual([[], 'only the left side']);
    await interact(() => follow());
    expect(s.messages.map(textOf)).toEqual([
      'The owner wrote about ^A5 (The seed bed):\nonly the left side\n\nWhat you asked: May I dig it?\nThe choices: Approve (picked) | Not now',
    ]);
    expect(s.target().draft()).toBe('');
    await interact(() => follow());
    expect(s.messages).toHaveLength(1);
  });

  test('sent by himself while the answer was on its way they do not go again, and what he wrote since stays', async () => {
    // Only a press counts there, so the arrow sends a message.
    const s = await scene(undefined, ITEM, false);
    await write(s, 'ok');
    const follow = must(s.target().messageWith?.({ choice: 'approve' }), 'the message');
    await interact(() => s.arrow().click());
    expect([s.messages.length, s.target().draft()]).toEqual([1, '']);
    await write(s, 'ok, and look at the gate');
    await interact(() => follow());
    expect(s.messages.map(message => textOf(message).split('\n')[1])).toEqual(['ok']);
    expect(s.target().draft()).toBe('ok, and look at the gate');
  });

  test('changed by himself while the answer was on its way they stay in the box', async () => {
    const s = await scene(undefined, ITEM);
    await write(s, 'only the left side');
    const follow = must(s.target().messageWith?.({ choice: 'approve' }), 'the message');
    await write(s, 'only the right side');
    await interact(() => follow());
    expect([s.messages, s.target().draft()]).toEqual([[], 'only the right side']);
  });

  test('from the chat of another ferret: they go, and what he wrote behind them still stands in the first one', async () => {
    writeMdComposePref('off');
    const messages: { readonly ferret: string; readonly text: string }[] = [];
    const store = new DaemonDraftStore(new MemoryStorage());
    const api = {
      send: async (ferret: string, request: unknown) => {
        messages.push({ ferret, text: textOf(request) });
        return {} as never;
      },
    };
    const chatOf = (ferret: string) =>
      withClient(<Composer api={api} daemon={daemon} draftStore={store} ferretId={ferret} />);
    const box = () => must(mounted?.container.querySelector('textarea'), 'the box');
    const type = async (words: string) =>
      await interact(() => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box(), words);
        box().dispatchEvent(new Event('input', { bubbles: true }));
      });
    mounted = await mount(chatOf('zoe'));
    await type('the long words');
    const target = must(composerQuoteTarget(daemonFerretScope(daemon, 'zoe')), 'the box');
    const follow = must(target.messageWith?.({ choice: 'approve' }), 'the message');
    await type('the long words\nand a new sentence');
    await mounted.render(chatOf('noa'));
    await type('to noa');
    await interact(() => follow());
    await interact(async () => await new Promise(resolve => setTimeout(resolve, 20)));
    expect(messages.map(({ ferret, text }) => [ferret, text.includes('the long words')])).toEqual([['zoe', true]]);
    expect(box().value).toBe('to noa');
    await mounted.render(chatOf('zoe'));
    expect(box().value).toBe('and a new sentence');
  });

  test('stay where they are when it was refused, and what he wrote meanwhile is kept', async () => {
    const s = await scene(undefined, ITEM);
    await write(s, 'only the left side');
    must(s.target().messageWith?.({}), 'the message');
    await write(s, 'only the left side, please');
    expect([s.messages, s.target().draft()]).toEqual([[], 'only the left side, please']);
  });

  test('go too when he has left the page by then', async () => {
    const s = await scene(undefined, ITEM);
    await write(s, 'only the left side');
    const follow = must(s.target().messageWith?.({ choice: 'approve' }), 'the message');
    await mounted?.unmount();
    mounted = null;
    await interact(() => follow());
    expect(s.messages.map(textOf)).toEqual([expect.stringContaining('only the left side')]);
  });

  test('are nothing where nothing stands in the box', async () => {
    const s = await scene(undefined, ITEM);
    expect(s.target().messageWith?.({ choice: 'approve' })).toBeUndefined();
  });
});

describe('when the words in the box were begun', () => {
  test('is the first letter typed here, and stays that while he goes on or mends it', async () => {
    const s = await scene(undefined);
    expect(s.target().begunAt?.()).toBeUndefined();
    const before = performance.now(); // not-a-budget: the moment before the first letter, to compare with
    await write(s, 'y');
    const begun = must(s.target().begunAt?.(), 'a time');
    expect(begun).toBeGreaterThanOrEqual(before);
    await write(s, 'yes');
    await write(s, 'Yes, please');
    expect(s.target().begunAt?.()).toBe(begun);
    await write(s, '');
    expect(s.target().begunAt?.(), 'the box was emptied').toBeUndefined();
    await write(s, 'n');
    expect(must(s.target().begunAt?.(), 'a time')).toBeGreaterThan(begun);
  });

  test('is the start of the recording for the first words spoken into the empty box; not known where the tool does not say it', async () => {
    writeMdComposePref('off');
    let begunAt: number | undefined;
    const Mic = () => {
      const box = useComposerDraft();
      return (
        <button data-mic="" onClick={() => box?.onDraftChange({ text: 'the ferns', caret: 9, begunAt })} type="button">
          mic
        </button>
      );
    };
    mounted = await mount(
      withClient(
        <WithSlotPanels slots={{ 'composer.tools': [{ plugin: 'voice', id: 'dictation', view: () => <Mic /> }] }}>
          <Composer
            api={{ send: async () => ({}) as never }}
            daemon={daemon}
            draftStore={new DaemonDraftStore(new MemoryStorage())}
            ferretId="zoe"
          />
        </WithSlotPanels>,
      ),
    );
    const target = () => must(composerQuoteTarget(daemonFerretScope(daemon, 'zoe')), 'the box');
    expect(target().begunAt?.()).toBeUndefined();
    const speak = async () =>
      await interact(() => must(mounted?.container.querySelector<HTMLElement>('[data-mic]'), 'the mic').click());
    await speak();
    expect([target().draft(), target().begunAt?.()]).toEqual(['the ferns', undefined]);
    await interact(() => target().replaceDraft(''));
    begunAt = 12.5;
    await speak();
    expect(target().begunAt?.()).toBe(12.5);
  });

  test('is not known for words that somebody else put there, nor while a file stood in the box first', async () => {
    const s = await scene(undefined);
    await interact(() => s.target().replaceDraft('yes'));
    expect(s.target().begunAt?.()).toBeUndefined();
    await write(s, 'yes, do it');
    expect(s.target().begunAt?.(), 'he goes on with them').toBeUndefined();
    await write(s, '');
    const input = must([...s.container.querySelectorAll<HTMLInputElement>('input[type="file"]')].at(-1), 'the picker');
    Object.defineProperty(input, 'files', {
      configurable: true,
      value: [new File(['x'], 'bed.png', { type: 'image/png' })],
    });
    await interact(() => input.dispatchEvent(new Event('change', { bubbles: true })));
    await interact(async () => await new Promise(resolve => setTimeout(resolve, 20)));
    await write(s, 'this one');
    expect(s.target().begunAt?.()).toBeUndefined();
  });
});

describe('a press on a Request, over the real box', () => {
  const REQUEST_DAEMON = 'd-extras';
  type Ending = 'taken' | 'refused' | 'elsewhere';
  const card = (ending: Ending) =>
    ({
      key: 'r1',
      ask: 'A9',
      pending: true,
      anywhere: true,
      raisedAt: '2026-12-30T10:00:00.000Z',
      version: '1',
      title: 'Zoe wants to change a setting',
      render: ({ onDone, onTaken }: { onDone: () => void; onTaken?: () => void }) => (
        <button
          data-request-no=""
          onClick={() => {
            // The machine took his press; the press was refused; or another device had decided and the card only goes away.
            if (ending === 'taken') onTaken?.();
            if (ending !== 'refused') onDone();
          }}
          type="button"
        >
          No
        </button>
      ),
    }) as unknown as RequestCard;

  const stage = async (ending: Ending) => {
    writeMdComposePref('off');
    STOOD_STILL.ms = 0;
    const messages: string[] = [];
    publishRequestFeed(REQUEST_DAEMON, { cards: [card(ending)], reading: 0, failed: 0, read: () => undefined });
    mounted = await mount(
      withClient(
        <RequestAlongProvider
          along={choice => composerQuoteTarget(daemonFerretScope(daemon, 'zoe'))?.messageWith?.({ choice })}
        >
          <RequestHere ask="A9" daemon={REQUEST_DAEMON} surface="chat" />
          <Composer
            api={{
              send: async (_ferret: string, request: unknown) => {
                messages.push((request as { readonly message: string }).message);
                return {} as never;
              },
            }}
            daemon={daemon}
            draftStore={new DaemonDraftStore(new MemoryStorage())}
            ferretId="zoe"
          />
        </RequestAlongProvider>,
      ),
    );
    const box = must(mounted.container.querySelector('textarea'), 'the box');
    await interact(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
        box,
        'but keep the grey footer',
      );
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await interact(async () => await new Promise(resolve => setTimeout(resolve, 30)));
    const press = async () => {
      await interact(() => must(mounted?.container.querySelector<HTMLElement>('[data-request-no]'), 'No').click());
      await interact(async () => await new Promise(resolve => setTimeout(resolve, 30)));
    };
    return { messages, box, press };
  };

  afterEach(() => {
    publishRequestFeed(REQUEST_DAEMON, undefined);
    STOOD_STILL.ms = 500;
  });

  test('the machine took his press: his words go to the ferret once, and the box is empty', async () => {
    const s = await stage('taken');
    await s.press();
    expect(s.messages).toHaveLength(1);
    expect(s.messages[0]).toContain('but keep the grey footer');
    expect(s.box.value).toBe('');
  });

  test('the press was refused: nothing is sent and the words stand in the box', async () => {
    const s = await stage('refused');
    await s.press();
    expect(s.messages).toEqual([]);
    expect(s.box.value).toBe('but keep the grey footer');
  });

  test('another device decided: nothing is sent and the words stand in the box', async () => {
    const s = await stage('elsewhere');
    await s.press();
    expect(s.messages).toEqual([]);
    expect(s.box.value).toBe('but keep the grey footer');
  });
});
