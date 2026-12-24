import { afterEach, beforeEach, describe, jest, test } from 'bun:test';
import should from 'should';
import { installFace } from '../../../scripts/face-shell/helper.ts';
import type { FromFace, ToFace } from '../../../src/face/frame/port.ts';

/** The language of a face, beside its code in the Worker: what it draws, when, and what it says of a mistake. */

const WORLD = { dark: true, ferrets: [], height: 400, needsYou: 0, phone: false, still: false, width: 600 };

// biome-ignore lint/suspicious/noExplicitAny: a face is written without types
type Words = Record<string, any>;

const start = (): { face: Words; hear: (message: ToFace) => void; sent: FromFace[]; drawn: () => string[] } => {
  const face: Words = {};
  const sent: FromFace[] = [];
  const hear = installFace(
    face,
    message => sent.push(message),
    () => 7,
  );
  hear({ kind: 'world', world: WORLD });
  return { drawn: () => sent.flatMap(message => (message.kind === 'draw' ? [message.html] : [])), face, hear, sent };
};

describe('the language of a face', () => {
  beforeEach(() => {
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  test('should draw once for many changes, and again only when the last drawing was dealt with', () => {
    const { face, hear, drawn } = start();
    const [, set] = face.state('n', 0);
    face.face(() => `n ${face.state('n', 0)[0]}`);
    set(1);
    set((n: number) => n + 1);
    jest.advanceTimersByTime(20);
    should(drawn()).eql(['n 2']);
    set(3);
    jest.advanceTimersByTime(200);
    should(drawn()).eql(['n 2']);
    hear({ kind: 'next' });
    jest.advanceTimersByTime(20);
    should(drawn()).eql(['n 2', 'n 3']);
    hear({ kind: 'next' });
    set(3);
    jest.advanceTimersByTime(200);
    should(drawn()).have.length(2);
  });

  test('should give a tap its value and place, and name the one nobody listens to', () => {
    const { face, hear, sent } = start();
    const got: unknown[] = [];
    face.tap('hit', (what: unknown) => got.push(what));
    hear({ kind: 'tap', name: 'hit', value: 'a:b', x: 3, y: 4 });
    should(got).eql([{ value: 'a:b', x: 3, y: 4 }]);
    hear({ kind: 'tap', name: 'miss', value: '', x: 0, y: 0 });
    should(sent.at(-1))
      .have.property('words')
      .match(/data-tap="miss"/u);
  });

  test('should say what went wrong with its line, and go on', () => {
    const { face, hear, sent, drawn } = start();
    face.face(({ needsYou }: { needsYou: number }) => (needsYou === 0 ? face.missing.name : 'fine'));
    jest.advanceTimersByTime(20);
    should(sent.at(-1)).containEql({ kind: 'failed', line: 7 });
    hear({ kind: 'world', world: { ...WORLD, needsYou: 1 } });
    jest.advanceTimersByTime(20);
    should(drawn()).eql(['fine']);
  });

  test('should refuse `every` inside a drawing: each drawing would start another clock', () => {
    const { face, sent } = start();
    face.face(() => {
      face.every(1, () => undefined);
      return '';
    });
    jest.advanceTimersByTime(20);
    should(sent.at(-1))
      .have.property('words')
      .match(/every\(\.\.\.\) belongs outside/u);
  });

  test('should glide from where it is to where it goes, and jump where motion is not wanted', () => {
    const { face, hear, drawn } = start();
    let to = 0;
    face.face(() => String(Math.round(face.glide('x', to, 1))));
    const step = (ms: number): string | undefined => {
      hear({ kind: 'next' });
      jest.advanceTimersByTime(ms);
      return drawn().at(-1);
    };
    step(20);
    to = 100;
    hear({ kind: 'world', world: WORLD });
    step(20);
    for (let turn = 0; turn < 25; turn += 1) step(20);
    should(Number(drawn().at(-1))).be.within(30, 70);
    for (let turn = 0; turn < 40; turn += 1) step(20);
    should(drawn().at(-1)).equal('100');
    const settled = drawn().length;
    step(500);
    should(drawn().length).equal(settled);
    to = 0;
    hear({ kind: 'world', world: { ...WORLD, still: true } });
    should(step(20)).equal('0');
  });

  test('should stand still while it is not shown, and draw what changed when it is again', () => {
    const { face, hear, drawn } = start();
    let ticks = 0;
    face.every(1, () => {
      ticks += 1;
      face.state('t', 0)[1](ticks);
    });
    face.face(() => `t ${face.state('t', 0)[0]}`);
    hear({ kind: 'shown', shown: false });
    jest.advanceTimersByTime(5_000);
    should(ticks).equal(0);
    should(drawn()).eql([]);
    hear({ kind: 'shown', shown: true });
    jest.advanceTimersByTime(20);
    should(drawn()).eql(['t 0']);
  });

  test('should give the same steady number for the same word, spread between 0 and 1', () => {
    const { face } = start();
    should(face.steady('Wren')).equal(face.steady('Wren'));
    const all = Array.from({ length: 200 }, (_, index) => face.steady(`Wren${index}x`) as number);
    should(Math.min(...all)).be.within(0, 0.1);
    should(Math.max(...all)).be.within(0.9, 1);
  });
});
