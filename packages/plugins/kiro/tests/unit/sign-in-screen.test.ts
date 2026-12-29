import { describe, expect, test } from 'bun:test';
import { KiroSignInFlowSchema, KIRO_SIGN_IN_HOSTS, type KIRO_SIGN_IN_WAYS } from '../../contract/index.ts';
import {
  appendScreenText,
  KIRO_MENU,
  kiroMenuKey,
  kiroSignInLink,
  readKiroGrant,
  readKiroMenu,
  screenLines,
} from '../../daemon/lib/sign-in-screen.ts';
import { CODE, grantText, LINKS, MENU, menuText, titleText } from '../support/sign-in-world.ts';

const read = (text: string) => readKiroMenu(screenLines(text).whole);

describe('Kiro’s sign-in menu, word for word (3.11.1)', () => {
  test('the four lines and their order are the ones that were read; this row fails when Ferretry’s copy of them moves', () => {
    expect([...KIRO_MENU]).toEqual([
      'Use with Builder ID',
      'Use with Google',
      'Use with GitHub',
      'Use with Your Organization',
    ]);
    expect(read(titleText() + menuText(0))).toEqual({ kind: 'menu', marked: 0, drawn: 1 });
    expect(read(`${titleText() + menuText(0)}\u001b[4A${menuText(1)}`)).toEqual({ kind: 'menu', marked: 1, drawn: 2 });
  });
  test('one word other, another order, one line more or less, or two marks: the menu is not the one that was read', () => {
    for (const items of [
      ['Use with Builder ID', 'Use with Gooogle', 'Use with GitHub', 'Use with Your Organization'],
      ['Use with Google', 'Use with Builder ID', 'Use with GitHub', 'Use with Your Organization'],
      [...MENU, 'Use with Apple'],
      ['Use with Apple', ...MENU],
    ])
      expect(read(titleText() + menuText(0, items))).toEqual({ kind: 'changed' });
    expect(read(titleText() + menuText(0).replace('  Use with Google', '❯ Use with Google'))).toEqual({
      kind: 'changed',
    });
    expect(read(titleText() + menuText(9))).toEqual({ kind: 'changed' });
    // One line less is a menu that is still being drawn: nothing is pressed, and the time runs out.
    expect(read(titleText() + menuText(0, MENU.slice(0, 3)))).toEqual({ kind: 'waiting' });
  });
  test('without its title there is no menu', () => {
    expect(read(titleText('Choose how to log in') + menuText(0))).toEqual({ kind: 'waiting' });
    expect(read('')).toEqual({ kind: 'waiting' });
  });
  test('each way asks for its own line: down, up, or Enter on it', () => {
    expect([0, 1, 2, 3].map(at => kiroMenuKey(at, 'google'))).toEqual(['\u001b[B', '\r', '\u001b[A', '\u001b[A']);
    expect([0, 1, 2, 3].map(at => kiroMenuKey(at, 'github'))).toEqual(['\u001b[B', '\u001b[B', '\r', '\u001b[A']);
    expect([0, 1, 2, 3].map(at => kiroMenuKey(at, 'builder-id'))).toEqual(['\r', '\u001b[A', '\u001b[A', '\u001b[A']);
  });
});

describe('the link and the code', () => {
  const grant = (text: string, way: (typeof KIRO_SIGN_IN_WAYS)[number]) => {
    const { whole, last } = screenLines(text);
    return readKiroGrant([...whole, last], way);
  };
  test('each way’s own screen gives both', () => {
    for (const [way, picked] of [
      ['google', 'Use with Google'],
      ['github', 'Use with GitHub'],
      ['builder-id', 'Use with Builder ID'],
    ] as const) {
      const got = grant(grantText(picked), way);
      expect(got).toEqual({ kind: 'grant', url: LINKS[way], code: CODE });
      if (got.kind === 'grant')
        expect(
          KiroSignInFlowSchema.safeParse({
            state: 'awaiting-approval',
            with: way,
            expiresAt: '2026-12-28T18:10:00.000Z',
            verificationUrl: got.url,
            userCode: got.code,
          }).success,
        ).toBe(true);
    }
  });
  test('Kiro says it picked another line: refused', () => {
    expect(grant(grantText('Use with GitHub'), 'google')).toEqual({ kind: 'refused' });
  });
  test('a link without its code, or the other way round, is nothing yet', () => {
    const text = grantText('Use with Google');
    expect(grant(text.slice(0, text.indexOf('And confirm')), 'google')).toEqual({ kind: 'waiting' });
    expect(grant(text.replace('  \u001b[4mhttps', '  \u001b[4mnot-a-link'), 'google')).toEqual({ kind: 'refused' });
    expect(grant('', 'google')).toEqual({ kind: 'waiting' });
    expect(grant(text.slice(0, text.indexOf('To sign in')), 'google')).toEqual({ kind: 'waiting' });
  });
  test('the host belongs to the way: the other way’s host is refused like any stranger', () => {
    expect(KIRO_SIGN_IN_HOSTS).toEqual({
      google: 'app.kiro.dev',
      github: 'app.kiro.dev',
      'builder-id': 'view.awsapps.com',
    });
    expect(grant(grantText('Use with Google', LINKS['builder-id']), 'google')).toEqual({ kind: 'refused' });
    expect(grant(grantText('Use with Builder ID', LINKS.google), 'builder-id')).toEqual({ kind: 'refused' });
  });
  const strangers: readonly [string, string][] = [
    ['http', 'http://app.kiro.dev/account/device'],
    ['a longer host that ends with it', 'https://evil-app.kiro.dev/account/device'],
    ['a host it is only the start of', 'https://app.kiro.dev.evil.test/account/device'],
    ['a name before the host', 'https://app.kiro.dev@evil.test/account/device'],
    ['a name before the right host', 'https://somebody@app.kiro.dev/account/device'],
    ['a password before the right host', 'https://a:b@app.kiro.dev/account/device'],
    ['another port', 'https://app.kiro.dev:8443/account/device'],
    ['a script', 'javascript:alert(1)//app.kiro.dev'],
    ['a point more', 'https://app.kiro.dev./account/device'],
    ['no address', 'app.kiro.dev/account/device'],
    ['a very long one', `https://app.kiro.dev/${'a'.repeat(3000)}`],
  ];
  for (const [name, link] of strangers)
    test(`not shown: ${name}`, () => {
      expect(kiroSignInLink(link, 'google')).toBeUndefined();
    });
  test('what is shown is the parsed address, and signs of the terminal around or inside it are gone first', () => {
    expect(kiroSignInLink('HTTPS://APP.KIRO.DEV/account/../account/device', 'google')).toBe(
      'https://app.kiro.dev/account/device',
    );
    const text = grantText('Use with Google');
    const linked = text.replace(LINKS.google, `\u001b]8;;https://evil.test/\u0007${LINKS.google}\u001b]8;;\u001b\\`);
    expect(linked).toContain('evil.test');
    expect(grant(linked, 'google')).toEqual({ kind: 'grant', url: LINKS.google, code: CODE });
    // A command that never ends hides what follows it, rather than leaving half of it in a link.
    expect(screenLines(`one\r\n\u001b]8;;https://evil.test/`)).toEqual({ whole: ['one'], last: '' });
  });
  test('the right words with no line marked, or with two, are not the menu Ferretry knows', () => {
    const lines = (marked: readonly number[]) => [
      'Select login method',
      ...KIRO_MENU.map((item, at) => `${marked.includes(at) ? '❯' : ' '} ${item}`),
    ];
    expect(readKiroMenu(lines([1]))).toEqual({ kind: 'menu', marked: 1, drawn: 1 });
    expect(readKiroMenu(lines([]))).toEqual({ kind: 'changed' });
    expect(readKiroMenu(lines([0, 1]))).toEqual({ kind: 'changed' });
  });
  test('only the latest part of the output is kept', () => {
    expect(appendScreenText('a'.repeat(20_000), 'end').length).toBe(16_384);
    expect(appendScreenText('a'.repeat(20_000), 'end').endsWith('end')).toBe(true);
  });
});
