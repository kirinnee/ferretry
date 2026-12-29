import { afterEach, describe, expect, test } from 'bun:test';
import {
  REFERENCE_PROOF_KINDS,
  type ReferenceProof,
  type ReferenceProofView,
  referenceProofHookName,
  composeAttachmentReferences,
  useAttachmentReferences,
  useProjectReferences,
  useReferenceProof,
} from '../../../src/index.ts';
import { ensureDom, interact, type Mounted, mount } from '../../../src/testing/index.ts';
import { WithAppHooks } from '../../../src/testing/app-hooks.tsx';

ensureDom();

let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const HOOK = referenceProofHookName('project');

/** A machine's project proof: a list it reads once, and says when it changed. */
const machine = (name: string, handles: Record<string, { key: string; archived?: boolean }>) => {
  const listeners = new Set<() => void>();
  const events: string[] = [];
  let known: Record<string, { key: string; archived?: boolean }> = {};
  const proof: ReferenceProof = {
    scope: 'machine',
    subscribe: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    watch: () => {
      events.push(`${name}:watch`);
      known = handles;
      return () => events.push(`${name}:release`);
    },
    prove: key => {
      const hit = known[key.toLowerCase()];
      return hit === undefined ? undefined : { key: hit.key, state: hit.archived === true ? 'archived' : 'open' };
    },
    href: key => `/d/${name}/projects/${key}`,
  };
  return {
    proof,
    events,
    changed: async () => {
      await interact(async () => {
        for (const listener of listeners) listener();
      });
    },
    set: (next: typeof handles) => {
      known = next;
    },
  };
};

const seen: (ReferenceProofView | undefined)[] = [];
function Probe({ daemon }: { readonly daemon: string }) {
  seen.push(useReferenceProof(daemon, 'project', 'f1'));
  return null;
}
const last = () => seen.at(-1);

describe('the kinds, one owner each', () => {
  test('terminals and pages are two kinds: a hook name with two providers is nobody', () => {
    expect([...REFERENCE_PROOF_KINDS]).toEqual([
      'project',
      'task',
      'attention',
      'topic',
      'loop',
      'skill',
      'terminal',
      'browser',
      'phone',
      'attachment',
      'pull',
    ]);
    expect(referenceProofHookName('terminal')).toBe('conversation.reference-proof.terminal');
    expect(referenceProofHookName('browser')).toBe('conversation.reference-proof.browser');
  });
});

describe('useReferenceProof', () => {
  test('without a provider there is no view, so the token stays prose', async () => {
    seen.length = 0;
    view = await mount(
      <WithAppHooks provided={{}}>
        <Probe daemon="d1" />
      </WithAppHooks>,
    );
    expect(last()).toBeUndefined();
  });

  test('a value of another shape is no provider', async () => {
    seen.length = 0;
    view = await mount(
      <WithAppHooks provided={{ [HOOK]: { scope: 'machine' } }}>
        <Probe daemon="d1" />
      </WithAppHooks>,
    );
    expect(last()).toBeUndefined();
  });

  test('starts the read while mounted and gives it back on unmount', async () => {
    seen.length = 0;
    const one = machine('d1', { ferretry: { key: 'ferretry' } });
    view = await mount(
      <WithAppHooks provided={{ [HOOK]: one.proof }}>
        <Probe daemon="d1" />
      </WithAppHooks>,
    );
    expect(one.events).toEqual(['d1:watch']);
    await view.unmount();
    view = null;
    expect(one.events).toEqual(['d1:watch', 'd1:release']);
  });

  test('a change between the first render and the subscription is not missed', async () => {
    seen.length = 0;
    const one = machine('d1', { ferretry: { key: 'ferretry' } });
    // The answer changes after the first render has read it and before React subscribes: the view must still be replaced, so every
    // token painted from the first one is proved again.
    const late = {
      ...one.proof,
      subscribe: (listener: () => void) => {
        one.set({ ferretry: { key: 'ferretry' }, later: { key: 'later' } });
        return one.proof.subscribe(listener);
      },
    };
    view = await mount(
      <WithAppHooks provided={{ [HOOK]: late }}>
        <Probe daemon="d1" />
      </WithAppHooks>,
    );
    expect(seen.length).toBeGreaterThan(1);
    expect(last()).not.toBe(seen[0]);
  });

  test('a changed list makes a new view, so every token is proved again', async () => {
    seen.length = 0;
    const one = machine('d1', { ferretry: { key: 'ferretry' } });
    view = await mount(
      <WithAppHooks provided={{ [HOOK]: one.proof }}>
        <Probe daemon="d1" />
      </WithAppHooks>,
    );
    const first = last();
    expect(first?.prove('ferretry')?.key).toBe('ferretry');
    expect(first?.prove('other')).toBeUndefined();
    one.set({ ferretry: { key: 'ferretry' }, other: { key: 'other' } });
    await one.changed();
    expect(last()).not.toBe(first);
    expect(last()?.prove('other')?.key).toBe('other');
  });

  test('TWO MACHINES: each reads its own proof, and an answer never crosses', async () => {
    seen.length = 0;
    const a = machine('da', { alpha: { key: 'alpha' } });
    const b = machine('db', { beta: { key: 'beta' } });
    const provided = {};
    const mountFor = async (daemon: string) => {
      seen.length = 0;
      const mounted = await mount(
        <WithAppHooks onDaemon={{ da: { [HOOK]: a.proof }, db: { [HOOK]: b.proof } }} provided={provided}>
          <Probe daemon={daemon} />
        </WithAppHooks>,
      );
      const read = last();
      await mounted.unmount();
      return read;
    };
    const onA = await mountFor('da');
    const onB = await mountFor('db');
    expect(onA?.prove('alpha')?.key).toBe('alpha');
    expect(onA?.prove('beta')).toBeUndefined();
    expect(onB?.prove('beta')?.key).toBe('beta');
    expect(onB?.prove('alpha')).toBeUndefined();
    expect(onA?.href('alpha')).toBe('/d/da/projects/alpha');
    expect(onB?.href('beta')).toBe('/d/db/projects/beta');
    expect(a.events).toEqual(['da:watch', 'da:release']);
    expect(b.events).toEqual(['db:watch', 'db:release']);
    // a machine that provides nothing proves nothing, whatever the other machine knows
    seen.length = 0;
    view = await mount(
      <WithAppHooks onDaemon={{ da: { [HOOK]: a.proof } }} provided={{}}>
        <Probe daemon="dc" />
      </WithAppHooks>,
    );
    expect(last()).toBeUndefined();
  });
});

describe('useProjectReferences', () => {
  let props: ReturnType<typeof useProjectReferences> = {};
  const navigated: string[] = [];
  function Props({ daemon }: { readonly daemon: string }) {
    props = useProjectReferences(daemon, 'f1', to => navigated.push(to));
    return null;
  }

  test('proves the current handle for an alias, says archived, and shows nothing for a closed one', async () => {
    const one = machine('d1', {
      'new-name': { key: 'new-name' },
      'old-name': { key: 'new-name' },
      shelved: { key: 'shelved', archived: true },
    });
    view = await mount(
      <WithAppHooks provided={{ [HOOK]: one.proof }}>
        <Props daemon="d1" />
      </WithAppHooks>,
    );
    expect(props.projectReferenceResolver?.('old-name')).toEqual({ handle: 'new-name', archived: false });
    expect(props.projectReferenceResolver?.('shelved')).toEqual({ handle: 'shelved', archived: true });
    expect(props.projectReferenceResolver?.('gone')).toBeNull();
    expect(props.projectHref?.('new-name')).toBe('/d/d1/projects/new-name');
  });

  test('a click navigates to the address the provider built', async () => {
    navigated.length = 0;
    const one = machine('d1', { ferretry: { key: 'ferretry' } });
    view = await mount(
      <WithAppHooks provided={{ [HOOK]: one.proof }}>
        <Props daemon="d1" />
      </WithAppHooks>,
    );
    props.onProjectOpen?.('ferretry');
    expect(navigated).toEqual(['/d/d1/projects/ferretry']);
  });

  test('no provider, no props', async () => {
    view = await mount(
      <WithAppHooks provided={{}}>
        <Props daemon="d1" />
      </WithAppHooks>,
    );
    expect(props).toEqual({});
  });
});

describe('useAttachmentReferences (a page that is not the chat: the Agenda)', () => {
  const ATTACHMENT_HOOK = referenceProofHookName('attachment');
  let props: ReturnType<typeof useAttachmentReferences> = {};
  const opened: string[] = [];
  function Props({ ferret }: { readonly ferret: string | undefined }) {
    props = useAttachmentReferences('d1', ferret);
    return null;
  }
  const key = `att_${'ab'.repeat(32)}/clip.mov`;
  const proof = (): ReferenceProof => ({
    scope: 'ferret',
    subscribe: () => () => undefined,
    watch: () => () => undefined,
    prove: wanted => (wanted === key ? { key, state: 'open', title: 'My clip.mov' } : { key: wanted, state: 'closed' }),
    open: wanted => void opened.push(wanted),
  });

  test('a held file proves open under its own name, a missing one is closed, and a press opens it', async () => {
    view = await mount(
      <WithAppHooks provided={{ [ATTACHMENT_HOOK]: proof() }}>
        <Props ferret="f1" />
      </WithAppHooks>,
    );
    expect(props.surfaceReferenceResolver?.({ kind: 'surface', surface: 'attachment', key })).toEqual({
      state: 'open',
      daemonId: 'd1',
      sessionId: 'f1',
      surface: 'attachment',
      key,
      label: 'My clip.mov',
    });
    expect(props.surfaceReferenceResolver?.({ kind: 'surface', surface: 'attachment', key: 'att_x/none.bin' })).toEqual(
      {
        state: 'closed',
      },
    );
    expect(props.surfaceReferenceResolver?.({ kind: 'surface', surface: 'terminal', key: 'dev' })).toBeUndefined();
    props.onSurfaceOpen?.({ state: 'open', daemonId: 'd1', sessionId: 'f1', surface: 'attachment', key } as never);
    expect(opened).toEqual([key]);
  });

  test('no ferret, or no provider: no props, the token stays prose', async () => {
    view = await mount(
      <WithAppHooks provided={{ [ATTACHMENT_HOOK]: proof() }}>
        <Props ferret={undefined} />
      </WithAppHooks>,
    );
    expect(props).toEqual({});
  });
});

describe('composeAttachmentReferences (an Agenda item from ferret X over the chat of ferret Y)', () => {
  const key = `att_${'ab'.repeat(32)}/clip.mov`;
  const mine = {
    surfaceReferenceResolver: () =>
      ({ state: 'open', daemonId: 'd1', sessionId: 'X', surface: 'attachment', key }) as never,
    onSurfaceOpen: () => void opened.push('mine'),
  };
  const opened: string[] = [];
  const outer = {
    // Y's own resolver: it would strike X's file through.
    surfaceReferenceResolver: (lookup: { surface: string }) =>
      lookup.surface === 'attachment'
        ? ({ state: 'closed' } as const)
        : ({ state: 'open', surface: lookup.surface } as never),
    onSurfaceOpen: () => void opened.push('outer'),
  };

  test('the item’s own ferret decides for an attachment; everything else goes to the outer surface', () => {
    const composed = composeAttachmentReferences(mine, outer);
    expect(composed.surfaceReferenceResolver?.({ kind: 'surface', surface: 'attachment', key })).toMatchObject({
      state: 'open',
      sessionId: 'X',
    });
    expect(composed.surfaceReferenceResolver?.({ kind: 'surface', surface: 'terminal', key: 'dev' })).toMatchObject({
      state: 'open',
      surface: 'terminal',
    });
    opened.length = 0;
    composed.onSurfaceOpen?.({ surface: 'attachment', key } as never);
    composed.onSurfaceOpen?.({ surface: 'terminal', key: 'dev' } as never);
    expect(opened).toEqual(['mine', 'outer']);
  });

  test('an item with no ferret of its own leaves the outer surface as it was', () => {
    expect(composeAttachmentReferences({}, outer)).toEqual({});
  });
});
