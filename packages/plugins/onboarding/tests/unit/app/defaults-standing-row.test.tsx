/**
 * THE PERMISSIONS ROW OF A STEP LEFT FOR LATER: it says only what a read of the files shows. While the read is on its way it says
 * "Checking what applies…" (never an earlier answer), when it did not come "Could not read what applies.", and it carries a tick only
 * when every tool is in effect. A change that waits says what applies meanwhile.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted, mount, must } from '@ferretry/app/testing';
import { RouterProvider } from '@ferretry/app/testing/router';
import { DefaultsSummary } from '../../../app/features/setup-flow/defaults-summary.tsx';
import { CHECKING, rowOf, type Standing, UNREADABLE } from '../../../app/features/permissions/permissions-model.ts';
import type { SummaryStep } from '../../../app/views/steps-screen.tsx';

ensureDom();

const A = `fy_daemon_${'a'.repeat(43)}`;
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const LEFT: SummaryStep = {
  plugin: 'onboarding',
  id: 'permissions',
  title: 'How much may ferrets do alone?',
  group: 'This machine',
  state: 'later',
  phase: 'daemon',
};

const draw = async (standing: Parameters<typeof DefaultsSummary>[0]['standing']) => {
  view = await mount(
    <RouterProvider>
      <DefaultsSummary daemon={A} steps={[LEFT]} standing={standing} />
    </RouterProvider>,
  );
  const row = must(view.container.querySelector('[data-defaults-row="onboarding.permissions"]'), 'the row');
  return {
    words: row.querySelector('.fy-end__note')?.textContent,
    state: row.getAttribute('data-defaults-state'),
    action: row.querySelector('.fy-end__go')?.textContent?.replace(/\s*›/u, '').trim(),
  };
};

const ok = (mode: 'auto' | 'skip'): Standing => ({ state: 'ok', mode });
const WAITS: Standing = { state: 'pending', mode: null };

describe('the Permissions row of a step left for later', () => {
  it('says it is checking until the read is there, with no tick', async () => {
    expect(await draw(CHECKING)).toEqual({ words: 'Checking what applies…', state: 'later', action: 'Change' });
  });

  it('says it could not read, with no tick, when the read did not come', async () => {
    expect(await draw(UNREADABLE)).toEqual({ words: 'Could not read what applies.', state: 'later', action: 'Change' });
  });

  it('carries the tick when every tool is in effect', async () => {
    const row = rowOf([
      { label: 'Claude Code', standing: ok('auto') },
      { label: 'Codex', standing: ok('skip') },
    ]);
    expect(await draw(row)).toEqual({
      words: 'Claude Code stays within limits. Codex acts without asking.',
      state: 'set',
      action: 'Change',
    });
  });

  it('carries NO tick when a change waits, and says what applies meanwhile', async () => {
    const row = rowOf([
      { label: 'Claude Code', standing: ok('auto') },
      { label: 'Codex', standing: WAITS },
    ]);
    expect(await draw(row)).toEqual({
      words:
        'Claude Code stays within limits. The change for Codex waits for your OK. Until then the old setting applies.',
      state: 'later',
      action: 'Change',
    });
  });
});
