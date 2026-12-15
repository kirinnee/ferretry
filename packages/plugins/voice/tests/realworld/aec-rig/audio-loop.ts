/**
 * The rig's private sound loop and private display, both made for one run and ended with it. Nothing here can reach the machine's
 * real audio server or display:
 *   - its own PulseAudio (a unix socket in a folder of its own, `autospawn = no` for every client, `XDG_RUNTIME_DIR` and `HOME` of its own),
 *     with a null sink `spk` as THE SPEAKER and a remap source `mic` over `spk.monitor` as THE MICROPHONE, so every sound Chrome plays
 *     comes straight back through the operating system as the microphone, where the browser's echo cancellation has to deal with it;
 *   - its own Xvfb (headless Chrome has no audio input, so the page runs in a real window on a display nobody else uses);
 *   - a PERSON: a clip played into the speaker sink by `paplay`, which is not Chrome's output, so Chrome's cancellation has no reference
 *     for it, exactly as for a real voice in a room. No sudo anywhere.
 */
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface Tools {
  readonly pulseaudio: string;
  readonly paplay: string;
  readonly xvfb: string;
  readonly chrome: string;
}

const which = (name: string, extraDir: string | undefined): string | null => {
  if (extraDir !== undefined && existsSync(join(extraDir, name))) return join(extraDir, name);
  return Bun.which(name);
};

/** The programs the rig needs, or what is missing (a sentence per program). `FY_VOICE_AEC_PULSE_DIR` names a folder holding PulseAudio's. */
export function findTools(): { readonly tools: Tools } | { readonly missing: readonly string[] } {
  if (process.platform !== 'linux') return { missing: ['this rig needs Linux (a private PulseAudio and Xvfb)'] };
  const dir = process.env.FY_VOICE_AEC_PULSE_DIR;
  const found = {
    pulseaudio: which('pulseaudio', dir),
    paplay: which('paplay', dir),
    xvfb: Bun.which('Xvfb'),
    chrome: Bun.which('google-chrome') ?? Bun.which('chromium'),
  };
  const missing = [
    found.pulseaudio === null || found.paplay === null
      ? 'PulseAudio (pulseaudio and paplay: `nix shell nixpkgs#pulseaudio`, or FY_VOICE_AEC_PULSE_DIR=<its bin folder>)'
      : '',
    found.xvfb === null ? 'Xvfb (the dev shell has it)' : '',
    found.chrome === null ? 'Chrome (google-chrome or chromium on PATH)' : '',
  ].filter(each => each !== '');
  if (missing.length > 0) return { missing };
  return { tools: found as Tools };
}

interface Child {
  readonly proc: ReturnType<typeof Bun.spawn>;
  readonly log: string;
}

const waitFor = async (what: string, ready: () => boolean, proc: Child['proc'], seconds = 20): Promise<void> => {
  for (let tick = 0; tick < seconds * 20; tick += 1) {
    if (ready()) return;
    if (proc.exitCode !== null) throw new Error(`${what} ended before it was ready (exit ${String(proc.exitCode)})`);
    await Bun.sleep(50);
  }
  throw new Error(`${what} was not ready in ${String(seconds)} s`);
};

export interface Loop {
  /** The environment a client of this loop (Chrome, `paplay`) runs in: it can name nothing but this loop and this display. */
  readonly env: Record<string, string>;
  /** Writes `samples` (16 kHz mono, -1..1) down as the person's voice; the returned call plays them into the speaker sink NOW. */
  person(samples: Float32Array): Promise<() => { readonly spawnedAt: number }>;
  stop(): Promise<void>;
}

const wavBytes = (samples: Float32Array, rate: number): Uint8Array => {
  const out = new Uint8Array(44 + samples.length * 2);
  const view = new DataView(out.buffer);
  const text = (at: number, value: string): void => {
    for (let index = 0; index < value.length; index += 1) view.setUint8(at + index, value.charCodeAt(index));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  text(8, 'WAVEfmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, rate, true);
  view.setUint32(28, rate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, samples.length * 2, true);
  for (let index = 0; index < samples.length; index += 1)
    view.setInt16(44 + index * 2, Math.max(-32768, Math.min(32767, Math.round((samples[index] ?? 0) * 32768))), true);
  return out;
};

/** Starts the private PulseAudio and Xvfb. Call `stop()` (in a `finally`): it ends both and removes the folder. */
export async function startLoop(tools: Tools): Promise<Loop> {
  // A short path: a unix socket's name has a limit near 108 bytes.
  const root = await mkdtemp(join(tmpdir(), 'fyaec-'));
  const run = join(root, 'run');
  await mkdir(run, { recursive: true, mode: 0o700 });
  const socket = join(run, 'native');
  await writeFile(
    join(root, 'pulse.pa'),
    [
      `load-module module-native-protocol-unix socket=${socket} auth-anonymous=1`,
      'load-module module-null-sink sink_name=spk sink_properties=device.description=Speaker rate=48000',
      'load-module module-remap-source source_name=mic master=spk.monitor source_properties=device.description=LoopMic',
      'set-default-sink spk',
      'set-default-source mic',
      '',
    ].join('\n'),
  );
  await writeFile(join(root, 'client.conf'), 'autospawn = no\n');
  const children: Child['proc'][] = [];
  const clean = {
    HOME: root,
    XDG_RUNTIME_DIR: run,
    PULSE_RUNTIME_PATH: run,
    PULSE_STATE_PATH: join(root, 'state'),
    PULSE_CONFIG_PATH: root,
    PULSE_CLIENTCONFIG: join(root, 'client.conf'),
    PULSE_SERVER: `unix:${socket}`,
  };
  await mkdir(clean.PULSE_STATE_PATH, { recursive: true });
  // Nothing of the caller's session that could name the real servers or display.
  const base: Record<string, string> = Object.fromEntries(
    Object.entries(process.env).filter(
      (entry): entry is [string, string] =>
        entry[1] !== undefined &&
        !/^(DISPLAY|WAYLAND_DISPLAY|DBUS_SESSION_BUS_ADDRESS|PULSE_|XDG_RUNTIME_DIR|PIPEWIRE_|XAUTHORITY)/u.test(
          entry[0],
        ),
    ),
  );
  const stop = async (): Promise<void> => {
    for (const proc of children.reverse()) {
      proc.kill();
      await Promise.race([proc.exited, Bun.sleep(3_000)]);
      if (proc.exitCode === null) proc.kill(9);
    }
    await rm(root, { recursive: true, force: true });
  };
  try {
    const pulse = Bun.spawn(
      [
        tools.pulseaudio,
        '-n',
        '--daemonize=no',
        '--use-pid-file=no',
        '--exit-idle-time=-1',
        '--realtime=no',
        '--high-priority=no',
        `--log-target=file:${join(root, 'pulse.log')}`,
        '-F',
        join(root, 'pulse.pa'),
      ],
      { env: { ...base, ...clean }, stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' },
    );
    children.push(pulse);
    await waitFor('PulseAudio', () => existsSync(socket), pulse);
    // Xvfb picks a display nobody has: try a random one, again if it is taken.
    let display = '';
    for (let attempt = 0; attempt < 10 && display === ''; attempt += 1) {
      const number = 600 + Math.floor(Math.random() * 300);
      if (existsSync(`/tmp/.X11-unix/X${String(number)}`)) continue;
      const xvfb = Bun.spawn(
        [tools.xvfb, `:${String(number)}`, '-screen', '0', '1024x768x24', '-nolisten', 'tcp', '-noreset'],
        {
          env: { ...base },
          stdin: 'ignore',
          stdout: 'ignore',
          stderr: 'ignore',
        },
      );
      children.push(xvfb);
      try {
        await waitFor('Xvfb', () => existsSync(`/tmp/.X11-unix/X${String(number)}`), xvfb, 10);
        display = `:${String(number)}`;
      } catch {
        children.pop();
        xvfb.kill();
      }
    }
    if (display === '') throw new Error('no Xvfb display could be started');
    const env = { ...base, ...clean, DISPLAY: display };
    let sequence = 0;
    return {
      env,
      person: async samples => {
        sequence += 1;
        const file = join(root, `person-${String(sequence)}.wav`);
        await Bun.write(file, wavBytes(samples, 16_000));
        return () => {
          const spawnedAt = performance.timeOrigin + performance.now();
          children.push(
            Bun.spawn([tools.paplay, '--device=spk', '--latency-msec=20', file], {
              env,
              stdin: 'ignore',
              stdout: 'ignore',
              stderr: 'ignore',
            }),
          );
          return { spawnedAt };
        };
      },
      stop,
    };
  } catch (failure) {
    await stop();
    throw failure;
  }
}
