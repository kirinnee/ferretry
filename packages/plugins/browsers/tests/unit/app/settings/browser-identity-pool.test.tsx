import { describe, expect, it } from 'bun:test';
import { interact, mount, must } from '@ferretry/app/testing';
import { BrowserIdentityPool } from '../../../../app/features/settings/browser-identity-pool.tsx';
import { type BrowsersChange, editedBrowsersText } from '../../../../app/lib/browsers-config.ts';
import { recordingClient } from '../../../support/app/client.ts';

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};

const pool = async (
  setting: Parameters<typeof BrowserIdentityPool>[0]['setting'],
  outcome: 'saved' | 'pending' | 'refused' = 'saved',
) => {
  const saved: BrowsersChange[] = [];
  const { client } = recordingClient(route =>
    route === 'GET /v1/config/status'
      ? {
          pending: [
            {
              path: 'browsers.yaml',
              etag: 'e',
              changes: ['the work browser identity now rotates through the proxy pool'],
            },
          ],
        }
      : new Error(route),
  );
  const view = await mount(
    <BrowserIdentityPool
      client={client}
      identity="work"
      setting={setting}
      mayChange
      save={async change => {
        saved.push(change);
        return outcome === 'pending'
          ? { kind: 'pending', sentence: 'held' }
          : outcome === 'refused'
            ? { kind: 'refused', sentence: 'The file changed since it was read.' }
            : { kind: 'saved' };
      }}
    />,
  );
  const pick = async (which: 'Rotate' | 'Sticky'): Promise<void> => {
    const segment = [...view.container.querySelectorAll('[role="radio"]')].find(one => one.textContent === which);
    await interact(() => must(segment as HTMLElement | null, which).click());
    await settle();
  };
  return { saved, view, pick };
};

describe('Settings › Browser › an identity’s proxy pool', () => {
  it('shows Rotate | Sticky with the chosen one on, and says what the choice means', async () => {
    const { view } = await pool({ proxyMode: 'sticky' });
    const on = [...view.container.querySelectorAll('[role="radio"]')].filter(
      one => one.getAttribute('aria-checked') === 'true',
    );
    expect(on.map(one => one.textContent)).toEqual(['Sticky']);
    expect(view.container.textContent).toContain('One proxy of the pool, kept');
    await view.unmount();
  });

  it('an identity not on the pool has neither on and says where it goes instead', async () => {
    const { view } = await pool(undefined);
    expect(view.container.querySelectorAll('[aria-checked="true"]').length).toBe(0);
    expect(view.container.textContent).toContain('Not using the proxy pool');
    await view.unmount();
  });

  it('a change is saved as that identity’s proxyMode, and a held one says what waits and why', async () => {
    const { saved, view, pick } = await pool({ proxyMode: 'sticky' }, 'pending');
    await pick('Rotate');
    expect(saved).toEqual([{ identityMode: { key: 'work', mode: 'rotate' } }]);
    const note = view.container.querySelector('[data-browser-identity-pool-note]')?.textContent ?? '';
    expect(note).toContain('now rotates through the proxy pool');
    expect(note).toContain('earlier route stays until you confirm');
    await view.unmount();
  });

  it('a refused save says why, and an identity with its own proxy offers no choice', async () => {
    const refused = await pool({ proxyMode: 'sticky' }, 'refused');
    await refused.pick('Rotate');
    expect(refused.view.container.querySelector('[data-browser-identity-pool-note]')?.textContent).toBe(
      'The file changed since it was read.',
    );
    await refused.view.unmount();
    const own = await pool({ proxy: { url: 'http://p.example:1', bypass: [] } as never });
    expect(own.view.container.querySelector('[role="radio"]')).toBeNull();
    expect(own.view.container.textContent).toContain('names its own proxy');
    await own.view.unmount();
  });
});

describe('writing an identity’s proxy mode', () => {
  const text = 'identities:\n  work:\n    proxyMode: sticky\n    pool: us1\n  other: {}\n';
  it('rotate drops the named pool entry (a rotating identity names none) and keeps every other identity', () => {
    const edited = editedBrowsersText(text, { identityMode: { key: 'work', mode: 'rotate' } });
    expect(edited).toContain('proxyMode: rotate');
    expect(edited).not.toContain('pool: us1');
    expect(edited).toContain('other: {}');
  });
  it('sticky keeps the entry it named, and an identity not yet in the file gets one', () => {
    expect(editedBrowsersText(text, { identityMode: { key: 'work', mode: 'sticky' } })).toContain('pool: us1');
    expect(editedBrowsersText('mode: headless\n', { identityMode: { key: 'agent', mode: 'sticky' } })).toContain(
      'proxyMode: sticky',
    );
  });
});
