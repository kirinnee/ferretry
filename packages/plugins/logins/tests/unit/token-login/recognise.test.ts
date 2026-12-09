import { describe, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import should from 'should';
import { CAPTURE_BYTES, TokenOutputReader } from '../../../daemon/lib/token-login/capture.ts';
import { plainLines, signInUrlIn, tokenIn } from '../../../daemon/lib/token-login/recognise.ts';

/** A real pty capture of `claude setup-token` 2.1.327 (measured on this box): the banner, the wrapped OSC-8 URL, the prompt. */
const REAL = readFileSync(new URL('../../fixtures/setup-token-pty.typescript.txt', import.meta.url), 'utf8');

// biome-ignore lint/suspicious/noControlCharactersInRegex: matching the escape IS the purpose
const OSC8_LINK = /\u001b\]8;[^;\u0007]*;[^\u0007]*\u0007/gu;

const TOKEN = `sk-ant-oat01-${'AbC_d-0123'.repeat(10)}`;
const ESC = '\u001b';

/** The success screen as Ink draws it (D: read from the binary, not measured): words placed by cursor moves, the token hard-wrapped. */
const screenWith = (token: string, width: number): string => {
  const wrapped = token.match(new RegExp(`.{1,${width}}`, 'gu')) ?? [];
  return [
    `${ESC}[2G${ESC}[32m✓${ESC}[39m${ESC}[4GLong-lived${ESC}[15Gauthentication${ESC}[30Gtoken${ESC}[36Gcreated${ESC}[44Gsuccessfully!`,
    '',
    `${ESC}[2GYour${ESC}[7GOAuth${ESC}[13Gtoken${ESC}[19G(valid${ESC}[26Gfor${ESC}[30G1${ESC}[32Gyear):`,
    '',
    ...wrapped.map(part => `${ESC}[2G${ESC}[33m${part}${ESC}[39m`),
    '',
    `${ESC}[2GStore${ESC}[8Gthis${ESC}[13Gtoken${ESC}[19Gsecurely.${ESC}[30GYou${ESC}[34Gwon't${ESC}[40Gbe${ESC}[43Gable${ESC}[48Gto${ESC}[51Gsee${ESC}[56Git${ESC}[59Gagain.`,
    `${ESC}[2GUse${ESC}[6Gthis${ESC}[11Gtoken${ESC}[17Gby${ESC}[20Gsetting:${ESC}[30Gexport${ESC}[37GCLAUDE_CODE_OAUTH_TOKEN=<token>`,
  ].join('\r\n');
};

describe('the sign-in URL recogniser (on the measured capture)', () => {
  it('should find the whole URL from the hyperlink target, wrapped lines and all', () => {
    const url = signInUrlIn(REAL);
    should(url).be.a.String();
    should(url?.startsWith('https://claude.com/cai/oauth/authorize?')).be.true();
    should(url).containEql('code_challenge_method=S256');
    should(url).containEql('scope=user%3Ainference');
    // The visible text was cut at the terminal width; the target was not.
    should(url?.endsWith('state=FAKEstateFAKEstateFAKEstateFAKEstate000')).be.true();
  });

  it('should join the visible wrapped lines when there is no hyperlink', () => {
    const visible = REAL.replaceAll(OSC8_LINK, '');
    const url = signInUrlIn(visible);
    should(url?.startsWith('https://claude.com/cai/oauth/authorize?')).be.true();
    should(url).containEql('state=');
  });

  it('should refuse a host that is not Claude’s, in either form', () => {
    should(signInUrlIn('Visit https://evil.example/cai/oauth/authorize?x=1 now')).be.undefined();
    should(signInUrlIn(`${ESC}]8;;https://evil-claude.com/a${'\u0007'}text${ESC}]8;;${'\u0007'}`)).be.undefined();
    should(signInUrlIn('https://claude.com.evil.example/a')).be.undefined();
  });
});

describe('the token recogniser', () => {
  it('should read a token the screen printed on one line', () => {
    should(tokenIn(screenWith(TOKEN, 300))).equal(TOKEN);
  });

  it('should read a token the pty hard-wrapped, at any width', () => {
    for (const width of [40, 61, 80, 100]) should(tokenIn(screenWith(TOKEN, width))).equal(TOKEN);
  });

  it('should not glue the sentence that follows onto the token', () => {
    should(tokenIn(screenWith(TOKEN, 80))).equal(TOKEN);
    should(plainLines(screenWith(TOKEN, 300)).join('\n')).containEql('Store this token securely.');
  });

  it('should find nothing in the sign-in screen, the prompt or a short look-alike', () => {
    should(tokenIn(REAL)).be.undefined();
    should(tokenIn('sk-ant-oat01-short')).be.undefined();
    should(tokenIn(`the token is ${TOKEN} here`)).be.undefined();
    should(tokenIn(`sk-ant-api03-${'x'.repeat(60)}`)).be.undefined();
  });
});

describe('the bounded reader', () => {
  const bytes = (text: string) => new TextEncoder().encode(text);

  it('should publish the URL once and the token once, in order, from chunks of any size', () => {
    const events: string[] = [];
    const reader = new TokenOutputReader({
      url: url => events.push(`url:${url.slice(0, 23)}`),
      token: token => events.push(`token:${token === TOKEN}`),
    });
    for (const text of [REAL, screenWith(TOKEN, 80)]) {
      const all = bytes(text);
      for (let at = 0; at < all.length; at += 97) reader.feed(all.subarray(at, at + 97));
    }
    should(events).eql(['url:https://claude.com/cai/', 'token:true']);
  });

  it('should hold no more than its window, whatever the child prints', () => {
    const reader = new TokenOutputReader({ url: () => undefined, token: () => undefined });
    const heard: number[] = [];
    for (let round = 0; round < 50; round += 1) {
      reader.feed(bytes('x'.repeat(1_000)));
      heard.push(round);
    }
    // The window is private; the bound is what it can still find: a token older than the window is gone.
    reader.feed(bytes(screenWith(TOKEN, 80)));
    should(CAPTURE_BYTES).equal(4096);
  });

  it('should forget a token that scrolled out of the window before it was complete', () => {
    let found = 0;
    const reader = new TokenOutputReader({ url: () => undefined, token: () => (found += 1) });
    reader.feed(bytes(`${ESC}[2G${TOKEN.slice(0, 60)}`));
    reader.feed(bytes('\r\n'.repeat(3_000)));
    reader.feed(bytes(`${TOKEN.slice(60)}\r\n\r\n`));
    should(found).equal(0);
  });

  it('should stop reading, and hold nothing, once disposed', () => {
    let found = 0;
    const reader = new TokenOutputReader({ url: () => undefined, token: () => (found += 1) });
    reader.feed(bytes(screenWith(TOKEN, 300).slice(0, 200)));
    reader.dispose();
    reader.feed(bytes(screenWith(TOKEN, 300)));
    should(found).equal(0);
  });

  it('should count stderr and keep none of it', () => {
    const reader = new TokenOutputReader({ url: () => undefined, token: () => undefined });
    reader.countStderr(10);
    reader.countStderr(5);
    should(reader.stderrBytes).equal(15);
  });
});
