import { describe, expect, test } from 'bun:test';
import { ECHO_WORDS_KEPT, echoWordsOf, splitEcho } from '../../../contract/index.ts';

/**
 * THE COST OF THE ECHO SPLIT (review 3397 r1): the page asks it on every revision of a turn's words, so even the largest turn
 * against the largest reply window stays a small slice. Each call keeps its own scores, so a pair of words is compared once
 * however many runs are looked for, and one alignment grid is kept from run to run. Measured on a desktop host: about 3 ms for
 * the worst case below. The correctness of these shapes is `tests/unit/contract/echo.test.ts`.
 */
const REPLY = echoWordsOf(
  'Sea otters are one of the smallest marine mammals. They are the only mammals without a layer of blubber, so they depend on dense fur to keep warm. They live all along the Pacific coast of North America, and they eat sea urchins.',
);
const WINDOW = Array.from({ length: ECHO_WORDS_KEPT }, (_, at) => REPLY[(at * 7) % REPLY.length] ?? '');
const STRANGER = Array.from({ length: ECHO_WORDS_KEPT }, (_, at) => `person${at}q`);
/** Five stretches of the reply, each followed by words of the person's: many runs to find. */
const FIVE_RUNS = Array.from({ length: 5 }, (_, at) => [
  ...WINDOW.slice(at * 20, at * 20 + 15),
  'stop',
  'there',
  'please',
])
  .flat()
  .slice(0, 99);

/** Review 3397 r2 (gpt 5): a long reply with hardly a word twice, the shape that made the page slow. */
const EXHIBITION = echoWordsOf(
  'During the winter exhibition, volunteers visit the regional archives to catalogue photographs, inscriptions, maps and documents reflecting urban development around the old harbor. Architects examine structural drawings to identify restoration priorities before construction begins. Afterwards curators prepare explanatory labels, coordinate translation, plan lighting and organize public talks. Important specimens require conservation, especially delicate textiles that arrived damaged. Technicians monitor humidity inside temperature controlled display cases, examine ventilation and vibration, and keep detailed records of replenishment cycles. School groups usually reserve a weekday guided visit, while residents may explore galleries during extended weekend hours. Accessibility coordinators distribute printed guides and tablets showing alternate captions. Staff evaluate visitor feedback at their monthly planning session, redesign confusing signs and adjust opening times.',
);
/** An ordinary turn of the person's own, as long and as varied, against it. */
const REVIEW = echoWordsOf(
  'Our quarterly engineering review covered several topics including deployment reliability, database migrations, observability gaps and customer escalations. Engineers proposed splitting the monolith gradually, starting with billing, notifications and search. Product managers questioned timelines because hiring remains slow and onboarding takes months. Security asked everyone to rotate credentials, audit permissions and document incident response playbooks thoroughly. Finance requested clearer cost attribution across cloud accounts, especially storage, networking and compute reservations. Designers presented refreshed navigation prototypes, accessibility improvements, darker themes and simplified onboarding flows for mobile users. Leadership summarized priorities: stability first, measured growth second, experimentation third. Afterwards teams scheduled followups, assigned owners, wrote action items and shared notes widely with stakeholders before Friday afternoon.',
);
/** Half of it heard back, then the person's own words. */
const HALF = [...EXHIBITION.slice(0, 60), ...REVIEW.slice(0, 59)];

/** Review 3397 r3 (gpt cost table): 120 distinct words each side, as the page sees them at the largest window. */
const DISTINCT = Array.from({ length: ECHO_WORDS_KEPT }, (_, at) =>
  `${EXHIBITION[at % EXHIBITION.length] ?? ''}${at >= EXHIBITION.length ? 'x' : ''}`.toLowerCase(),
);
const OTHER = Array.from({ length: ECHO_WORDS_KEPT }, (_, at) =>
  `${REVIEW[at % REVIEW.length] ?? ''}${at >= REVIEW.length ? 'z' : ''}`.toLowerCase(),
);
const ONE_SLIP = DISTINCT.map((word, at) => (at === 60 ? word.replace(/([^aeiou])[aeiou]/u, '$1y') : word));
const HALF_DISTINCT = [...DISTINCT.slice(0, 60), ...OTHER.slice(0, 60)];
/** Fifteen fragments of it, in the reverse order: fifteen runs to find. */
const FRAGMENTS = Array.from({ length: 15 }, (_, at) => DISTINCT.slice(at * 8, at * 8 + 8))
  .reverse()
  .flat();

/** The median of 16 warm calls, in ms. */
const median = (heard: readonly string[], reply: readonly string[]): number => {
  splitEcho(heard.join(' '), reply);
  const took: number[] = [];
  for (let each = 0; each < 16; each += 1) {
    const started = performance.now();
    splitEcho(heard.join(' '), reply);
    took.push(performance.now() - started);
  }
  return took.sort((a, b) => a - b)[8] ?? Number.POSITIVE_INFINITY;
};

describe('the echo split stays a small slice at the largest window', () => {
  test.each([
    ['a whole window heard back', WINDOW, WINDOW],
    ['a whole window of the person’s own', STRANGER, WINDOW],
    ['five stretches of echo among the person’s words', FIVE_RUNS, WINDOW],
  ])('%s: under 40 ms', (_name, heard, reply) => {
    expect(median(heard, reply)).toBeLessThan(40);
  });

  // About 3 ms each on a desktop host (Bun); a page frame is 16 ms, and these were 28-51 ms before review 3397 r2.
  test.each([
    ['a long reply of distinct words heard back', EXHIBITION, EXHIBITION],
    ['as long a turn of the person’s own distinct words', REVIEW, EXHIBITION],
    ['half of it heard back, then the person’s own', HALF, EXHIBITION],
    // Review 3397 r3: 120 distinct words each side. About 1.5-2 ms each in Bun (the previous head 3-4 ms, fragments 7-9 ms).
    ['120 distinct, heard back exactly', DISTINCT, DISTINCT],
    ['120 distinct, one slip', ONE_SLIP, DISTINCT],
    ['120 distinct, unrelated', OTHER, DISTINCT],
    ['120 distinct, half echo', HALF_DISTINCT, DISTINCT],
    ['120 distinct, 15 rearranged fragments', FRAGMENTS, DISTINCT],
  ])('%s: under a frame', (_name, heard, reply) => {
    expect(median(heard, reply)).toBeLessThan(16);
  });
});
