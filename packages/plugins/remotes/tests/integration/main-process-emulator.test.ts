import { describe, expect, test } from 'bun:test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pause, realWorker, until } from '../support/real-worker.ts';

/**
 * THE REAL `fyw` PROCESS AGAINST A REAL EMULATOR AND REAL `adb` (and the real daemon-side link of `support/real-worker.ts`). It runs
 * only where an emulator is already running and the runner says so (`FY_REAL_EMULATOR=1`, set by the proof workflow on the
 * `proof/worker-phones` branch, which is never part of a pull request); everywhere else it is skipped. Besides what the phone does
 * it proves what the worker leaves behind: after a close and after the link ends no `adb` child of the worker is left running
 * (adb's own server stays, that is normal).
 */

const REAL = process.env.FY_REAL_EMULATOR === '1';
const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT ?? '';
const proof = process.env.FY_PROOF_DIR ?? join(tmpdir(), 'fyw-emulator-proof');

/** The `adb` programs whose parent is this process: read from `ps` (the worker's own children, never an environment). */
const adbChildren = (parent: number): string[] => {
  const ran = Bun.spawnSync(['ps', '-eo', 'pid=,ppid=,args='], { stdout: 'pipe' });
  return new TextDecoder()
    .decode(ran.stdout)
    .split('\n')
    .map(line => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter(
      (found): found is RegExpExecArray => found !== null && Number(found[2]) === parent && /adb/.test(found[3] ?? ''),
    )
    .map(found => `${found[1]} ${(found[3] ?? '').split(' ').slice(0, 4).join(' ')}`);
};

describe.skipIf(!REAL)('the real fyw process over a real emulator', () => {
  test('listed, opened, a picture, a tap, text, the tree and a close: and no adb child of the worker is left', async () => {
    mkdirSync(proof, { recursive: true });
    let failure: unknown;
    let stopFailure: string | undefined;
    const w = await realWorker({ androidHome: sdk, home: process.env.HOME, extraEnv: { ANDROID_SDK_ROOT: sdk } });
    try {
      await until('a phone is listed', () => (w.last('phones')?.phones.length ?? 0) >= 1, 120_000);
      const phone = w.last('phones')?.phones[0];
      if (phone === undefined) throw new Error('no phone');
      expect(phone.kind).toBe('android');
      expect(phone.width).toBeGreaterThan(100);

      w.say({ t: 'open', req: 1, phone: phone.id });
      await until('open answered', () => w.answer(1) !== undefined, 30_000);
      expect(w.answer(1)).toMatchObject({ ok: true });
      await until('a picture arrives', () => w.pictures.length >= 1, 60_000);
      const first = w.pictures[0];
      expect(first?.jpeg.subarray(0, 3)).toEqual(new Uint8Array([0xff, 0xd8, 0xff]));
      writeFileSync(join(proof, 'main-process-first.jpg'), first?.jpeg ?? new Uint8Array());

      // A tap in the middle of the screen, then the text tree: the real uiautomator dump is read by the real reader.
      w.say({ t: 'touch', phone: phone.id, action: 'down', pointer: 0, x: phone.width / 2, y: phone.height / 2 });
      w.say({ t: 'touch', phone: phone.id, action: 'up', pointer: 0, x: phone.width / 2, y: phone.height / 2 });
      w.say({ t: 'key', phone: phone.id, key: 'home' });
      await pause(1500);
      w.say({ t: 'tree', req: 2, phone: phone.id });
      await until('the tree arrives', () => w.last('tree')?.req === 2 || w.answer(2) !== undefined, 60_000);
      const tree = w.last('tree');
      expect(tree?.req === 2 || w.answer(2) === undefined).toBe(true);
      expect(tree?.nodes.length ?? 0).toBeGreaterThan(0);
      for (const row of tree?.nodes ?? []) {
        expect(row.bounds.length).toBe(4);
        expect(row.bounds[2]).toBeGreaterThanOrEqual(0);
      }

      w.say({ t: 'text', phone: phone.id, text: 'hello world' });
      await pause(1500);
      writeFileSync(join(proof, 'main-process-last.jpg'), w.pictures.at(-1)?.jpeg ?? new Uint8Array());

      w.say({ t: 'close', req: 3, phone: phone.id });
      await until('close answered', () => w.answer(3) !== undefined, 30_000);
      const pid = w.child.pid ?? 0;
      await until('no adb child of the worker after the close', () => adbChildren(pid).length === 0, 30);
      expect(w.child.exitCode).toBeNull();

      // Opened again and then the link ends: again nothing is left behind.
      w.say({ t: 'open', req: 4, phone: phone.id });
      await until('open answered again', () => w.answer(4) !== undefined, 30_000);
      await pause(800);
    } catch (error) {
      failure = error;
    }
    {
      // A stop that does not end in 10 s is SAID, and fails the test when nothing else failed; when something did, both are printed.
      const pid = w.child.pid ?? 0;
      const began = Date.now();
      const stopped = await Promise.race([
        w.stop().then(() => 'stopped' as const),
        pause(10_000).then(() => 'late' as const),
      ]);
      if (stopped === 'late') {
        const said = 'THE STOP DID NOT END IN 10 s: the worker process or its rendezvous was still waiting.';
        console.error(`${said}${failure === undefined ? '' : ` The test had already failed: ${String(failure)}`}`);
        if (failure === undefined) stopFailure = said;
      } else {
        console.log(`stop: ended in ${String(Date.now() - began)} ms`);
        await pause(1500);
        // The process is gone; whatever it started must be gone too.
        if (failure === undefined) expect(adbChildren(pid)).toEqual([]);
        else console.error(`adb children left: ${String(adbChildren(pid).length)}`);
      }
    }
    if (failure !== undefined) throw failure;
    if (stopFailure !== undefined) throw new Error(stopFailure);
  }, 600_000);

  test('two tree reads close together, the first killed by a close: every request gets an answer, and a later read works', async () => {
    const w = await realWorker({ androidHome: sdk, home: process.env.HOME, extraEnv: { ANDROID_SDK_ROOT: sdk } });
    let failure: unknown;
    const t0 = Date.now();
    const log = (line: string) => console.log(`[dumps +${String(Date.now() - t0)} ms] ${line}`);
    try {
      await until('a phone is listed', () => (w.last('phones')?.phones.length ?? 0) >= 1, 120_000);
      const phone = w.last('phones')?.phones[0];
      if (phone === undefined) throw new Error('no phone');
      let req = 100;
      const ask = async (message: 'open' | 'tree' | 'close'): Promise<number> => {
        req += 1;
        w.say({ t: message, req, phone: phone.id });
        return req;
      };
      const answer = async (id: number, seconds: number): Promise<string> => {
        await until(
          `request ${String(id)} is answered`,
          () => w.answer(id) !== undefined || w.last('tree')?.req === id,
          seconds * 1000,
        );
        const tree = w.last('tree');
        if (tree?.req === id) return `tree of ${String(tree.nodes.length)} rows`;
        const result = w.answer(id);
        return `${result?.ok === true ? 'ok' : 'refused'}: ${result?.ok === false ? result.sentence : ''}`;
      };
      // Open until it is allowed (an open is refused with a sentence while the last calls still end).
      const openIt = async (): Promise<void> => {
        for (let turn = 0; turn < 30; turn += 1) {
          const id = await ask('open');
          const how = await answer(id, 30);
          log(`open: ${how}`);
          if (how === 'ok: ') return;
          await pause(1000);
        }
        throw new Error('the phone could not be opened again in 30 tries');
      };
      await openIt();
      await pause(1500);
      const first = await ask('tree');
      const closing = await ask('close'); // kills the first read at once
      log(`first read: ${await answer(first, 40)}`);
      await answer(closing, 30);
      await openIt();
      const second = await ask('tree'); // straight after: the phone may still be dumping for the killed first read
      const secondAnswer = await answer(second, 40); // NEVER silence: a tree or a sentence inside the worker's own limit
      log(`second read, straight after: ${secondAnswer}`);
      expect(secondAnswer.length).toBeGreaterThan(0);
      // A working try some seconds later.
      await pause(6000);
      let worked = false;
      for (let turn = 0; turn < 3 && !worked; turn += 1) {
        const later = await ask('tree');
        const laterAnswer = await answer(later, 40);
        log(`a later read: ${laterAnswer}`);
        worked = laterAnswer.startsWith('tree');
        if (!worked) await pause(6000);
      }
      expect(worked, 'a read some seconds later works').toBe(true);
    } catch (error) {
      failure = error;
    }
    const stopped = await Promise.race([
      w.stop().then(() => 'stopped' as const),
      pause(10_000).then(() => 'late' as const),
    ]);
    if (stopped === 'late') console.error('THE STOP DID NOT END IN 10 s');
    if (failure !== undefined) throw failure;
    if (stopped === 'late') throw new Error('THE STOP DID NOT END IN 10 s');
  }, 300_000);
});
