import { afterEach, describe, expect, test } from 'bun:test';
import {
  type ReferenceProof,
  type ReferenceProofs,
  referenceProofHookName,
  useReferenceProofs,
} from '../../../src/index.ts';
import { WithAppHooks } from '../../../src/testing/app-hooks.tsx';
import { ensureDom, type Mounted, mount } from '../../../src/testing/index.ts';

ensureDom();

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const proof = (known: string[], events: string[]): ReferenceProof => ({
  scope: 'machine',
  subscribe: () => () => undefined,
  watch: () => {
    events.push('watch');
    return () => events.push('release');
  },
  prove: key => (known.includes(key) ? { key, state: 'open' } : undefined),
  href: key => `/d/d1/board/${key}`,
});

let got: ReferenceProofs | undefined;
function Probe({ daemon }: { readonly daemon: string }) {
  got = useReferenceProofs(daemon, 'f1', undefined);
  return null;
}

describe('useReferenceProofs', () => {
  test('a kind with a provider gets its props, a kind without one gets none, and nothing is read by mounting', async () => {
    const events: string[] = [];
    view = await mount(
      <WithAppHooks provided={{ [referenceProofHookName('task')]: proof(['F12'], events) }}>
        <Probe daemon="d1" />
      </WithAppHooks>,
    );
    expect(Object.keys(got?.props ?? {}).sort()).toEqual(['onTaskOpen', 'taskHref', 'taskReferenceResolver']);
    expect(events).toEqual([]);
    got?.answers.demand('plain text')();
    expect(events).toEqual([]);
    const release = got?.answers.demand('see &F12');
    expect(events).toEqual(['watch']);
    release?.();
    expect(events).toEqual(['watch', 'release']);
  });

  test('with no provider at all the props are empty and a text asks nothing', async () => {
    view = await mount(
      <WithAppHooks provided={{}}>
        <Probe daemon="d1" />
      </WithAppHooks>,
    );
    expect(got?.props).toEqual({});
    expect(got?.answers.keyFor('see &F12')).toBe('');
  });

  test('the fragment keeps its identity while the providers do', async () => {
    const one = proof(['F12'], []);
    const seen: (ReferenceProofs | undefined)[] = [];
    function Twice() {
      seen.push(useReferenceProofs('d1', 'f1', undefined));
      return null;
    }
    view = await mount(
      <WithAppHooks provided={{ [referenceProofHookName('task')]: one }}>
        <Twice />
      </WithAppHooks>,
    );
    await view.render(
      <WithAppHooks provided={{ [referenceProofHookName('task')]: one }}>
        <Twice />
      </WithAppHooks>,
    );
    expect(new Set(seen).size).toBe(1);
  });
});
