/** Settings › Browser on a machine that asks for the passkey before it shows its browser: that is no failure, and one press shows both parts. */
import { expect, it } from 'bun:test';
import { interact, mount, must } from '@ferretry/app/testing';
import { useState } from 'react';
import { BrowserIdentitiesSection } from '../../../../app/features/settings/browser-identities-section.tsx';
import { BrowserTab } from '../../../../app/features/settings/browser-tab.tsx';
import { recordingClient, refusal } from '../../../support/app/client.ts';

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 30; turn += 1) await Promise.resolve();
  });
};
const WANTS = refusal(
  403,
  'using the browser needs a passkey confirmation from this device.',
  'grant_step_up_required',
);
const GUARDED = ['GET /v1/browser/state', 'GET /v1/browser/identities'];

it('asks to confirm instead of saying that nothing loaded, and one press reads both parts as the person’s own', async () => {
  let gives = false;
  const { client, calls } = recordingClient((route, init) => {
    if (route === 'GET /v1/config/file')
      return { path: 'browsers.yaml', exists: true, text: 'mode: headless\n', etag: 'e1', state: 'ok' };
    if (GUARDED.includes(route) && !(gives && init?.quiet === false)) return WANTS;
    if (route === 'GET /v1/browser/state') return { state: 'running' };
    if (route === 'GET /v1/browser/identities')
      return { maxRunning: 4, identities: [{ identity: 'agent', builtIn: true, engine: 'chromium', running: false }] };
    return new Error('not in this row');
  });
  const view = await mount(<BrowserTab client={client} />);
  await settle();
  const root = view.container;
  const asks = () => [...root.querySelectorAll<HTMLElement>('[data-confirm-to-see]')];
  expect(asks().map(each => each.querySelector('p')?.textContent)).toEqual([
    'This machine wants your passkey before it says whether its browser is running.',
    'This machine wants your passkey before it shows its identities.',
  ]);
  expect(root.textContent).not.toContain('did not');
  expect(calls.filter(call => call.init?.quiet === false)).toEqual([]);
  const press = async () => {
    await interact(() => must(asks()[0]?.querySelector('button'), 'the way to it').click());
    await settle();
  };
  // Put away: both still ask.
  await press();
  expect(asks()).toHaveLength(2);
  gives = true;
  await press();
  expect(asks()).toEqual([]);
  expect(root.querySelector('[data-browser-state]')?.textContent).toBe('Running · direct, no proxy.');
  expect(root.querySelector('[data-browser-identity="agent"]')).not.toBeNull();
  await view.unmount();
});

it('a changed file is read again by the page itself, so that read never opens the prompt', async () => {
  const { client, calls } = recordingClient(() => ({ maxRunning: 4, identities: [] }));
  let change: (etag: string) => void = () => undefined;
  function Page() {
    const [etag, setEtag] = useState('e1');
    change = setEtag;
    return (
      <BrowserIdentitiesSection
        authority={null}
        client={client}
        document={{ config: {}, text: '', etag, held: false, stealthHeld: false } as never}
        onConfirm={() => undefined}
        presses={1}
        save={async () => ({ kind: 'saved' })}
      />
    );
  }
  const view = await mount(<Page />);
  await settle();
  await interact(() => change('e2'));
  await settle();
  const reads = calls.filter(call => call.route === 'GET /v1/browser/identities');
  expect(reads.map(call => call.init?.quiet)).toEqual([undefined, undefined]);
  await view.unmount();
});
