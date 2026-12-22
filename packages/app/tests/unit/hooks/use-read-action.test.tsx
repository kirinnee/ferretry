import { afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { type Action, useAction } from '../../../src/hooks/use-action.ts';
import { type Read, useRead } from '../../../src/hooks/use-read.ts';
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
    readonly answer: (value: string) => void;
    readonly refuse: (why: Error) => void;
  }[] = [];
  return {
    waiting,
    read: (of: string) => new Promise<string>((answer, refuse) => waiting.push({ of, answer, refuse })),
  };
};

describe('useRead', () => {
  let shown: Read<string>;
  const daemon = asked();
  function Reader({ machine, every }: { readonly machine: string; readonly every?: number }) {
    shown = useRead(() => daemon.read(machine), [machine], { every: value => (value === 'done' ? undefined : every) });
    return null;
  }
  const at = async (index: number, act: (read: (typeof daemon.waiting)[number]) => void) =>
    await interact(() => act(daemon.waiting[index] as (typeof daemon.waiting)[number]));
  afterEach(() => {
    daemon.waiting.length = 0;
  });

  test('keeps the last good answer through a failure, and clears the failure when a read succeeds', async () => {
    view = await mount(<Reader machine="a" />);
    expect([shown.value, shown.error]).toEqual([undefined, undefined]);
    await at(0, read => read.answer('one'));
    expect(shown.value).toBe('one');
    await interact(() => void shown.reload());
    await at(1, read => read.refuse(new Error('away')));
    expect([shown.value, (shown.error as Error).message]).toEqual(['one', 'away']);
    await interact(() => void shown.reload());
    await at(2, read => read.answer('two'));
    expect([shown.value, shown.error]).toEqual(['two', undefined]);
    await interact(() => shown.set(current => `${current}!`));
    expect(shown.value).toBe('two!');
  });

  test('drops an answer that a newer one has overtaken', async () => {
    view = await mount(<Reader machine="a" />);
    await interact(() => void shown.reload());
    await at(1, read => read.answer('newer'));
    await at(0, read => read.answer('older'));
    expect(shown.value).toBe('newer');
  });

  test('another subject starts from nothing, and the old one’s late answer is never shown', async () => {
    view = await mount(<Reader machine="a" />);
    await at(0, read => read.answer('of a'));
    const old = shown;
    await interact(() => void old.reload());
    await view.render(<Reader machine="b" />);
    expect(shown.value).toBeUndefined();
    await at(1, read => read.answer('late, of a'));
    await interact(() => old.set(() => 'set, of a'));
    expect(shown.value).toBeUndefined();
    expect(daemon.waiting.map(read => read.of)).toEqual(['a', 'a', 'b']);
    await at(2, read => read.refuse(new Error('away')));
    expect([shown.value, (shown.error as Error).message]).toEqual([undefined, 'away']);
  });

  test('polls only while told to, one read at a time', async () => {
    view = await mount(<Reader every={1} machine="a" />);
    await at(0, read => read.answer('one'));
    while (daemon.waiting.length < 2) await interact(() => Bun.sleep(1));
    await interact(() => Bun.sleep(5));
    expect(daemon.waiting).toHaveLength(2);
    await at(1, read => read.answer('done'));
    await interact(() => Bun.sleep(5));
    expect([shown.value, daemon.waiting.length]).toEqual(['done', 2]);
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
