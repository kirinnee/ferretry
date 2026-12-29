/**
 * THE FIRST PAGE WHEN THE MACHINE WANTS THE PASSKEY BEFORE IT SHOWS THE REQUESTS (the owner has it ask for every act, and the time one
 * passkey covers is over): nothing failed, so the page says that the person confirms it is them, and its button asks for the passkey.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { NeedsBoard, type RequestCard, type RequestKind, useNeedsTotal, useRegisterRequestKind } from '@ferretry/app';
import { ensureDom, interact, type Mounted, mount, must, RouterProvider, WithAppHooks } from '@ferretry/app/testing';
import { createHomeNeedsPanel, HomeNeeds, type HomeNeedsProps } from '../../../app/features/home/home-needs-panel.tsx';
import { scriptedSync, summaryOf } from './support-sync.ts';

ensureDom();

const DAEMON = 'alpha';
const TITLE = 'Confirm it’s you to see your requests';
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const card: RequestCard = {
  key: '1',
  ask: 'A1',
  pending: true,
  rank: 1,
  raisedAt: '2026-12-28T10:01:00.000Z',
  title: 'Type the code',
  render: () => null,
};
const stepUp = (): Error =>
  Object.assign(new Error('needs a passkey confirmation'), { status: 403, code: 'grant_step_up_required' });

/** A machine that shows its requests only while the passkey's time runs, and counts how often it was asked. */
const guarded = (cards: readonly RequestCard[] = [card]) => {
  const state = { open: false, reads: 0 };
  const kind: RequestKind = {
    list: async () => {
      state.reads += 1;
      if (!state.open) throw stepUp();
      return cards;
    },
  };
  return { state, kind };
};

function Register({ kind, name }: { readonly kind: RequestKind; readonly name: string }) {
  useRegisterRequestKind(DAEMON, name, kind);
  return null;
}
const Total = () => {
  const { count, reading, failed } = useNeedsTotal();
  return <output data-total={`${String(count)}|${reading ? 'reading' : 'read'}|${failed.join(',')}`} />;
};
const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1)
    await interact(async () => {
      await new Promise(resolve => setImmediate(resolve));
    });
};
const draw = async (kinds: readonly RequestKind[], askPasskey?: HomeNeedsProps['askPasskey']) => {
  const sync = scriptedSync();
  sync.put('agenda:summary', { value: summaryOf({}) });
  window.history.pushState(null, '', '/d/alpha');
  mounted = await mount(
    <WithAppHooks provided={{}} sync={() => sync.sync}>
      <RouterProvider screens={[]}>
        <NeedsBoard>
          <Total />
          {kinds.map((kind, at) => (
            <Register key={String(at)} kind={kind} name={`fake${String(at)}`} />
          ))}
          <HomeNeeds askPasskey={askPasskey} daemon={DAEMON} />
        </NeedsBoard>
      </RouterProvider>
    </WithAppHooks>,
  );
  await settle();
  const root = mounted.container;
  return {
    titles: () => [...root.querySelectorAll('.fy-need__title')].map(each => each.textContent),
    total: () => root.querySelector('[data-total]')?.getAttribute('data-total'),
    buttons: () => [...root.querySelectorAll('button')].map(each => each.textContent),
    press: async (times = 1) => {
      const button = must(
        [...root.querySelectorAll('button')].find(each => each.textContent === 'Confirm it’s you'),
        'the confirm button',
      );
      await interact(() => {
        for (let time = 0; time < times; time += 1) button.click();
      });
      await settle();
    },
  };
};
/** The app's one passkey prompt: what the person does with it. */
const prompt = (does: () => Promise<boolean>) => {
  const asked: unknown[] = [];
  const ask: NonNullable<HomeNeedsProps['askPasskey']> = async (daemon, request) => {
    asked.push([daemon, request]);
    return await does();
  };
  return { asked, ask };
};

describe('requests that wait for the passkey', () => {
  it('says so and never that a read failed; what it draws is not known to be all', async () => {
    const view = await draw([guarded().kind]);
    expect(view.titles()).toEqual([TITLE]);
    expect(view.buttons()).toEqual(['Confirm it’s you']);
    expect(view.total()).toBe('1|reading|');
  });

  it('the button asks for the passkey once and then shows the requests, however often it was pressed', async () => {
    const machine = guarded();
    const person = prompt(async () => {
      machine.state.open = true;
      return true;
    });
    const view = await draw([machine.kind], person.ask);
    await view.press(3);
    expect(person.asked).toEqual([[DAEMON, { act: 'see your requests' }]]);
    expect(view.titles()).toEqual(['Type the code']);
    expect(view.total()).toBe('1|read|');
  });

  it('asks for no second passkey when one given elsewhere already covers it', async () => {
    const machine = guarded();
    const person = prompt(async () => true);
    const view = await draw([machine.kind], person.ask);
    machine.state.open = true;
    await view.press();
    expect(person.asked).toEqual([]);
    expect(view.titles()).toEqual(['Type the code']);
  });

  it('keeps the line and a button that works again when the prompt is put away, or breaks', async () => {
    for (const does of [async () => false, async () => Promise.reject(new Error('the prompt broke'))]) {
      await mounted?.unmount();
      const machine = guarded();
      const person = prompt(does);
      const view = await draw([machine.kind], person.ask);
      const before = machine.state.reads;
      await view.press();
      expect(view.titles()).toEqual([TITLE]);
      // Read once before the prompt, and never after a prompt that confirmed nothing.
      expect(machine.state.reads).toBe(before + 1);
      await view.press();
      expect(person.asked).toHaveLength(2);
    }
  });

  it('only reads again where no passkey can be asked', async () => {
    const machine = guarded();
    const view = await draw([machine.kind]);
    await view.press();
    expect(view.titles()).toEqual([TITLE]);
    machine.state.open = true;
    await view.press();
    expect(view.titles()).toEqual(['Type the code']);
  });

  it('stands beside the requests that were read, and beside others that truly failed', async () => {
    const broken: RequestKind = { list: () => Promise.reject(new Error('down')) };
    const some = await draw([guarded().kind, { list: async () => [card] }]);
    expect(some.titles()).toEqual(['Type the code', TITLE]);
    await mounted?.unmount();
    const both = await draw([guarded().kind, broken]);
    expect(both.titles()).toEqual([TITLE, 'Some requests could not be checked']);
    expect(both.buttons()).toEqual(['Confirm it’s you', 'Try again']);
    expect(both.total()).toBe('2|reading|');
  });

  it('the panel stands on its own where nothing can ask for a passkey', async () => {
    const Panel = createHomeNeedsPanel({} as never);
    mounted = await mount(<Panel />);
    expect(mounted.container.textContent).toBe('');
  });
});
