/**
 * A PAGE AT AN ADDRESS THE MACHINE TAKES NO PASSKEY FROM. The case it is for: the preview's page, opened on a machine that
 * now runs the ordinary build. The page's own build names the PAGE's address, so only the machine can say where to go.
 */
import { describe, expect, it } from 'bun:test';
import type { PairedDaemon, PasskeyNeed, PasskeyPorts } from '@ferretry/app';
import { DEFAULT_HOSTED_APP_ORIGIN, PREVIEW_ORIGIN } from '@ferretry/kernel/contract';
import type { PasskeysView } from '../../../contract/index.ts';
import { OTHER_ADDRESS_TITLE } from '../../../app/features/step-up/step-up-dialog.tsx';
import {
  isKnownAppAddress,
  otherAddressSentence,
  otherAppAddress,
  plainAppOrigin,
  REFUSED_ADDRESS_SENTENCE,
} from '../../../app/lib/machine-address.ts';
import { accessPasskey } from '../../../app/step-up-shell.tsx';
import { interact, mount, must } from '../../support/app/dom.ts';

const PREVIEW = PREVIEW_ORIGIN;
const NORMAL = DEFAULT_HOSTED_APP_ORIGIN;
/** An address only the machine knows: a self-hosted app, or the copy a machine somebody took over would send a person to. */
const STRANGE = 'https://app.example.test';
const BOX: PairedDaemon = {
  daemon: 'd1',
  machine: 'dev-box',
  deviceId: 'device-d1',
  address: 'http://127.0.0.1:40245',
  carriers: [],
  pairedAt: 1,
  lastSelectedAt: 1,
};

describe('the address a machine says', () => {
  it('is taken only as a bare https address, or this computer over http', () => {
    for (const good of [NORMAL, STRANGE, 'http://localhost:5173', 'http://127.0.0.1:8080'])
      expect(plainAppOrigin(good)).toBe(good);
    for (const bad of [
      undefined,
      '',
      'not an address',
      'http://app.example.test',
      'javascript:alert(1)',
      `${NORMAL}/`,
      `${NORMAL}/pair`,
      `${NORMAL}?a=1`,
      `${NORMAL}#a`,
      'https://user:word@app.example.test',
    ])
      expect(plainAppOrigin(bad)).toBeUndefined();
  });

  it('is another address only when the machine said one and the page is not at it', () => {
    expect(otherAppAddress({ appOrigin: NORMAL }, PREVIEW)).toBe(NORMAL);
    expect(otherAppAddress({ appOrigin: NORMAL }, NORMAL)).toBeUndefined();
    expect(otherAppAddress({}, PREVIEW)).toBeUndefined();
    expect(otherAppAddress({ appOrigin: `${NORMAL}/pair` }, PREVIEW)).toBeUndefined();
  });

  it("is one the page may lead to only when it is one of the app's own", () => {
    for (const own of [NORMAL, PREVIEW]) expect(isKnownAppAddress(own)).toBe(true);
    const near = new URL(NORMAL).hostname;
    for (const other of [
      STRANGE,
      `https://${near}.example.test`,
      `https://x-${near}`,
      `http://${near}`,
      'http://localhost:5173',
    ])
      expect(isKnownAppAddress(other)).toBe(false);
  });
});

const settle = async () => {
  for (let i = 0; i < 6; i += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
};

/** The REAL prompts of a page at `origin`, on a machine that answers `view` and refuses a wrong address as it does. */
const prompted = async (
  origin: string,
  view: PasskeysView | Promise<PasskeysView>,
  need: PasskeyNeed,
  options: Promise<void> = Promise.resolve(),
) => {
  const asked: string[] = [];
  const snapshot = { daemons: [BOX], selected: BOX.daemon };
  const ports: PasskeyPorts = {
    client: () =>
      ({
        call: async (route: string) => {
          asked.push(route);
          if (route === 'GET /v1/passkeys') return view;
          if (route.endsWith('/options')) {
            await options;
            throw Object.assign(new Error('refused'), { status: 403, code: 'step_up_origin_not_allowed' });
          }
          throw Object.assign(new Error('The daemon answered 404.'), { status: 404, code: 'not_found' });
        },
        subscribe: () => () => {},
      }) as never,
    daemons: { snapshot: () => snapshot, subscribe: () => () => {} },
    origin,
    credentials: { create: async () => null, get: async () => null },
  };
  const provision = accessPasskey(ports);
  const screen = await mount(<provision.Prompts />);
  await interact(() => void provision.handler.confirm(BOX, need, 'explicit'));
  await settle();
  return { screen, asked, dialog: () => must(screen.container.querySelector('[data-step-up-dialog]'), 'the prompt') };
};

const NEEDS: readonly PasskeyNeed[] = [{ kind: 'unlock' }, { kind: 'step-up', act: 'open a terminal' }];
const OPEN: PasskeysView = { passkeys: [], registration: 'first-window' };
const CLOSED: PasskeysView = { passkeys: [], registration: 'closed', deviceName: 'Laptop' };

describe('the prompt of the preview page on an ordinary machine', () => {
  for (const need of NEEDS)
    for (const said of [OPEN, CLOSED])
      it(`leads to the machine's address before any press: no passkey and no command (${need.kind}, ${said.registration})`, async () => {
        const { screen, asked, dialog } = await prompted(PREVIEW, { ...said, appOrigin: NORMAL }, need);
        try {
          expect(dialog().querySelector('h2')?.textContent).toBe(OTHER_ADDRESS_TITLE);
          expect(dialog().textContent).toContain(otherAddressSentence(NORMAL));
          expect(dialog().querySelector('[data-passkey-other-address]')?.getAttribute('href')).toBe(NORMAL);
          // The circle: the page's own address is never the one it sends the person to.
          expect(dialog().textContent).not.toContain(PREVIEW);
          expect(dialog().querySelector('[data-step-up-confirm]')).toBeNull();
          expect(dialog().textContent).not.toContain('it can add one now');
          expect(dialog().textContent).not.toContain('passkey window');
          expect(asked.every(route => route.startsWith('GET '))).toBe(true);
        } finally {
          await screen.unmount();
        }
      });

  for (const need of NEEDS)
    it(`says an address that is not the app's own as text, with no link to it (${need.kind})`, async () => {
      const { screen, dialog } = await prompted(PREVIEW, { ...CLOSED, appOrigin: STRANGE }, need);
      try {
        expect(dialog().querySelector('h2')?.textContent).toBe(OTHER_ADDRESS_TITLE);
        expect(dialog().textContent).toContain(STRANGE);
        expect(dialog().textContent).toContain('Only open it if you know this address.');
        expect(dialog().querySelector('a')).toBeNull();
        expect(dialog().querySelector('[data-step-up-confirm]')).toBeNull();
        // The one answer left is the way out.
        expect([...dialog().querySelectorAll('button')].map(button => button.textContent)).toEqual(['Cancel']);
      } finally {
        await screen.unmount();
      }
    });

  for (const need of NEEDS)
    it(`keeps the address that arrives while a confirmation runs, when that confirmation fails (${need.kind})`, async () => {
      const said = Promise.withResolvers<PasskeysView>();
      const refused = Promise.withResolvers<void>();
      const { screen, dialog } = await prompted(PREVIEW, said.promise, need, refused.promise);
      try {
        const button = must(dialog().querySelector<HTMLButtonElement>('[data-step-up-confirm]'), 'the button');
        button.focus();
        await interact(() => button.click());
        said.resolve({ passkeys: [], registration: 'closed', appOrigin: NORMAL });
        await settle();
        refused.resolve();
        await settle();
        expect(dialog().querySelector('[data-passkey-other-address]')?.getAttribute('href')).toBe(NORMAL);
        expect(dialog().querySelector('[data-step-up-confirm]')).toBeNull();
        expect(dialog().contains(document.activeElement)).toBe(true);
      } finally {
        await screen.unmount();
      }
    });

  it("keeps today's words at the machine's own address, for a test build and an ordinary one", async () => {
    for (const address of [PREVIEW, NORMAL]) {
      const open = await prompted(address, { ...OPEN, appOrigin: address }, { kind: 'unlock' });
      expect(open.dialog().textContent).toContain('it can add one now');
      expect(open.dialog().querySelector('[data-passkey-other-address]')).toBeNull();
      await open.screen.unmount();
      const closed = await prompted(address, { ...CLOSED, appOrigin: address }, { kind: 'unlock' });
      expect(closed.dialog().textContent).toContain("fy passkey window 'Laptop'");
      expect(closed.dialog().querySelector('[data-passkey-other-address]')).toBeNull();
      await closed.screen.unmount();
    }
  });

  it('names no address for an older machine that did not say its own, not even after the press', async () => {
    const { screen, dialog } = await prompted(PREVIEW, OPEN, { kind: 'unlock' });
    try {
      expect(dialog().querySelector('[data-passkey-other-address]')).toBeNull();
      await interact(() =>
        must(dialog().querySelector<HTMLButtonElement>('[data-step-up-confirm]'), 'the button').click(),
      );
      await settle();
      expect(dialog().querySelector('[data-step-up-failure]')?.textContent).toBe(REFUSED_ADDRESS_SENTENCE);
      expect(dialog().textContent).not.toContain('https://');
    } finally {
      await screen.unmount();
    }
  });
});
