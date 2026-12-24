/**
 * A MODULE FETCHED WHEN SOMETHING WANTS IT (`lazy-module.ts`): nothing until wanted, the module once it is here, and for a fetch that
 * fails the text stays as it was: the failure goes to the console, nothing is drawn, and the chat is untouched.
 */
import { afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { interact, mount } from '@ferretry/app/testing';
import { lazyModule } from '../../../../app/hypermedia/lazy-module.ts';

beforeAll(async () => {
  await (await mount(<div />)).unmount();
});

const settle = async () =>
  await interact(async () => {
    for (let spin = 0; spin < 4; spin += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });

const warnings: unknown[][] = [];
const warn = console.warn;
afterEach(() => {
  console.warn = warn;
  warnings.length = 0;
});
const catchWarnings = () => {
  console.warn = (...args: unknown[]) => void warnings.push(args);
};

describe('lazyModule', () => {
  it('fetches nothing until it is wanted, then gives the module', async () => {
    let fetched = 0;
    const useIt = lazyModule(async () => {
      fetched += 1;
      return { word: 'here' };
    }, 'the test module');
    const Probe = ({ wanted }: { readonly wanted: boolean }) => <p>{useIt(wanted)?.word ?? 'not yet'}</p>;
    const idle = await mount(<Probe wanted={false} />);
    await settle();
    expect(fetched).toBe(0);
    expect(idle.container.textContent).toBe('not yet');
    await idle.unmount();
    const wanting = await mount(<Probe wanted />);
    await settle();
    expect(fetched).toBe(1);
    expect(wanting.container.textContent).toBe('here');
    await wanting.unmount();
  });

  it('says nothing on screen and warns in the console when the fetch fails, and the text stays as it was', async () => {
    catchWarnings();
    const useIt = lazyModule<{ word: string }>(() => Promise.reject(new Error('offline')), 'the test module');
    const Probe = () => <p>{useIt(true)?.word ?? 'the words as written'}</p>;
    const view = await mount(<Probe />);
    await settle();
    expect(view.container.textContent).toBe('the words as written');
    expect(warnings).toHaveLength(1);
    expect(String(warnings[0]?.[0])).toContain('the test module did not load');
    await view.unmount();
  });
});
