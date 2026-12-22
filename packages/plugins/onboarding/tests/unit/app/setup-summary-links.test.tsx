/**
 * WHERE A PAGE LEFT FOR LATER IS FINISHED, on the closing page: each row links to the place that really holds it. The Passkey page of this
 * device (skipped with "Skip for now") links to Settings › Security, where a passkey can be added, never to This device, which has none.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted, mount, must } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import { SetupSummary } from '../../../app/features/setup-flow/setup-summary.tsx';
import type { SummaryStep } from '../../../app/views/steps-screen.tsx';

ensureDom();

const A = `fy_daemon_${'a'.repeat(43)}`;
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const client = (plugin: string, id: string, title: string, state: SummaryStep['state']): SummaryStep => ({
  plugin,
  id,
  title,
  group: title,
  state,
  phase: 'client',
});

describe('the closing page links a page left for later to the place that holds it', () => {
  it('the Passkey row opens Settings › Security of the machine, not This device', async () => {
    view = await mount(
      <RouterProvider>
        <SetupSummary daemon={A} steps={[client('access', 'passkey', 'Passkey', 'later')]} />
      </RouterProvider>,
    );
    const link = must(view.container.querySelector('[data-onboarding-later-link="access"]'), 'the passkey row link');
    expect(link.getAttribute('href')).toBe(`/d/${A}/settings/access/security`);
    expect(link.getAttribute('href')).not.toContain('/settings/device');
  });
});
