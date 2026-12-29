import { describe, expect, test } from 'bun:test';
import type { PluginSocket, PluginSocketListeners } from '@ferretry/kernel/manifest';
import { STREAM_CLOSES, type StreamSnapshot, decodeUplinkUnit, encodeDownlinkUnit } from '../../../contract/index.ts';
import type {
  BrowserRecognitionError,
  BrowserRecognitionSessionOptions,
} from '../../../app/lib/stt/browser-recognition.ts';
import {
  MachineVoice,
  lightestEngineFits,
  listeningComputer,
  shouldDictateOnMachine,
} from '../../../app/lib/stt/machine-voice.ts';
import { COLD_LINK_CLASS, micUnit } from '../../support/app/stream-wire.ts';
import type { MicSource, MicUnit } from '../../../app/lib/stream/voice-stream.ts';

const NONCE = 'aaaaaaaaaaaaaaaa';
const unit = (patch: Partial<StreamSnapshot> = {}): Uint8Array =>
  encodeDownlinkUnit(COLD_LINK_CLASS, { v: 2, state: 'listening', nonce: NONCE, turn: 0, ...patch });

const fit = { support: { available: true } } as const;
const noFit = { support: { available: false, reason: 'no WebAssembly' } } as const;

describe('when a device dictates on the machine (V-6a)', () => {
  const base = { chosen: null, voices: [noFit], deviceMemoryGb: null, machineReady: true } as const;

  test('no on-device engine fits: the machine', () => {
    expect(shouldDictateOnMachine(base)).toBe(true);
    expect(shouldDictateOnMachine({ ...base, voices: [] })).toBe(true);
    expect(shouldDictateOnMachine({ ...base, chosen: 'parakeet-tdt-110m' })).toBe(true);
  });

  test('a device with an engine that fits NEVER uses it, installed or not', () => {
    expect(shouldDictateOnMachine({ ...base, voices: [noFit, fit] })).toBe(false);
    expect(shouldDictateOnMachine({ ...base, voices: [fit], chosen: 'parakeet-tdt-110m' })).toBe(false);
  });

  test('a person who picked browser voice is never moved', () => {
    expect(shouldDictateOnMachine({ ...base, chosen: 'browser' })).toBe(false);
  });

  test('without a way to reach the machine there is nothing to offer', () => {
    expect(shouldDictateOnMachine({ ...base, machineReady: false })).toBe(false);
  });

  test('too little memory for even the lightest engine counts as nothing fitting', () => {
    expect(lightestEngineFits(null)).toBe(true);
    expect(lightestEngineFits(0.5)).toBe(false);
    expect(lightestEngineFits(1)).toBe(true);
    expect(shouldDictateOnMachine({ ...base, voices: [fit], deviceMemoryGb: 0.5 })).toBe(true);
    expect(shouldDictateOnMachine({ ...base, voices: [fit], deviceMemoryGb: 4 })).toBe(false);
  });

  test('names the computer that listens, and nobody while the device does it itself or none can be reached', () => {
    const studio = { machine: 'Studio' };
    const small = { chosen: base.chosen, voices: [fit], deviceMemoryGb: 0.5 };
    expect(listeningComputer(studio, small)).toBe('Studio');
    expect(listeningComputer(studio, { ...small, deviceMemoryGb: null })).toBeNull();
    expect(listeningComputer(studio, { ...small, chosen: 'browser' })).toBeNull();
    expect(listeningComputer(null, small)).toBeNull();
  });
});

/** A fake machine: the socket the session opens, the microphone it starts, and what each side was told. */
function rig() {
  const sent: (string | Uint8Array)[] = [];
  const closes: { code?: number; reason?: string }[] = [];
  let listeners!: PluginSocketListeners;
  let micOn: ((unit: MicUnit) => void) | undefined;
  let micStopped = 0;
  let micFails: Error | undefined;
  const socket: PluginSocket = {
    send: frame => void sent.push(frame),
    close: (code, reason) =>
      void closes.push({ ...(code === undefined ? {} : { code }), ...(reason === undefined ? {} : { reason }) }),
  };
  let opened = 0;
  const client = {
    socket: (_route: string, _params: unknown, given: PluginSocketListeners) => {
      opened += 1;
      listeners = given;
      return socket;
    },
  };
  const mic: MicSource = {
    start: async onUnit => {
      if (micFails !== undefined) throw micFails;
      micOn = onUnit;
    },
    stop: () => {
      micStopped += 1;
    },
    setMuted: () => undefined,
  };
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const fakeTimers = {
    setTimeout: (run: () => void, at: number) => {
      const timer = { at, run, live: true };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (handle: unknown) => {
      (handle as { live: boolean }).live = false;
    },
  };
  const events = {
    started: 0,
    live: [] as string[],
    failures: [] as BrowserRecognitionError[],
    limits: 0,
  };
  const callbacks: BrowserRecognitionSessionOptions = {
    onStart: () => {
      events.started += 1;
    },
    onTranscript: text => void events.live.push(text),
    onFailure: failure => void events.failures.push(failure),
    onAbort: () => undefined,
    onLimit: () => {
      events.limits += 1;
    },
  };
  const voice = new MachineVoice({ client, machine: 'Studio', createMic: () => mic, timers: fakeTimers });
  const session = voice.createSession(callbacks);
  const controls = (): string[] =>
    sent
      .filter((frame): frame is Uint8Array => typeof frame !== 'string')
      .map(frame => decodeUplinkUnit(COLD_LINK_CLASS, frame as Uint8Array).control);
  return {
    voice,
    session,
    sent,
    closes,
    events,
    timers,
    opened: () => opened,
    controls,
    micStopped: () => micStopped,
    failMic: (error: Error) => {
      micFails = error;
    },
    /** The machine accepted the socket and the microphone is running. */
    async open() {
      listeners.onOpen?.();
      await Promise.resolve();
      await Promise.resolve();
    },
    pcm: () => micOn?.(micUnit(50)),
    machineSays: (patch: Partial<StreamSnapshot>) => listeners.onFrame(unit(patch)),
    machineCloses: (code: number, reason: string) => listeners.onClose?.(reason, code),
  };
}

const words = (text: string, final: boolean, turn = 1) =>
  ({ turn, rev: final ? 1 : 0, offset: 0, total: text.length, text, final }) as const;

describe('the machine as a dictation engine (V-6a)', () => {
  test('nothing leaves the device until start(); then a dictate start is sent, and the mic is on once the stream is open', async () => {
    const r = rig();
    expect(r.opened()).toBe(0);
    expect(r.sent).toEqual([]);
    r.session.start();
    expect(r.opened()).toBe(1);
    expect(r.events.started).toBe(0);
    await r.open();
    expect(JSON.parse(r.sent[0] as string)).toEqual({
      t: 'start',
      v: 2,
      codec: 'opus',
      class: COLD_LINK_CLASS,
      purpose: 'dictate',
      timeline: 1,
      behind: 1,
    });
    expect(r.events.started).toBe(1);
  });

  test('live words go to the take as the machine hears them; Stop mutes, and the final text is the take', async () => {
    const r = rig();
    r.session.start();
    await r.open();
    r.pcm();
    r.machineSays({ state: 'hearing', turn: 1, words: words('please check', false) });
    expect(r.events.live).toEqual(['please check']);
    const finishing = r.session.finish();
    r.pcm(); // the muted unit
    expect(r.controls()).toContain('muted');
    r.machineSays({ state: 'working', turn: 1, words: words('please check the build', true) });
    await expect(finishing).resolves.toBe('please check the build');
    // It leaves on purpose: the machine hears "end" and the socket closes, the microphone is released.
    expect(r.controls().at(-1)).toBe('end');
    expect(r.closes.at(-1)?.code).toBe(STREAM_CLOSES.ended.code);
    expect(r.micStopped()).toBeGreaterThan(0);
    expect(r.events.failures).toEqual([]);
  });

  test('Stop does not leave the microphone open while the machine decodes: it is OFF within a second, before any answer', async () => {
    const r = rig();
    r.session.start();
    await r.open();
    r.pcm();
    const finishing = r.session.finish();
    r.pcm(); // the muted unit leaves first
    expect(r.controls()).toContain('muted');
    expect(r.micStopped()).toBe(0);
    // The machine has not answered. Everything that is due inside a second runs now.
    for (const timer of r.timers.filter(each => each.live && each.at <= 1_000)) timer.run();
    expect(r.micStopped()).toBeGreaterThan(0);
    r.machineSays({ state: 'working', turn: 1, words: words('still arrives', true) });
    await expect(finishing).resolves.toBe('still arrives');
  });

  test('a take with no words is an empty take, not an error', async () => {
    const r = rig();
    r.session.start();
    await r.open();
    const finishing = r.session.finish();
    r.pcm();
    r.machineSays({ turn: 1, last: { turn: 1, outcome: 'dropped', code: 'no_words' } });
    await expect(finishing).resolves.toBe('');
  });

  test('a take the machine could not decode is an error with a sentence, not lost text', async () => {
    const r = rig();
    r.session.start();
    await r.open();
    const finishing = r.session.finish();
    r.pcm();
    r.machineSays({ turn: 1, last: { turn: 1, outcome: 'failed', code: 'engine_timeout' } });
    await expect(finishing).rejects.toMatchObject({ code: 'recognition-failed' });
  });

  test('the machine refusing the stream (its own sentence) reaches the person while recording', async () => {
    const r = rig();
    r.session.start();
    await r.open();
    r.machineSays({ error: { code: 'voice_not_ready', message: 'Speech is not installed on this machine yet.' } });
    r.machineCloses(STREAM_CLOSES.failed.code, STREAM_CLOSES.failed.reason);
    expect(r.events.failures.map(failure => failure.message)).toEqual(['Speech is not installed on this machine yet.']);
  });

  test('a refused microphone is the same permission error every engine gives', async () => {
    const r = rig();
    r.failMic(Object.assign(new Error('blocked'), { name: 'NotAllowedError' }));
    r.session.start();
    await r.open();
    expect(r.events.failures.map(failure => failure.code)).toEqual(['permission-denied']);
  });

  test('Stop before the stream opened sends nothing and leaves an empty take', async () => {
    const r = rig();
    r.session.start();
    await expect(r.session.finish()).resolves.toBe('');
    // No start record ever left (the transport drops anything sent before the socket opened).
    expect(r.sent.filter(frame => typeof frame === 'string')).toEqual([]);
  });

  test('a machine that never answers is given up after the budget, with a sentence', async () => {
    const r = rig();
    r.session.start();
    await r.open();
    const finishing = r.session.finish();
    const budget = r.timers.filter(timer => timer.live).at(-1);
    budget?.run();
    await expect(finishing).rejects.toMatchObject({ code: 'recognition-failed' });
  });

  test('cancel releases the microphone and the socket and says nothing', async () => {
    const r = rig();
    r.session.start();
    await r.open();
    r.session.cancel();
    expect(r.micStopped()).toBeGreaterThan(0);
    expect(r.closes.at(-1)?.code).toBe(STREAM_CLOSES.ended.code);
    expect(r.events.failures).toEqual([]);
  });

  test('the take limit asks the host to stop, before the machine’s own cap', async () => {
    const r = rig();
    r.session.start();
    await r.open();
    const limit = r.timers.find(timer => timer.live && timer.at < 120_000);
    limit?.run();
    expect(r.events.limits).toBe(1);
  });
});
