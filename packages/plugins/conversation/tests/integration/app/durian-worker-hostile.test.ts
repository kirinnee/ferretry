/**
 * WHAT TEXT BUILT TO COST TIME DOES TO THE PAGE, with the real reader, the real worker thread and the pinned Durian. The pre-parse limits
 * count only a whole message (`app/hypermedia/limits.ts`), so one paragraph may hold every mark a message may; this holds that such a
 * paragraph, at the size cap, is read or ended, that the page's own thread stays free, and that the next text is still drawn.
 *
 * Neutral filler and counts only. What each read took is printed; the times asserted are the page's own thread, never the machine's speed.
 */
import { afterAll, describe, expect, it } from 'bun:test';
import { createDurianReader, type Reading, type WorkerLike } from '../../../app/hypermedia/durian-reader.ts';
import { exceedsPreParseLimits, MESSAGE_LIMITS, PRE_PARSE_LIMITS } from '../../../app/hypermedia/limits.ts';

const { messageOpeners, messageEmphasisRuns } = PRE_PARSE_LIMITS;

/** `count` of `unit` (and as many `close`), then words up to the size cap: one paragraph, no blank line in it. */
const paragraph = (unit: string, count: number, close = ''): string => {
  const head = `${unit.repeat(count)}${close.repeat(count)}`;
  return `${head}${'word '.repeat(Math.floor((MESSAGE_LIMITS.maxInputBytes - head.length) / 5))}`;
};

/** At the most marks a message may hold, all in one paragraph of 300,000 bytes. */
const HOSTILE: Readonly<Record<string, string>> = {
  'brackets never closed': paragraph('[', messageOpeners),
  'brackets nested and closed': paragraph('[', messageOpeners, ']'),
  'pictures never closed': paragraph('![', messageOpeners),
  'links never closed': paragraph('[a](b ', messageOpeners / 2),
  'link titles never closed': paragraph('[a](b "c ', messageOpeners / 2),
  'real links': paragraph('[a](b) ', messageOpeners / 2),
  'destinations alone': paragraph('](', messageOpeners),
  'three marks never closed': paragraph('*a _b ~c ', Math.floor(messageEmphasisRuns / 3)),
  'stars nested and closed': paragraph('*a ', messageEmphasisRuns / 2, 'a* '),
  'two kinds of marks that touch': paragraph('*_', messageEmphasisRuns / 2),
  'strikes never closed': paragraph('~~a ', messageEmphasisRuns),
  'long lines with long runs of spaces': `${'x'.repeat(2_000)}${' '.repeat(2_000)}`.repeat(74),
  'quote marks in one line': `${'> '.repeat(140_000)}a`,
  'list marks in one line': `${'- '.repeat(140_000)}a`,
};

const workers: Worker[] = [];
const reader = createDurianReader({
  spawn: () => {
    const worker = new Worker(new URL('../../../app/hypermedia/durian-worker.ts', import.meta.url).href, {
      type: 'module',
    });
    workers.push(worker);
    return Promise.resolve(worker as unknown as WorkerLike);
  },
});
afterAll(() => {
  for (const worker of workers) worker.terminate();
});

/** Asks for `text` on a slot of its own and waits for what it becomes. */
const read = (text: string): Promise<Reading> =>
  new Promise(resolve => {
    const slot = reader.slot();
    const look = (): void => {
      const reading = reader.snapshot(slot, text, false);
      if (reading.kind === 'pending') return;
      stop();
      resolve(reading);
    };
    const stop = reader.subscribe(look);
    reader.want(slot, text, false);
    look();
  });

/** The longest this thread was held while `work` ran: a timer that should come every 5 ms. */
const longestHold = async (work: () => Promise<unknown>): Promise<number> => {
  let last = performance.now();
  let longest = 0;
  const beat = (): void => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  };
  const timer = setInterval(beat, 5);
  await work();
  beat();
  clearInterval(timer);
  return longest;
};

/** What a text may become: its document, or its own words because the worker was ended at the time budget. Never still waiting, never lost. */
const outcome = (reading: Reading): string => (reading.kind === 'plain' ? reading.reason : reading.kind);

describe('one paragraph with every mark a message may hold', () => {
  for (const [name, text] of Object.entries(HOSTILE))
    it(`is read or ended, and this thread stays free: ${name}`, async () => {
      expect(text.length).toBeLessThanOrEqual(MESSAGE_LIMITS.maxInputBytes);
      expect(exceedsPreParseLimits(text)).toBe(false);
      await read('# Warm');
      const started = performance.now();
      let became: Reading | undefined;
      const held = await longestHold(async () => {
        became = await read(text);
      });
      console.log(`${name}: ${Math.round(performance.now() - started)} ms, ${outcome(became as Reading)}`);
      expect(['rich', 'slow']).toContain(outcome(became as Reading));
      // The page answers all the time. A second, not less: a busy server alone can pause a thread for some hundred ms.
      expect(held).toBeLessThan(1_000);
    }, 30_000);
});

describe('the neighbours of such texts', () => {
  it('draws a good message that waits behind all of them, and each of them is read or ended', async () => {
    const texts = Object.values(HOSTILE).map((text, n) => `${text.slice(0, -10)} ${String(n)}`);
    const started = performance.now();
    const answers = await Promise.all([...texts, '# Good\n\nA good message.'].map(read));
    console.log(`${String(texts.length)} such texts, then a good one: ${Math.round(performance.now() - started)} ms`);
    expect(outcome(answers.at(-1) as Reading)).toBe('rich');
    for (const answer of answers) expect(['rich', 'slow']).toContain(outcome(answer));
  }, 60_000);

  it('draws a good message while such a text is still arriving, piece by piece', async () => {
    const text = HOSTILE['pictures never closed'] ?? '';
    const slot = reader.slot();
    for (let piece = 1; piece <= 20; piece += 1) {
      reader.want(slot, text.slice(0, Math.floor((text.length * piece) / 20)), true);
      await Bun.sleep(20);
    }
    expect(outcome(await read('# Good\n\nA good message beside it.'))).toBe('rich');
    reader.release(slot);
  }, 30_000);
});
