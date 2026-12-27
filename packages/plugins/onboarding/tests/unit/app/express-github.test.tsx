/** Express's "Connect GitHub" panel: Git accounts' card is read by name; without one the page says so; Back is always there. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { ConnectGithubPage } from '../../../app/features/express/github-panel.tsx';

ensureDom();

let view: Mounted | undefined;
afterEach(async () => {
  await view?.unmount();
  view = undefined;
});

describe('Express: Connect GitHub after the first answer', () => {
  it('says connecting is not available when nothing provides the card, and Back returns to the last page', async () => {
    let backs = 0;
    view = await mount(<ConnectGithubPage daemon="studio" onBack={() => (backs += 1)} />);
    expect(view.container.querySelector('[data-express-github-none]')).not.toBeNull();
    const back = must(
      [...view.container.querySelectorAll('button')].find(node => (node.textContent ?? '').trim() === 'Done'),
      'the Done button',
    );
    await interact(() => back.click());
    expect(backs).toBe(1);
  });
});
