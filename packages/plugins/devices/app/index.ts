import { provideToShell } from '@ferretry/app';
import { implementApp } from '@ferretry/kernel/manifest';
import { createElement } from 'react';
import manifest from '../manifest.ts';
import { PhonesPanel } from './features/phones-panel.tsx';
import { referenceProofHooks } from './reference-proof-hooks.ts';

/**
 * Devices (app half): the phone screen tab. The shell hands this half its daemon's own client; every list, open, take-over and
 * the picture stream ride it, so what a phone shows is only what the daemon lets this device see (the `device` grant and the
 * unlock). Without a ferret there is no side pane to draw in, so the panel needs only the client.
 */
const half = implementApp(manifest, {
  build: ({ client }) => ({
    panels: {
      phones: ({ subject, intent }) =>
        subject === undefined
          ? null
          : createElement(PhonesPanel, { client, ...(intent === undefined ? {} : { intent }) }),
    },
  }),
});

export default provideToShell(half, { hooks: referenceProofHooks });
