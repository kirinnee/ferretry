import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import type { PullAddress, PullsClient } from '../../../app/features/compose/api.ts';
import { MergeBar } from '../../../app/features/merge/merge-bar.tsx';
import { canOfferMerge, rememberedMethod, rememberMethod } from '../../../app/features/merge/merge-model.ts';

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

function scripted(onMerge: (call: Call, count: number) => unknown, login: string | Error = 'octo-fake') {
  const calls: Call[] = [];
  const client: PullsClient = {
    call: (async (route: string, init?: { body?: Record<string, unknown>; headers?: Record<string, string> }) => {
      if (route.endsWith('/poster')) {
        if (login instanceof Error) throw login;
        return { id: 'github-4242', login };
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
const ready = async (mounted: Mounted) =>
  await settleUntil(() => button(mounted).textContent?.includes('@octo-fake') === true, 'the login', interact);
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
