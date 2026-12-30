import { afterEach, describe, expect, test } from 'bun:test';
import { act } from 'react';
import { voiceSurfaces } from '../../../app/surfaces.tsx';
import { type Mounted, mount } from '../../support/app/dom.ts';

/**
 * Settings › Voice on 5.0 said "This copy of Ferretry was built without the on-device speech engine" for every
 * engine, because the page's one voice store was built with no speech assets. These pin that the build's worker and
 * binary URLs reach the store, that the app half passes them, and that the build emits them.
 */

const BUILT_WITHOUT = 'built without the on-device speech engine';
const client = { call: async () => ({}) } as never;

const assets = {
  sherpa: { workerUrl: '/assets/sherpa-worker-cccc.js', runtimeUrl: '/assets/asr-dddd.wasm' },
  google: { workerUrl: '/assets/google-worker-eeee.js', runtimeUrl: '/assets/audio-ffff.wasm' },
  tiny: { workerUrl: '/assets/tiny-worker-gggg.js', runtimeUrl: '/assets/tinyasr-hhhh.wasm' },
};

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const drawVoiceTab = async (options?: Parameters<typeof voiceSurfaces>[1]): Promise<string> => {
  const { VoiceTab } = voiceSurfaces(client, options);
  mounted = await mount(<VoiceTab />);
  // The voices read what is installed once the page mounts; give that its turns.
  for (let turn = 0; turn < 20; turn += 1) await act(async () => new Promise<void>(resolve => setTimeout(resolve, 0)));
  return mounted.container.textContent ?? '';
};

describe('Settings › Voice with the build’s speech assets', () => {
  test('an on-device engine is offered, not "built without"', async () => {
    const text = await drawVoiceTab({ speechAssets: assets });
    expect(text).not.toContain(BUILT_WITHOUT);
    expect(text).toContain('Parakeet');
  });

  test('assets loaded when the page first needs a voice are the store’s too', async () => {
    const text = await drawVoiceTab({ loadSpeechAssets: async () => assets });
    expect(text).not.toContain(BUILT_WITHOUT);
    expect(text).toContain('Parakeet');
  });

  test('a load that fails leaves the engines reading "built without" and says why', async () => {
    const warned: string[] = [];
    const original = console.warn;
    console.warn = (...parts: unknown[]) => void warned.push(parts.join(' '));
    try {
      const text = await drawVoiceTab({
        loadSpeechAssets: async () => {
          throw new Error('no such chunk');
        },
      });
      expect(text).toContain(BUILT_WITHOUT);
    } finally {
      console.warn = original;
    }
    expect(warned.join('\n')).toContain('no such chunk');
  });

  test('a page given no assets still says so, for every engine', async () => {
    expect(await drawVoiceTab()).toContain(BUILT_WITHOUT);
  });

  test('"Read replies aloud" is drawn once, on its own tab and not on Dictation', async () => {
    const { VoiceTab, VoiceReplyTab } = voiceSurfaces(client, { speechAssets: assets });
    mounted = await mount(<VoiceReplyTab />);
    expect(mounted.container.querySelectorAll('[data-auto-read-settings]').length).toBe(1);
    await mounted.unmount();
    mounted = await mount(<VoiceTab />);
    expect(mounted.container.querySelectorAll('[data-auto-read-settings]').length).toBe(0);
  });
});
