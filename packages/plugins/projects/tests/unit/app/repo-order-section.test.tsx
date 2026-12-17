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
});
