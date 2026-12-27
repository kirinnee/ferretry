import { describe, expect, it } from 'bun:test';
import { interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { RepoOrderSection } from '../../../app/features/project-setup/repo-order-section.tsx';
import { saveRepoOrder } from '../../../app/features/project-setup/repo-order-api.ts';
import { type Call, clickEvent, refusal, scripted } from './support/client.ts';

const SET = 'PUT /v1/projects/:id/repo-order';
const ID = '11111111-1111-4111-8111-111111111111';

const press = (element: Element) => interact(() => element.dispatchEvent(clickEvent()));
const find = (mounted: Mounted, selector: string): Element => must(mounted.container.querySelector(selector), selector);
const rows = (mounted: Mounted): string[] =>
  [...mounted.container.querySelectorAll('[data-repo-order-row]')].map(
    row => row.getAttribute('data-repo-order-row') ?? '',
  );

describe('RepoOrderSection', () => {
  it('draws nothing for fewer than two repos', async () => {
    const mounted = await mount(
      <RepoOrderSection client={scripted({})} projectId={ID} order={['o/a']} onSaved={() => undefined} />,
    );
    expect(mounted.container.querySelector('[data-repo-order]')).toBeNull();
    await mounted.unmount();
  });

  it('moves a repo down, saves the whole list and tells the screen', async () => {
    const calls: Call[] = [];
    let saved = 0;
    const client = scripted({ [SET]: { order: ['o/b', 'o/a'] } }, calls);
    const mounted = await mount(
      <RepoOrderSection client={client} projectId={ID} order={['o/a', 'o/b']} onSaved={() => (saved += 1)} />,
    );
    expect(rows(mounted)).toEqual(['o/a', 'o/b']);
    expect((find(mounted, '[data-repo-order-up]') as HTMLButtonElement).disabled).toBe(true);
    await press(find(mounted, '[data-repo-order-down]'));
    await settleUntil(() => saved === 1, 'the screen told', interact);
    expect(calls.map(call => [call.route, call.params, call.body])).toEqual([
      [SET, { id: ID }, { order: ['o/b', 'o/a'] }],
    ]);
    expect(rows(mounted)).toEqual(['o/b', 'o/a']);
    await mounted.unmount();
  });

  it('puts the list back and quotes the refusal when the daemon says no', async () => {
    const client = scripted({ [SET]: refusal(409, 'the settings changed while you were editing') });
    const mounted = await mount(
      <RepoOrderSection client={client} projectId={ID} order={['o/a', 'o/b']} onSaved={() => undefined} />,
    );
    await press(find(mounted, '[data-repo-order-down]'));
    await settleUntil(
      () => mounted.container.querySelector('[data-repo-order-refusal]') !== null,
      'the refusal',
      interact,
    );
    expect(find(mounted, '[data-repo-order-refusal]').textContent).toContain('the settings changed');
    expect(rows(mounted)).toEqual(['o/a', 'o/b']);
    await mounted.unmount();
  });

  it('saveRepoOrder answers the order now in force', async () => {
    const client = scripted({ [SET]: { order: ['o/a'] } });
    expect(await saveRepoOrder(client, ID, ['o/A'])).toEqual(['o/a']);
  });

  it('with 120 repositories sends only the first 100, gives the rows past 100 no arrows and says why', async () => {
    const calls: Call[] = [];
    const all = Array.from({ length: 120 }, (_, n) => `o/r${String(n).padStart(3, '0')}`);
    const swapped = [all[1] as string, all[0] as string, ...all.slice(2)];
    const client = scripted({ [SET]: { order: swapped } }, calls);
    const mounted = await mount(
      <RepoOrderSection client={client} projectId={ID} order={all} onSaved={() => undefined} />,
    );
    const down = [...mounted.container.querySelectorAll<HTMLButtonElement>('[data-repo-order-down]')];
    const up = [...mounted.container.querySelectorAll<HTMLButtonElement>('[data-repo-order-up]')];
    expect(down[99]?.disabled).toBe(true);
    expect(up[100]?.disabled).toBe(true);
    expect(down[100]?.disabled).toBe(true);
    expect(find(mounted, '[data-repo-order-past-limit]').textContent).toContain('at most 100');
    await press(must(up[1], 'row 2 up'));
    await settleUntil(() => calls.length === 1, 'the save', interact);
    expect((must(calls[0], 'the call').body as { order: string[] }).order).toHaveLength(100);
    expect(rows(mounted)).toHaveLength(120);
    await mounted.unmount();
  });
});
