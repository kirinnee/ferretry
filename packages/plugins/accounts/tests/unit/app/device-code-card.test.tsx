import { afterEach, describe, expect, it } from 'bun:test';
import { type DeviceCode, DeviceCodeSchema } from '../../../contract/routes/index.ts';
import { DeviceCodeCard } from '../../../app/features/sign-in-approval/device-code-card.tsx';
import { deviceCodeCardModel } from '../../../app/lib/device-code-card.ts';
import { type Mounted, mount } from '../../support/app/dom.ts';
import { click, settle } from '../../support/app/dom-form.ts';

const mounted: Mounted[] = [];
afterEach(async () => {
  for (const each of mounted.splice(0)) await each.unmount();
});

const AT = '2026-12-19T09:00:00.000Z';
const request = (over: Record<string, unknown> = {}): DeviceCode =>
  DeviceCodeSchema.parse({
    id: `dc_${'0'.repeat(23)}1`,
    ferret: 'mvwxxxhv-11b529cb',
    agentName: 'marlow',
    terminal: 'dev',
    program: 'aws',
    service: 'aws',
    account: { id: 'PROD', label: 'Prod AWS' },
    code: 'QBTH-MWKR',
    host: 'device.sso.us-east-1.amazonaws.com',
    path: '/',
    amber: 'program',
    raisedAt: AT,
    expiresAt: '2099-12-19T09:10:00.000Z',
    state: 'waiting',
    ...over,
  });

const draw = async (value: DeviceCode, onDismiss = async () => undefined) => {
  const view = await mount(<DeviceCodeCard request={value} onDismiss={onDismiss} />);
  mounted.push(view);
  return view;
};

describe('device-code card', () => {
  it('names who asked and for what, shows the code and the address as text, and offers NO open button', async () => {
    const { container } = await draw(request());
    expect(container.querySelector('[data-device-code-title]')?.textContent).toBe('AWS sign-in');
    expect(container.querySelector('[data-device-code-who]')?.textContent).toBe('marlow ran aws in terminal dev.');
    expect(container.querySelector('[data-device-code-what]')?.textContent).toBe(
      'To sign in as Prod AWS, the terminal showed this address:',
    );
    expect(container.querySelector('[data-device-code-address]')?.textContent).toBe(
      'device.sso.us-east-1.amazonaws.com',
    );
    expect(container.querySelector('[data-device-code-value]')?.textContent).toBe('QBTH-MWKR');
    // No terminal code is trusted: the warning is always there while live, and nothing on the card opens a page.
    expect(container.querySelector('[data-device-code-warning]')?.textContent).toContain('cannot prove who printed');
    expect(container.querySelector('[data-device-code-open]')).toBeNull();
    expect(container.querySelector('a')).toBeNull();
    expect(deviceCodeCardModel(request({ host: 'github.com', path: '/login/device' })).address).toBe(
      'github.com/login/device',
    );
  });

  it('is AMBER with the warning and NO open button for every reason', async () => {
    for (const amber of ['host', 'program', 'several']) {
      const { container } = await draw(
        request({ amber, service: amber === 'host' ? 'other' : 'aws', host: 'login.evil.example' }),
      );
      expect(container.querySelector('[data-device-code-amber]')?.getAttribute('data-device-code-amber')).toBe(amber);
      expect(container.querySelector('[data-device-code-warning]')?.textContent?.length).toBeGreaterThan(40);
      expect(container.querySelector('[data-device-code-open]')).toBeNull();
      expect(container.querySelector('[data-device-code-value]')?.textContent).toBe('QBTH-MWKR');
    }
  });

  it('says the program is not proved when the kernel proved none, and leaves the account out when it is not given', () => {
    const { program: _program, account: _account, ...rest } = request();
    const model = deviceCodeCardModel(DeviceCodeSchema.parse({ ...rest, amber: 'program' }));
    expect(model.who).toBe('marlow ran a program that is not proved in terminal dev.');
    expect(model.what).toBe('To sign in, the terminal showed this address:');
    expect(model).not.toHaveProperty('open');
  });

  it('sends "Not me — stop" and offers it only while waiting', async () => {
    let sent = 0;
    const { container } = await draw(request(), async () => {
      sent += 1;
    });
    await click(container.querySelector('[data-device-code-dismiss]') as HTMLElement);
    await settle();
    expect(sent).toBe(1);
    const done = await draw(request({ state: 'finished' }));
    expect(done.container.querySelector('[data-device-code-dismiss]')).toBeNull();
    expect(done.container.querySelector('[data-device-code-warning]')).toBeNull();
    expect(done.container.querySelector('[data-device-code-settled]')?.textContent).toContain('left the terminal');
  });

  it('treats a code past its time as expired: no button, no dismiss', () => {
    const model = deviceCodeCardModel(request({ expiresAt: AT }), Date.parse(AT) + 1);
    expect(model.settled).toBe('The code ran out of time.');
    expect(model.warning).toBeUndefined();
    expect(model.canDismiss).toBe(false);
  });
});
