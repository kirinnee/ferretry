import { GatePort } from '@ferretry/core-gate/contract';
import { definePlugin, panel, route, socket } from '@ferretry/kernel/manifest';
import { RemotesPort } from '@ferretry/plugin-remotes/contract';
import { CONFIGURE_DEVICE, PHONE_AUDIT, PhonesChanged, USE_DEVICE } from './contract/index.ts';

const PERSON = { minimum: 'operator', caller: 'person', noStore: true } as const;
const NO_SECRET_HERE = {
  none: 'phone ids, names and shapes the owner’s own workers listed; no picture, no text read off a screen',
} as const;

/**
 * Devices: phone screens on workers. The daemon half of the phone-screen surface (design:
 * https://ferretry-surfaces.pages.dev/devices/): it lists the phones the workers' channels name, opens and closes a screen,
 * streams the newest picture, carries touch, keys and typing back, and reads the screen's text tree, all over the worker link
 * (docs/remotes.md, "The worker capability channel"). The phone itself runs on the worker; this machine holds no emulator.
 */
export default definePlugin({
  id: 'devices',
  title: 'Phone screens',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['view', 'command'],

  // Remotes lends who is linked and each link's bytes; with it off there are no workers and so no phones.
  uses: { remotes: RemotesPort },
  needs: { gate: GatePort },
  data: { publishes: [PhonesChanged] },

  ui: {
    // The phone screen tab beside a ferret: the list of phones, and one tab per open phone (app/features/phones-panel.tsx).
    panels: [panel('ferret.side', { id: 'phones', order: 35 })],
  },

  actions: {
    routes: [
      route('GET /v1/devices', {
        ...PERSON,
        capability: USE_DEVICE,
        audit: { skip: 'a read of which phones the linked workers list; changes nothing' },
        guard: { none: NO_SECRET_HERE.none },
      }),
      route('POST /v1/devices/:worker/:phone/open', {
        ...PERSON,
        capability: CONFIGURE_DEVICE,
        audit: { record: PHONE_AUDIT.opened },
        naturallyIdempotent: 'opening a phone that is open changes nothing: it answers the same screen',
        guard: NO_SECRET_HERE,
      }),
      route('POST /v1/devices/:worker/:phone/close', {
        ...PERSON,
        capability: CONFIGURE_DEVICE,
        audit: { record: PHONE_AUDIT.closed },
        naturallyIdempotent: 'closing a phone that is closed changes nothing',
        guard: NO_SECRET_HERE,
      }),
      route('POST /v1/devices/:worker/:phone/control', {
        ...PERSON,
        capability: USE_DEVICE,
        audit: { record: PHONE_AUDIT.control },
        naturallyIdempotent: 'take over and hand back set who holds the phone: setting it again changes nothing',
        guard: NO_SECRET_HERE,
      }),
      route('GET /v1/devices/:worker/:phone/tree', {
        ...PERSON,
        capability: USE_DEVICE,
        audit: { skip: 'a read of one screen’s text; changes nothing, and the text is never logged' },
        guard: 'secrets',
      }),
    ],
    sockets: [
      socket('GET /v1/devices/:worker/:phone/stream', {
        minimum: 'operator',
        caller: 'person',
        capability: USE_DEVICE,
        audit: {
          skip: 'attaching a screen to a phone that was opened (the open is the audited act); pictures are never logged',
        },
        // DECLARED GAP (design: "no way yet to hide a secret on a phone screen"): a picture cannot be masked. The grant, the
        // unlock and person-only are what stand between a screen and its viewer; test accounts only, until hiding is designed.
        guard: {
          none: 'pictures of a phone cannot be masked; the stream is a person’s, behind device.use and the unlock (docs/remotes.md, gaps)',
        },
      }),
    ],
  },
});
