import { describe, expect, test } from 'bun:test';
import { PREVIEW_INSTALLER, UPDATE_LINE } from '@ferretry/std';
import { describeStop, waysOfDoor } from '../../../src/shell/machine-stop.ts';
import { UpdateDoorStore } from '../../../src/shell/update-door.ts';
import { RESTART_AND_FERRETS } from '@ferretry/std';
import { sendsToTerminal, updateNowWords } from '../../../src/shell/update-now.tsx';

const door = (over: object = {}): object => ({
  door: 1,
  can: 'press',
  way: 'installer',
  behind: true,
  running: false,
  last: null,
  ...over,
});
const settle = async (): Promise<void> => {
  for (let i = 0; i < 6; i += 1) await Promise.resolve();
};

/** A machine whose answers a test changes, and a clock that moves only when the test looks again. */
function page(first: unknown) {
  const world = {
    answer: first,
    pressAnswer: door({ running: true }) as unknown,
    pressed: 0,
    now: 0,
    givenUp: undefined as AbortSignal | undefined,
  };
  let next: (() => void) | undefined;
  const answer = async (value: unknown): Promise<unknown> => {
    if (value instanceof Error) throw value;
    return value;
  };
  const store = new UpdateDoorStore({
    read: async () => await answer(world.answer),
    press: async givenUp => {
      world.pressed += 1;
      world.givenUp = givenUp;
      return await answer(world.pressAnswer);
    },
    later: work => {
      next = work;
      return () => {
        next = undefined;
      };
    },
    now: () => world.now,
  });
  const leave = store.start();
  const look = async (after = 3_000): Promise<void> => {
    world.now += after;
    const work = next;
    next = undefined;
    work?.();
    await settle();
  };
  return { store, world, look, leave, waiting: () => next !== undefined };
}
const GONE = new Error('not reachable');

describe('one press on a machine that is behind', () => {
  test('press, the machine goes away, another daemon answers, and its report is the end', async () => {
    const { store, world, look, waiting } = page(door({ last: { ok: false, ended: 'yesterday' } }));
    await settle();
    expect(store.view()).toMatchObject({ phase: 'open', door: { behind: true } });
    // Before the press the person reads which ferrets go on and which lose their turn.
    expect(updateNowWords(store.view())).toEndWith(RESTART_AND_FERRETS);
    await store.press();
    expect(store.view()).toMatchObject({ phase: 'updating', down: false });
    world.answer = GONE;
    await look();
    expect(store.view()).toMatchObject({ phase: 'updating', down: true });
    // The new daemon answers before the script has ended: still updating, and the words do not go back to "Downloading".
    world.answer = door({ running: true, behind: false, last: null });
    await look();
    expect(store.view()).toMatchObject({ phase: 'updating', down: true });
    world.answer = door({ behind: false, last: { ok: true, ended: 'now' } });
    await look();
    expect(store.view().phase).toBe('done');
    expect(waiting()).toBe(false);
  });

  test('a page drawn anew finds the update running: words true at every step, and they never go back to "Downloading"', async () => {
    const { store, world, look } = page(door({ running: true, behind: true }));
    await settle();
    expect(store.view()).toMatchObject({ phase: 'updating', ours: false, down: false });
    expect(updateNowWords(store.view())).toStartWith('An update is running.');
    expect(updateNowWords(store.view())).not.toContain('Downloading');
    world.answer = GONE;
    await look();
    expect(updateNowWords(store.view())).toStartWith('Putting the new version in.');
    world.answer = door({ running: true, behind: false });
    await look();
    expect(updateNowWords(store.view())).toStartWith('Putting the new version in.');
  });

  test('the store that pressed says "Downloading" until the computer goes away', async () => {
    const { store } = page(door());
    await settle();
    await store.press();
    expect(store.view()).toMatchObject({ phase: 'updating', ours: true });
    // Files that do not match yet are downloaded again for some minutes: the line must not look stuck, and a failure must not send to a press at once.
    expect(updateNowWords(store.view())).toStartWith(
      'Downloading the new version. When it has only just come out, this can take a few',
    );
    expect(updateNowWords({ ...store.view(), phase: 'failed' })).toContain('Wait a few minutes and press again');
  });

  test('an old report is never taken for the end of this press', async () => {
    const { store, world, look } = page(door({ last: { ok: true, ended: 'yesterday' } }));
    await settle();
    await store.press();
    world.answer = door({ last: { ok: true, ended: 'yesterday' } });
    await look();
    expect(store.view().phase).toBe('updating');
    world.answer = door({ last: { ok: false, ended: 'now' } });
    await look();
    expect(store.view().phase).toBe('failed');
    await store.press();
    expect(world.pressed).toBe(2);
  });

  test('after a way back the machine names a cut-off update that is none; a page that did not follow one says nothing of it', async () => {
    // The copy was made in the middle of the update, so it holds the note of that update and no report of its end.
    const { store, world, look } = page(door({ last: { ok: false, ended: 'the press before the way back' } }));
    await settle();
    expect(store.view().phase).toBe('open');
    expect(updateNowWords(store.view())).not.toContain('did not work');
    await look(30_000);
    expect(store.view().phase).toBe('open');
    // The next press is judged by its own end.
    await store.press();
    world.answer = door({ last: { ok: false, ended: 'the press before the way back' } });
    await look();
    expect(store.view().phase).toBe('updating');
    world.answer = door({ behind: false, last: { ok: true, ended: 'now' } });
    await look();
    expect(store.view().phase).toBe('done');
  });

  test('a page loaded in the middle of an update follows it', async () => {
    const { store } = page(door({ running: true }));
    await settle();
    expect(store.view().phase).toBe('updating');
  });

  test('a passkey that was not given starts nothing and says so; the button is there again', async () => {
    const { store, world } = page(door());
    await settle();
    world.pressAnswer = Object.assign(new Error('confirm'), { code: 'grant_step_up_required' });
    await store.press();
    expect(store.view()).toMatchObject({
      phase: 'open',
      note: 'You did not confirm that it is you, so nothing was changed. On the computer itself, fy update does the same.',
    });
    world.pressAnswer = new Error('this computer is updated by hand.');
    await store.press();
    expect(store.view().note).toBe('The update did not start: this computer is updated by hand.');
  });

  test('a browser that is never asked for a passkey does not wait for ever: after ten seconds the command is named', async () => {
    const { store, world, look } = page(door());
    await settle();
    let answer: (value: unknown) => void = () => undefined;
    world.pressAnswer = new Promise(resolve => {
      answer = resolve;
    });
    const pressed = store.press();
    expect(updateNowWords(store.view())).toBe('Starting. If this device asks, confirm that it is you.');
    expect(sendsToTerminal(store.view())).toBe(false);
    await look(10_000);
    expect(updateNowWords(store.view())).toBe(
      'Does nothing ask you here? Then run fy update in a terminal on the computer.',
    );
    expect(sendsToTerminal(store.view())).toBe(true);
    // A passkey given after that still starts the update.
    answer(door({ running: true }));
    await pressed;
    expect(store.view()).toMatchObject({ phase: 'updating', slow: false });
    expect(world.givenUp?.aborted).toBe(false);
  });

  test('the wait for a passkey ends by itself after two minutes, and a passkey that comes after all starts nothing', async () => {
    const { store, world, look } = page(door());
    await settle();
    let answer: (value: unknown) => void = () => undefined;
    world.pressAnswer = new Promise(resolve => {
      answer = resolve;
    });
    const pressed = store.press();
    await look(10_000);
    await look(110_000);
    await pressed;
    expect(store.view()).toMatchObject({
      phase: 'open',
      slow: false,
      note: 'You did not confirm that it is you, so nothing was changed. On the computer itself, fy update does the same.',
    });
    // The client sends nothing for a call whose signal is aborted; the store takes no late answer either.
    expect(world.givenUp?.aborted).toBe(true);
    answer(door({ running: true }));
    await settle();
    expect(store.view().phase).toBe('open');
    // And the button works again.
    world.pressAnswer = door({ running: true });
    await store.press();
    expect([store.view().phase, world.pressed]).toEqual(['updating', 2]);
  });

  test('pressed, the page left while the passkey is asked for: the press is given up', async () => {
    const { store, world, leave } = page(door());
    await settle();
    world.pressAnswer = new Promise(() => undefined);
    void store.press();
    expect(world.givenUp?.aborted).toBe(false);
    leave();
    // An aborted call is never sent again, whatever is confirmed later (`passkey-retry.test.ts`).
    expect(world.givenUp?.aborted).toBe(true);
  });

  test('five minutes without an end is said, and it goes on looking', async () => {
    const { store, world, look, waiting } = page(door());
    await settle();
    await store.press();
    world.answer = GONE;
    await look(4 * 60_000);
    expect(store.view().slow).toBe(false);
    await look(2 * 60_000);
    expect(updateNowWords(store.view())).toStartWith('This takes longer than usual.');
    expect(waiting()).toBe(true);
  });

  test('a machine with no door, or with an answer this app cannot read, has no button', async () => {
    for (const answer of [GONE, { door: 2 }, 'x', undefined]) {
      const { store, waiting } = page(answer);
      await settle();
      expect([store.view().phase, waiting()]).toEqual(['closed', false]);
    }
  });

  test('a later daemon may say more, and the app reads what it knows', async () => {
    const { store } = page(door({ way: 'flatpak', size: 12, last: { ok: true, ended: 'x', why: 'y' } }));
    await settle();
    expect(store.view().phase).toBe('open');
  });

  test('the new version is not there yet: no button is active, and the page looks again by itself', async () => {
    const { store, world, look } = page(door({ behind: false }));
    await settle();
    expect(updateNowWords(store.view())).toStartWith('This computer has the newest version.');
    // On the full page of a computer this app is newer than, the same state is "not published yet", never "the newest".
    expect(updateNowWords(store.view(), true)).toBe('The button shows here in a few minutes.');
    world.answer = door();
    await look(30_000);
    expect(store.view().door?.behind).toBe(true);
  });
});

describe('the ways on the page of a machine that is behind', () => {
  const stop = describeStop({ kind: 'needs-update', machine: 'office', sameVersion: '5.0.0' });

  test('no door, or one that names no way: the one line stays', () => {
    expect(waysOfDoor(stop, 'office', undefined)).toBe(stop);
    expect(waysOfDoor(stop, 'office', { can: 'line', way: 'other' })).toBe(stop);
    expect(stop.command).toBe(UPDATE_LINE);
  });

  test('a press: only the button is seen; the short command is under "It did not work"', () => {
    const page = waysOfDoor(stop, 'office', { can: 'press', way: 'nix' });
    expect(page.why).toBe('This app is newer than office. One press updates it.');
    expect([page.command, page.next]).toEqual([undefined, undefined]);
    expect(page.trouble).toEqual({
      ways: [{ id: 'here', heading: 'Update in a terminal', note: 'The same on office itself:', command: 'fy update' }],
    });
  });

  test('no button yet: "One press updates it" is not said, and no time is promised; with the button it stands', () => {
    const waiting = waysOfDoor(stop, 'office', { can: 'press', way: 'nix', behind: false });
    expect(waiting.why).toBe('This app is newer than office. The new version is being made ready.');
    expect(waiting.why).not.toContain('One press');
    // The computer could not look at all: no promise of a button either (the line beside the button's place says it could not see).
    expect(waysOfDoor(stop, 'office', { can: 'press', way: 'nix', behind: null }).why).toBe(
      'This app is newer than office.',
    );
    for (const behind of [true, undefined])
      expect(waysOfDoor(stop, 'office', { can: 'press', way: 'nix', behind }).why).toBe(
        'This app is newer than office. One press updates it.',
      );
  });

  test('a Mac: its own line, and with Nix the steps in words, because the one line is for Linux', () => {
    const mac = waysOfDoor(stop, 'office', { can: 'line', way: 'mac' });
    expect(mac.command).toBe(PREVIEW_INSTALLER);
    expect(mac.next).toStartWith('This makes no copy of your data.');
    const nix = waysOfDoor(stop, 'office', { can: 'line', way: 'mac-nix' });
    expect(nix.command).toBeUndefined();
    expect(nix.next).toContain('profile upgrade --refresh');
    for (const page of [mac, nix]) expect(JSON.stringify(page)).not.toContain('update.sh');
  });
});
