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
    // The read lingers after the last text goes (reference-linger.test.ts): a reply being written replaces its text at each piece.
    expect(events).toEqual(['watch']);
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

  test('+project goes through the same layer: its props, the archived look, an old alias to the current handle, and a read only while a text holds one', async () => {
    const events: string[] = [];
    const projects: ReferenceProof = {
      scope: 'machine',
      subscribe: () => () => undefined,
      watch: () => {
        events.push('watch');
        return () => events.push('release');
      },
      prove: key =>
        key === 'old-name'
          ? { key: 'ferretry', state: 'open' }
          : key === 'attic'
            ? { key, state: 'archived' }
            : undefined,
      href: key => `/d/d1/projects/${key}`,
    };
    const navigated: string[] = [];
    function Navigating({ daemon }: { readonly daemon: string }) {
      got = useReferenceProofs(daemon, 'f1', to => navigated.push(to));
      return null;
    }
    view = await mount(
      <WithAppHooks provided={{ [referenceProofHookName('project')]: projects }}>
        <Navigating daemon="d1" />
      </WithAppHooks>,
    );
    expect(Object.keys(got?.props ?? {}).sort()).toEqual(['onProjectOpen', 'projectHref', 'projectReferenceResolver']);
    expect(events).toEqual([]);
    expect(got?.props.projectReferenceResolver?.('old-name')).toEqual({ handle: 'ferretry', archived: false });
    expect(got?.props.projectReferenceResolver?.('attic')).toEqual({ handle: 'attic', archived: true });
    expect(got?.props.projectReferenceResolver?.('nothing')).toBeNull();
    expect(got?.props.projectHref?.('attic')).toBe('/d/d1/projects/attic');
    got?.props.onProjectOpen?.('old-name', null);
    expect(navigated).toEqual(['/d/d1/projects/ferretry']);
    got?.answers.demand('plain text')();
    expect(events).toEqual([]);
    const release = got?.answers.demand('see +attic');
    expect(events).toEqual(['watch']);
    expect(got?.answers.keyFor('see +attic')).toContain('archived');
    release?.();
  });

  test('an ask has its own address on a middle click (N3)', async () => {
    const attention: ReferenceProof = {
      scope: 'machine',
      subscribe: () => () => undefined,
      watch: () => () => undefined,
      prove: key => (key === 'A3' ? { key, state: 'open' } : undefined),
      href: key => `/d/d1/agenda/f1/${key}`,
    };
    view = await mount(
      <WithAppHooks provided={{ [referenceProofHookName('attention')]: attention }}>
        <Probe daemon="d1" />
      </WithAppHooks>,
    );
    expect(got?.props.agendaHref?.('A3')).toBe('/d/d1/agenda/f1/A3');
    expect(got?.props.agendaHref?.('A9')).toBeUndefined();
  });
});
