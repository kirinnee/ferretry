/**
 * SETTINGS › FILES: a held edit has a Discard beside Confirm. Discard is `POST /v1/config/discard {path, etag}` (a person's
 * only; no passkey of its own, because it only tightens), and what waits is read again after it, whatever it answered.
 */
import { describe, expect, it } from 'bun:test';
import { interact, mount, must } from '@ferretry/app/testing';
import { createElement } from 'react';
import { ConfigFilesSurface } from '../../../app/config-files/panel.tsx';
import { recordingClient } from '../../support/app-client.ts';

const held = { path: 'warden.yaml', etag: 'e1', changes: ['raises the daily spend cap'] };
const status = (pending: readonly object[]) => ({
  directory: '/h/config',
  files: [{ path: 'warden.yaml', kind: 'warden', state: pending.length === 0 ? 'ok' : 'pending' }],
  issues: [],
  pending,
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};

function surface(discard: unknown) {
  let waiting: readonly object[] = [held];
  const recorded = recordingClient(route => {
    if (route === 'GET /v1/config/status') return status(waiting);
    if (route === 'POST /v1/config/discard') {
      if (discard instanceof Error) return discard;
      if ((discard as { discarded: boolean }).discarded) waiting = [];
      return discard;
    }
    return {};
  });
  return recorded;
}

/** Presses Discard, which only asks, then "Discard it". */
async function discardIt(view: { readonly container: HTMLElement }): Promise<void> {
  await interact(() =>
    must(view.container.querySelector<HTMLButtonElement>('[data-config-discard="warden.yaml"]'), 'discard').click(),
  );
  await interact(() =>
    must(
      view.container.querySelector<HTMLButtonElement>('[data-config-discard-yes="warden.yaml"]'),
      'discard it',
    ).click(),
  );
}

describe('Discard beside Confirm in Settings › Files', () => {
  it('asks first and says what else goes; Keep it drops nothing', async () => {
    const { client, calls } = surface({ path: 'warden.yaml', discarded: true });
    const view = await mount(createElement(ConfigFilesSurface, { client }));
    await settle();
    await interact(() =>
      must(view.container.querySelector<HTMLButtonElement>('[data-config-discard="warden.yaml"]'), 'discard').click(),
    );
    expect(view.container.querySelector('[data-config-discard-ask="warden.yaml"]')?.textContent).toBe(
      'Discard puts back the version in effect. This also drops everything else saved in this file since then.',
    );
    expect(calls.some(call => call.route === 'POST /v1/config/discard')).toBe(false);
    await interact(() =>
      must(
        view.container.querySelector<HTMLButtonElement>('[data-config-discard-keep="warden.yaml"]'),
        'keep it',
      ).click(),
    );
    expect(view.container.querySelector('[data-config-discard-ask]')).toBeNull();
    expect(calls.some(call => call.route === 'POST /v1/config/discard')).toBe(false);
    await view.unmount();
  });

  it('drops the edit by the etag shown, then reads what waits again', async () => {
    const { client, calls } = surface({ path: 'warden.yaml', discarded: true });
    const view = await mount(createElement(ConfigFilesSurface, { client }));
    await settle();
    expect(view.container.querySelector('[data-config-confirm="warden.yaml"]')).not.toBeNull();
    await discardIt(view);
    await settle();
    const post = calls.find(call => call.route === 'POST /v1/config/discard');
    expect(post?.init?.body).toEqual({ path: 'warden.yaml', etag: 'e1' });
    expect(calls.filter(call => call.route === 'GET /v1/config/status').length).toBeGreaterThan(1);
    expect(view.container.querySelector('[data-config-pending="warden.yaml"]')).toBeNull();
    await view.unmount();
  });

  it('says so when the change moved, and when the machine refuses', async () => {
    for (const [reply, words] of [
      [{ path: 'warden.yaml', discarded: false }, 'no longer the one waiting'],
      [
        Object.assign(new Error('this device may not change warden.yaml'), { status: 403 }),
        'may not change warden.yaml',
      ],
    ] as const) {
      const { client } = surface(reply);
      const view = await mount(createElement(ConfigFilesSurface, { client }));
      await settle();
      await discardIt(view);
      await settle();
      expect(view.container.querySelector('[data-config-discard-failed]')?.textContent).toContain(words);
      await view.unmount();
    }
  });

  it('is disabled and reads Discarding… while the daemon answers', async () => {
    let release: (value: unknown) => void = () => undefined;
    const slow = new Promise<unknown>(resolve => {
      release = resolve;
    });
    const { client } = recordingClient(route =>
      route === 'GET /v1/config/status' ? status([held]) : route === 'POST /v1/config/discard' ? slow : {},
    );
    const view = await mount(createElement(ConfigFilesSurface, { client }));
    await settle();
    await discardIt(view);
    const button = must(
      view.container.querySelector<HTMLButtonElement>('[data-config-discard="warden.yaml"]'),
      'discard',
    );
    expect(button.disabled).toBe(true);
    expect(button.textContent).toBe('Discarding…');
    release({ path: 'warden.yaml', discarded: true });
    await settle();
    await view.unmount();
  });
});
