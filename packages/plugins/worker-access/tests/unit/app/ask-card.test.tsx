import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { footButtons, interact, mount, must } from '@ferretry/app/testing';
import { REACHES_REFUSED, signedChallenge } from '@ferretry/plugin-remotes/contract';
import { sayReaches } from '../../../app/lib/yes.ts';
import { workerAskKind } from '../../../app/request/ask-kind.tsx';
import type { Answered, GrantRow, OpenAsk, PressAnswer } from '../../../contract/index.ts';
import { fakePasskeys } from '../../support/passkeys.ts';
import { LAB, OFFICE, OTHER, WILLOW } from '../../support/world.ts';

/** The card the owner answers on: what it says, the one prompt, and what each answer does to it. */
const had = (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential;
beforeAll(() => Object.assign(globalThis, { PublicKeyCredential: class {} }));
afterAll(() => Object.assign(globalThis, { PublicKeyCredential: had }));

const ASK: OpenAsk = {
  ask: 'A1',
  ferret: WILLOW,
  ferretName: 'willow',
  worker: {
    id: OFFICE,
    name: 'office-box',
    itself: 'office-box',
    user: 'deploy',
    reaches: 'office network',
    can: ['run'],
  },
  connected: true,
  minutes: 240,
  why: 'Read why the database is slow.',
  askedAt: 1_000,
} as OpenAsk;

const drawnHere: { unmount(): Promise<void> }[] = [];
afterEach(async () => {
  for (const view of drawnHere.splice(0)) await view.unmount();
});

/** What the computer says of itself to a press. */
const said = ({ id, itself, user, reaches }: OpenAsk['worker']) => ({ id, name: itself, user, reaches });

async function card(
  over: Partial<OpenAsk> = {},
  answers: { press?: PressAnswer; answer?: Answered | Error; grants?: GrantRow[] } = {},
  passkeys = fakePasskeys(),
) {
  const calls: { route: string; body?: Record<string, unknown> }[] = [];
  const seen: string[] = [];
  const ask = { ...ASK, ...over };
  const client = {
    call: async (route: string, init?: { body?: Record<string, unknown> }) => {
      calls.push({ route, ...(init?.body === undefined ? {} : { body: init.body }) });
      if (route === 'GET /v1/worker-access') return { workers: [], asks: [ask], grants: answers.grants ?? [] };
      if (route.endsWith('/press'))
        return answers.press ?? { kind: 'number', number: 'number0000000001', worker: said(ask.worker) };
      if (answers.answer instanceof Error) throw answers.answer;
      return answers.answer ?? { kind: 'allowed', until: Date.now() + 3_600_000 };
    },
  };
  const [drawn] = await workerAskKind(client as never, () => passkeys.ports).list();
  const view = await mount(
    must(drawn, 'a card').render({
      onDone: () => seen.push('done'),
      onRefresh: () => seen.push('refresh'),
      onTaken: () => seen.push('taken'),
    }) as never,
  );
  drawnHere.push(view);
  const root = (view as unknown as { container: HTMLElement }).container ?? document.body;
  const press = async (name: string) => {
    const found = [...root.querySelectorAll('button')].find(each => each.textContent === name);
    await interact(() => must(found, `the button ${name}`).click());
    await interact(() => new Promise(done => setTimeout(done, 20)));
  };
  return { card: must(drawn, 'a card'), calls, seen, press, passkeys, root, text: () => root.textContent ?? '' };
}

describe('the card', () => {
  test('says the computer, its user, what it reaches, whose sentence it is, and what a yes means', async () => {
    const { text, card: drawn, root } = await card();
    for (const words of [
      'office-box',
      'office network',
      'willow writes“Read why the database is slow.”',
      'Commands run asdeploy on office-box, with sudo if it may',
      'What they change stays after the time ends.',
      'Only willow and the ferrets it starts. You can read every command later.',
      'Allow for 4 hours with passkey',
    ])
      expect(text()).toContain(words);
    expect(drawn).toMatchObject({
      key: 'A1',
      from: WILLOW,
      anywhere: true,
      // What came of the press is said on it, also when the list dropped it before.
      staysForAnswer: true,
      title: 'willow wants to run commands on office-box',
    });
    expect(root.innerHTML).not.toContain('script');
  });

  test('a computer that calls itself otherwise today: both names stand on the card, and its own is the signed one', async () => {
    const same = await card();
    expect(same.root.querySelector('[data-worker-calls-itself]')).toBeNull();
    const worker = { ...ASK.worker, name: 'lab-box' };
    const { text, card: drawn, press, passkeys, seen } = await card({ worker });
    expect(drawn.title).toBe('willow wants to run commands on lab-box');
    expect(text()).toContain('deploy on lab-box, with sudo if it mayIt calls itself office-box today.');
    // Another name on either side is another card: its buttons wait again.
    expect(drawn.version).not.toBe(same.card.version);
    await press('Allow for 4 hours with passkey');
    const words = {
      for: 'run',
      worker: OFFICE,
      number: 'number0000000001',
      user: 'deploy',
      reaches: 'office network',
    } as const;
    expect(passkeys.asked[0]?.challenge).toEqual(
      new Uint8Array(
        await signedChallenge({ ...words, name: 'office-box', ferret: WILLOW, minutes: 240, why: ASK.why }),
      ),
    );
    expect(seen).toEqual(['taken', 'done']);
  });

  test('a computer that changed what it calls itself since the card was read: nothing is signed', async () => {
    const press = {
      kind: 'number',
      number: 'number0000000001',
      worker: { ...said(ASK.worker), name: 'lab-box' },
    } as const;
    const moved = await card({}, { press });
    await moved.press('Allow for 4 hours with passkey');
    expect(moved.passkeys.asked).toEqual([]);
    expect(moved.text()).toContain('office-box says something else of itself now.');
  });

  test('Allow asks for the passkey once, over exactly what is shown, with the time he chose', async () => {
    const { calls, press, passkeys, seen, text } = await card();
    await press('1 hour');
    await press('Allow for 1 hour with passkey');
    expect(passkeys.asked).toHaveLength(1);
    const [, drawn, answered] = calls;
    expect(drawn).toMatchObject({ route: 'POST /v1/worker-access/asks/:ask/press' });
    expect(answered).toMatchObject({
      route: 'POST /v1/worker-access/asks/:ask/answer',
      body: { say: 'yes', minutes: 60, press: drawn?.body?.['press'] },
    });
    expect(passkeys.asked[0]?.challenge).toEqual(
      new Uint8Array(
        await signedChallenge({
          for: 'run',
          worker: OFFICE,
          number: 'number0000000001',
          name: 'office-box',
          user: 'deploy',
          reaches: 'office network',
          ferret: WILLOW,
          minutes: 60,
          why: ASK.why,
        }),
      ),
    );
    expect(seen).toEqual(['taken', 'done']);
    expect(text()).toContain('Allowed until');
  });

  test('a worker that can more than commands: the card says all of it, and that list is what is signed and sent', async () => {
    const plain = await card();
    expect(plain.root.querySelector('[data-worker-yes-allows]')).toBeNull();
    expect(plain.text()).not.toContain('A yes allows');
    const worker = { ...ASK.worker, can: ['run', 'terminal'] as OpenAsk['worker']['can'] };
    const { calls, card: drawn, press, passkeys, root, text } = await card({ worker });
    expect([...root.querySelectorAll('[data-worker-yes-allows]')].map(each => each.textContent)).toEqual([
      'Commands.',
      'Live terminals. You see them under Terminals and can type in them or end them. What is started there with sudo can go on after the yes is over.',
    ]);
    expect(drawn.title).toBe('willow wants to use office-box');
    expect(text()).toContain('You can read every command later, but not what is typed in a terminal.');
    expect(text().indexOf('A yes allows')).toBeLessThan(text().indexOf('Allow for 4 hours with passkey'));
    // Another list is another card: its buttons wait again.
    expect(drawn.version).not.toBe(plain.card.version);
    await press('Allow for 4 hours with passkey');
    expect(calls.at(-1)?.body).toMatchObject({ say: 'yes', allows: worker.can });
    expect(passkeys.asked[0]?.challenge).toEqual(
      new Uint8Array(
        await signedChallenge({
          for: 'use',
          worker: OFFICE,
          number: 'number0000000001',
          name: 'office-box',
          user: 'deploy',
          reaches: 'office network',
          ferret: WILLOW,
          minutes: 240,
          why: ASK.why,
          allows: worker.can,
        }),
      ),
    );
  });

  test('a yes that covers less than one that runs: what it ends at once is said before the press', async () => {
    const grant = {
      ferret: WILLOW,
      ferretName: 'willow',
      worker: OFFICE,
      workerName: 'office-box',
      why: 'look',
      allows: ['run', 'terminal'],
      since: 1_000,
      until: 2_000,
    } as GrantRow;
    const less = await card({}, { grants: [grant] });
    expect(less.root.querySelector('[data-worker-yes-ends]')?.textContent).toBe(
      'willow has terminals there now. A yes to this ends them at once.',
    );
    // Before the choice of the time, so nobody has to scroll past it.
    expect(less.text().indexOf('ends them at once')).toBeLessThan(less.text().indexOf('For how long'));
    const plain = await card();
    expect(less.card.version).not.toBe(plain.card.version);
    // Another ferret's, another computer's, or one that covers no more: nothing ends.
    for (const other of [{ ferret: OTHER }, { worker: LAB }, { allows: ['run'] }]) {
      const same = await card({}, { grants: [{ ...grant, ...other } as GrantRow] });
      expect(same.root.querySelector('[data-worker-yes-ends]')).toBeNull();
    }
  });

  test('nothing that leaves the page holds the passkey’s id, and it is remembered only once the worker took the yes', async () => {
    const good = await card();
    await good.press('Allow for 4 hours with passkey');
    const id = Buffer.from('the-id').toString('base64url');
    expect(JSON.stringify(good.calls)).not.toContain(id);
    expect(good.passkeys.kept()).toEqual({ id });
    const sentence = 'office-box did not accept that passkey.';
    const bad = await card({}, { answer: { kind: 'refused', sentence, byWorker: true } });
    await bad.press('Allow for 4 hours with passkey');
    expect(JSON.stringify(bad.calls)).not.toContain(id);
    expect(bad.passkeys.kept()).toBeUndefined();
    // The likeliest mistake is the passkey that unlocks: it is said.
    expect(bad.text()).toContain(`${sentence} Press again and take the one named “Ferretry, worker computers”.`);
    // Nothing is on its way any more, and the window is told.
    expect(bad.seen).toEqual(['refresh']);
  });

  test('a computer that refuses the remembered passkey: the next press offers every one again, and this device’s own line stays', async () => {
    const key = { text: 'fyk1_word', mark: '8F2C 11D0 A94E 77B3' };
    const passkeys = fakePasskeys({ kept: { id: 'b25l', key } });
    const no = { kind: 'refused', sentence: 'office-box did not accept that passkey.', byWorker: true } as const;
    const first = await card({}, { answer: no }, passkeys);
    await first.press('Allow for 4 hours with passkey');
    expect(first.text()).toContain('Press again and take the one named');
    const second = await card({}, {}, passkeys);
    await second.press('Allow for 4 hours with passkey');
    expect(passkeys.asked.map(({ offered }) => offered)).toEqual([true, false]);
    // The one that was taken is offered from now on.
    expect(passkeys.kept()).toEqual({ id: Buffer.from('the-id').toString('base64url'), key });
  });

  test('a computer that could not be reached says nothing of the passkey: it stays the one that is offered', async () => {
    const passkeys = fakePasskeys({ kept: { id: 'b25l' } });
    const sentence = 'That computer did not answer. Look at it again, then press again.';
    const { press, text } = await card({}, { answer: { kind: 'refused', sentence } }, passkeys);
    await press('Allow for 4 hours with passkey');
    expect(text()).toContain(sentence);
    expect(text()).not.toContain('take the one named');
    expect(passkeys.kept()).toEqual({ id: 'b25l' });
  });

  test('a No that did not get through is no answer either: a sentence, and the window is told', async () => {
    const { press, root, seen } = await card({}, { answer: new Error('This machine did not answer.') });
    await press('No');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('This machine did not answer.');
    expect(seen).toEqual(['refresh']);
  });

  test('a No that was refused is no answer either: the window is told', async () => {
    const { press, seen, text } = await card({}, { answer: { kind: 'refused', sentence: 'Not now.' } });
    await press('No');
    expect(text()).toContain('Not now.');
    expect(seen).toEqual(['refresh']);
  });

  test('a computer that says something else of itself now gets no signature', async () => {
    const { passkeys, press, seen, text, calls } = await card(
      {},
      {
        press: {
          kind: 'number',
          number: 'number0000000001',
          worker: { ...said(ASK.worker), reaches: 'production too' },
        },
      },
    );
    await press('Allow for 4 hours with passkey');
    expect(passkeys.asked).toEqual([]);
    expect(calls).toHaveLength(2);
    expect(seen).toEqual(['refresh']);
    expect(text()).toContain('says something else of itself now');
  });

  test('the button says for how long, before anything is pressed and after another time is chosen; that time is signed', async () => {
    const { card: drawn, calls, press, root } = await card({ minutes: 1_440 });
    expect(await footButtons(drawn)).toEqual(['No', 'Allow for 24 hours with passkey']);
    await press('4 hours');
    expect(root.querySelector('[data-worker-ask-yes]')?.textContent).toBe('Allow for 4 hours with passkey');
    await press('Allow for 4 hours with passkey');
    expect(calls.at(-1)?.body).toMatchObject({ say: 'yes', minutes: 240 });
  });

  test('every answer stands at the foot at once', async () => {
    expect(await footButtons((await card()).card)).toEqual(['No', 'Allow for 4 hours with passkey']);
    expect(await footButtons((await card({ connected: false })).card)).toEqual(['No']);
  });

  test('away: no Allow, and No still works', async () => {
    const { press, root, text, calls, seen } = await card({ connected: false }, { answer: { kind: 'no' } });
    expect(root.querySelector('[data-worker-ask-yes]')).toBeNull();
    expect(text()).toContain('office-box is not connected');
    await press('No');
    expect(calls.at(-1)?.body).toEqual({ say: 'no' });
    expect(seen).toEqual(['taken', 'done']);
  });

  test('the prompt closed: a sentence, and it can be pressed again', async () => {
    const { press, text, calls, seen, root, passkeys } = await card({}, {}, fakePasskeys({ fails: 'NotAllowedError' }));
    await press('Allow for 4 hours with passkey');
    expect(calls.map(({ route }) => route)).not.toContain('POST /v1/worker-access/asks/:ask/answer');
    expect(seen).toEqual(['refresh']);
    expect(text()).toContain('Allow for 4 hours with passkey');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'The passkey was not used, so nothing is allowed. Try again, or answer on the device that has the passkey named “Ferretry, worker computers”.',
    );
    await press('Allow for 4 hours with passkey');
    expect(passkeys.asked).toHaveLength(2);
  });

  test('another computer bears the name: the end of this one’s id stands beside it', async () => {
    const { text, card: drawn } = await card({ worker: { ...ASK.worker, sign: 'AAAA' } });
    expect(text()).toContain('office-box (…AAAA)');
    expect(drawn.title).toContain('office-box (…AAAA)');
  });

  test('a line the worker would not keep is refused before the passkey is asked for', async () => {
    const passkeys = fakePasskeys();
    const calls: string[] = [];
    const client = { call: async (route: string) => void calls.push(route) };
    const said = await sayReaches(client as never, passkeys.ports, ASK.worker, 'my \u{1F469}\u200D\u{1F4BB} laptop');
    expect(said).toEqual({ kind: 'refused', sentence: REACHES_REFUSED });
    expect([calls, passkeys.asked]).toEqual([[], []]);
  });

  test('no line for what it reaches yet: it says so; another time the ferret asked for is offered', async () => {
    const { text } = await card({ worker: { ...ASK.worker, reaches: '' }, minutes: 90 });
    expect(text()).toContain('You have not written what it reaches');
    expect(text()).toContain('90 minutes');
  });
});
