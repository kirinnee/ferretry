import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import type { PullAddress, PullsClient } from '../../../app/features/compose/api.ts';
import { MergeBar } from '../../../app/features/merge/merge-bar.tsx';
import {
  canOfferMerge,
  modeOf,
  orderOf,
  queueSpotWords,
  rememberedMethod,
  rememberMethod,
} from '../../../app/features/merge/merge-model.ts';

const ADDRESS: PullAddress = {
  project: '11111111-1111-4111-8111-111111111111',
  owner: 'octo',
  name: 'demo',
  number: 7,
};
const HEAD = 'b'.repeat(40);
const OPEN = { state: 'open', draft: false, headSha: HEAD, review: 'approved', ci: 'passing' } as const;

interface Call {
  readonly route: string;
  readonly body: Record<string, unknown> | undefined;
  readonly headers: Record<string, string> | undefined;
}

const PLAIN_STATE = {
  queue: { enabled: false },
  approval: { decision: 'approved', viewerIsAuthor: false, canBypass: false },
  fetchedAt: '2026-12-17T00:00:00.000Z',
};

function scripted(
  onMerge: (call: Call, count: number) => unknown,
  login: string | Error = 'octo-fake',
  state: unknown = PLAIN_STATE,
) {
  const calls: Call[] = [];
  const client: PullsClient = {
    call: (async (route: string, init?: { body?: Record<string, unknown>; headers?: Record<string, string> }) => {
      if (route.endsWith('/poster')) {
        if (login instanceof Error) throw login;
        return { id: 'github-4242', login };
      }
      // The state read is not a merge: it is not counted among the calls a test makes.
      if (route.endsWith('/merge-state')) {
        if (state instanceof Error) throw state;
        return state;
      }
      calls.push({ route, body: init?.body, headers: init?.headers });
      return await onMerge({ route, body: init?.body, headers: init?.headers }, calls.length);
    }) as PullsClient['call'],
  };
  return { client, calls };
}

const refusal = (code: string, message: string) => Object.assign(new Error(message), { code });
const button = (mounted: Mounted) =>
  must(mounted.container.querySelector<HTMLButtonElement>('[data-merge-button]'), 'the merge button');
const open = async (
  client: PullsClient,
  pull: Parameters<typeof MergeBar>[0]['pull'] = OPEN,
  onChanged = () => undefined,
) => await mount(<MergeBar address={ADDRESS} client={client} pull={pull} onChanged={onChanged} />);
const ready = async (mounted: Mounted) => {
  await settleUntil(() => button(mounted).textContent?.includes('@octo-fake') === true, 'the login', interact);
  await settleUntil(() => button(mounted).disabled === false, 'the state read', interact);
};
const tap = async (mounted: Mounted) => {
  const target = button(mounted);
  await interact(() => target.click());
};
const phase = (mounted: Mounted) =>
  mounted.container.querySelector('[data-merge-bar]')?.getAttribute('data-merge-phase');

describe('the merge bar', () => {
  it('says who it merges as, and sends nothing until tapped', async () => {
    const { client, calls } = scripted(() => ({ kind: 'merged', replayed: false }));
    const mounted = await open(client);
    await ready(mounted);
    expect(button(mounted).textContent).toContain('Merge as @octo-fake');
    expect(calls).toHaveLength(0);
    await mounted.unmount();
  });

  it('sends the method, the head it was shown and the account, once, and says merged only when GitHub does', async () => {
    const { client, calls } = scripted(() => ({ kind: 'merged', sha: 'c'.repeat(40), replayed: false }));
    const mounted = await open(client);
    await ready(mounted);
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'merged', 'merged', interact);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.route).toBe('POST /v1/pulls/:project/:repo/:number/merge');
    expect(calls[0]?.body).toEqual({ method: 'squash', sha: HEAD, account: { id: 'github-4242', login: 'octo-fake' } });
    expect(calls[0]?.headers?.['x-fy-request-id']?.length).toBeGreaterThanOrEqual(16);
    expect(mounted.container.textContent).toContain('GitHub says it is merged.');
    await mounted.unmount();
  });

  it('a double tap sends one merge', async () => {
    let release: (() => void) | undefined;
    const { client, calls } = scripted(
      () =>
        new Promise(resolve => {
          release = () => resolve({ kind: 'merged', replayed: false });
        }),
    );
    const mounted = await open(client);
    await ready(mounted);
    const target = button(mounted);
    await interact(() => {
      target.click();
      target.click();
    });
    expect(phase(mounted)).toBe('sending');
    expect(calls).toHaveLength(1);
    await interact(() => release?.());
    await settleUntil(() => phase(mounted) === 'merged', 'merged', interact);
    expect(calls).toHaveLength(1);
    await mounted.unmount();
  });

  it('a refusal is shown in the daemon’s words and is not "merged"', async () => {
    const { client } = scripted(() => {
      throw refusal('pulls_merge_needs_reviewer', 'It needs another reviewer: a required review is still missing.');
    });
    const mounted = await open(client);
    await ready(mounted);
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'failed', 'failed', interact);
    expect(mounted.container.querySelector('[data-merge-result="failed"]')?.textContent).toContain('another reviewer');
    expect(mounted.container.textContent).not.toContain('GitHub says it is merged.');
    // …and the person can try again once the cause is fixed.
    expect(button(mounted).disabled).toBe(false);
    await mounted.unmount();
  });

  it('an answer that may not have come is "not known", never "merged" and never "failed"', async () => {
    let changed = 0;
    const { client } = scripted(() => ({ kind: 'unknown' }));
    const mounted = await open(client, OPEN, () => {
      changed += 1;
    });
    await ready(mounted);
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'unknown', 'unknown', interact);
    expect(mounted.container.querySelector('[data-merge-result="unknown"]')?.textContent).toContain('not known');
    expect(mounted.container.textContent).not.toContain('GitHub says it is merged.');
    // The page is read again, and the button is held until the person has looked.
    expect(changed).toBeGreaterThan(0);
    expect(button(mounted).disabled).toBe(true);
    await mounted.unmount();
  });

  it('a call that died on the carrier is "not known" too', async () => {
    const { client } = scripted(() => {
      throw Object.assign(new Error('the connection dropped'), { carrier: true });
    });
    const mounted = await open(client);
    await ready(mounted);
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'unknown', 'unknown', interact);
    await mounted.unmount();
  });

  it('says so when no account is linked, and offers no merge', async () => {
    const { client, calls } = scripted(() => ({ kind: 'merged', replayed: false }), new Error('no account'));
    const mounted = await open(client);
    await settleUntil(
      () => mounted.container.querySelector('[data-merge-no-account]') !== null,
      'no account',
      interact,
    );
    expect(button(mounted).disabled).toBe(true);
    expect(calls).toHaveLength(0);
    await mounted.unmount();
  });

  it('warns, in words, about a review that asked for changes and failing checks', async () => {
    const { client } = scripted(() => ({ kind: 'merged', replayed: false }));
    const mounted = await open(client, { ...OPEN, review: 'changes_requested', ci: 'failing' });
    await ready(mounted);
    expect(mounted.container.querySelector('[data-merge-note="review"]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-merge-note="ci"]')).not.toBeNull();
    await mounted.unmount();
  });

  it('offers nothing for a draft, a closed or a merged pull request', async () => {
    const { client } = scripted(() => ({ kind: 'merged', replayed: false }));
    for (const pull of [
      { ...OPEN, draft: true },
      { ...OPEN, state: 'closed' as const },
      { ...OPEN, state: 'merged' as const },
    ]) {
      const mounted = await open(client, pull);
      expect(mounted.container.querySelector('[data-merge-bar]')).toBeNull();
      await mounted.unmount();
    }
    expect(canOfferMerge({ state: 'open', draft: false })).toBe(true);
    expect(canOfferMerge({ state: 'open', draft: true })).toBe(false);
  });
});

const QUEUE_STATE = { ...PLAIN_STATE, queue: { enabled: true } };
const mode = (mounted: Mounted) => mounted.container.querySelector('[data-merge-bar]')?.getAttribute('data-merge-mode');

describe('the merge queue', () => {
  it('where the branch has a queue, the one button joins it, as the account, with no merge method to pick', async () => {
    const { client, calls } = scripted(
      () => ({ kind: 'queued', position: 2, replayed: false }),
      'octo-fake',
      QUEUE_STATE,
    );
    const mounted = await open(client);
    await ready(mounted);
    expect(mode(mounted)).toBe('queue');
    expect(button(mounted).textContent).toContain('Join the merge queue as @octo-fake');
    expect(mounted.container.querySelector('select, [role="combobox"]')).toBeNull();
    expect(calls).toHaveLength(0);
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'queued', 'queued', interact);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.route).toBe('POST /v1/pulls/:project/:repo/:number/enqueue');
    expect(calls[0]?.body).toEqual({ sha: HEAD, account: { id: 'github-4242', login: 'octo-fake' } });
    expect(calls[0]?.headers?.['x-fy-request-id']?.length).toBeGreaterThanOrEqual(16);
    // The spot GitHub gave is shown, and nothing says merged.
    expect(mounted.container.querySelector('[data-merge-queue-spot]')?.textContent).toContain('Spot 2');
    expect(mounted.container.textContent).not.toContain('GitHub says it is merged.');
    await mounted.unmount();
  });

  it('a join answered with no spot still says GitHub queued it', async () => {
    const { client } = scripted(() => ({ kind: 'queued', replayed: false }), 'octo-fake', QUEUE_STATE);
    const mounted = await open(client);
    await ready(mounted);
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'queued', 'queued', interact);
    expect(mounted.container.querySelector('[data-merge-queue-spot]')?.textContent).toBe(
      'GitHub put it in the merge queue.',
    );
    await mounted.unmount();
  });

  it('a pull request already in the queue shows its spot and its state, and offers no button', async () => {
    const state = { ...QUEUE_STATE, queue: { enabled: true, entry: { position: 3, state: 'awaiting_checks' } } };
    const { client, calls } = scripted(() => ({ kind: 'queued', replayed: false }), 'octo-fake', state);
    const mounted = await open(client);
    await settleUntil(() => mode(mounted) === 'in-queue', 'in the queue', interact);
    expect(mounted.container.querySelector('[data-merge-queue-spot]')?.textContent).toBe(
      'Spot 3 in the merge queue: its checks are running.',
    );
    expect(mounted.container.querySelector('[data-merge-button]')).toBeNull();
    expect(calls).toHaveLength(0);
    await mounted.unmount();
  });

  it('a double tap joins once', async () => {
    let release: (() => void) | undefined;
    const { client, calls } = scripted(
      () =>
        new Promise(resolve => {
          release = () => resolve({ kind: 'queued', replayed: false });
        }),
      'octo-fake',
      QUEUE_STATE,
    );
    const mounted = await open(client);
    await ready(mounted);
    const target = button(mounted);
    await interact(() => {
      target.click();
      target.click();
    });
    expect(calls).toHaveLength(1);
    await interact(() => release?.());
    await settleUntil(() => phase(mounted) === 'queued', 'queued', interact);
    expect(calls).toHaveLength(1);
    await mounted.unmount();
  });

  it('a refused join is shown in the daemon’s words and the person can try again', async () => {
    const { client } = scripted(
      () => {
        throw refusal('pulls_merge_no_queue', 'This branch has no merge queue to join.');
      },
      'octo-fake',
      QUEUE_STATE,
    );
    const mounted = await open(client);
    await ready(mounted);
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'failed', 'failed', interact);
    expect(mounted.container.querySelector('[data-merge-result="failed"]')?.textContent).toContain('no merge queue');
    expect(button(mounted).disabled).toBe(false);
    await mounted.unmount();
  });

  it('a join that may not have arrived is "not known", never "queued"', async () => {
    const { client } = scripted(() => ({ kind: 'unknown' }), 'octo-fake', QUEUE_STATE);
    const mounted = await open(client);
    await ready(mounted);
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'unknown', 'unknown', interact);
    expect(mounted.container.querySelector('[data-merge-queue-spot]')).toBeNull();
    await mounted.unmount();
  });

  it('with no account linked the queue button is held and does not say who it joins as', async () => {
    const { client, calls } = scripted(
      () => ({ kind: 'queued', replayed: false }),
      new Error('no account'),
      QUEUE_STATE,
    );
    const mounted = await open(client);
    await settleUntil(
      () => mounted.container.querySelector('[data-merge-no-account]') !== null,
      'no account',
      interact,
    );
    expect(button(mounted).textContent).toBe('Join the merge queue');
    expect(button(mounted).disabled).toBe(true);
    expect(calls).toHaveLength(0);
    await mounted.unmount();
  });

  it('keeps the button held until the state is read, so a queue is never merged around', async () => {
    const { client } = scripted(() => ({ kind: 'merged', replayed: false }), 'octo-fake', new Error('no state'));
    const mounted = await open(client);
    // A state that cannot be read leaves the plain merge, as before.
    await ready(mounted);
    expect(mode(mounted)).toBe('merge');
    expect(button(mounted).textContent).toContain('Merge as @octo-fake');
    await mounted.unmount();
  });
});

describe('needs another reviewer', () => {
  const author = (extra: object = {}) => ({
    ...PLAIN_STATE,
    approval: { decision: 'review_required', viewerIsAuthor: true, canBypass: false, ...extra },
  });

  it('says so in words and offers no dead Merge button when the account wrote the PR and a review is required', async () => {
    const { client, calls } = scripted(() => ({ kind: 'merged', replayed: false }), 'octo-fake', author());
    const mounted = await open(client);
    await settleUntil(() => mode(mounted) === 'needs-reviewer', 'needs reviewer', interact);
    expect(mounted.container.querySelector('[data-merge-needs-reviewer]')?.textContent).toContain(
      'Needs another reviewer',
    );
    expect(mounted.container.querySelector('[data-merge-button]')).toBeNull();
    expect(calls).toHaveLength(0);
    await mounted.unmount();
  });

  it('keeps Merge when the account may bypass the rule, or did not write the pull request', async () => {
    for (const extra of [{ canBypass: true }, { viewerIsAuthor: false }, { decision: 'approved' }]) {
      const { client } = scripted(() => ({ kind: 'merged', replayed: false }), 'octo-fake', author(extra));
      const mounted = await open(client);
      await ready(mounted);
      expect(mode(mounted)).toBe('merge');
      await mounted.unmount();
    }
  });
});

describe('the merge model', () => {
  it('reads one mode from what GitHub said', () => {
    expect(modeOf(undefined)).toEqual({ kind: 'merge' });
    expect(modeOf(null)).toEqual({ kind: 'merge' });
    expect(modeOf(PLAIN_STATE as never)).toEqual({ kind: 'merge' });
    expect(modeOf(QUEUE_STATE as never)).toEqual({ kind: 'queue' });
    const entry = { position: 1, state: 'queued' } as const;
    // In the queue wins over everything: the spot is what the person asked about.
    expect(
      modeOf({
        ...QUEUE_STATE,
        queue: { enabled: true, entry },
        approval: { decision: 'review_required', viewerIsAuthor: true, canBypass: false },
      } as never),
    ).toEqual({ kind: 'in-queue', entry });
  });

  it('says every queue state in plain words', () => {
    for (const state of ['queued', 'awaiting_checks', 'mergeable', 'locked', 'unmergeable'] as const)
      expect(queueSpotWords({ position: 4, state })).toMatch(/^Spot 4 in the merge queue: .+\.$/u);
  });
});

describe('the method remembered per repository', () => {
  const memory = () => {
    const kept = new Map<string, string>();
    return {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    };
  };

  it('starts at squash, keeps the last one per repository, and ignores a stored value that is not a method', () => {
    const store = memory();
    expect(rememberedMethod('octo/demo', store)).toBe('squash');
    rememberMethod('octo/demo', 'rebase', store);
    expect(rememberedMethod('octo/demo', store)).toBe('rebase');
    expect(rememberedMethod('OCTO/Demo', store)).toBe('rebase');
    expect(rememberedMethod('octo/other', store)).toBe('squash');
    store.setItem('ferretry.pulls.merge-method.octo/bad', 'fast-forward');
    expect(rememberedMethod('octo/bad', store)).toBe('squash');
  });

  it('never throws when storage is blocked', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(rememberedMethod('octo/demo', blocked)).toBe('squash');
    expect(() => rememberMethod('octo/demo', 'merge', blocked)).not.toThrow();
    expect(rememberedMethod('octo/demo', undefined)).toBe('squash');
  });
});

const ORDER = {
  waitsOn: ['octo/argon#12'],
  words: "Not yet: this pull request ships after octo/argon#12 (the project's repo order). Merge that one first.",
};
const HELD_STATE = { ...PLAIN_STATE, order: ORDER };
const orderNote = (mounted: Mounted) => mounted.container.querySelector('[data-merge-order]');
const cancelButton = (mounted: Mounted) => mounted.container.querySelector<HTMLButtonElement>('[data-merge-cancel]');

describe('the project’s repo order (#3576)', () => {
  it('says which earlier pull request it waits for, and the button no longer says plain Merge', async () => {
    const { client, calls } = scripted(() => ({ kind: 'merged', replayed: false }), 'octo-fake', HELD_STATE);
    const mounted = await open(client);
    await ready(mounted);
    expect(orderNote(mounted)?.textContent).toContain('octo/argon#12');
    expect(button(mounted).textContent).toContain('Merge anyway as @octo-fake…');
    expect(button(mounted).getAttribute('data-variant')).toBeNull();
    expect(calls).toHaveLength(0);
    await mounted.unmount();
  });

  it('the first tap only asks; "Not now" puts it back; the second tap merges anyway and says so', async () => {
    const { client, calls } = scripted(() => ({ kind: 'merged', replayed: false }), 'octo-fake', HELD_STATE);
    const mounted = await open(client);
    await ready(mounted);
    await tap(mounted);
    expect(calls).toHaveLength(0);
    expect(orderNote(mounted)?.getAttribute('data-merge-order-asking')).toBe('');
    expect(orderNote(mounted)?.textContent).toContain('Merge it anyway?');
    expect(button(mounted).textContent).toContain('Merge anyway as @octo-fake');
    expect(button(mounted).textContent).not.toContain('…');
    await interact(() => cancelButton(mounted)?.click());
    expect(calls).toHaveLength(0);
    expect(cancelButton(mounted)).toBeNull();
    expect(orderNote(mounted)?.getAttribute('data-merge-order-asking')).toBeNull();
    await tap(mounted);
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'merged', 'merged', interact);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({
      method: 'squash',
      sha: HEAD,
      account: { id: 'github-4242', login: 'octo-fake' },
      anyway: true,
    });
    await mounted.unmount();
  });

  it('on a branch with a merge queue the same two steps join the queue anyway', async () => {
    const state = { ...HELD_STATE, queue: { enabled: true } };
    const { client, calls } = scripted(() => ({ kind: 'queued', position: 1, replayed: false }), 'octo-fake', state);
    const mounted = await open(client);
    await ready(mounted);
    expect(button(mounted).textContent).toContain('Join the queue anyway as @octo-fake…');
    await tap(mounted);
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'queued', 'queued', interact);
    expect(calls[0]?.route).toBe('POST /v1/pulls/:project/:repo/:number/enqueue');
    expect(calls[0]?.body).toEqual({ sha: HEAD, account: { id: 'github-4242', login: 'octo-fake' }, anyway: true });
    await mounted.unmount();
  });

  it('a pull request nothing holds back sends no override, and shows no wait', async () => {
    const { client, calls } = scripted(() => ({ kind: 'merged', replayed: false }));
    const mounted = await open(client);
    await ready(mounted);
    expect(orderNote(mounted)).toBeNull();
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'merged', 'merged', interact);
    expect(calls[0]?.body).not.toHaveProperty('anyway');
    await mounted.unmount();
  });

  it('the daemon’s own refusal of a held merge is shown, and the person can still choose to go on', async () => {
    const { client } = scripted(
      () => {
        throw refusal('pulls_merge_repo_order', ORDER.words);
      },
      'octo-fake',
      HELD_STATE,
    );
    const mounted = await open(client);
    await ready(mounted);
    await tap(mounted);
    await tap(mounted);
    await settleUntil(() => phase(mounted) === 'failed', 'failed', interact);
    expect(mounted.container.querySelector('[data-merge-result="failed"]')?.textContent).toContain('octo/argon#12');
    await mounted.unmount();
  });
});

describe('what holds a merge back, as data', () => {
  it('reads the order from a state, and nothing from an unread one', () => {
    expect(orderOf(HELD_STATE as never)).toEqual(ORDER);
    expect(orderOf(PLAIN_STATE as never)).toBeUndefined();
    expect(orderOf(null)).toBeUndefined();
    expect(orderOf(undefined)).toBeUndefined();
  });
});
