import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { device } from '@ferretry/kernel/testing';
import { PICTURE_CHUNK_HEADER_BYTES, PhonesAnswerSchema, TreeAnswerSchema } from '../../contract/index.ts';
import { flatPng } from '../support/png.ts';
import { WORKER, workerOnRealLink } from '../support/worker-lane.ts';

/**
 * THE WORKER'S PHONES LANE OVER THE REAL DAEMON SIDE. The daemon is the real Remotes plugin and the real Devices plugin in a test host
 * (real routes, real take-over rules, real stream); the worker is the real phones lane (`phoneLane`: the Android driver, `androidSystem`
 * running real programs, the picture converter, the queue) on the real `phones` lane of the real link. Only `adb` is a fake PROGRAM:
 * a small shell script under `ANDROID_HOME` that records its argv and answers from files this test writes.
 *
 * NOT covered here (covered elsewhere): the worker's session handshake and dial (`stay-connected.test.ts` and `link-session.test.ts` in
 * Remotes run the real `linkDialer` against a real rendezvous), and `agent/main.ts` as a process. This file reaches the lane through the
 * same `phoneLane` composition `main.ts` calls, over the test host's link socket.
 */

const SERIAL = 'emulator-5554';
const OTHER = 'R5CT123ABC';
const VIEWER = device('phone-1', ['device.use', 'device.configure']);
const SEER = device('phone-2', ['device.use']);
const base = `/v1/devices/${WORKER}/${SERIAL}`;

const ADB = `#!/bin/sh
S="$FAKE_PHONE_STATE"
T=$(printf '\\t')
line=""
for a in "$@"; do line="$line\${line:+$T}$a"; done
printf '%s\\n' "$line" >> "$S/adb.log"
case "$*" in
  *"shell wm size") cat "$S/wm-size.txt" ;;
  *"exec-out screencap -p") cat "$S/screen.png" ;;
  *"uiautomator dump"*)
    case "$(cat "$S/tree-mode.txt" 2>/dev/null)" in
      refuse) echo "ERROR: could not get idle state." >&2; exit 1 ;;
      never) exec sleep 598 ;;
      *) cat "$S/tree.xml" ;;
    esac ;;
  "devices -l") cat "$S/devices.txt" ;;
esac
exit 0
`;
const DEVICES = `List of devices attached
${SERIAL}          device product:sdk model:Pixel_8 device:emu64 transport_id:1
${OTHER}             device usb:1-1 product:x model:Evil\u202e\u0001Name transport_id:2

`;
const TREE = `<?xml version='1.0' encoding='UTF-8'?><hierarchy rotation="0">
<node text="Sign in" resource-id="" class="android.widget.Button" content-desc="" clickable="true" bounds="[10,20][110,70]" />
<node text="evil&#1;&#8238;label&#10;with breaks ${'x'.repeat(400)}" class="android.widget.TextView" content-desc="" clickable="false" bounds="[0,100][360,160]" />
</hierarchy>
UI hierchary dumped to: /dev/tty`;

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

const until = async (what: string, ready: () => boolean | Promise<boolean>, why?: () => unknown): Promise<void> => {
  for (let spin = 0; spin < 1_500; spin += 1) {
    if (await ready()) return;
    await new Promise(done => setTimeout(done, 10));
  }
  throw new Error(`never happened: ${what}${why === undefined ? '' : ` (${JSON.stringify(why())})`}`);
};
const pause = (ms: number) => new Promise(done => setTimeout(done, ms));

async function machine() {
  const state = mkdtempSync(join(tmpdir(), 'fyw-phone-'));
  const sdk = join(state, 'sdk');
  mkdirSync(join(sdk, 'platform-tools'), { recursive: true });
  writeFileSync(join(sdk, 'platform-tools', 'adb'), ADB);
  chmodSync(join(sdk, 'platform-tools', 'adb'), 0o755);
  const files = {
    devices: join(state, 'devices.txt'),
    size: join(state, 'wm-size.txt'),
    screen: join(state, 'screen.png'),
    tree: join(state, 'tree.xml'),
    log: join(state, 'adb.log'),
    treeMode: join(state, 'tree-mode.txt'),
  };
  writeFileSync(files.devices, DEVICES);
  writeFileSync(files.size, 'Physical size: 360x720\n');
  writeFileSync(files.screen, flatPng(36, 72, [200, 30, 30]));
  writeFileSync(files.tree, TREE);
  writeFileSync(files.log, '');
  process.env.FAKE_PHONE_STATE = state;

  // The worker times a finger with this clock, and reads it once per touch it gets: `reads` says how many have arrived.
  const finger = { at: 1_000, reads: 0 };
  const worker = await workerOnRealLink({ ANDROID_HOME: sdk, PATH: process.env.PATH }, () => {
    finger.reads += 1;
    return finger.at;
  });
  const { host, link, said, closed } = worker;
  cleanups.push(() => {
    worker.stop();
    rmSync(state, { recursive: true, force: true });
    delete process.env.FAKE_PHONE_STATE;
  });

  const calls = (): string[] =>
    readFileSync(files.log, 'utf8')
      .split('\n')
      .filter(line => line !== '')
      .map(line => line.split('\t').join(' '));
  /** What was asked of the phone apart from listing and pictures: `-s <serial>` dropped. */
  const acts = (serial = SERIAL): string[] =>
    calls()
      .filter(line => line.startsWith(`-s ${serial} `))
      .map(line => line.slice(`-s ${serial} `.length))
      .filter(line => line.startsWith('shell input') || line.startsWith('exec-out uiautomator'));
  const shots = (serial = SERIAL): number =>
    calls().filter(line => line === `-s ${serial} exec-out screencap -p`).length;
  const phones = async () =>
    PhonesAnswerSchema.parse((await host.request('GET', '/v1/devices', { as: SEER })).json()).phones;
  /** Pictures the daemon's stream carried: the chunks that START a picture (offset 0), as serial and first JPEG bytes. */
  const started = (stream: Awaited<ReturnType<typeof host.socket>>) =>
    stream.frames
      .filter((frame): frame is Uint8Array => typeof frame !== 'string')
      .filter(chunk => new DataView(chunk.buffer, chunk.byteOffset).getUint32(13, false) === 0)
      .map(chunk => ({
        serial: new DataView(chunk.buffer, chunk.byteOffset).getUint32(1, false),
        width: new DataView(chunk.buffer, chunk.byteOffset).getUint16(5, false),
        height: new DataView(chunk.buffer, chunk.byteOffset).getUint16(7, false),
        magic: [...chunk.subarray(PICTURE_CHUNK_HEADER_BYTES, PICTURE_CHUNK_HEADER_BYTES + 3)],
        size: new DataView(chunk.buffer, chunk.byteOffset).getUint32(9, false),
      }));
  return {
    host,
    link,
    finger,
    files,
    said,
    calls,
    acts,
    shots,
    phones,
    closed,
    started,
    dropLink: worker.dropLink,
    stopWorker: worker.stop,
  };
}

const openIt = async (m: Awaited<ReturnType<typeof machine>>) => {
  await until(
    'the phones are listed',
    async () => (await m.phones()).length === 2,
    () => ({ calls: m.calls(), said: m.said, frames: m.link.frames.length }),
  );
  const opened = await m.host.request('POST', `${base}/open`, { as: VIEWER });
  expect(opened.status).toBe(200);
  const stream = await m.host.socket(`${base}/stream`, { as: SEER });
  expect(stream.response).toBeUndefined();
  return stream;
};

/** The `adb` programs this test process started that are still running (the fake one that never answers is `sleep 598`). */
const hungChildren = (): string[] => {
  const ran = Bun.spawnSync(['ps', '-eo', 'pid=,ppid=,args='], { stdout: 'pipe' });
  return new TextDecoder()
    .decode(ran.stdout)
    .split('\n')
    .map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter(
      (found): found is RegExpExecArray =>
        found !== null && Number(found[2]) === process.pid && /sleep 598/.test(found[3] ?? ''),
    )
    .map(found => found[1] ?? '');
};

describe('stopping while a screen is open and the phone will not read its tree', () => {
  for (const mode of ['refuse', 'never'] as const) {
    for (const streamOpen of [true, false]) {
      test(`the tree is ${mode === 'refuse' ? 'refused ("could not get idle state")' : 'never answered'}; the stream is ${streamOpen ? 'still open' : 'closed first'}: the worker and the daemon both stop, fast, and no adb child is left`, async () => {
        const m = await machine();
        const stream = await openIt(m);
        await until('a picture arrives', async () => {
          await m.host.clock.advance(250);
          return m.started(stream).length >= 1;
        });
        writeFileSync(m.files.treeMode, mode);
        const asked = m.host.request('GET', `${base}/tree`, { as: SEER });
        asked.catch(() => undefined);
        await until('the tree was asked of adb', () => m.calls().some(line => line.includes('uiautomator dump')));
        if (mode === 'refuse') {
          const answer = await asked;
          expect(answer.status).toBeGreaterThanOrEqual(400);
        }
        if (!streamOpen) stream.handler?.close();
        const started = performance.now();
        m.stopWorker();
        await pause(300);
        expect(hungChildren(), 'the worker killed the adb call that never answered').toEqual([]);
        await m.host.stop();
        const seconds = (performance.now() - started) / 1000;
        // Said, not raced: a stop that takes seconds is the finding.
        expect(seconds, `stop took ${seconds.toFixed(1)} s`).toBeLessThan(5);
      }, 60_000);
    }
  }
});

describe('a worker’s phones over the real daemon side', () => {
  test('listed, opened, a picture that changes, tap, swipe, long press, text, keys, the tree, close', async () => {
    const m = await machine();
    const listed = await (async () => {
      await until('the phones are listed', async () => (await m.phones()).length === 2);
      return await m.phones();
    })();
    // Running and ready phones only, named for a person, with the size the phone reported; hostile name text cleaned.
    expect(listed.map(phone => [phone.id, phone.kind, phone.name, phone.width, phone.height])).toEqual([
      [SERIAL, 'android', 'Pixel 8', 360, 720],
      [OTHER, 'android', 'Evil Name', 360, 720],
    ]);

    const stream = await openIt(m);
    // A picture reaches a viewer: a JPEG of the phone's own shape.
    await until('a picture arrives', async () => {
      await m.host.clock.advance(250);
      return m.started(stream).length >= 1;
    });
    const first = m.started(stream)[0];
    expect(first?.magic).toEqual([0xff, 0xd8, 0xff]);
    expect([first?.width, first?.height]).toEqual([36, 72]);
    // The screen changes: a new picture arrives; an unchanged screen is not sent again.
    const seen = m.started(stream).length;
    await pause(700);
    await m.host.clock.advance(250);
    expect(m.started(stream).length).toBe(seen);
    writeFileSync(m.files.screen, flatPng(36, 72, [20, 40, 220]));
    await until('the changed screen arrives', async () => {
      await m.host.clock.advance(250);
      return m.started(stream).length > seen;
    });
    expect(m.started(stream).at(-1)?.serial).not.toBe(first?.serial);

    // Touch: a tap, a swipe and a long press (pointer 0 only; a second finger is ignored).
    const send = (message: unknown) => stream.handler?.fromClient(JSON.stringify(message));
    const touch = (action: string, x: number, y: number, pointer = 0) => send({ t: 'touch', action, pointer, x, y });
    /** The finger stays down this long, on the worker's clock, once the worker has had this many touches of the first finger. */
    const held = async (ms: number, touches: number) => {
      await until('the worker saw the finger go down', () => m.finger.reads >= touches);
      m.finger.at += ms;
    };
    touch('down', 100, 200);
    touch('up', 100, 200);
    touch('down', 180, 600);
    await held(150, 3);
    touch('move', 180, 400);
    touch('up', 180, 200);
    touch('down', 50, 50, 1);
    touch('up', 50, 50, 1);
    touch('down', 60, 70);
    await held(650, 6);
    touch('up', 60, 70);
    send({ t: 'text', text: 'hello world' });
    send({ t: 'key', key: 'back' });
    send({ t: 'key', key: 'backspace' });
    send({ t: 'key', key: 'rotate' }); // a button no driver can press: never reaches adb
    await until('every act ran', () => m.acts().filter(line => line.startsWith('shell input')).length >= 6);
    const acts = m.acts();
    expect(acts[0]).toBe('shell input tap 100 200');
    expect(acts[1]).toBe('shell input swipe 180 600 180 200 150');
    expect(acts[2]).toBe('shell input swipe 60 70 60 70 650');
    expect(acts.slice(3, 6)).toEqual([
      "shell input text 'hello%sworld'",
      'shell input keyevent 4',
      'shell input keyevent 67',
    ]);
    expect(acts.some(line => line.includes('50 50'))).toBe(false);

    // The text tree: rows in the channel's own shape (a corner and a size), and hostile labels did not end the link.
    const tree = TreeAnswerSchema.parse((await m.host.request('GET', `${base}/tree`, { as: SEER })).json());
    expect(tree.nodes[0]).toMatchObject({
      role: 'Button',
      label: 'Sign in',
      bounds: [10, 20, 100, 50],
      actions: ['tap'],
    });
    expect(tree.nodes[1]?.label.startsWith('evil label with breaks')).toBe(true);
    expect(tree.nodes[1]?.label.length).toBeLessThanOrEqual(200);
    expect((await m.phones()).length).toBe(2);

    // A phone never opened was never captured, touched or read.
    expect(m.shots(OTHER)).toBe(0);
    expect(m.acts(OTHER)).toEqual([]);
    expect((await m.host.socket(`/v1/devices/${WORKER}/${OTHER}/stream`, { as: SEER })).response?.status).toBe(409);

    // Close: the daemon is answered and the capture stops.
    const closing = await m.host.request('POST', `${base}/close`, { as: VIEWER });
    expect(closing.status).toBe(200);
    await pause(400);
    const after = m.shots();
    await pause(900);
    expect(m.shots()).toBe(after);
    // No typed text and no position in any log line of the worker.
    expect(m.said.join('\n')).not.toMatch(/hello|100 200|180/);
  }, 60_000);

  test('a dropped link stops the capture, forgets the phone and leaves the daemon with an empty list', async () => {
    const m = await machine();
    const stream = await openIt(m);
    await until('a picture arrives', async () => {
      await m.host.clock.advance(250);
      return m.started(stream).length >= 1;
    });
    m.dropLink();
    await pause(400);
    const after = m.shots();
    await pause(900);
    expect(m.shots()).toBe(after);
    expect(stream.closed?.reason).toBe('The worker disconnected.');
    expect(await m.phones()).toEqual([]);
  }, 30_000);
});
