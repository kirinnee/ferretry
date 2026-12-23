import { expect, test } from 'bun:test';
import { generated } from '../../../src/generated/surfaces.ts';
import { bootApp, pass } from './frame-fixtures.tsx';

test('diag', async () => {
  const seen: string[] = [];
  for (const path of ['/d/ws/settings/conversation/conversation', '/d/ws/settings/agenda/agenda']) {
    const app = await bootApp({ surfaces: generated.surfaces, machines: ['ws'], path, reads: 'never' });
    try {
      await pass(3_500);
      const page = app.view.container.querySelector('.fy-settings-page');
      seen.push(`${path} :: page=${page === null ? 'NONE' : 'yes'} marker=${page?.hasAttribute('data-machine-offline')} line=${app.view.container.querySelector('[data-settings-offline]') !== null} loading=${page?.querySelectorAll('[data-loading]').length} html=${(page?.innerHTML ?? app.view.container.innerHTML).slice(0, 700)}`);
    } finally {
      await app.view.unmount();
    }
  }
  expect(seen.join('\n\n')).toBe('');
});
