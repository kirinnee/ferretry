import { afterEach, describe, expect, test } from 'bun:test';
import { HELD_SAVE_WORDS } from '@ferretry/kernel/contract';
import { useReplyVoiceSource, type ReplySaveOutcome } from '../../../app/features/settings/elevenlabs-voice.tsx';
import { apiClientOver } from '../../../app/shell-voice.ts';
import { ELEVENLABS_COST_SENTENCE, ELEVENLABS_HELD_CHANGE } from '../../../contract/index.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/**
 * The reply-voice form over the REAL `apiClientOver` and the plugin's REAL route list: a route this half is not allowed to call
 * throws "no route of this plugin answers …" exactly as in the app, so a form that reads a route nobody listed fails here (the
 * fake clients of the other suites would not notice). The machine behind it keeps the rule that matters: a move to ElevenLabs is
 * held, and a text saved while something else waits is held whole.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const KOKORO = 'replyVoice:\n  provider: kokoro\n';
const ELEVEN = 'replyVoice:\n  provider: elevenlabs\n';

function machine(start: { text: string; waiting?: readonly string[] }) {
  const file = { text: start.text, held: [...(start.waiting ?? [])], etag: 1 };
  let inEffect = KOKORO;
  const listeners = new Set<(frame: unknown) => void>();
  const calls: string[] = [];
  let failReads = false;
  let invalid = false;
  let failStatus = false;
  let failPut = false;
  /** Set to make every read of the file AFTER the next PUT wait (a slow file read); `releaseFile` lets them through. */
  let slowAfterPut = false;
  let fileHold: Promise<void> | null = null;
  let releaseFile: () => void = () => undefined;
  /** While set, a read of the status waits (a slow answer); released by `release`. */
  let held: Promise<void> | null = null;
  let release: () => void = () => undefined;
  let noProvider = false;
  const pluginClient = {
    subscribe: (_event: unknown, listener: (frame: unknown) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    call: async (route: string, init?: { body?: { text?: string } }) => {
      calls.push(route);
      if (route === 'GET /v1/config/file') {
        if (fileHold !== null) await fileHold;
        if (failReads) throw new Error('network');
        return {
          path: 'voice.yaml',
          exists: true,
          text: file.text,
          etag: `e${String(file.etag)}`,
          ...(invalid ? { state: 'invalid' } : file.held.length > 0 ? { state: 'pending' } : {}),
        };
      }
      if (route === 'PUT /v1/config/file') {
        if (failPut) throw new Error('no answer');
        if (slowAfterPut)
          fileHold = new Promise<void>(resolve => {
            releaseFile = () => {
              fileHold = null;
              resolve();
            };
          });
        const text = init?.body?.text ?? '';
        file.etag += 1;
        file.text = text;
        const loosens = [
          ...(text.includes('provider: elevenlabs') && !inEffect.includes('provider: elevenlabs')
            ? [ELEVENLABS_HELD_CHANGE]
            : []),
          ...(file.held.length > 0 && text.includes('groq') ? file.held : []),
        ];
        if (loosens.length > 0) {
          file.held = loosens;
          return { outcome: 'pending', pending: { changes: loosens } };
        }
        file.held = [];
        inEffect = text;
        return { outcome: 'applied' };
      }
      if (route === 'GET /v1/voice/reply-voice/elevenlabs') {
        if (held !== null) await held;
        if (failStatus) throw new Error('status down');
        return {
          usage: { day: '2026-12-22', usedChars: 0, dailyChars: 20_000 },
          keySet: false,
          model: 'm',
          // The provider IN EFFECT (the last good version), never the file's text.
          ...(noProvider ? {} : { provider: inEffect.includes('provider: elevenlabs') ? 'elevenlabs' : 'kokoro' }),
        };
      }
      throw new Error(`not in this fake: ${route}`);
    },
  };
  return {
    client: apiClientOver(pluginClient as never),
    file,
    calls,
    /** The kernel's frame: voice.yaml moved (a confirm elsewhere). */
    confirmElsewhere: () => {
      inEffect = file.text;
      file.held = [];
      for (const listener of listeners)
        listener({ plugin: 'voice', path: 'voice.yaml', state: 'valid', etag: `e${String(file.etag)}` });
    },
    breakFile: (on: boolean) => {
      invalid = on;
    },
    failReads: (on: boolean) => {
      failReads = on;
    },
    failPut: (on: boolean) => {
      failPut = on;
    },
    /** The file read that follows the next PUT waits until `releaseFile`. */
    slowFileAfterPut: () => {
      slowAfterPut = true;
    },
    releaseFile: () => releaseFile(),
    holdStatus: () => {
      held = new Promise<void>(resolve => {
        release = () => {
          held = null;
          resolve();
        };
      });
    },
    releaseStatus: () => release(),
    failStatus: (on: boolean) => {
      failStatus = on;
    },
    /** An older daemon: the status does not say which voice is in effect. */
    noProvider: (on: boolean) => {
      noProvider = on;
    },
  };
}

function Probe({ client, onOutcome }: { readonly client: never; readonly onOutcome: (o: ReplySaveOutcome) => void }) {
  const state = useReplyVoiceSource(client);
  return (
    <div>
      <button type="button" data-eleven onClick={() => void state.save({ provider: 'elevenlabs' }).then(onOutcome)}>
        eleven
      </button>
      <button type="button" data-kokoro onClick={() => void state.save({ provider: 'kokoro' }).then(onOutcome)}>
        kokoro
      </button>
      <p data-provider>{state.choice.provider}</p>
      <p data-in-effect>{state.inEffect ?? 'none'}</p>
      <p data-reading>{String(state.reading)}</p>
      <p data-file-pending>{String(state.filePending)}</p>
      <p data-file-known>{String(state.fileKnown)}</p>
      <p data-pending>{state.pending}</p>
      <p data-read-problem>{state.readProblem}</p>
    </div>
  );
}

const mountProbe = async (world: ReturnType<typeof machine>, outcomes: ReplySaveOutcome[] = []) => {
  mounted = await mount(<Probe client={world.client as never} onOutcome={o => outcomes.push(o)} />);
  await interact(() => Promise.resolve());
  await interact(() => Promise.resolve());
  return outcomes;
};
const q = (selector: string): string => mounted?.container.querySelector(selector)?.textContent ?? '';
const press = (selector: string) =>
  interact(() => {
    const button = mounted?.container.querySelector<HTMLButtonElement>(selector);
    if (button === null || button === undefined) throw new Error(selector);
    button.click();
  });
const settle = async () => {
  for (let step = 0; step < 6; step += 1) await interact(() => Promise.resolve());
};

describe('the reply-voice form over the real client and the real route list', () => {
  test('a file the daemon reads as INVALID (the last good version stays in effect) is not known: no source, the shared words, and the same words after a read made by a press', async () => {
    const world = machine({ text: ELEVEN });
    world.breakFile(true);
    await mountProbe(world);
    expect(q('[data-file-known]')).toBe('false');
    expect(q('[data-read-problem]')).toBe('voice.yaml has a problem; fix it in the Files panel first.');
    world.breakFile(false);
    world.confirmElsewhere();
    await settle();
    expect(q('[data-file-known]')).toBe('true');
    expect(q('[data-read-problem]')).toBe('');
  });

  test("the voice IN EFFECT is the machine's own answer, not the file: ElevenLabs waits, the free voice is in effect", async () => {
    const world = machine({ text: ELEVEN, waiting: [ELEVENLABS_HELD_CHANGE] });
    await mountProbe(world);
    expect([q('[data-provider]'), q('[data-in-effect]'), q('[data-reading]')]).toEqual([
      'elevenlabs',
      'kokoro',
      'false',
    ]);
  });

  test('an older daemon that does not say it, or a status that cannot be read: none is in effect (no voice is named)', async () => {
    const old = machine({ text: ELEVEN });
    old.noProvider(true);
    await mountProbe(old);
    expect([q('[data-in-effect]'), q('[data-reading]')]).toEqual(['none', 'false']);
    await mounted?.unmount();
    const down = machine({ text: ELEVEN });
    down.failStatus(true);
    await mountProbe(down);
    expect([q('[data-in-effect]'), q('[data-reading]')]).toEqual(['none', 'false']);
  });

  test("after the kernel's frame no voice is named until the new answer is there; then it is the new one", async () => {
    const world = machine({ text: ELEVEN, waiting: [ELEVENLABS_HELD_CHANGE] });
    await mountProbe(world);
    expect(q('[data-in-effect]')).toBe('kokoro');
    world.holdStatus();
    await interact(async () => {
      world.confirmElsewhere();
    });
    // The frame has arrived and the answer has not: the row says it is checking and names nothing.
    expect([q('[data-in-effect]'), q('[data-reading]')]).toEqual(['none', 'true']);
    world.releaseStatus();
    await settle();
    expect([q('[data-in-effect]'), q('[data-reading]')]).toEqual(['elevenlabs', 'false']);
  });

  test('AFTER A SAVE no voice is named from the moment the PUT has answered, and the status is read beside the file (a slow file read does not keep the old voice highlighted)', async () => {
    const world = machine({ text: KOKORO });
    await mountProbe(world);
    expect(q('[data-in-effect]')).toBe('kokoro');
    world.slowFileAfterPut();
    world.holdStatus();
    const before = world.calls.length;
    await press('[data-eleven]');
    await settle();
    // The PUT has answered, the file read is still out: the old voice is dropped and the status was asked for in the meantime.
    expect([q('[data-in-effect]'), q('[data-reading]')]).toEqual(['none', 'true']);
    expect(world.calls.slice(before)).toContain('GET /v1/voice/reply-voice/elevenlabs');
    world.releaseStatus();
    world.releaseFile();
    await settle();
    expect(q('[data-in-effect]')).toBe('kokoro');
  });

  test('a save that was refused or got no answer drops the highlighted voice too, and the status is read again', async () => {
    const world = machine({ text: KOKORO });
    const outcomes = await mountProbe(world);
    world.failPut(true);
    const before = world.calls.length;
    world.holdStatus();
    await press('[data-eleven]');
    await settle();
    expect(outcomes).toEqual([false]);
    expect([q('[data-in-effect]'), q('[data-reading]')]).toEqual(['none', 'true']);
    world.releaseStatus();
    await settle();
    expect(q('[data-in-effect]')).toBe('kokoro');
    expect(world.calls.slice(before).filter(call => call === 'GET /v1/voice/reply-voice/elevenlabs')).toHaveLength(1);
  });

  test('a file read as waiting says so with the shared held words, also after a reload; nothing is called on', async () => {
    const world = machine({ text: ELEVEN, waiting: [ELEVENLABS_HELD_CHANGE] });
    await mountProbe(world);
    expect(q('[data-file-pending]')).toBe('true');
    expect(q('[data-pending]')).toBe(HELD_SAVE_WORDS);
    expect(world.calls).not.toContain('GET /v1/config/status');
  });

  test('a yes the machine holds: the answer is pending (judged by the PUT), the words name the cost whole, and nothing else waited so it is not "joined"', async () => {
    const world = machine({ text: KOKORO });
    const outcomes = await mountProbe(world);
    await press('[data-eleven]');
    await settle();
    expect(outcomes).toEqual(['pending']);
    expect(q('[data-pending]')).toContain(ELEVENLABS_COST_SENTENCE.replace(/\.$/u, ''));
    expect(q('[data-pending]')).not.toContain('Your change waits with it');
  });

  test('a save while something ELSE waits comes back pending and says "Your change waits with it"', async () => {
    const world = machine({ text: 'postProcessing:\n  provider: groq\n', waiting: ['cleanup text goes to groq'] });
    const outcomes = await mountProbe(world);
    await press('[data-kokoro]');
    await settle();
    expect(outcomes).toEqual(['pending']);
    expect(q('[data-pending]')).toContain('cleanup text goes to groq');
    expect(q('[data-pending]')).toContain('Your change waits with it');
  });

  test('a read that fails after the PUT says so on its own line and changes neither the answer nor what the form shows', async () => {
    const world = machine({ text: KOKORO });
    const outcomes = await mountProbe(world);
    world.failReads(true);
    // The save reads the file first, so let that one through and fail the read after it.
    world.failReads(false);
    const original = world.client.request.bind(world.client);
    let reads = 0;
    (world.client as { request: typeof original }).request = (async (path: string, schema: never, init: never) => {
      if (path.startsWith('/v1/config/file') && init === undefined) {
        reads += 1;
        if (reads >= 2) throw new Error('network');
      }
      return await original(path, schema, init);
    }) as typeof original;
    await press('[data-kokoro]');
    await settle();
    expect(outcomes).toEqual(['applied']);
    expect(q('[data-read-problem]')).toContain('Saved, but voice.yaml could not be read again');
    expect(q('[data-provider]')).toBe('kokoro');
  });

  test('the kernel says voice.yaml moved (a confirm made elsewhere): the form reads again and stops saying it waits', async () => {
    const world = machine({ text: ELEVEN, waiting: [ELEVENLABS_HELD_CHANGE] });
    await mountProbe(world);
    expect(q('[data-file-pending]')).toBe('true');
    world.confirmElsewhere();
    await settle();
    expect(q('[data-file-pending]')).toBe('false');
    expect(q('[data-pending]')).toBe('');
  });
});
