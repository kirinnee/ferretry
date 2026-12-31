import { describe, expect, test } from 'bun:test';
import { KIRO_SCREEN_CHANGED, KIRO_SIGN_IN_WINDOW_MS } from '../../contract/index.ts';
import { CODE, LINKS, MENU, signInWorld } from '../support/sign-in-world.ts';

const DOWN = '\u001b[B';

describe('a kept end', () => {
  test('is forgotten when Kiro said no since, never an end that is newer than the question, and never a failure', async () => {
    const w = signInWorld();
    await w.start('google');
    const none = w.flow.ended;
    w.signIn('yes');
    w.exit(0);
    await w.turn();
    // Asked before this end stood: its "no" is old.
    w.flow.forget(none);
    expect(w.flow.view('phone')).toEqual({ state: 'signed-in' });
    w.flow.forget(w.flow.ended);
    expect(w.flow.view('phone')).toEqual({ state: 'idle' });
    w.signIn('no');
    await w.start('google');
    w.exit(1);
    await w.turn();
    w.flow.forget(w.flow.ended);
    expect(w.flow.view('phone')).toMatchObject({ state: 'failed' });
  });
});

describe('a sign-in to an own account never asks for a change of this computer’s setting', () => {
  const linked = async (w: ReturnType<typeof signInWorld>) => {
    await w.start('google', 'phone', 'work');
    await w.pass(2_000);
    expect(w.flow.view('phone').state).toBe('awaiting-approval');
  };
  test('one that ends well leaves the mark of a cancelled one of this computer for the next start', async () => {
    const w = signInWorld({ takeBackFails: true });
    // This computer's is cancelled, and its setting cannot be taken back now: the mark is all that says so.
    await w.link();
    await w.flow.cancel();
    expect(w.touched()).toEqual(['press', 'take-back']);
    await linked(w);
    w.signIn('yes');
    w.exit(0);
    await w.turn();
    expect(w.flow.view('phone')).toEqual({ state: 'signed-in' });
    expect(w.touched()).toEqual(['press', 'take-back']);
  });
  test('one that is cancelled, that cannot be started, or that breaks at its end takes nothing back', async () => {
    const cancelled = signInWorld();
    await linked(cancelled);
    await cancelled.flow.cancel();
    expect(cancelled.flow.view('phone')).toEqual({ state: 'idle' });
    const never = signInWorld({ spawnFails: new Error('no') });
    await never.start('google', 'phone', 'work');
    const breaks = signInWorld();
    await linked(breaks);
    breaks.onEnd(() => {
      throw new Error('it would not end');
    });
    await breaks.flow.cancel();
    for (const w of [never, breaks]) expect(w.flow.view('phone').state).toBe('failed');
    for (const w of [cancelled, never, breaks]) expect(w.touched()).toEqual([]);
  });
  test('one that is cancelled in the moment of the press takes nothing back', async () => {
    const w: ReturnType<typeof signInWorld> = signInWorld({ permit: () => ({ end: () => void w.flow.cancel() }) });
    await w.start('google', 'phone', 'work');
    await w.turn();
    expect(w.flow.view('phone')).toEqual({ state: 'idle' });
    expect(w.touched()).toEqual([]);
  });
});

describe('a Kiro sign-in, from the press to "Signed in"', () => {
  test('each way presses its own line and no other, and shows its own link with the code', async () => {
    for (const [way, keys] of [
      ['google', [DOWN, '\r']],
      ['github', [DOWN, DOWN, '\r']],
      ['builder-id', ['\r']],
    ] as const) {
      const w = signInWorld();
      expect(await w.link(way)).toMatchObject({
        state: 'awaiting-approval',
        with: way,
        verificationUrl: LINKS[way],
        userCode: CODE,
      });
      expect(w.pressed).toEqual([...keys]);
    }
  });
  test('Kiro ends by itself and says yes: signed in, the setting stays, and nothing of the link is left', async () => {
    const w = signInWorld();
    await w.link();
    expect(w.spends()).toBe('this-computer');
    w.signIn('yes');
    w.exit(0);
    await w.turn();
    expect(w.flow.view('phone')).toEqual({ state: 'signed-in' });
    expect(w.spends()).toBe('this-computer');
    expect(w.log).toEqual(['ask', 'press', 'act-ended', 'spawn', 'end', 'ask', 'noted', 'keep']);
    expect(w.timers.size).toBe(0);
  });
  test('Kiro has more to say after the link and says yes: it is given a moment to end, then ended', async () => {
    const w = signInWorld();
    await w.link();
    w.signIn('yes');
    w.print('\r\n✔ Device authorized\r\nWhich profile?\r\n');
    await w.pass(1_000);
    expect(w.flow.view('phone').state).toBe('awaiting-approval');
    await w.pass(1_500);
    expect(w.flow.view('phone')).toEqual({ state: 'signed-in' });
  });
  test('the waiting line drawn a thousand times asks Kiro no more than a few times', async () => {
    const w = signInWorld();
    await w.link();
    const before = w.log.filter(line => line === 'ask').length;
    for (let i = 0; i < 1000; i += 1) w.print(`\r${'▰'.repeat(i % 7)}▱ Waiting for authorization...\r\n`);
    for (let i = 0; i < 100; i += 1) w.print(`words number ${String.fromCodePoint(0x4e00 + i)}\r\n`);
    await w.turn();
    expect(w.log.filter(line => line === 'ask').length - before).toBeLessThanOrEqual(6);
    expect(w.flow.view('phone').state).toBe('awaiting-approval');
  });
});

describe('a screen that is not the one Ferretry knows', () => {
  test('one word other in the menu: NO key is pressed, the setting is back, and the page sends to a terminal', async () => {
    const w = signInWorld({
      items: ['Use with Builder ID', 'Use with Google account', 'Use with GitHub', 'Use with Your Organization'],
    });
    expect(await w.link()).toEqual({
      state: 'failed',
      reason: KIRO_SCREEN_CHANGED,
      remedy: 'Sign in at a terminal on this computer',
      terminal: true,
    });
    expect(w.pressed).toEqual([]);
    expect(w.spends()).toBe('key');
    expect(w.warned.join()).toContain('3.11.1');
  });
  test('the same words under another version are pressed: the menu is the guard, not the version', async () => {
    const w = signInWorld({ version: '4.2.0' });
    expect((await w.link()).state).toBe('awaiting-approval');
  });
  test('another title, or nothing at all, runs out after 20 seconds with no key pressed', async () => {
    for (const options of [{ title: 'Choose' }, { silent: true }]) {
      const w = signInWorld(options);
      await w.start();
      await w.pass(19_000);
      expect(w.flow.view('phone').state).toBe('starting');
      await w.pass(1_500);
      expect(w.flow.view('phone')).toMatchObject({ state: 'failed', terminal: true });
      expect(w.pressed).toEqual([]);
      expect(w.spends()).toBe('key');
    }
  });
  test('a strange link, or another line picked than the one asked for, is not shown', async () => {
    for (const options of [
      { link: 'https://evil.test/device' },
      { link: LINKS['builder-id'] },
      { says: MENU[2] ?? '' },
    ]) {
      const w = signInWorld(options);
      const seen = JSON.stringify(await w.link());
      expect(seen).toContain('a link Ferretry does not know');
      expect(seen).not.toContain('evil');
      expect(seen).not.toContain(CODE);
      expect(w.warned.join()).not.toContain('evil');
      expect(w.spends()).toBe('key');
    }
  });
  test('Kiro ends before any screen (a Mac): said so', async () => {
    const w = signInWorld({ silent: true });
    await w.start();
    w.exit(1);
    await w.turn();
    expect(w.flow.view('phone')).toMatchObject({ state: 'failed', terminal: true });
    expect(JSON.stringify(w.flow.view('phone'))).toContain('Mac');
  });
});

describe('every end puts the setting back and asks Kiro once more', () => {
  test('cancel, the ten minutes, Kiro giving up: signed out, so nothing is on', async () => {
    const cancelled = signInWorld();
    await cancelled.link();
    await cancelled.flow.cancel();
    expect(cancelled.flow.view('phone')).toEqual({ state: 'idle' });
    const late = signInWorld();
    await late.link();
    await late.pass(KIRO_SIGN_IN_WINDOW_MS);
    expect(late.flow.view('phone')).toMatchObject({
      state: 'failed',
      reason: 'Nobody confirmed the code within 10 minutes',
    });
    const gave = signInWorld();
    await gave.link();
    gave.exit(1);
    await gave.turn();
    expect(gave.flow.view('phone')).toMatchObject({ state: 'failed' });
    for (const w of [cancelled, late, gave]) {
      expect(w.log.slice(-3)).toEqual(['end', 'ask', 'take-back']);
      expect(w.spends()).toBe('key');
      expect(w.timers.size).toBe(0);
    }
  });
  test('confirmed in the very second it was ended: said, and not used until a person says so', async () => {
    for (const how of ['cancel', 'window'] as const) {
      const w = signInWorld();
      await w.link();
      // Kiro writes its sign-in while it is being ended.
      w.onEnd(() => w.signIn('yes'));
      if (how === 'cancel') await w.flow.cancel();
      else await w.pass(KIRO_SIGN_IN_WINDOW_MS);
      expect(w.flow.view('phone')).toEqual({ state: 'not-in-use', why: 'after-the-end' });
      expect(w.spends()).toBe('key');
    }
  });
  test('a cancel after the end takes the last words away', async () => {
    const w = signInWorld();
    await w.link();
    w.exit(1);
    await w.turn();
    expect(w.flow.view('phone')).toMatchObject({ state: 'failed' });
    await w.flow.cancel();
    expect(w.flow.view('phone')).toEqual({ state: 'idle' });
  });
  test('Kiro cannot say whether it is signed in after the end: said, never "cancelled" as if all were well', async () => {
    const w = signInWorld();
    await w.link();
    w.signIn('unknown');
    await w.flow.cancel();
    expect(w.flow.view('phone')).toMatchObject({
      state: 'failed',
      reason: 'Ferretry could not ask Kiro whether it is signed in',
    });
    expect(w.spends()).toBe('key');
  });
  test('the daemon stops: Kiro is ended and the setting taken back', async () => {
    const w = signInWorld();
    await w.link();
    await w.flow.shutdown();
    expect(w.log.slice(-2)).toEqual(['end', 'take-back']);
    expect(w.spends()).toBe('key');
    await w.flow.shutdown();
  });
  test('the setting was on before (signed out by hand since): an end leaves it on', async () => {
    const w = signInWorld({ spends: 'this-computer' });
    await w.link();
    await w.flow.cancel();
    expect(w.spends()).toBe('this-computer');
    w.onEnd(() => w.signIn('yes'));
    await w.link();
    await w.flow.cancel();
    expect(w.flow.view('phone')).toEqual({ state: 'signed-in' });
  });
  test('Kiro cannot be ended: said, the setting is back, and the next press is free', async () => {
    const w = signInWorld();
    await w.link();
    w.onEnd(() => {
      throw new Error('no such group');
    });
    await w.flow.cancel();
    expect(w.flow.view('phone')).toMatchObject({
      state: 'failed',
      reason: 'Kiro’s sign-in did not end cleanly',
      remedy: 'Look again before you start a new one.',
    });
    expect(w.spends()).toBe('key');
    expect(w.warned.join()).toContain('could not be ended cleanly');
    expect(w.warned.join()).not.toContain(CODE);
    expect(w.flow.runningFor).toBeUndefined();
  });
  test('the setting cannot be put back now: said in the log by name only', async () => {
    const w = signInWorld({ takeBackFails: true });
    await w.link();
    await w.flow.cancel();
    expect(w.warned.join()).toContain('the next start does it');
    expect(w.warned.join()).not.toContain(CODE);
  });
});

describe('one at a time, and only for the device that pressed', () => {
  test('another device learns that one runs, and neither the link, the code nor the way', async () => {
    const w = signInWorld();
    await w.link();
    const other = w.flow.view('laptop');
    expect(Object.keys(other).sort()).toEqual(['expiresAt', 'state']);
    expect(other.state).toBe('elsewhere');
    w.signIn('yes');
    w.exit(0);
    await w.turn();
    expect(w.flow.view('laptop')).toEqual({ state: 'idle' });
  });
  test('two presses at the same moment start one Kiro; a press while one runs changes nothing', async () => {
    const w = signInWorld();
    await Promise.all([w.start('google'), w.start('github'), w.start('google', 'laptop')]);
    await w.pass(2_000);
    expect(w.flow.view('phone')).toMatchObject({ state: 'awaiting-approval', with: 'google' });
    expect(w.log.filter(line => line === 'spawn')).toHaveLength(1);
  });
  test('ended while Kiro was still being asked: nothing starts and nothing is turned on', async () => {
    let go: () => void = () => undefined;
    const w = signInWorld({ slowAsk: new Promise<void>(resolve => (go = resolve)) });
    const starting = w.start();
    await w.turn();
    const ending = w.flow.cancel();
    go();
    await Promise.all([starting, ending]);
    expect(w.log).not.toContain('press');
    expect(w.log).not.toContain('spawn');
    expect(w.flow.view('phone')).toEqual({ state: 'idle' });
    // The next press is not in anybody's way.
    expect((await w.link()).state).toBe('awaiting-approval');
  });
});

describe('what is asked before anything is turned on', () => {
  test('ended in the moment the setting is written: it is taken back and Kiro never starts', async () => {
    let ended: Promise<void> | undefined;
    const w = signInWorld({
      permit: () => {
        ended = w.flow.cancel();
        return { end: () => undefined };
      },
    });
    await w.start();
    await ended;
    expect(w.log).toEqual(['ask', 'press', 'take-back', 'ask']);
    expect(w.spends()).toBe('key');
    expect(w.flow.view('phone')).toEqual({ state: 'idle' });
  });
  test('the start itself breaks: the press hears it, and nothing is in the way of the next one', async () => {
    const w = signInWorld({
      permit: () => {
        throw new Error('gate is away');
      },
    });
    await expect(w.start()).rejects.toThrow('gate is away');
    expect(w.flow.runningFor).toBeUndefined();
    expect(w.flow.view('phone')).toEqual({ state: 'idle' });
    expect(w.spends()).toBe('key');
  });
  test('Kiro is signed in already: nothing starts, the person may use it', async () => {
    const w = signInWorld();
    w.signIn('yes');
    expect(await w.link()).toEqual({ state: 'not-in-use', why: 'already' });
    expect(w.log).toEqual(['ask']);
    const used = signInWorld({ spends: 'this-computer' });
    used.signIn('yes');
    expect(await used.link()).toEqual({ state: 'signed-in' });
  });
  test('no yes from the person: nothing is written and nothing runs', async () => {
    const w = signInWorld({ permit: () => undefined });
    expect(await w.link()).toEqual({ state: 'idle' });
    expect(w.log).toEqual(['ask']);
    expect(w.flow.runningFor).toBeUndefined();
  });
  test('the setting cannot be turned on: the reason, and the act is closed', async () => {
    const w = signInWorld({ refused: 'Another change waits' });
    expect(await w.link()).toMatchObject({ state: 'failed', reason: 'Another change waits' });
    expect(w.log).toEqual(['ask', 'act-ended']);
  });
  test('Kiro is not installed, `script` is not there, or Kiro cannot start: each its own words, the setting back', async () => {
    expect(await signInWorld({ installed: false }).link()).toMatchObject({
      reason: 'Kiro is not installed on this computer yet',
    });
    for (const [error, words] of [
      [Object.assign(new Error('x'), { code: 'ENOENT' }), 'script'],
      [new Error('Executable not found in $PATH: "script"'), 'script'],
      [new Error('no'), 'could not be started'],
    ] as const) {
      const w = signInWorld({ spawnFails: error });
      expect(JSON.stringify(await w.link())).toContain(words);
      expect(w.spends()).toBe('key');
    }
  });
});
