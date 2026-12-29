import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { writeMdComposePref } from '@ferretry/app';
import { type ReactNode, useState } from 'react';
import type { MessageBoxFile, MessageBoxSlotProps } from '@ferretry/core-ferrets/contract';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { ConversationClientProvider } from '../../../../app/client.ts';
import { MessageBoxPanel } from '../../../../app/slots/message-box-panel.tsx';
import { fakeClient } from '../../../support/app/fake-client.ts';

ensureDom();

const MiB = 1024 * 1024;
const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await new Promise(done => setTimeout(done, 0));
};

// The plain textarea, not the live editor: the suite types into the field.
beforeEach(() => writeMdComposePref('off'));
afterEach(() => writeMdComposePref('on'));

let daemons = 0;
let view: Mounted | null = null;
/** Takes the open box away (a function, so the type does not remember the last assignment). */
const leave = async (): Promise<void> => {
  await must(view, 'the view').unmount();
  view = null;
};
afterEach(async () => {
  await view?.unmount();
  view = null;
});

interface Seen {
  words: string[];
  sent: MessageBoxFile[][];
  files: { name: string; size: number }[][];
  failed: number;
}

const open = async (
  over: Partial<MessageBoxSlotProps> = {},
  onSend: MessageBoxSlotProps['onSend'] | undefined = undefined,
): Promise<{ seen: Seen; root: HTMLElement; field: () => HTMLTextAreaElement }> => {
  daemons += 1;
  const seen: Seen = { words: [], sent: [], files: [], failed: 0 };
  const props: MessageBoxSlotProps = {
    formKey: 'form-1',
    words: '',
    onWords: words => void seen.words.push(words),
    sendLabel: 'Start',
    files: { max: 16, maxTotalBytes: 20 * MiB },
    onFiles: files => void seen.files.push([...files]),
    onSend: onSend ?? (async files => void seen.sent.push([...files])),
    onPanelFailed: () => {
      seen.failed += 1;
    },
    ...over,
  };
  view = await mount(
    <ConversationClientProvider client={fakeClient({}, `alpha-${daemons}`)}>
      <MessageBoxPanel {...(props as unknown as PanelProps)} />
    </ConversationClientProvider>,
  );
  await interact(() => flush());
  const root = view.container;
  return { seen, root, field: () => must(root.querySelector<HTMLTextAreaElement>('textarea'), 'the box') };
};

const type = async (field: HTMLTextAreaElement, text: string): Promise<void> => {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(field, text);
  await interact(() => field.dispatchEvent(new Event('input', { bubbles: true })));
  await interact(() => flush());
};
const press = async (field: HTMLTextAreaElement, init: KeyboardEventInit): Promise<void> => {
  await interact(() =>
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...init })),
  );
  await interact(() => flush());
};
const addFiles = async (root: HTMLElement, files: readonly File[]): Promise<void> => {
  const input = must([...root.querySelectorAll<HTMLInputElement>('input[type="file"]')].at(-1), 'the picker');
  Object.defineProperty(input, 'files', { configurable: true, value: files });
  await interact(() => input.dispatchEvent(new Event('change', { bubbles: true })));
  await interact(() => flush());
};
const button = (root: HTMLElement): HTMLButtonElement =>
  must(root.querySelector<HTMLButtonElement>('[data-composer-send]'), 'the send button');

describe('the message box of a first message (slot ferrets.message-box)', () => {
  test('opens on the words the host holds and tells every change', async () => {
    const { seen, field } = await open({ words: 'Fix the build' });
    expect(field().value).toBe('Fix the build');
    await type(field(), 'Fix the build today');
    expect(seen.words.at(-1)).toBe('Fix the build today');
  });

  test('takes a change of the words from outside, and keeps what is typed in step with the host', async () => {
    const set: { current: (words: string) => void } = { current: () => undefined };
    const told: string[] = [];
    function Host(): ReactNode {
      const [words, setWords] = useState('one');
      set.current = setWords;
      return (
        <MessageBoxPanel
          {...({
            formKey: 'form-1',
            words,
            onWords: (next: string) => {
              told.push(next);
              setWords(next);
            },
            sendLabel: 'Start',
            onSend: async () => undefined,
          } as unknown as PanelProps)}
        />
      );
    }
    view = await mount(
      <ConversationClientProvider client={fakeClient({}, `alpha-${daemons}`)}>
        <Host />
      </ConversationClientProvider>,
    );
    await interact(() => flush());
    const field = (): HTMLTextAreaElement =>
      must(view?.container.querySelector<HTMLTextAreaElement>('textarea'), 'the box');
    expect(field().value).toBe('one');
    await type(field(), 'one two');
    expect(told.at(-1)).toBe('one two');
    await interact(() => set.current('another'));
    await interact(() => flush());
    expect(field().value).toBe('another');
    await interact(() => set.current(''));
    await interact(() => flush());
    expect(field().value).toBe('');
    // What the host set itself is not told back as something typed.
    expect(told.filter(each => each === 'another')).toEqual([]);
  });

  test('a typed key is ONE drawing of the host: the box tells its words in the change itself, not from an effect that draws the host a second time', async () => {
    // Two drawings per key chained at a machine's typing speed end in React error 185.
    let renders = 0;
    function Host(): ReactNode {
      const [words, setWords] = useState('');
      renders += 1;
      return (
        <MessageBoxPanel
          {...({
            formKey: 'form-1',
            words,
            onWords: (next: string) => setWords(next),
            sendLabel: 'Start',
            onSend: async () => undefined,
          } as unknown as PanelProps)}
        />
      );
    }
    view = await mount(
      <ConversationClientProvider client={fakeClient({}, `alpha-${daemons}`)}>
        <Host />
      </ConversationClientProvider>,
    );
    await interact(() => flush());
    const field = (): HTMLTextAreaElement =>
      must(view?.container.querySelector<HTMLTextAreaElement>('textarea'), 'the box');
    const keys = ['L', 'Lo', 'Loo', 'Look', 'Look ', 'Look a', 'Look at'];
    await type(field(), keys[0] as string);
    const before = renders;
    for (const text of keys.slice(1)) await type(field(), text);
    expect(field().value).toBe('Look at');
    // One drawing for each key, none more.
    expect(renders - before).toBe(keys.length - 1);
  });

  test('a picture or file gets a number at once; a press on it puts its mark where the caret is, and the ferret gets the file under that number', async () => {
    const { seen, root, field } = await open({ words: '' });
    await addFiles(root, [
      new File(['p'], 'shot.png', { type: 'image/png' }),
      new File(['q'], 'notes.txt', { type: 'text/plain' }),
    ]);
    const pills = [...root.querySelectorAll<HTMLElement>('button[data-attachment-number]')];
    expect(pills.map(pill => pill.textContent)).toEqual(['1', '2']);
    // The names a person reads are their own, without the number's prefix.
    expect(root.textContent).toContain('shot.png');
    expect(root.textContent).not.toContain('picture-1-shot.png');
    await type(field(), 'the button in');
    await interact(() => pills[0]?.click());
    await interact(() => flush());
    expect(field().value).toBe('the button in [Picture 1]');
    await press(field(), { ctrlKey: true });
    expect(seen.sent[0]?.map(file => file.name)).toEqual(['picture-1-shot.png', 'file-2-notes.txt']);
    // The host heard the mark with the words before the send emptied the box.
    expect(seen.words).toContain('the button in [Picture 1]');
  });

  test('"#2" and a space is the mark of number 2; "#7" with no file 7, "#T12" and a number still being typed are left alone', async () => {
    const { root, field } = await open({ words: '' });
    await addFiles(root, [
      new File(['p'], 'a.png', { type: 'image/png' }),
      new File(['q'], 'b.png', { type: 'image/png' }),
    ]);
    await type(field(), 'see #2');
    expect(field().value).toBe('see #2');
    await type(field(), 'see #2 ');
    expect(field().value).toBe('see [Picture 2] ');
    await type(field(), 'see [Picture 2] and #7 ');
    expect(field().value).toBe('see [Picture 2] and #7 ');
    await type(field(), 'see [Picture 2] and #7 #T12 ');
    expect(field().value).toBe('see [Picture 2] and #7 #T12 ');
  });

  test('taking a picture out leaves the other numbers, turns its marks into plain words and says so; the next one is the highest plus one', async () => {
    const { root, field } = await open({ words: '' });
    await addFiles(root, [
      new File(['p'], 'a.png', { type: 'image/png' }),
      new File(['q'], 'b.png', { type: 'image/png' }),
    ]);
    await type(field(), 'cut in [Picture 1] and [Picture 2]');
    const remove = must(
      root.querySelector<HTMLButtonElement>('button[aria-label^="Remove a.png"]'),
      'the remove button of picture 1',
    );
    await interact(() => remove.click());
    await interact(() => flush());
    expect(field().value).toBe('cut in Picture 1 (taken out) and [Picture 2]');
    expect(
      [...root.querySelectorAll<HTMLElement>('button[data-attachment-number]')].map(pill => pill.textContent),
    ).toEqual(['2']);
    expect(root.querySelector('[data-composer-taken-out]')?.textContent).toContain('Picture 1');
    await addFiles(root, [new File(['r'], 'c.png', { type: 'image/png' })]);
    expect(
      [...root.querySelectorAll<HTMLElement>('button[data-attachment-number]')].map(pill => pill.textContent),
    ).toEqual(['2', '3']);
  });

  test('words with a mark of a file the box does not hold (the list is empty for a moment when a chat opens) are never changed; only taking a file out does', async () => {
    const { root, field } = await open({ words: '[Picture 1] is cut' });
    await interact(() => flush());
    expect(field().value).toBe('[Picture 1] is cut');
    expect(root.querySelector('[data-composer-taken-out]')).toBeNull();
    // A file added later does not touch the words either, and taking out ANOTHER number leaves this mark alone.
    await addFiles(root, [
      new File(['p'], 'a.png', { type: 'image/png' }),
      new File(['q'], 'b.png', { type: 'image/png' }),
    ]);
    expect(field().value).toBe('[Picture 1] is cut');
    const remove = must(
      root.querySelector<HTMLButtonElement>('button[aria-label^="Remove b.png"]'),
      'the remove button of picture 2',
    );
    await interact(() => remove.click());
    await interact(() => flush());
    expect(field().value).toBe('[Picture 1] is cut');
  });

  test('a downloaded picture-1-shot.png added beside a held Picture 1 gets the next number, so a mark never names two files', async () => {
    const { root } = await open({ words: '' });
    await addFiles(root, [new File(['p'], 'shot.png', { type: 'image/png' })]);
    await addFiles(root, [new File(['p'], 'picture-1-shot.png', { type: 'image/png' })]);
    expect(
      [...root.querySelectorAll<HTMLElement>('button[data-attachment-number]')].map(pill => pill.textContent),
    ).toEqual(['1', '2']);
  });

  test('Enter makes a new line and sends nothing; Ctrl+Enter and the button start', async () => {
    const { seen, field, root } = await open({ words: 'go' });
    await press(field(), {});
    await press(field(), { shiftKey: true });
    expect(seen.sent).toEqual([]);
    await press(field(), { ctrlKey: true });
    expect(seen.sent.length).toBe(1);
    await interact(() => button(root).click());
    await interact(() => flush());
    expect(seen.sent.length).toBe(2);
  });

  test('typing fast: the host hands the words back late, in order, and no letter is put back over a later one', async () => {
    const set: { current: (words: string) => void } = { current: () => undefined };
    function Host(): ReactNode {
      const [words, setWords] = useState('');
      set.current = setWords;
      return (
        <MessageBoxPanel
          {...({
            formKey: 'form-1',
            words,
            // The host's own state is not touched here: its echo comes later, as the test says.
            onWords: () => undefined,
            sendLabel: 'Start',
            onSend: async () => undefined,
          } as unknown as PanelProps)}
        />
      );
    }
    view = await mount(
      <ConversationClientProvider client={fakeClient({}, `alpha-${daemons}`)}>
        <Host />
      </ConversationClientProvider>,
    );
    await interact(() => flush());
    const field = (): HTMLTextAreaElement =>
      must(must(view, 'the view').container.querySelector<HTMLTextAreaElement>('textarea'), 'the box');
    await type(field(), 'L');
    await type(field(), 'Lo');
    await type(field(), 'Loo');
    // The host draws what it was told, late and in order: each is an echo, the box keeps what was typed.
    for (const echo of ['L', 'Lo', 'Loo']) {
      await interact(() => set.current(echo));
      await interact(() => flush());
      expect(field().value).toBe('Loo');
    }
    // Typing and taking back: L, Lo, then back to L, all before the host draws; its echoes come in the same order and change nothing.
    await interact(() => set.current(''));
    await interact(() => flush());
    await type(field(), 'L');
    await type(field(), 'Lo');
    await type(field(), 'L');
    for (const echo of ['L', 'Lo', 'L']) {
      await interact(() => set.current(echo));
      await interact(() => flush());
      expect(field().value).toBe('L');
    }
    // A change that is NOT one of the words told (the host replaced them) still goes in.
    await interact(() => set.current('Fresh'));
    await interact(() => flush());
    expect(field().value).toBe('Fresh');
  });

  test('a start with no words and no files still works', async () => {
    const { seen, root } = await open({ words: '' });
    expect(button(root).disabled).toBe(false);
    await interact(() => button(root).click());
    await interact(() => flush());
    expect(seen.sent).toEqual([[]]);
  });

  test('blocked: neither key nor button sends, and the sentence is the button’s title', async () => {
    const { seen, field, root } = await open({ words: 'go', blocked: 'Choose a folder first' });
    expect(button(root).disabled).toBe(true);
    expect(button(root).title).toBe('Choose a folder first');
    await press(field(), { ctrlKey: true });
    expect(seen.sent).toEqual([]);
  });

  test('a file is held as a blob and handed over once, at the send; the box empties its files when taken', async () => {
    const { seen, root } = await open({ words: 'look' });
    await addFiles(root, [new File(['abc'], 'a.txt', { type: 'text/plain' })]);
    expect(seen.files.at(-1)).toEqual([{ name: 'a.txt', size: 3 }]);
    await interact(() => button(root).click());
    await interact(() => flush());
    expect(seen.sent.length).toBe(1);
    // The ferret gets each file under its number: "File 1" is file-1-a.txt.
    expect(seen.sent[0]?.map(file => [file.name, file.type, file.blob.size])).toEqual([
      ['file-1-a.txt', 'text/plain', 3],
    ]);
    expect(seen.files.at(-1)).toEqual([]);
  });

  test('a refused start keeps its sentence, the words and the same files for the second press', async () => {
    const tries: MessageBoxFile[][] = [];
    let answer: 'refuse' | 'take' = 'refuse';
    const { root } = await open({ words: 'look' }, async files => {
      tries.push([...files]);
      if (answer === 'refuse') throw new Error('Pick a folder that exists');
    });
    await addFiles(root, [new File(['abc'], 'a.txt'), new File(['de'], 'b.txt')]);
    await interact(() => button(root).click());
    await interact(() => flush());
    expect(root.textContent).toContain('Pick a folder that exists');
    expect(root.querySelector('textarea')?.value).toBe('look');
    answer = 'take';
    await interact(() => button(root).click());
    await interact(() => flush());
    expect(tries.length).toBe(2);
    expect(tries[1]?.map(file => [file.name, file.blob.size])).toEqual(
      tries[0]?.map(file => [file.name, file.blob.size]),
    );
    expect(tries[0]?.map(file => file.name)).toEqual(['file-1-a.txt', 'file-2-b.txt']);
  });

  test('21 MiB together is refused when the file is added, with a sentence, and 16 files are the most', async () => {
    const { seen, root } = await open({ words: 'x' });
    await addFiles(root, [
      new File([new Uint8Array(12 * MiB)], 'one.bin'),
      new File([new Uint8Array(9 * MiB)], 'two.bin'),
    ]);
    expect(seen.files.at(-1)?.map(file => file.name)).toEqual(['one.bin']);
    expect(root.textContent).toContain('two.bin is too big');
    const many = Array.from({ length: 17 }, (_, index) => new File(['x'], `f${index}.txt`));
    await addFiles(root, many);
    expect(seen.files.at(-1)?.length).toBe(16);
    expect(root.textContent).toContain('Up to 16 files');
  });

  test('without a files limit there is no plus and a dropped file does nothing', async () => {
    const { root, seen } = await open({ words: 'x', files: undefined });
    expect(root.querySelector('[data-composer-attach]')).toBeNull();
    expect(seen.files.at(-1)?.length ?? 0).toBe(0);
  });

  test('files are kept under the form’s key: a file added for one form is not in another', async () => {
    const first = await open({ words: 'x', formKey: 'form-a' });
    await addFiles(first.root, [new File(['abc'], 'a.txt')]);
    expect(first.seen.files.at(-1)?.map(file => file.name)).toEqual(['a.txt']);
    await must(view, 'the view').unmount();
    view = null;
    // Same daemon, another form: nothing of the first one.
    daemons -= 1;
    const other = await open({ words: 'x', formKey: 'form-b' });
    expect(other.seen.files.at(-1) ?? []).toEqual([]);
    expect(other.root.textContent).not.toContain('a.txt');
  });

  test('the files of two computers are kept apart even under the same form key: the other computer’s empty box takes nothing of them', async () => {
    const first = await open({ words: 'x', formKey: 'first-ferret-step' });
    const firstComputer = daemons;
    await addFiles(first.root, [new File(['abc'], 'a.txt')]);
    await leave();
    // Another computer, the very same form key: its empty box tells nothing is held, which must not drop the first computer's bytes.
    await open({ words: 'x', formKey: 'first-ferret-step' });
    await leave();
    // Back on the first computer: the chip is there and the send carries the file.
    daemons = firstComputer - 1;
    const back = await open({ words: 'x', formKey: 'first-ferret-step' });
    expect(back.root.textContent).toContain('a.txt');
    const field = must(back.root.querySelector<HTMLTextAreaElement>('textarea'), 'the box');
    await press(field, { ctrlKey: true });
    expect(back.seen.sent[0]?.map(file => file.name)).toEqual(['file-1-a.txt']);
  });

  describe('with a Start of the host’s own (sendFromHost)', () => {
    const mountWith = async (count: number, blocked?: string) => {
      const sent: MessageBoxFile[][] = [];
      const handle: { raise: () => void; block: (sentence: string | undefined) => void } = {
        raise: () => undefined,
        block: () => undefined,
      };
      daemons += 1;
      const client = fakeClient({}, `alpha-${daemons}`);
      function Host(): ReactNode {
        const [counter, setCounter] = useState(count);
        const [why, setWhy] = useState(blocked);
        handle.raise = () => setCounter(value => value + 1);
        handle.block = setWhy;
        const props: MessageBoxSlotProps = {
          formKey: 'form-host',
          words: 'go',
          onWords: () => undefined,
          sendLabel: 'Start',
          sendFromHost: counter,
          ...(why === undefined ? {} : { blocked: why }),
          onSend: async files => void sent.push([...files]),
        };
        return <MessageBoxPanel {...(props as unknown as PanelProps)} />;
      }
      view = await mount(
        <ConversationClientProvider client={client}>
          <Host />
        </ConversationClientProvider>,
      );
      await interact(() => flush());
      return { sent, handle, root: must(view, 'the view').container };
    };

    test('draws no button of its own, and a box mounted with the counter at 3 sends nothing', async () => {
      const { sent, root } = await mountWith(3);
      expect(root.querySelector('[data-composer-send]')).toBeNull();
      expect(sent).toEqual([]);
    });

    test('a rise after the box stands sends once', async () => {
      const { sent, handle } = await mountWith(3);
      await interact(() => handle.raise());
      await interact(() => flush());
      expect(sent.length).toBe(1);
    });

    test('a press that cannot send now is over: nothing is made up when the way is free', async () => {
      const { sent, handle } = await mountWith(0, 'Choose a folder first');
      await interact(() => handle.raise());
      await interact(() => flush());
      expect(sent).toEqual([]);
      await interact(() => handle.block(undefined));
      await interact(() => flush());
      expect(sent).toEqual([]);
    });

    test('Ctrl+Enter in the box still sends, Enter is a new line', async () => {
      const { sent, root } = await mountWith(0);
      const field = must(root.querySelector<HTMLTextAreaElement>('textarea'), 'the box');
      await press(field, {});
      expect(sent).toEqual([]);
      await press(field, { ctrlKey: true });
      expect(sent.length).toBe(1);
    });
  });

  test('a box that throws tells the host, which goes on with its textarea', async () => {
    const { seen } = await open({
      words: 'kept',
      onFiles: () => {
        throw new Error('broken');
      },
    });
    expect(seen.failed).toBe(1);
  });
});
