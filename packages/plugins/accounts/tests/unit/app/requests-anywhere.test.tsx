/**
 * WHICH OF ACCOUNTS' REQUESTS MAY STAND OUTSIDE THE WINDOW (a chat, an item, a list). Only a card of words and two buttons says so: a sign-in
 * grant without a picture, an SSH key's use and a password change. A code, a key, a value or a picture of a page is never drawn there: those kinds
 * are listed here one by one, so a new one that says `anywhere` has to be put on the list by somebody who looked.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { RequestBody, type RequestCard, type RequestKind } from '@ferretry/app';
import { unseenFoot } from '@ferretry/app/testing';
import { useState } from 'react';
import { passwordChangeKind } from '../../../app/features/sign-in-approval/password-change-kind.tsx';
import { signInRequestKind } from '../../../app/features/sign-in-approval/request-kind.tsx';
import { signInGrantKind } from '../../../app/features/sign-in-approval/sign-in-grant-kind.tsx';
import { signInStopKind } from '../../../app/features/sign-in-approval/sign-in-stop-kind.tsx';
import { sshGrantKind } from '../../../app/features/sign-in-approval/ssh-grant-kind.tsx';
import { signInApprovalKey } from '../../../contract/index.ts';
import { type Mounted, mount, must } from '../../support/app/dom.ts';
import { click, settle } from '../../support/app/dom-form.ts';

const AT = '2026-12-28T10:00:00.000Z';
const FERRET = 'mina-id';
const SIGN_IN = 'si_0000000000000001';
const account = { id: 'GITHUB', label: 'GitHub work' };
const base = { ask: 'A7', raisedAt: AT };

const grant = {
  ...base,
  revision: 4,
  ferret: FERRET,
  profile: 'work',
  root: SIGN_IN,
  strength: 'app',
  steps: [{ signIn: SIGN_IN, account, place: { kind: 'site', domains: ['github.com'], match: ['github.com'] } }],
  forms: [],
};
const change = {
  ...base,
  id: `pc_${'1'.padStart(24, '0')}`,
  account,
  host: 'github.com',
  askedBy: { kind: 'ferret', ferret: FERRET },
};
const ssh = { ...base, revision: 2, ferret: FERRET, target: 'deploy@build.example.com' };

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

/** A machine that answers one list, by its route. */
const machine = (route: string, answer: unknown) =>
  ({ call: async (asked: string) => (asked === route ? answer : asked === 'GET /v1/ferrets' ? [] : {}) }) as never;
const only = async (kind: RequestKind): Promise<RequestCard> => must((await kind.list())[0], 'a card');

const grants = (card: unknown) => only(signInGrantKind(machine('GET /v1/sign-in-grants', { cards: [card] })));
const changes = (card: unknown) =>
  only(passwordChangeKind(machine('GET /v1/password-changes', { cards: [card], running: [] })));
const sshes = (card: unknown) => only(sshGrantKind(machine('GET /v1/ssh-grants', { cards: [card] })));

/** A machine that lists one card of a kind and takes its answer. */
const answers = (route: string, list: unknown, answer: unknown) =>
  ({
    call: async (asked: string) =>
      asked === route
        ? list
        : asked === 'GET /v1/ferrets'
          ? []
          : asked.startsWith('POST')
            ? answer instanceof Error
              ? Promise.reject(answer)
              : answer
            : {},
  }) as never;
const answered = {
  'sign-in-grant': (answer: unknown) =>
    only(signInGrantKind(answers('GET /v1/sign-in-grants', { cards: [grant] }, answer))),
  'ssh-grant': (answer: unknown) => only(sshGrantKind(answers('GET /v1/ssh-grants', { cards: [ssh] }, answer))),
  'password-change': (answer: unknown) =>
    only(passwordChangeKind(answers('GET /v1/password-changes', { cards: [change], running: [] }, answer))),
};

/** The card with a page that gives its answers another place, as an item does. */
function Page({ card }: { readonly card: RequestCard }) {
  const [place, setPlace] = useState<HTMLElement | null>(null);
  return (
    <>
      <main>
        <RequestBody
          buttonsAt={place}
          card={card}
          live
          onDone={() => undefined}
          onRefresh={() => undefined}
          stillMs={0}
          surface="item"
        />
      </main>
      <footer ref={setPlace} />
    </>
  );
}

describe('Accounts’ requests outside the window', () => {
  it.each([
    ['a sign-in grant', () => grants(grant), 'data-sign-in-grant'],
    ['a password change', () => changes(change), 'data-password-change'],
    ['the use of an SSH key', () => sshes(ssh), 'data-ssh-grant'],
  ] as const)(
    '%s stands whole, under the ferret that asked; where the page wants its answers only No stands until its end was seen',
    async (_, read, name) => {
      const card = await read();
      expect([card.anywhere, card.from]).toEqual([true, FERRET]);
      mounted = await mount(<Page card={card} />);
      await settle();
      const { container } = mounted;
      expect([...container.querySelectorAll('footer button')].map(each => each.textContent)).toHaveLength(2);
      expect(container.querySelector('footer [data-request-look]')).not.toBeNull();
      expect(container.querySelector(`[${name}-yes]`)).toBeNull();
      const foot = await unseenFoot(card);
      expect([foot.look, foot.atOnce.length, foot.other]).toEqual([true, 1, []]);
      // No press, no field and no picture is left in the card itself.
      expect(container.querySelectorAll('main :is(button, input, textarea, select, img)')).toHaveLength(0);
    },
  );

  it.each([
    ['a sign-in grant', 'sign-in-grant', { kind: 'granted', expiresAt: AT }, 'Yes. The ferret can sign in.'],
    ['the use of an SSH key', 'ssh-grant', { kind: 'granted' }, 'Yes. The ferret can ssh there.'],
    [
      'a password change',
      'password-change',
      { kind: 'answered', choice: 'yes' },
      'Changing it now. The account shows the result.',
    ],
    ['a grant that had ended', 'sign-in-grant', { kind: 'no-card' }, 'This request has ended.'],
  ] as const)(
    '%s: once answered nothing is left to press, the card says what came of it, and the window goes by itself',
    async (_, name, answer, words) => {
      const card = await answered[name](answer);
      let done = 0;
      mounted = await mount(<>{card.render({ onDone: () => (done += 1), onRefresh: () => undefined })}</>);
      await settle();
      await click(must(mounted.container.querySelector(`[data-${name}-yes]`), 'the yes'));
      await settle();
      expect([done, mounted.container.querySelectorAll('button').length]).toEqual([1, 0]);
      expect(mounted.container.querySelector('[role="status"]')?.textContent).toBe(words);
      expect(card.leaveAfterMs).toBe(3_000);
    },
  );

  it.each(['sign-in-grant', 'ssh-grant', 'password-change'] as const)(
    '%s: why a press did not go through stands beside the buttons, and both stay',
    async name => {
      const card = await answered[name](new Error('The machine did not answer.'));
      mounted = await mount(<>{card.render({ onDone: () => undefined, onRefresh: () => undefined })}</>);
      await settle();
      await click(must(mounted.container.querySelector(`[data-${name}-yes]`), 'the yes'));
      await settle();
      const words = must(mounted.container.querySelector('[data-answer-notice]'), 'the words');
      expect(words.textContent).toBe('The machine did not answer.');
      expect(words.previousElementSibling?.querySelectorAll('button')).toHaveLength(2);
    },
  );

  it('a sign-in grant that shows a page’s picture stays in the window', async () => {
    const card = await grants({ ...grant, forms: [{ signIn: SIGN_IN, pngBase64: 'iVBORw0KGgo=' }] });
    expect([card.anywhere, card.from]).toEqual([undefined, FERRET]);
  });

  it('another revision is another card to say yes to', async () => {
    expect((await grants(grant)).version).not.toBe((await grants({ ...grant, revision: 5 })).version);
    expect((await sshes(ssh)).version).not.toBe((await sshes({ ...ssh, revision: 3 })).version);
  });

  it('a password change the owner asked for names no ferret', async () => {
    expect(await changes({ ...change, askedBy: { kind: 'owner' } })).not.toHaveProperty('from');
  });

  it('a stopped sign-in, which shows the window’s picture, stays in the window', async () => {
    const stop = {
      ...base,
      id: `ss_${'1'.padStart(24, '0')}`,
      ferret: FERRET,
      profile: 'work',
      account,
      host: 'github.com',
      step: 'unknown',
      why: 'the page shows nothing this sign-in can read as a step',
      picture: 'iVBORw0KGgo=',
    };
    const card = await only(signInStopKind(machine('GET /v1/sign-in-stops', { cards: [stop] })));
    expect([card.anywhere, card.from]).toEqual([undefined, FERRET]);
  });

  it('a phone approval, a device code, a 2FA key, a copy to save and a recipe stay in the window, under the ferret that waits', async () => {
    const raised: Readonly<Record<string, string>> = {
      A1: signInApprovalKey({ kind: 'phone-approval', id: `pa_${'1'.padStart(24, '0')}` }),
      A2: signInApprovalKey({ kind: 'two-factor-seed', stage: 'st_0123456789abcdef01234567' }),
      A3: signInApprovalKey({ kind: 'copy-save', id: 'cs_000000000000000000000001' }),
      A4: signInApprovalKey({ kind: 'recipe-proposal', signIn: SIGN_IN, proposal: 'rp_0123456789abcdef' }),
      A5: signInApprovalKey({ kind: 'device-code', id: `dc_${'1'.padStart(24, '0')}` }),
    };
    const rows = Object.keys(raised).map((id, at) => ({
      id,
      ref: `^${id}`,
      type: 'task',
      state: 'open',
      title: 'x',
      raiser: 'accounts',
      // One is only ABOUT its ferret: it waits all the same.
      ...(at === 0 ? { about: { kind: 'ferret', ref: FERRET } } : { from: FERRET }),
      at: AT,
    }));
    const client = {
      call: async (route: string, init?: { readonly params?: { readonly ask?: string } }) => {
        if (route === 'GET /v1/agenda/asks') return { rows };
        if (route === 'GET /v1/agenda/asks/:ask') return { raiseKey: raised[init?.params?.ask ?? ''] };
        if (route === 'GET /v1/ferrets') return [];
        throw new Error('not read');
      },
    } as never;
    const cards = await signInRequestKind(client).list();
    expect(cards.map(card => [card.ask, card.anywhere, card.from])).toEqual(
      Object.keys(raised).map(ask => [ask, undefined, FERRET]),
    );
    // The approval’s own card says that it was refused; then the window goes.
    expect(cards.filter(card => card.leaveAfterMs !== undefined).map(card => card.ask)).toEqual(['A1']);
  });
});
