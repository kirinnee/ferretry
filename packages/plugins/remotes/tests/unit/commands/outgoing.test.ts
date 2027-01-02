import { describe, expect, test } from 'bun:test';
import { Outgoing, REST_MAX_CHARS, WINDOW_MIN_CHARS } from '../../../agent/drivers/browser/outgoing.ts';

const picture = (page: string, name: string, chars = 0): string =>
  `{"type":"screencast-frame","pageId":"${page}","dataBase64":"${name}${'.'.repeat(chars)}","width":1}\n`;
const about = (kind: string, page: string): string => `{"type":"screencast-${kind}","pageId":"${page}","document":2}\n`;
const FILL = `${'f'.repeat(WINDOW_MIN_CHARS + 8_192)}\n`;

function world() {
  const clock = { now: 0 };
  const sent: string[] = [];
  let much = 0;
  const outgoing = new Outgoing(
    piece => void sent.push(piece),
    () => clock.now,
    () => {
      much += 1;
    },
  );
  /** The daemon takes everything that was sent, `after` so many milliseconds each time. */
  let at = 0;
  const arrive = (after = 10): void => {
    while (at < sent.length) {
      clock.now += after;
      outgoing.took(sent[at++]?.length ?? 0);
    }
  };
  const lines = (): readonly string[] => sent.join('').split('\n').slice(0, -1);
  const names = (): readonly string[] =>
    lines().flatMap(line =>
      line.startsWith('f') ? [] : [/"dataBase64":"([a-z0-9]+)/u.exec(line)?.[1] ?? line.slice(0, 40)],
    );
  return { clock, sent, outgoing, arrive, lines, names, much: () => much };
}

describe('what a browser says over a link that is slower than it', () => {
  test('of each page the newest picture goes, every other word goes, and a word never waits behind a picture', () => {
    const { outgoing, arrive, names } = world();
    outgoing.say(FILL);
    for (const name of ['a1', 'a2']) outgoing.say(picture('a', name));
    outgoing.say(picture('b', 'b1'));
    outgoing.say('{"id":1}\n');
    outgoing.say(picture('a', 'a3'));
    outgoing.say('{"id":2}\n{"id":3}\n');
    arrive();
    expect(names()).toEqual(['{"id":1}', '{"id":2}', '{"id":3}', 'b1', 'a3']);
  });

  test('no picture of the page before comes after the word that another one is shown; any other word comes after its picture', () => {
    const { outgoing, arrive, names } = world();
    outgoing.say(FILL + picture('a', 'old') + about('document', 'a') + picture('a', 'new'));
    outgoing.say(picture('b', 'last') + about('stopped', 'b') + about('document', 'c'));
    arrive();
    const all = names();
    expect(all).not.toContain('old');
    expect(all.indexOf('new')).toBeGreaterThan(all.findIndex(each => each.includes('document","pageId":"a"')));
    expect(all.indexOf('last')).toBe(all.findIndex(each => each.includes('stopped')) - 1);
  });

  test('a picture that has begun goes out whole, and lines cut anywhere are put together', () => {
    const { outgoing, arrive, lines } = world();
    const big = picture('a', 'big', 60_000);
    for (let from = 0; from < big.length; from += 7_001) outgoing.say(big.slice(from, from + 7_001));
    outgoing.say(picture('a', 'next'));
    arrive();
    expect(lines().map(line => JSON.parse(line).dataBase64.slice(0, 4).replaceAll('.', ''))).toEqual(['big', 'next']);
  });

  test('little is on its way while it arrives late, and more once it arrives soon', () => {
    const { outgoing, sent, clock } = world();
    outgoing.say(`${'x'.repeat(4_000_000)}\n`);
    const ahead = (): number => sent.reduce((sum, one) => sum + one.length, 0) - taken;
    let taken = 0;
    const turn = (after: number): void => {
      const all = ahead();
      clock.now += after;
      taken += all;
      outgoing.took(all);
    };
    expect(ahead()).toBe(WINDOW_MIN_CHARS);
    for (let n = 0; n < 4; n += 1) turn(50);
    expect(ahead()).toBeGreaterThan(8 * WINDOW_MIN_CHARS);
    for (let n = 0; n < 3; n += 1) turn(900);
    expect(ahead()).toBe(WINDOW_MIN_CHARS);
  });

  test('no piece ends in the middle of a character', () => {
    const { outgoing, arrive, sent } = world();
    const text = `x${'😀'.repeat(20_000)}\n`;
    outgoing.say(text);
    arrive();
    expect(sent.length).toBeGreaterThan(3);
    expect(Buffer.concat(sent.map(each => Buffer.from(new TextEncoder().encode(each)))).toString()).toBe(text);
  });

  test('past its bound it says so once and sends no more, be it in one line that does not end', () => {
    const { outgoing, sent, much, arrive } = world();
    for (let n = 0; n < 3; n += 1) outgoing.say('y'.repeat(REST_MAX_CHARS / 2));
    expect([much(), sent]).toEqual([1, []]);
    outgoing.say('{"id":1}\n');
    arrive();
    expect(sent).toEqual([]);
  });

  test('its end: the words that wait go first, no picture does, and a stop waits for nobody', async () => {
    const { outgoing, arrive, names } = world();
    let over = false;
    outgoing.say(FILL + picture('a', 'late') + '{"id":9}\nhalf');
    const ended = outgoing.ended().then(() => {
      over = true;
    });
    await Promise.resolve();
    expect(over).toBe(false);
    arrive();
    await ended;
    expect(names()).toEqual(['{"id":9}']);
    // Twice, and after a stop, it is over at once.
    await outgoing.ended();
    outgoing.stop();
    await outgoing.ended();
    const other = world();
    other.outgoing.say(FILL);
    const stopped = other.outgoing.ended();
    other.outgoing.stop();
    await stopped;
    expect(other.sent.join('').length).toBe(WINDOW_MIN_CHARS);
  });
});
