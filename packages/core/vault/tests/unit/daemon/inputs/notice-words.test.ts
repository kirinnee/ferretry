/**
 * The words of the Vault's input cards, with the WORST input: the longest prompt a ferret may write, run through the real adapter over
 * the Asks stand-in, which checks every raise a daemon part makes (`checkNoticeWords`). The service makes the card; the adapter says it.
 */
import { describe, expect, it } from 'bun:test';
import { ferretInTitle } from '@ferretry/core-asks/contract/v2';
import { StubAsksV2Store, withOneOff } from '@ferretry/core-asks/contract/v2/testing';
import { InputAsksAdapter } from '../../../../daemon/adapters/inputs/asks.ts';
import { raiseSet } from '../../../../daemon/lib/inputs/secret-set.ts';
import { InputRequestService } from '../../../../daemon/lib/inputs/service.ts';
import { SignInRuns } from '../../../../daemon/lib/sign-in-run/runs.ts';
import { build as signInWorld, open as openSignIn } from '../sign-in-run/world.ts';
import { SESSION } from './grant-fixtures.ts';
import { PAGE_LOGIN, SUDO_RAISE, world } from './world.ts';
import { InputRaiseSchema } from '../../../../contract/index.ts';

/** 280 characters of ordinary words with no early stop, the most a prompt may hold. */
const LONG_PROMPT = Array.from({ length: 40 }, (_, index) => `deployment${String(index)}`)
  .join(' ')
  .slice(0, 280);

const adapter = () =>
  new InputAsksAdapter(withOneOff(new StubAsksV2Store().view('vault')), { promptOf: async () => undefined });

describe('the cards InputRequestService makes are understandable when raised through the Asks adapter', () => {
  for (const [name, raise] of [
    ['a page login', PAGE_LOGIN],
    ['a sudo password', SUDO_RAISE],
  ] as const) {
    it(`should say ${name} within the rules, with the longest prompt`, async () => {
      const w = world();
      expect(w.service).toBeInstanceOf(InputRequestService);
      await w.service.raise(SESSION, { ...raise, prompt: LONG_PROMPT });
      expect(w.cards.length).toBeGreaterThan(0);
      for (const card of w.cards) expect((await adapter().raise('f1', card)).ok).toBe(true);
    });
  }

  it('should say a request of many secrets within the rules, with the longest prompt (raiseSet makes it)', async () => {
    expect(typeof raiseSet).toBe('function');
    const w = world({ facts: target => ({ kind: 'secret', name: target.key, exists: false }) as never });
    await w.service.raise(
      SESSION,
      InputRaiseSchema.parse({
        target: {
          kind: 'secrets',
          key: 'set',
          rows: [
            { id: 'a', kind: 'secret', name: 'DEMO_ALPHA', why: 'the demo alpha service' },
            { id: 'note', kind: 'text', label: 'Anything else?' },
          ],
        },
        prompt: LONG_PROMPT,
        submit: 'offer-owner',
      }),
    );
    expect(w.cards.length).toBeGreaterThan(0);
    for (const card of w.cards) expect((await adapter().raise('f1', card)).ok).toBe(true);
  });

  it('should say a sign-in request within the rules (SignInRuns makes it)', async () => {
    expect(typeof SignInRuns).toBe('function');
    const w = signInWorld();
    await openSignIn(w);
    expect(w.cards.length).toBeGreaterThan(0);
    for (const card of w.cards) expect((await adapter().raise('f1', card as never)).ok).toBe(true);
  });

  /** A sign-in raised through the real adapter, the ferret's name as the machine gives it, and the item Asks keeps. */
  const raisedSignIn = async (name: string | undefined) => {
    const w = signInWorld(name === undefined ? {} : { ferretName: name });
    await openSignIn(w);
    const api = withOneOff(new StubAsksV2Store().view('vault'));
    const asks = new InputAsksAdapter(api, { promptOf: async () => undefined });
    const [card] = w.cards;
    const raised = await asks.raise('f1', card as never);
    if (!raised.ok) throw new Error(raised.message);
    return { card, item: await api.show(raised.id as never) };
  };

  it('should title a sign-in with the ferret’s name, the longest name cut at a word, and an unnamed ferret as "A ferret"', async () => {
    const longest = `${'willowbrook-longname '.repeat(20)}willow`;
    for (const [name, title] of [
      [longest, `${ferretInTitle(longest)} signs in`],
      ['willow', 'Willow signs in'],
      [undefined, 'A ferret signs in'],
      ['interactive', 'A ferret signs in'],
    ] as const) {
      const { card, item } = await raisedSignIn(name);

      expect((card as { title: string }).title).toBe(title);
      expect(item?.title).toBe(title);
      expect(item?.title.length).toBeLessThanOrEqual(50);
    }
    expect(ferretInTitle(longest).startsWith('Willowbrook-longname')).toBe(true);
  });

  it('should keep an address, an id and any sentence that sends the owner elsewhere out of a sign-in’s item', async () => {
    const { item } = await raisedSignIn('willow');

    expect(item?.why).toBe('Sign-in');
    expect(item?.howToResolve).toBeUndefined();
    expect(JSON.stringify([item?.title, item?.why, item?.howToResolve])).not.toMatch(
      /https?:|open|input form|terminal/iu,
    );
  });

  it('should say a hand-over of a long page name within the rules', async () => {
    const line = `Ferretry stopped asking for codes for ${'a-very-long-site-name.'.repeat(12)}example.com after 3 rejected codes in 10 minutes. Take the page to finish signing in.`;
    await adapter().handOver('f1', 'request1:stopped', line);
  });
});
