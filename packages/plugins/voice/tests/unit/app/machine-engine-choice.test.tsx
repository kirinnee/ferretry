import { afterEach, describe, expect, test } from 'bun:test';
import { waitingChangeWords } from '@ferretry/kernel/contract';
import { z } from 'zod';
import { type VoiceEngineView, VoiceEngineViewSchema, VoiceConfigSchema } from '../../../contract/index.ts';
import { readMachineEngine, withMachineEngine } from '../../../app/lib/machine-engine-config.ts';
import { VoiceModeSettings } from '../../../app/features/settings/voice-mode-settings.tsx';
import { saveMachineEngine } from '../../../app/features/settings/machine-engine-choice.tsx';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import type { VoiceEngineClient } from '../../../app/features/settings/voice-engine-api.ts';
import { daemonConnection } from '../../../app/shell-voice.ts';
import { GOOGLE_CHOICES } from '../../../daemon/lib/google/catalog.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/**
 * Settings › Voice mode › "Speech model": Google's larger model (the default) or the small one, picked by the person and written as
 * `machineEngine` in voice.yaml, the owner's comments kept. The machine says what it runs; this only asks and shows.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const FILE =
  '# yaml-language-server: $schema=./.schema/voice.json\n# mine\ndefaultEngine: parakeet\npostProcessing:\n  provider: groq # keep\n';

describe('machineEngine in voice.yaml', () => {
  test('reads the larger model from an empty file, from a file that names none, and from an explicit google', () => {
    expect(readMachineEngine('')).toBe('google');
    expect(readMachineEngine(FILE)).toBe('google');
    expect(readMachineEngine('machineEngine: google\n')).toBe('google');
    expect(readMachineEngine('machineEngine: google-small\n')).toBe('google-small');
  });

  test('choosing small adds only that key, and the owner’s comments and other settings stay', () => {
    const next = withMachineEngine(FILE, 'google-small') ?? '';
    expect(next).toContain('# mine');
    expect(next).toContain('provider: groq # keep');
    expect(next).toContain('defaultEngine: parakeet');
    expect(readMachineEngine(next)).toBe('google-small');
    expect(VoiceConfigSchema.parse(Bun.YAML.parse(next)).machineEngine).toBe('google-small');
  });

  test('choosing the larger model is SAVED as a pick (a file that names none means the fast engine first), in a value every earlier build reads', () => {
    // The schema of the builds before this one: these two values, or no key.
    const earlier = z.looseObject({ machineEngine: z.enum(['google', 'google-small']).optional() });
    const on = withMachineEngine(FILE, 'google-small') ?? '';
    for (const from of [on, FILE]) {
      const next = withMachineEngine(from, 'google') ?? '';
      expect(next).toContain('# mine');
      expect(next).toContain('provider: groq # keep');
      expect(earlier.parse(Bun.YAML.parse(next)).machineEngine).toBe('google');
      expect(readMachineEngine(next)).toBe('google');
    }
  });

  test('a file that does not check is not edited, and a value no build knows is refused by the schema', () => {
    expect(withMachineEngine('machineEngine: google-huge\n', 'google-small')).toBeNull();
    expect(readMachineEngine('machineEngine: google-huge\n')).toBeNull();
    expect(withMachineEngine(': : :', 'google-small')).toBeNull();
  });
});

type Request = (
  path: string,
  schema: { parse: (value: unknown) => unknown },
  init?: { method?: string; body?: string },
) => Promise<unknown>;
/** A client that answers by path with whatever the schema it was handed accepts (the real one parses the wire the same way). */
const fake = (request: Request, onFileChanged?: VoiceEngineClient['onFileChanged']): VoiceEngineClient =>
  ({ request, ...(onFileChanged === undefined ? {} : { onFileChanged }) }) as unknown as VoiceEngineClient;

const connection = daemonConnection({ daemonId: 'daemon-a', baseUrl: 'http://127.0.0.1:1', deviceId: 'token-a' });
/** No clock: a tick lets the page's own promises run (a real wait counts against the unit tier's budget). */
const idle = async (): Promise<void> => {
  for (let step = 0; step < 8; step += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
};
const settle = (): Promise<void> => interact(() => new Promise(resolve => setTimeout(resolve, 30)));

/** A machine that answers the engine's state from the pick it was last given, and a voice.yaml it saves. */
function machine(
  initial: string,
  options: { readonly refuse?: boolean; readonly hold?: readonly string[]; readonly ownFrameFirst?: boolean } = {},
) {
  let file = initial;
  let waiting = false;
  let gating = false;
  const queued: (() => void)[] = [];
  // What the machine RUNS: an applied pick is in effect at once, a held one only once it is confirmed (a frame for voice.yaml follows).
  let effective = readMachineEngine(initial) ?? 'google';
  const listeners = new Set<() => void>();
  const writes: { text: string; etag: string }[] = [];
  const view = (): VoiceEngineView => {
    const selected = effective;
    return VoiceEngineViewSchema.parse({
      state: selected === 'google' ? 'ready' : 'not_installed',
      machine: 'Studio Mac',
      label: 'Parakeet on Google',
      sizeBytes: 614_588_752,
      doneBytes: 0,
      loaded: false,
      choice: {
        selected,
        options: (['google', 'google-small'] as const).map(id => ({
          id,
          ...GOOGLE_CHOICES[id],
          sizeBytes: id === 'google' ? 614_588_752 : 116_006_768,
        })),
      },
    });
  };
  const client = fake(
    async (path, schema, init) => {
      // Over a network the reads the frame started end AFTER the save's own answer: they wait here until the test lets them through.
      if (gating && init?.method !== 'PUT') await new Promise<void>(resolve => queued.push(resolve));
      // Every call asks for the newer fields (?detail=1): the route is the path before the query.
      if (path.split('?')[0] === '/v1/voice/engine') return schema.parse(view());
      if (path.startsWith('/v1/config/file?'))
        return schema.parse({ text: file, etag: `etag-${writes.length}`, ...(waiting ? { state: 'pending' } : {}) });
      if (path === '/v1/config/file' && init?.method === 'PUT') {
        if (options.refuse === true) throw new Error('The machine refused the change.');
        const body = JSON.parse(init.body ?? '{}') as { text: string };
        writes.push({ text: body.text, etag: '' });
        file = body.text;
        if (options.hold !== undefined) {
          waiting = true;
          // The kernel's own frame for this very write comes BEFORE the answer reaches the page (measured: 18 ms against 21 ms).
          if (options.ownFrameFirst === true) {
            gating = true;
            for (const listener of listeners) listener();
            await Promise.resolve();
          }
          return schema.parse({ outcome: 'pending', pending: { changes: options.hold } });
        }
        effective = readMachineEngine(file) ?? 'google';
        return schema.parse({ outcome: 'applied' });
      }
      throw new Error(`not used here: ${path}`);
    },
    (_path, listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  );
  return {
    client,
    writes,
    file: () => file,
    /** A confirm made elsewhere: the held pick is in effect now, and the kernel says voice.yaml moved. */
    confirmElsewhere: (frame = true) => {
      waiting = false;
      effective = readMachineEngine(file) ?? 'google';
      if (frame) for (const listener of listeners) listener();
    },
    effective: () => effective,
    /** A second frame while the file still waits (an edit elsewhere). */
    frameNow: () => {
      for (const listener of listeners) listener();
    },
    /** Lets the reads the page's own frame started through, after the save's answer has been seen. */
    flush: async () => {
      gating = false;
      for (const release of queued.splice(0)) release();
      await idle();
    },
    /** What the file says (a pick that is already the file's writes nothing). */
    inFile: () => readMachineEngine(file) ?? 'google',
  };
}

const renderPanel = async (client: unknown) => {
  mounted = await mount(
    <LiveVoiceSettingsProvider store={new LiveVoiceSettingsStore({ getItem: () => null, setItem: () => undefined })}>
      <VoiceModeSettings connection={connection} createClient={async () => client as never} />
    </LiveVoiceSettingsProvider>,
  );
  await settle();
  return mounted.container;
};

const openInfo = (panel: HTMLElement): void =>
  (panel.querySelector('[data-setting-row="Speech on this machine"] [data-setting-info]') as HTMLElement).click();

describe('the speech model row', () => {
  test('shows both models with the selected one’s plain line (measured numbers, said as measured), the larger one selected by default', async () => {
    const { client } = machine(FILE);
    const panel = await renderPanel(client);

    const choice = panel.querySelector('[data-voice-engine-choice]');
    expect(choice?.getAttribute('data-voice-engine-choice')).toBe('google');
    const labels = [...(choice?.querySelectorAll('label') ?? [])].map(label => label.textContent);
    expect(labels).toEqual(['Google', 'Google, small']);
    expect(choice?.textContent).toContain('615 MB');
    // To choose by: words. The percentages and where they were measured are behind the row's (i), complete.
    expect(choice?.textContent).not.toMatch(/word errors|measured/u);
    expect(panel.querySelector('[data-voice-engine-credit]')).toBeNull();
    await interact(() => openInfo(panel));
    const measured = [...panel.querySelectorAll('[data-voice-engine-measured]')]
      .map(line => line.textContent)
      .join(' ');
    expect(measured).toContain('12.6% word errors');
    expect(measured).toContain('27.9% word errors');
  });

  test('picking Google, small writes machineEngine into voice.yaml (comments kept) and then shows what the machine now says', async () => {
    const { client, writes, file } = machine(FILE);
    const panel = await renderPanel(client);
    const small = panel.querySelector('input[type="radio"][value="google-small"]') as HTMLInputElement;
    await interact(() => small.click());
    await settle();
    expect(writes).toHaveLength(1);
    expect(file()).toContain('machineEngine: google-small');
    expect(file()).toContain('# mine');
    expect(file()).toContain('provider: groq # keep');
    const choice = panel.querySelector('[data-voice-engine-choice]');
    expect(choice?.getAttribute('data-voice-engine-choice')).toBe('google-small');
    expect(choice?.textContent).toContain('116 MB');
    expect(choice?.textContent).not.toContain('440 MiB');
    // CC-BY-4.0 credit and who built the file, kept complete behind the (i): the small one is said to be unofficial.
    await interact(() => openInfo(panel));
    const credit = [...panel.querySelectorAll('[data-voice-engine-option="google-small"] [data-voice-engine-credit]')]
      .map(line => line.textContent)
      .join(' ');
    expect(credit).toContain('NVIDIA');
    expect(credit).toContain('CC-BY-4.0');
    expect(credit).toContain('unofficial');
    expect(credit).toContain('not endorsed');
    // Not installed yet on the machine: the panel says so, and Install is the way to get it.
    expect(panel.querySelector('[data-voice-engine="not_installed"]')).not.toBeNull();
  });

  test('the memory sentence follows the selected model, and says the small figure is the transcriber measured, not the whole engine', async () => {
    const { client } = machine(FILE);
    const panel = await renderPanel(client);
    // The long explanation sits behind the row's (i).
    await interact(() =>
      (panel.querySelector('[data-setting-row="Speech on this machine"] [data-setting-info]') as HTMLElement).click(),
    );
    const sentence = (): string => panel.querySelector('[data-voice-engine-memory]')?.textContent ?? '';
    expect(sentence()).toContain('about 3 GB');
    expect(sentence()).not.toContain('440');
    await interact(() =>
      (panel.querySelector('input[type="radio"][value="google-small"]') as HTMLInputElement).click(),
    );
    await settle();
    expect(sentence()).toContain('transcriber measured about 440 MiB');
    expect(sentence()).toContain('voice detection');
    expect(sentence()).not.toContain('about 3 GB');
  });

  test('picking the model the file already names writes nothing; a file that names none takes the pick', async () => {
    const named = machine(`${FILE}machineEngine: google\n`);
    await saveMachineEngine(named.client, 'google');
    expect(named.writes).toHaveLength(0);
    const none = machine(FILE);
    await saveMachineEngine(none.client, 'google');
    expect(none.writes).toHaveLength(1);
    expect(none.file()).toContain('machineEngine: google');
  });

  test('a pick saved over somebody’s waiting change waits WITH it, and the page says what waits (the kernel’s words)', async () => {
    const held = machine(FILE, { hold: ['conversation messages may now go out'] });
    await expect(saveMachineEngine(held.client, 'google-small')).rejects.toThrow(
      waitingChangeWords(['conversation messages may now go out'], true),
    );
    const again = machine(FILE, { hold: ['conversation messages may now go out'] });
    const panel = await renderPanel(again.client);
    const small = panel.querySelector('input[type="radio"][value="google-small"]') as HTMLInputElement;
    await interact(() => small.click());
    await settle();
    expect(panel.textContent).toContain('Your change waits with it.');
  });

  test('a confirm made elsewhere: the held line goes and the pick shown is what the machine runs now', async () => {
    const held = machine(FILE, { hold: ['conversation messages may now go out'] });
    const panel = await renderPanel(held.client);
    const small = panel.querySelector('input[type="radio"][value="google-small"]') as HTMLInputElement;
    await interact(() => small.click());
    await settle();
    expect(panel.textContent).toContain('Your change waits with it.');
    expect((panel.querySelector('input[type="radio"][value="google"]') as HTMLInputElement).checked).toBe(true);
    held.confirmElsewhere();
    await settle();
    expect(panel.textContent).not.toContain('Your change waits with it.');
    expect((panel.querySelector('input[type="radio"][value="google-small"]') as HTMLInputElement).checked).toBe(true);
  });

  test('its OWN held save sends a frame before the answer: the held line stays (it goes only when the file is read as not waiting), and another error is never cleared by a frame', async () => {
    const held = machine(FILE, { hold: ['conversation messages may now go out'], ownFrameFirst: true });
    const panel = await renderPanel(held.client);
    await idle();
    const small = panel.querySelector('input[type="radio"][value="google-small"]') as HTMLInputElement;
    await interact(() => small.click());
    await idle();
    expect(panel.textContent).toContain('Your change waits with it.');
    // A SECOND frame while the file still waits: its read ends after the save's answer too.
    held.frameNow();
    await idle();
    await held.flush();
    expect(panel.textContent).toContain('Your change waits with it.');
    expect((panel.querySelector('input[type="radio"][value="google"]') as HTMLInputElement).checked).toBe(true);
    held.confirmElsewhere();
    await idle();
    expect(panel.textContent).not.toContain('Your change waits with it.');
  });

  test('a file or machine that refuses the pick leaves a sentence, never a half-saved choice', async () => {
    const broken = machine('machineEngine: google-huge\n');
    await expect(saveMachineEngine(broken.client, 'google-small')).rejects.toThrow('voice.yaml has a problem');
    const refusing = machine(FILE, { refuse: true });
    await expect(saveMachineEngine(refusing.client, 'google-small')).rejects.toThrow('The machine refused the change.');
    expect(refusing.file()).toBe(FILE);
    const panel = await renderPanel(refusing.client);
    const small = panel.querySelector('input[type="radio"][value="google-small"]') as HTMLInputElement;
    await interact(() => small.click());
    await settle();
    expect(panel.textContent).toContain('The machine refused the change.');
    expect(panel.querySelector('[data-voice-engine-choice]')?.getAttribute('data-voice-engine-choice')).toBe('google');
  });

  test('no choice is drawn while the machine is installing (the pick would move under the download), or when it offers none', async () => {
    const { client } = machine(FILE);
    const none = fake(async (path, schema, init) => {
      const read = (await client.request(path, { parse: value => value }, init as never)) as Record<string, unknown>;
      if (path.split('?')[0] !== '/v1/voice/engine') return schema.parse(read);
      const { choice: _gone, ...rest } = read;
      return schema.parse({ ...rest, state: 'installing' });
    });
    const panel = await renderPanel(none);
    expect(panel.querySelector('[data-voice-engine-choice]')).toBeNull();
    expect(panel.querySelector('[data-voice-engine="installing"]')).not.toBeNull();
    await mounted?.unmount();
    const installing = fake(async (path, schema, init) => {
      const read = (await client.request(path, { parse: value => value }, init as never)) as Record<string, unknown>;
      return schema.parse(path.split('?')[0] === '/v1/voice/engine' ? { ...read, state: 'installing' } : read);
    });
    expect((await renderPanel(installing)).querySelector('[data-voice-engine-choice]')).toBeNull();
  });
});

describe('a small random walk over the speech model line (the kernel own frame comes before the answer, some frames are lost)', () => {
  for (const seed of [3, 11, 29, 47, 83, 101]) {
    test(`seed ${String(seed)}: the held line follows the file: a held pick keeps it through its own frame, a confirm heard by frame clears it, the row shows what runs`, async () => {
      let state = seed;
      const next = () => {
        state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
        return state / 2 ** 32;
      };
      const world = machine(FILE, { hold: ['conversation messages may now go out'], ownFrameFirst: true });
      const panel = await renderPanel(world.client);
      await idle();
      let held = false;
      for (let count = 0; count < 14; count += 1) {
        const move = (['small', 'large', 'confirm', 'confirmQuiet'] as const)[Math.floor(next() * 4)] ?? 'small';
        const label = `seed ${String(seed)} step ${String(count)} (${move})`;
        if (move === 'small' || move === 'large') {
          const radio = panel.querySelector(
            `input[type="radio"][value="${move === 'small' ? 'google-small' : 'google'}"]`,
          ) as HTMLInputElement;
          if (radio.checked || world.inFile() === (move === 'small' ? 'google-small' : 'google')) continue;
          await interact(() => radio.click());
          await idle();
          await world.flush();
          held = true;
          expect({ label, line: panel.textContent?.includes('Your change waits with it.') }).toEqual({
            label,
            line: true,
          });
        } else {
          world.confirmElsewhere(move === 'confirm');
          await idle();
          if (move === 'confirm') {
            held = false;
            expect({ label, line: panel.textContent?.includes('Your change waits with it.') }).toEqual({
              label,
              line: false,
            });
            const shown = (panel.querySelector('input[type="radio"]:checked') as HTMLInputElement | null)?.value;
            expect({ label, shown }).toEqual({ label, shown: world.effective() });
          }
        }
      }
      expect(held === true || held === false).toBe(true);
    });
  }
});
