/** `useKeptRead` and `useLiveRead` over a machine whose answers the test gives by hand: what stands at the press, and what changes after it. */
import { describe, expect, test } from 'bun:test';
import { defineEvent } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { KeptAnswers, noteClientKept } from '../../../src/kept/kept-answers.ts';
import { ReadAhead } from '../../../src/kept/read-ahead.tsx';
import { useKeptRead } from '../../../src/kept/use-kept-read.ts';
import { useLiveRead } from '../../../src/shared/use-live-read.ts';
import { interact, mount } from '../../support/dom.ts';

const LIST = 'GET /v1/lessons';

const machine = () => {
  const waiting: { readonly give: (value: unknown) => void; readonly fail: (reason: unknown) => void }[] = [];
  const kept = new KeptAnswers(() => 'page', undefined);
  const client = {
    call: (_route: string): Promise<unknown> =>
      new Promise((give, fail) => {
        waiting.push({ give, fail });
      }),
    subscribe: () => () => undefined,
  };
  noteClientKept(client, kept);
  return {
    client,
    kept,
    asked: () => waiting.length,
    answer: async (value: unknown) => await interact(async () => waiting.at(-1)?.give(value)),
    fail: async (reason: unknown) => await interact(async () => waiting.at(-1)?.fail(reason)),
  };
};

type Machine = ReturnType<typeof machine>;

const screenOf = ({ client }: Machine) => {
  const drawn: unknown[] = [];
  function Screen() {
    const { value, error, set } = useKeptRead(client, async from => (await from.call(LIST)) as { word: string }, []);
    if (drawn.at(-1) !== value) drawn.push(value);
    return (
      <button onClick={() => set(() => ({ word: 'mine' }))} type="button">
        {value?.word ?? 'loading'}
        {error === undefined ? '' : ' (failed)'}
      </button>
    );
  }
  return { Screen, drawn };
};

describe('useKeptRead', () => {
  test('the last answer stands at the press; the same answer draws nothing again and another replaces it', async () => {
    const m = machine();
    const { Screen, drawn } = screenOf(m);
    const first = await mount(<Screen />);
    expect(first.container.textContent).toBe('loading');
    await m.answer({ word: 'one' });
    await first.unmount();

    drawn.length = 0;
    const second = await mount(<Screen />);
    expect(second.container.textContent).toBe('one');
    expect(m.asked()).toBe(2);
    await m.answer({ word: 'one' });
    expect(drawn).toEqual([{ word: 'one' }]);
    await second.unmount();

    const third = await mount(<Screen />);
    await m.answer({ word: 'two' });
    expect(third.container.textContent).toBe('two');
    await third.unmount();
  });

  test('a read that fails keeps what stood and says so', async () => {
    const m = machine();
    const { Screen } = screenOf(m);
    await m.kept.keep(LIST, {}, { word: 'one' }, m.kept.stamp(LIST, {}));
    const view = await mount(<Screen />);
    await m.fail(new Error('no'));
    expect(view.container.textContent).toBe('one (failed)');
    await view.unmount();
  });

  test('a device the machine refuses sees nothing of what was kept', async () => {
    const m = machine();
    const { Screen } = screenOf(m);
    await m.kept.keep(LIST, {}, { word: 'one' }, m.kept.stamp(LIST, {}));
    const view = await mount(<Screen />);
    expect(view.container.textContent).toBe('one');
    await m.fail(Object.assign(new Error('no'), { status: 403, code: 'grant_not_granted' }));
    expect(view.container.textContent).toBe('loading (failed)');
    await view.unmount();
  });

  test('what a press put there is not taken back by the read that was under way', async () => {
    const m = machine();
    const { Screen } = screenOf(m);
    await m.kept.keep(LIST, {}, { word: 'one' }, m.kept.stamp(LIST, {}));
    const view = await mount(<Screen />);
    await interact(() => view.container.querySelector('button')?.click());
    expect(view.container.textContent).toBe('mine');
    // It is asked once more, for the read under way may carry what was true before the press.
    expect(m.asked()).toBe(2);
    await view.unmount();
  });

  test('made ready ahead it asks only for what is not kept, and asks when it is opened', async () => {
    const m = machine();
    const { Screen } = screenOf(m);
    const shut = await mount(
      <ReadAhead ahead>
        <Screen />
      </ReadAhead>,
    );
    expect(m.asked()).toBe(1);
    await m.answer({ word: 'one' });
    await shut.unmount();

    const again = await mount(
      <ReadAhead ahead>
        <Screen />
      </ReadAhead>,
    );
    expect(again.container.textContent).toBe('one');
    expect(m.asked()).toBe(1);
    await again.render(
      <ReadAhead ahead={false}>
        <Screen />
      </ReadAhead>,
    );
    expect(again.container.textContent).toBe('one');
    expect(m.asked()).toBe(2);
    await again.unmount();
  });
});

test('useLiveRead: the kept answer stands first, and a thing that is gone is gone', async () => {
  const m = machine();
  const moved = defineEvent('test.moved', z.strictObject({}));
  const read = async (from: Machine['client'], id: string) => (await from.call(`GET /v1/${id}`)) as string;
  function Page() {
    const { state } = useLiveRead(m.client, 'topics', read, moved);
    return <p>{state.kind === 'ready' ? state.value : state.kind}</p>;
  }
  await m.kept.keep('GET /v1/topics', {}, 'before', m.kept.stamp('GET /v1/topics', {}));
  const view = await mount(<Page />);
  expect(view.container.textContent).toBe('before');
  await m.answer('now');
  expect(view.container.textContent).toBe('now');
  await view.unmount();
  const later = await mount(<Page />);
  await m.fail(Object.assign(new Error('gone'), { status: 404 }));
  expect(later.container.textContent).toBe('gone');
  await later.unmount();
});
