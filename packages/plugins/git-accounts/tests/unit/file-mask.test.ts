/** A file of GitHub with the bearer taken out: looked for in the base64 and in the file itself, however long it is; a find or a doubt keeps the file. */
import { describe, expect, test } from 'bun:test';
import { echoMask, maskJson } from '@ferretry/core-vault/contract';
import { FILE_MASK_LIMITS, type FileMaskLimits, maskAnswer, mayHold } from '../../daemon/adapters/file-mask.ts';
import { breathe } from '../support/breathe.ts';

const TOKEN = 'ghu_FAKE_TOKEN_FOR_THE_TEST_0123456789';
const R = '[redacted]';
const around = echoMask([TOKEN, `Bearer ${TOKEN}`], R);
const LIMITS: FileMaskLimits = { ...FILE_MASK_LIMITS, breathe };
/** As GitHub sends it: base64 in lines of 60. */
const sent = (text: string): string =>
  `${(
    Buffer.from(text)
      .toString('base64')
      .match(/.{1,60}/gu) ?? []
  ).join('\n')}\n`;
const answer = (text: string, more: object = {}): string =>
  JSON.stringify({
    type: 'file',
    encoding: 'base64',
    size: text.length,
    sha: 'a'.repeat(40),
    content: sent(text),
    ...more,
  });
const contentOf = async (body: string): Promise<unknown> =>
  ((await maskAnswer(body, around, LIMITS)) as { content: unknown }).content;
/** Ordinary writing of about `length` characters, no two lines the same. */
const prose = (length: number): string => {
  const lines: string[] = [];
  for (let size = 0, at = 0; size < length; at += 1) {
    const line = `Line ${String(at)}: water bed ${String((at * 7919) % 1000)} at ${String(at % 24)}:00, then [the plan](beds-${String(at)}.md).`;
    lines.push(line);
    size += line.length + 1;
  }
  return lines.join('\n');
};
const LONG = prose(200_000);
/** `secret` put into the long file at `at`. */
const hiding = (secret: string, at = 100_000): string => `${LONG.slice(0, at)}${secret}${LONG.slice(at)}`;

describe('a file of GitHub', () => {
  test('of 200,000 characters without the token is passed on letter for letter, and so are its other fields', async () => {
    expect(() => maskJson(answer(LONG), around)).toThrow(); // why this exists
    expect(await maskAnswer(answer(LONG, { name: 'beds.md' }), around, LIMITS)).toEqual({
      ...(JSON.parse(answer(LONG)) as object),
      name: 'beds.md',
    });
  });

  for (const [how, secret] of [
    ['as it is', TOKEN],
    ['in other letters', TOKEN.toUpperCase()],
    ['as base64', Buffer.from(TOKEN).toString('base64')],
    ['as base64 twice', Buffer.from(Buffer.from(TOKEN).toString('base64')).toString('base64')],
    ['as hex', Buffer.from(TOKEN).toString('hex')],
    ['percent-coded', [...TOKEN].map(letter => `%${letter.charCodeAt(0).toString(16)}`).join('')],
    ['as entities', [...TOKEN].map(letter => `&#x${letter.charCodeAt(0).toString(16)};`).join('')],
    ['with backslashes', [...TOKEN].map(letter => `\\u00${letter.charCodeAt(0).toString(16)}`).join('')],
    ['in wide letters', [...TOKEN].map(letter => String.fromCodePoint(letter.charCodeAt(0) + 0xfee0)).join('')],
    ['folded over two lines', `${TOKEN.slice(0, 15)}\n${TOKEN.slice(15)}`],
    ['folded by a page of blanks', `${TOKEN.slice(0, 15)}\n${' \t'.repeat(9000)}\n${TOKEN.slice(15)}`],
    ['with the word before it', `Bearer ${TOKEN}`],
  ] as const)
    test(`is not passed on with the token in it ${how}, long or short`, async () => {
      expect(await contentOf(answer(hiding(` ${secret} `)))).toBe(R);
      expect(await contentOf(answer(`a ${secret} b`))).toBe(R);
      expect(await contentOf(answer(`${LONG} ${secret}`))).toBe(R);
    });

  test('is not passed on wherever the token lies: at every place around the edge of a window, of the file and of its base64', async () => {
    const step = FILE_MASK_LIMITS.window - 4096;
    const places = [
      step,
      FILE_MASK_LIMITS.window,
      Math.floor((step * 3) / 4),
      Math.floor((FILE_MASK_LIMITS.window * 3) / 4),
    ];
    for (const place of places)
      for (let shift = -TOKEN.length - 4; shift <= 4; shift += 1)
        expect(await mayHold(hiding(` ${TOKEN} `, place + shift).slice(0, 40_000), around, LIMITS)).toBe(true);
    for (const place of places)
      for (let shift = -TOKEN.length - 4; shift <= 4; shift += 3)
        expect(await mayHold(sent(hiding(` ${TOKEN} `, place + shift).slice(0, 40_000)), around, LIMITS)).toBe(true);
  });

  test('is not passed on when only the base64 as it was sent spells the token, in a short file and in a long one', async () => {
    // Plain words whose base64 IS the credential: the file itself never holds it, in no form.
    const words = 'water the beds at six, then rest';
    const spelled = Buffer.from(`${words}!`).toString('base64');
    const own = echoMask([spelled], R);
    for (const before of [LONG.slice(0, 300), LONG.slice(0, 99_999)]) {
      const text = `${before}${words}!${LONG.slice(0, 300)}`;
      expect(before.length % 3).toBe(0);
      expect(await mayHold(text, own, LIMITS)).toBe(false);
      expect(await maskAnswer(answer(text), own, LIMITS)).toMatchObject({ content: R });
      expect(await maskAnswer(answer(text), around, LIMITS)).toMatchObject({ content: sent(text) });
    }
  });

  test('is not passed on when today’s check of one string finds the token, however long its spelling is', async () => {
    const blanks = '&#32;'.repeat(4000);
    const spread = `a ${TOKEN.slice(0, 15)}${blanks}${TOKEN.slice(15)} b`;
    expect(maskJson(answer(spread), around)).toContain(R);
    expect(await contentOf(answer(spread))).toBe(R);
  });

  test('is not passed on when the token is in a content that is no strict base64, or in any other field', async () => {
    const letters = 'FAKEtokenOFlettersANDdigits0123456789abc'; // could be base64 itself
    const own = echoMask([letters], R);
    const body = JSON.stringify({
      type: 'file',
      encoding: 'base64',
      content: `${sent(prose(3000)).trimEnd()}\n${letters}`,
    });
    expect(((await maskAnswer(body, own, LIMITS)) as { content: unknown }).content).toBe(R);
    expect(
      await maskAnswer(answer('short', { html_url: `https://example.com/${TOKEN}` }), around, LIMITS),
    ).toMatchObject({
      html_url: R,
      content: sent('short'),
    });
    expect(await maskAnswer(answer('short', { [TOKEN]: 1 }), around, LIMITS)).toHaveProperty([R], 1);
  });

  test('whose own words look like base64, 200,000 letters in one line, is shown', async () => {
    const wordy = Buffer.from(LONG).toString('base64').slice(0, 200_000);
    expect(await contentOf(answer(wordy))).toBe(sent(wordy));
  });

  test('is refused, not replaced, when only the time runs out: a replaced content would be kept as the answer', async () => {
    let now = 0;
    const slow = { ...LIMITS, budgetMs: 10, now: () => (now += 6) };
    await expect(mayHold(LONG, around, slow)).rejects.toThrow('too long to check');
    await expect(maskAnswer(answer(LONG), around, slow)).rejects.toThrow('too long to check');
    // The next look, with time enough, has the file.
    expect(await maskAnswer(answer(LONG), around, LIMITS)).toMatchObject({ content: sent(LONG) });
    // A find comes before the clock.
    expect(await maskAnswer(answer(`${TOKEN} ${LONG}`), around, slow)).toMatchObject({ content: R });
    expect(await mayHold('short', around, slow)).toBe(false);
  });

  test('takes no time off the check for what the daemon does between two windows', async () => {
    let now = 0;
    const busy = async (): Promise<void> => {
      now += 60_000;
    };
    expect(await mayHold(LONG, around, { ...LIMITS, now: () => now, breathe: busy })).toBe(false);
    expect(now).toBeGreaterThan(600_000);
  });

  test('lets the daemon do something else between two windows', async () => {
    let turns = 0;
    let done = false;
    const other = (): void => {
      turns += 1;
      if (!done) setImmediate(other);
    };
    setImmediate(other);
    expect(await mayHold(LONG, around, LIMITS)).toBe(false);
    done = true;
    expect(turns).toBeGreaterThan(10);
  });
});

describe('any other answer', () => {
  test('is checked in one piece, as before: too much of it is refused', async () => {
    const padded = Buffer.from(`${LONG}x`.slice(0, 200_001 - (200_001 % 3) + 1)).toString('base64');
    expect(padded.endsWith('==')).toBe(true);
    for (const [name, body] of [
      [
        'base64 with a space in it',
        { type: 'file', encoding: 'base64', content: `${sent(LONG).slice(0, 80)} ${sent(LONG).slice(80)}` },
      ],
      ['base64 with more behind its end', { type: 'file', encoding: 'base64', content: `${padded}${sent('more')}` }],
      [
        'base64 with loose last bits',
        {
          type: 'file',
          encoding: 'base64',
          content: `${padded.slice(0, -3)}${String.fromCharCode(padded.charCodeAt(padded.length - 3) + 1)}==`,
        },
      ],
      ['more than 1 MiB', { type: 'file', encoding: 'base64', content: sent(prose(1024 * 1024 + 1)) }],
      ['not a file', { type: 'dir', encoding: 'base64', content: sent(LONG) }],
      ['another coding', { type: 'file', encoding: 'none', content: sent(LONG) }],
      ['not base64', { type: 'file', encoding: 'base64', content: `${sent(LONG)}!` }],
      [
        'not text',
        {
          type: 'file',
          encoding: 'base64',
          content: Buffer.concat([Buffer.from(LONG), Buffer.from([0xff])]).toString('base64'),
        },
      ],
      ['a list', [{ type: 'file', encoding: 'base64', content: sent(LONG) }]],
    ] as const)
      await expect(maskAnswer(JSON.stringify(body), around, LIMITS), name).rejects.toThrow();
    expect(await maskAnswer(JSON.stringify([{ a: `x ${TOKEN}`, b: 1 }]), around, LIMITS)).toEqual([{ a: R, b: 1 }]);
    await expect(maskAnswer('not JSON', around, LIMITS)).rejects.toThrow(SyntaxError);
  });

  test('holds nothing back when nothing was sent', async () => {
    expect(await mayHold(TOKEN, echoMask([], R), LIMITS)).toBe(false);
  });
});
