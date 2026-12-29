import { describe, expect, it } from 'bun:test';
import { publishHeldFiles, requestOpens } from '@ferretry/app';
import { interact, mount, must, noteClientDaemon, ShellContext } from '@ferretry/app/testing';
import type { ComponentProps } from 'react';
import { voiceSurfaces } from '../../../app/surfaces.tsx';

const NO_DAEMONS = { daemons: [], selected: null };

/** A shell that knows no machine and no hook: the pages ask it whether theirs is away. */
const BARE_SHELL = {
  runtime: {
    daemons: { get: () => undefined, subscribe: () => () => undefined, snapshot: () => NO_DAEMONS },
    appHook: () => undefined,
    deviceSync: () => undefined,
    linkProvision: () => undefined,
    subscribe: () => () => undefined,
    version: () => 0,
    surfaces: [],
  },
  plan: { panels: () => [] },
  views: { screens: new Map() },
  routes: { href: () => undefined },
} as unknown as ComponentProps<typeof ShellContext.Provider>['value'];

describe('a voice.yaml that waits for the person’s OK', () => {
  it('is one line with one Decide on each page that saves into it, and Decide opens its Request', async () => {
    const client = { call: async () => await Promise.reject(new Error('this machine did not answer')) };
    noteClientDaemon(client, 'voice-machine');
    const surfaces = voiceSurfaces(client as never, { speechAssets: null });
    await interact(() => publishHeldFiles('voice-machine', new Map([['voice.yaml', 'A3']])));
    for (const Page of [surfaces.VoiceTab, surfaces.VoiceReplyTab, surfaces.VoiceModeTab, surfaces.VoiceCleanupTab]) {
      const view = await mount(
        <ShellContext.Provider value={BARE_SHELL}>
          <Page />
        </ShellContext.Provider>,
      );
      expect(view.container.querySelectorAll('[data-held-decide]')).toHaveLength(1);
      expect(view.container.textContent).not.toContain('Settings › Files');
      await interact(() =>
        must(view.container.querySelector<HTMLElement>('[data-held-decide-button]'), 'Decide').click(),
      );
      expect(requestOpens.take('voice-machine')).toBe('A3');
      await view.unmount();
    }
    await interact(() => publishHeldFiles('voice-machine', undefined));
  });
});
