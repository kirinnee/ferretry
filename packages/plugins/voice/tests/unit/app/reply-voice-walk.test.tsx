import { afterEach, describe, expect, test } from 'bun:test';
import { ReplyVoiceSourceRow, useReplyVoiceSource } from '../../../app/features/settings/elevenlabs-voice.tsx';
import {
  useMachineVoiceCleanup,
  type MachineVoiceCleanup,
} from '../../../app/features/settings/use-machine-voice-cleanup.ts';
import { LiveVoiceSettingsProvider } from '../../../app/hooks/use-live-voice-settings.ts';
import { DaemonClientProvider } from '../../../app/lib/voice-store.tsx';
import { LiveVoiceSettingsStore } from '../../../app/lib/voice-chat/live-settings.ts';
import { apiClientOver, daemonConnection } from '../../../app/shell-voice.ts';
import { ELEVENLABS_HELD_CHANGE } from '../../../contract/index.ts';
import { interact, type Mounted, mount } from '../../support/app/dom.ts';

/**
 * A small random walk over the reply voice row and the clean-up form (the real hooks, the real client and the real route list; the
 * machine behind it keeps the hold rule). The machine is NOT kind: frames are LOST, reads FAIL, the file turns INVALID while the last
 * good version stays in effect, and the kernel's own frame for a write comes BEFORE the write's answer. After EVERY step:
 *
 *   1. MONEY, per PRESS: the phone's own voice is left in a step only if the machine does NOT use ElevenLabs at the end of it, or the
 *      step is a "yes" to the cost (a yes pressed in an EARLIER step counts for nothing: nothing lasts for the rest of a seed);
 *   2. nothing is called on or in use while the file waits, and no "waiting" is said when nothing waits (asserted while the page can
 *      know: no frame lost and no read failed since the last good read).
 *
 * Fixed seeds, so a failure repeats. By default 24 seeds x 30 steps (under 5 s); FY_WALK_SEEDS and FY_WALK_STEPS widen it
 * (the 500-step run is made by hand on a server). FY_WALK_FROM moves the first seed, so another set of seeds is another set.
 */

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const KOKORO = 'replyVoice:\n  provider: kokoro\n';
const ELEVEN = 'replyVoice:\n  provider: elevenlabs\n';
const providerOf = (text: string): 'elevenlabs' | 'kokoro' =>
  text.includes('provider: elevenlabs') ? 'elevenlabs' : 'kokoro';

const random = (seed: number) => () => {
  seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
  return seed / 2 ** 32;
};

interface Luck {
  /** The share of frames that never arrive. */
  readonly lostFrames: number;
  /** The share of reads that fail. */
  readonly failedReads: number;
}

function machine(start: string, next: () => number, luck: Luck, gateReads = false) {
  /** Reads that wait until the test lets them through (slow reads, no clock): released in any order. */
  const queue: (() => void)[] = [];
  /** SECOND RULE: what the LAST press was at the moment of every write that names ElevenLabs (it must always be a yes). */
  const elevenWrites: string[] = [];
  const presses = { last: () => 'none' };
  const file = { text: start, held: [] as string[], etag: 1, invalid: false };
  let inEffect = start;
  /** True when the page may be out of date: a frame was lost or a read failed since the last good read. */
  let dirty = false;
  /** True when the page's idea of the voice IN EFFECT may be out of date: a frame was lost since the status was last served. */
  let statusDirty = false;
  /** How many reads of the file the page has made that WORKED (a press's own fresh answer is one of them). */
  let goodFileReads = 0;
  const listeners = new Set<(frame: unknown) => void>();
  const frame = (lossy = true) => {
    if (lossy && next() < luck.lostFrames) {
      dirty = true;
      statusDirty = true;
      return;
    }
    for (const listener of listeners)
      listener({
        plugin: 'voice',
        path: 'voice.yaml',
        state: file.invalid ? 'invalid' : 'valid',
        etag: `e${String(file.etag)}`,
      });
  };
  const pluginClient = {
    subscribe: (_event: unknown, listener: (frame: unknown) => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    call: async (route: string, init?: { body?: { text?: string } }) => {
      if (route === 'GET /v1/config/file') {
        if (gateReads) await new Promise<void>(resolve => queue.push(resolve));
        if (next() < luck.failedReads) {
          dirty = true;
          throw new Error('network');
        }
        dirty = false;
        goodFileReads += 1;
        return {
          path: 'voice.yaml',
          exists: true,
          text: file.text,
          etag: `e${String(file.etag)}`,
          ...(file.invalid ? { state: 'invalid' } : file.held.length > 0 ? { state: 'pending' } : {}),
        };
      }
      if (route === 'PUT /v1/config/file') {
        const text = init?.body?.text ?? '';
        if (providerOf(text) === 'elevenlabs') elevenWrites.push(presses.last());
        file.etag += 1;
        file.text = text;
        file.invalid = false;
        const loosens = [
          ...(providerOf(text) === 'elevenlabs' && providerOf(inEffect) !== 'elevenlabs'
            ? [ELEVENLABS_HELD_CHANGE]
            : []),
          ...file.held.filter(held => held !== ELEVENLABS_HELD_CHANGE),
        ];
        const held = loosens.length > 0;
        if (held) file.held = loosens;
        else {
          file.held = [];
          inEffect = text;
        }
        // The kernel's own frame for this write comes BEFORE the answer reaches the page.
        frame(false);
        await new Promise(resolve => setTimeout(resolve, 0));
        return held ? { outcome: 'pending', pending: { changes: loosens } } : { outcome: 'applied' };
      }
      if (route === 'GET /v1/voice/reply-voice/elevenlabs') {
        statusDirty = false;
        // The provider IN EFFECT (the last good version), never the file's text.
        return {
          usage: { day: '2026-12-22', usedChars: 0, dailyChars: 20_000 },
          keySet: false,
          model: 'm',
          provider: providerOf(inEffect),
        };
      }
      throw new Error(`not in this fake: ${route}`);
    },
  };
  return {
    client: apiClientOver(pluginClient as never),
    elevenWrites,
    presses,
    /** Lets some of the slow reads through, in a random order; `all` lets every one through. */
    release: (all: boolean) => {
      const waiting = queue.splice(0);
      while (waiting.length > 0) {
        const one = waiting.splice(Math.floor(next() * waiting.length), 1)[0];
        if (all || next() < 0.5) one?.();
        else queue.push(one as () => void);
      }
    },
    queued: () => queue.length,
    file,
    effective: () => providerOf(inEffect),
    dirty: () => dirty,
    statusDirty: () => statusDirty,
    goodFileReads: () => goodFileReads,
    /** Somebody else's edit waits in the same file. */
    otherEdit: () => {
      if (file.held.length === 0) {
        file.held = ['conversation messages may now go out'];
        file.etag += 1;
        frame();
      }
    },
    confirm: () => {
      inEffect = file.text;
      file.held = [];
      file.invalid = false;
      file.etag += 1;
      frame();
    },
    discard: () => {
      file.text = inEffect;
      file.held = [];
      file.invalid = false;
      file.etag += 1;
      frame();
    },
    /** The host's admin writes the provider at once (applied, nothing held): the page hears of it only by a frame. */
    admin: (text: string) => {
      file.text = text;
      inEffect = text;
      file.held = [];
      file.invalid = false;
      file.etag += 1;
      frame();
    },
    /** A hand edit that does not check: the last good version stays in effect. */
    breakFile: () => {
      file.invalid = true;
      file.etag += 1;
      frame();
    },
    fixFile: () => {
      file.invalid = false;
      file.etag += 1;
      frame();
    },
  };
}

type World = ReturnType<typeof machine>;

const settle = async () => {
  for (let step = 0; step < 8; step += 1) await interact(() => new Promise(resolve => setTimeout(resolve, 0)));
};
const radio = (label: string): HTMLInputElement | undefined =>
  Array.from(mounted?.container.querySelectorAll('input[type="radio"]') ?? []).find(input =>
    input.closest('label')?.textContent?.includes(label),
  ) as HTMLInputElement | undefined;
const click = async (element: Element | null | undefined) => {
  if (element === null || element === undefined) return;
  await interact(() => (element as HTMLElement).click());
  await settle();
};

const SEEDS = Number(process.env.FY_WALK_SEEDS ?? '24');
const STEPS = Number(process.env.FY_WALK_STEPS ?? '30');
const FROM = Number(process.env.FY_WALK_FROM ?? '0');
const seeds = Array.from({ length: SEEDS }, (_, index) => (index + FROM) * 7 + 1);

function Walk({ client, store }: { readonly client: never; readonly store: LiveVoiceSettingsStore }) {
  const state = useReplyVoiceSource(client);
  return (
    <LiveVoiceSettingsProvider store={store}>
      <ReplyVoiceSourceRow
        state={state}
        machine="desk"
        connection={daemonConnection({ daemonId: 'd', baseUrl: 'https://d.invalid', deviceId: 'x' })}
        speechReady={false}
      />
    </LiveVoiceSettingsProvider>
  );
}

describe('a random walk over the reply voice row', () => {
  for (const seed of seeds) {
    test(`seed ${String(seed)}: the phone voice is never left for paid ElevenLabs without a yes IN THAT PRESS, and nothing that waits is called on`, async () => {
      const next = random(seed);
      const world = machine(next() < 0.5 ? ELEVEN : KOKORO, next, { lostFrames: 0.3, failedReads: 0.2 });
      const store = new LiveVoiceSettingsStore(null);
      store.update({ replyOnPhone: true });
      mounted = await mount(<Walk client={world.client as never} store={store} />);
      await settle();
      const steps = [
        'phone',
        'machine',
        'eleven',
        'yes',
        'no',
        'other',
        'confirm',
        'discard',
        'break',
        'fix',
        'adminEleven',
        'adminKokoro',
        'keep',
      ] as const;
      let previous = '';
      let lastKind = 'none';
      world.presses.last = () => lastKind;
      for (let count = 0; count < STEPS; count += 1) {
        // Right after the machine changed behind the page's back, the person is likelier to press: that is the case that costs money.
        const behind: boolean = previous === 'adminEleven' || previous === 'confirm' || previous === 'fix';
        // And right after the file turned unknown or went back to the free voice, the person is likelier to pick ElevenLabs.
        const unknownish: boolean = previous === 'break' || previous === 'adminKokoro' || previous === 'discard';
        const step: (typeof steps)[number] =
          behind && next() < 0.6
            ? 'machine'
            : unknownish && next() < 0.6
              ? 'eleven'
              : (steps[Math.floor(next() * steps.length)] ?? 'phone');
        previous = step;
        const phoneBefore = store.get().replyOnPhone;
        const readsBefore = world.goodFileReads();
        let yesNow = false;
        /** The step pressed a choice that reads voice.yaml first (a press of the machine voice, a yes, Keep). */
        let pressedReading = false;
        if (step === 'phone') {
          lastKind = 'phone';
          await click(radio("Phone's own voice"));
        }
        if (step === 'machine') {
          lastKind = 'machine';
          pressedReading = true;
          await click(radio('On this machine'));
        }
        if (step === 'eleven') {
          lastKind = 'eleven';
          await click(radio('ElevenLabs'));
        }
        if (step === 'yes') {
          const yes = mounted.container.querySelector('[data-voice-eleven-yes]');
          yesNow = yes !== null;
          if (yes !== null) {
            lastKind = 'yes';
            pressedReading = true;
          }
          await click(yes);
        }
        if (step === 'no') {
          const no = mounted.container.querySelector('[data-voice-eleven-no]');
          if (no !== null) lastKind = 'no';
          await click(no);
        }
        if (step === 'keep') {
          // "Keep this machine's voice" is the press on "On this machine", nothing else.
          const keep = mounted.container.querySelector('[data-voice-reply-keep]');
          if (keep !== null) {
            lastKind = 'machine';
            pressedReading = true;
          }
          await click(keep);
        }
        if (step === 'other') world.otherEdit();
        if (step === 'confirm') world.confirm();
        if (step === 'discard') world.discard();
        if (step === 'break') world.breakFile();
        if (step === 'fix') world.fixFile();
        if (step === 'adminEleven') world.admin(ELEVEN);
        if (step === 'adminKokoro') world.admin(KOKORO);
        await settle();
        const label = `seed ${String(seed)} step ${String(count)} (${step})`;
        // 0. SECOND RULE: no write that names ElevenLabs unless the last press was the yes of the cost question.
        expect({ label, writes: world.elevenWrites.filter(kind => kind !== 'yes') }).toEqual({ label, writes: [] });
        // 1. MONEY, per press: left in THIS step while the machine uses ElevenLabs: only a yes pressed in this very step.
        const left = phoneBefore && !store.get().replyOnPhone;
        if (left && world.effective() === 'elevenlabs') expect({ label, yesNow }).toEqual({ label, yesNow: true });
        // The phone's own voice is never left by a step that did not press anything of the row.
        if (left)
          expect({ label, pressed: ['machine', 'yes', 'keep'].includes(step) }).toEqual({ label, pressed: true });
        // 2. nothing is called on or in use while the file waits (asserted while the page can know)
        if (!world.dirty() && !world.file.invalid && world.file.held.length > 0 && !store.get().replyOnPhone) {
          const text = mounted.container.textContent ?? '';
          expect({ label, waits: text.includes('Waiting for you') }).toEqual({ label, waits: true });
        }
        // 3. WHAT IS HIGHLIGHTED IS WHAT THE MACHINE REALLY USES (asserted while the page can know: no frame lost since the status was
        // read): never the file's text, also while a change waits and while the file is broken; none while the status is read again.
        if (!world.statusDirty() && !store.get().replyOnPhone) {
          const shown = mounted.container
            .querySelector('[data-voice-reply-source]')
            ?.getAttribute('data-voice-reply-source');
          expect({ label, shown }).toEqual({ label, shown: world.effective() });
        }
        // 3b. AFTER A PRESS WHOSE READS WORKED the highlight is TRUE, also after a lost frame: the press read the file and, beside it, the
        // voice in effect, so what the page believed before it cannot stay.
        if (pressedReading && world.goodFileReads() > readsBefore && !store.get().replyOnPhone) {
          const shown = mounted.container
            .querySelector('[data-voice-reply-source]')
            ?.getAttribute('data-voice-reply-source');
          expect({ label, afterPress: shown }).toEqual({ label, afterPress: world.effective() });
        }
        // 4. THE GATE OF "Keep this machine's voice": only while ElevenLabs is what waits and the free voice is what is in effect, and
        // never on a device that is on its own phone voice (the press would switch that off).
        if (!world.statusDirty() && !world.dirty()) {
          const keep = mounted.container.querySelector('[data-voice-reply-keep]') !== null;
          const wanted =
            world.file.held.length > 0 &&
            !world.file.invalid &&
            providerOf(world.file.text) === 'elevenlabs' &&
            world.effective() === 'kokoro' &&
            !store.get().replyOnPhone;
          expect({ label, keep }).toEqual({ label, keep: wanted });
        }
      }
    });
  }
});

let latest: MachineVoiceCleanup | null = null;
function CleanupProbe({ client }: { readonly client: never }) {
  latest = useMachineVoiceCleanup(daemonConnection({ daemonId: 'd', baseUrl: 'https://d.invalid', deviceId: 'x' }));
  return (
    <DaemonClientProvider client={async () => client}>
      <span data-waiting={latest.waiting ?? ''} />
    </DaemonClientProvider>
  );
}
function CleanupWalk({ client }: { readonly client: never }) {
  return (
    <DaemonClientProvider client={async () => client}>
      <CleanupProbe client={client} />
    </DaemonClientProvider>
  );
}

describe('a random walk over the clean-up form', () => {
  for (const seed of seeds) {
    test(`seed ${String(seed)}: it says "waiting" exactly while voice.yaml waits (when the page can know), also when its own frame comes before its answer`, async () => {
      const next = random(seed + 1000);
      const world: World = machine(KOKORO, next, { lostFrames: 0.3, failedReads: 0.2 });
      mounted = await mount(<CleanupWalk client={world.client as never} />);
      await settle();
      const steps = ['save', 'other', 'confirm', 'discard'] as const;
      for (let count = 0; count < STEPS; count += 1) {
        const step = steps[Math.floor(next() * steps.length)] ?? 'save';
        if (step === 'save')
          await interact(async () => {
            await latest?.save({ style: next() < 0.5 ? 'polish' : 'fix' });
          });
        if (step === 'other') world.otherEdit();
        if (step === 'confirm') world.confirm();
        if (step === 'discard') world.discard();
        await settle();
        const label = `seed ${String(seed)} step ${String(count)} (${step})`;
        const says = (latest?.waiting ?? '') !== '';
        if (!world.dirty()) expect({ label, says }).toEqual({ label, says: world.file.held.length > 0 });
      }
    });
  }
});

describe('a random walk of presses that do not wait for the one before (slow reads)', () => {
  for (const seed of seeds) {
    test(`seed ${String(seed)}: after everything settles, what is spoken with is what the LAST press asked for, or the free phone voice, never ElevenLabs without the last press being its yes`, async () => {
      const next = random(seed + 5000);
      const world = machine(next() < 0.5 ? ELEVEN : KOKORO, next, { lostFrames: 0.3, failedReads: 0.2 }, true);
      const store = new LiveVoiceSettingsStore(null);
      // The device starts on the phone's own voice (the case that costs money) or already on the machine's source.
      store.update({ replyOnPhone: world.effective() === 'elevenlabs' || next() < 0.5 });
      // Every time the device LEAVES the phone voice is recorded with what the machine uses and what the LAST press was at that moment.
      const leaves: { readonly effective: string; readonly last: string }[] = [];
      const update = store.update.bind(store);
      store.update = patch => {
        if (store.get().replyOnPhone && patch.replyOnPhone === false)
          leaves.push({ effective: world.effective(), last });
        return update(patch);
      };
      let last = 'none';
      world.presses.last = () => last;
      mounted = await mount(<Walk client={world.client as never} store={store} />);
      const drain = async () => {
        for (let round = 0; round < 12; round += 1) {
          world.release(true);
          await settle();
          if (world.queued() === 0) return;
        }
      };
      await drain();
      for (let count = 0; count < Math.ceil(STEPS / 3); count += 1) {
        // A burst of presses with nothing awaited between them: each reads slowly and is answered whenever the test lets it.
        const burst = 1 + Math.floor(next() * 4);
        for (let one = 0; one < burst; one += 1) {
          const move = (
            ['phone', 'machine', 'eleven', 'yes', 'no', 'release', 'confirm', 'adminEleven', 'adminKokoro'] as const
          )[Math.floor(next() * 9)] as string;
          // A choice that is switched off (a save is out) takes no click: that is no press, and the walk must not count it as one.
          const press = async (label: string, kind: string) => {
            const input = radio(label);
            if (input === undefined || input.disabled) return;
            last = kind;
            await interact(() => input.click());
          };
          if (move === 'phone') {
            await press("Phone's own voice", 'phone');
          } else if (move === 'machine') {
            await press('On this machine', 'machine');
          } else if (move === 'eleven') {
            await press('ElevenLabs', 'eleven');
          } else if (move === 'yes') {
            const yes = mounted.container.querySelector('[data-voice-eleven-yes]');
            if (yes !== null) {
              await interact(() => (yes as HTMLElement).click());
              last = 'yes';
            }
          } else if (move === 'no') {
            const no = mounted.container.querySelector('[data-voice-eleven-no]');
            if (no !== null) {
              await interact(() => (no as HTMLElement).click());
              last = 'no';
            }
          } else if (move === 'release') world.release(false);
          else if (move === 'confirm') world.confirm();
          else if (move === 'adminKokoro') world.admin(KOKORO);
          else world.admin(ELEVEN);
          await interact(() => Promise.resolve());
        }
        await drain();
        const label = `seed ${String(seed)} burst ${String(count)} (last press: ${last})`;
        expect({ label, writes: world.elevenWrites.filter(kind => kind !== 'yes') }).toEqual({ label, writes: [] });
        // The last press was the phone voice: it is spoken with, whatever older presses were still reading.
        if (last === 'phone') expect({ label, phone: store.get().replyOnPhone }).toEqual({ label, phone: true });
        // The phone voice is left while the machine uses paid ElevenLabs only when the press that leaves it is the LAST press and a yes.
        for (const leave of leaves.splice(0))
          if (leave.effective === 'elevenlabs') expect({ label, last: leave.last }).toEqual({ label, last: 'yes' });
      }
    });
  }
});
