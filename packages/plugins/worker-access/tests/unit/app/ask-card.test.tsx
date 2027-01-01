import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { footButtons, interact, mount, must } from '@ferretry/app/testing';
import { signedChallenge } from '@ferretry/plugin-remotes/contract';
import { workerAskKind } from '../../../app/request/ask-kind.tsx';
import type { OpenAsk, PressAnswer, Answered } from '../../../contract/index.ts';
import { fakePasskeys } from '../../support/passkeys.ts';
import { OFFICE, WILLOW } from '../../support/world.ts';

/** The card the owner answers on: what it says, the one prompt, and what each answer does to it. */
const had = (globalThis as { PublicKeyCredential?: unknown }).PublicKeyCredential;
beforeAll(() => Object.assign(globalThis, { PublicKeyCredential: class {} }));
afterAll(() => Object.assign(globalThis, { PublicKeyCredential: had }));

const ASK: OpenAsk = {
  ask: 'A1',
  ferret: WILLOW,
  ferretName: 'willow',
  worker: { id: OFFICE, name: 'office-box', user: 'deploy', reaches: 'office network' },
  connected: true,
  minutes: 240,
  why: 'Read why the database is slow.',
  askedAt: 1_000,
} as OpenAsk;

async function card(
  over: Partial<OpenAsk> = {},
  answers: { press?: PressAnswer; answer?: Answered } = {},
  passkeys = fakePasskeys(),
) {
  const calls: { route: string; body?: Record<string, unknown> }[] = [];
  const seen: string[] = [];
  const ask = { ...ASK, ...over };
  const client = {
    call: async (route: string, init?: { body?: Record<string, unknown> }) => {
      calls.push({ route, ...(init?.body === undefined ? {} : { body: init.body }) });
      if (route === 'GET /v1/worker-access') return { workers: [], asks: [ask], grants: [] };
      if (route.endsWith('/press'))
        return answers.press ?? { kind: 'number', number: 'number0000000001', worker: ask.worker };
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
      'as the user deploy',
      'with sudo where that user has it',
      'can stay after the time is over',
      'Only willow and the ferrets it starts',
      'Allow with passkey',
    ])
      expect(text()).toContain(words);
    expect(drawn).toMatchObject({
      key: 'A1',
      from: WILLOW,
      anywhere: true,
      title: 'willow wants to run commands on office-box',
    });
    expect(root.innerHTML).not.toContain('script');
  });

  test('Allow asks for the passkey once, over exactly what is shown, with the time he chose', async () => {
    const { calls, press, passkeys, seen, text } = await card();
    await press('1 hour');
    await press('Allow with passkey');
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

  test('nothing that leaves the page holds the passkey’s id, and it is remembered only once the worker took the yes', async () => {
    const good = await card();
    await good.press('Allow with passkey');
    const id = Buffer.from('the-id').toString('base64url');
    expect(JSON.stringify(good.calls)).not.toContain(id);
    expect(good.passkeys.kept()).toEqual({ id });
    const bad = await card({}, { answer: { kind: 'refused', sentence: 'This computer did not take that yes.' } });
    await bad.press('Allow with passkey');
    expect(JSON.stringify(bad.calls)).not.toContain(id);
    expect(bad.passkeys.kept()).toBeUndefined();
    // The likeliest mistake is the passkey that unlocks: it is said.
    expect(bad.text()).toContain('take the one named “Ferretry, worker computers”');
    expect(bad.seen).toEqual([]);
  });

  test('a computer that says something else of itself now gets no signature', async () => {
    const { passkeys, press, seen, text, calls } = await card(
      {},
      { press: { kind: 'number', number: 'number0000000001', worker: { ...ASK.worker, reaches: 'production too' } } },
    );
    await press('Allow with passkey');
    expect(passkeys.asked).toEqual([]);
    expect(calls).toHaveLength(2);
    expect(seen).toEqual(['refresh']);
    expect(text()).toContain('says something else of itself now');
  });

  test('every answer stands at the foot at once', async () => {
    expect(await footButtons((await card()).card)).toEqual(['No', 'Allow with passkey']);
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
    await press('Allow with passkey');
    expect(calls.map(({ route }) => route)).not.toContain('POST /v1/worker-access/asks/:ask/answer');
    expect(seen).toEqual([]);
    expect(text()).toContain('Allow with passkey');
    expect(root.querySelector('[role="alert"]')?.textContent).toBeTruthy();
    await press('Allow with passkey');
    expect(passkeys.asked).toHaveLength(2);
  });

  test('no line for what it reaches yet: it says so; another time the ferret asked for is offered', async () => {
    const { text } = await card({ worker: { ...ASK.worker, reaches: '' }, minutes: 90 });
    expect(text()).toContain('You have not written what it reaches');
    expect(text()).toContain('90 minutes');
  });
});
