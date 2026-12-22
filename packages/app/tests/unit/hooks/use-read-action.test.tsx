import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { type Action, useAction } from '../../../src/hooks/use-action.ts';
import { type Read, type ReadCall, useRead } from '../../../src/hooks/use-read.ts';
import { interact, mount, type Mounted, registerDom } from '../../support/dom.ts';

beforeAll(registerDom);
let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

/** Reads the test answers by hand, in the order it likes. */
const asked = () => {
  const waiting: {
    readonly of: string;
    readonly call: ReadCall | undefined;
    readonly answer: (value: string) => void;
    readonly refuse: (why: Error) => void;
  }[] = [];
  return {
    waiting,
    read: (of: string, call?: ReadCall) =>
      new Promise<string>((answer, refuse) => waiting.push({ of, call, answer, refuse })),
  };
};

describe('useRead', () => {
  let shown: Read<string>;
  let daemon: ReturnType<typeof asked>;
  function Reader({ machine, every }: { readonly machine: string; readonly every?: number }) {
    shown = useRead(call => daemon.read(machine, call), [machine], {
      every: value => (value === 'done' ? undefined : every),
    });
    return null;
  }
  const open = async (element = <Reader machine="a" />) => {
    daemon = asked();
    view = await mount(element);
  };
  const at = async (index: number, act: (read: (typeof daemon.waiting)[number]) => void) =>
    await interact(() => act(daemon.waiting[index] as (typeof daemon.waiting)[number]));
  const screen = () => [shown.value, (shown.error as Error | undefined)?.message];

  test('keeps the last good answer through a failure, and clears the failure when a read succeeds', async () => {
    await open();
    expect(screen()).toEqual([undefined, undefined]);
    await at(0, read => read.answer('one'));
    expect(screen()).toEqual(['one', undefined]);
    await interact(() => void shown.refresh());
    await at(1, read => read.refuse(new Error('away')));
    expect(screen()).toEqual(['one', 'away']);
    await interact(() => void shown.refresh());
    expect(screen()).toEqual(['one', 'away']);
    await at(2, read => read.answer('two'));
    expect(screen()).toEqual(['two', undefined]);
    await interact(() => shown.set(current => `${current}!`));
    expect(screen()).toEqual(['two!', undefined]);
  });

  test('only a person’s Try again may open the passkey prompt, and it takes the failure off the screen', async () => {
    await open();
    await at(0, read => read.refuse(new Error('away')));
    await interact(() => void shown.reload());
    expect(screen()).toEqual([undefined, undefined]);
    await at(1, read => read.answer('one'));
    await interact(() => void shown.refresh());
    expect(daemon.waiting.map(read => read.call?.quiet)).toEqual([undefined, false, undefined]);
  });

  test('a newer read cancels the older one, whose answer is never drawn', async () => {
    await open();
    await interact(() => void shown.refresh());
    expect(daemon.waiting.map(read => read.call?.signal.aborted)).toEqual([true, false]);
    await at(1, read => read.answer('newer'));
    await at(0, read => read.answer('older'));
    expect(screen()).toEqual(['newer', undefined]);
  });

  test('what a write just answered is not undone by a read that began before it', async () => {
    await open();
    await at(0, read => read.answer('before'));
    await interact(() => void shown.refresh());
    await interact(() => shown.set(() => 'written'));
    await at(1, read => read.answer('before'));
    expect(screen()).toEqual(['written', undefined]);
    await at(2, read => read.answer('written, read back'));
    expect([shown.value, daemon.waiting.length]).toEqual(['written, read back', 3]);
  });

  test('another subject starts from nothing, and nothing the old one hears is shown', async () => {
    await open();
    await at(0, read => read.answer('of a'));
    const old = shown;
    await interact(() => void old.refresh());
    await view?.render(<Reader machine="b" />);
    expect(screen()).toEqual([undefined, undefined]);
    expect(daemon.waiting.map(read => [read.of, read.call?.signal.aborted])).toEqual([
      ['a', false],
      ['a', true],
      ['b', false],
    ]);
    await at(2, read => read.answer('of b'));
    await at(1, read => read.refuse(new Error('late, of a')));
    await interact(() => old.set(() => 'set, of a'));
    expect(screen()).toEqual(['of b', undefined]);
  });

  test('polls only while told to, never opens the prompt for it, and leaves a slow read to finish', async () => {
    await open(<Reader every={1} machine="a" />);
    await interact(() => Bun.sleep(5));
    expect(daemon.waiting.map(read => read.call?.signal.aborted)).toEqual([false]);
    await at(0, read => read.answer('one'));
    while (daemon.waiting.length < 2) await interact(() => Bun.sleep(1));
    await at(1, read => read.answer('done'));
    await interact(() => Bun.sleep(5));
    expect([shown.value, ...daemon.waiting.map(read => read.call?.quiet)]).toEqual(['done', undefined, true]);
  });
});

test('useAction runs one press at a time, says what it was for, and keeps a failure until the next press', async () => {
  let save!: Action<[string], string>;
  const daemon = asked();
  function Saver() {
    save = useAction((text: string) => daemon.read(text));
    return null;
  }
  view = await mount(<Saver />);
  let answered: string | undefined;
  await interact(() => void save.run('a').then(answer => (answered = answer)));
  expect([save.busy, save.pending]).toEqual([true, ['a']]);
  await interact(async () => expect(await save.run('b')).toBeUndefined());
  expect(daemon.waiting).toHaveLength(1);
  await interact(() => daemon.waiting[0]?.answer('saved'));
  expect([save.busy, answered, save.answer]).toEqual([false, 'saved', 'saved']);
  await interact(() => save.clear());
  expect(save.answer).toBeUndefined();

  await interact(() => void save.run('c'));
  await interact(() => daemon.waiting[1]?.refuse(new Error('held')));
  expect([save.busy, (save.error as Error).message]).toEqual([false, 'held']);
  await interact(() => void save.run('d'));
  expect([save.error, save.answer]).toEqual([undefined, undefined]);
  await interact(() => save.clear());
  expect(save.busy).toBe(true);
  // Answering after the screen closed draws nothing (React would complain), and the caller still hears it.
  await view.unmount();
  view = undefined;
  daemon.waiting[2]?.answer('late');
});
