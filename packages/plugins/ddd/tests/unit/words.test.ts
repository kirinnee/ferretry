import { describe, expect, test } from 'bun:test';
import {
  PLACE_LIMITS,
  PlaceBorderSchema,
  PlacePlanLineSchema,
  PlaceSentenceSchema,
} from '@ferretry/core-asks/contract';
import { CONTEXT_LIMITS, type Mark } from '../../contract/index.ts';
import { readContextsFile } from '../../daemon/lib/contexts-file.ts';
import {
  agreedIn,
  askForMark,
  missingFrom,
  pageLines,
  planLinesOf,
  reviewText,
  tagOf,
  workText,
} from '../../daemon/lib/words.ts';
import { SHOP } from '../support/shop.ts';

const known = readContextsFile(SHOP).contexts;
const orders = known[0] as Mark['contexts'][0];
const payments = known[2] as Mark['contexts'][0];
const inside: Mark = { contexts: [orders], crossings: [] };
const over: Mark = { contexts: [orders], crossings: [{ context: 'Stock', why: 'needs the free amount' }] };

/** Everything as long as it may be, in letters of four bytes. */
const name = (n: number) => `${n}${'🧺'.repeat(CONTEXT_LIMITS.name / 2 - 1)}`;
const long = '🧺'.repeat(CONTEXT_LIMITS.sentence / 2);
const biggest: Mark = {
  contexts: [1, 2].map(n => ({
    name: name(n),
    desc: long,
    folders: Array.from({ length: CONTEXT_LIMITS.folders }, (_, f) => `${f}`.padEnd(CONTEXT_LIMITS.folder, 'x')),
    uses: Array.from({ length: CONTEXT_LIMITS.uses }, (_, u) => ({ context: name(u), for: long, through: long })),
  })),
  crossings: Array.from({ length: CONTEXT_LIMITS.crossings }, (_, n) => ({
    context: name(n),
    why: '🧺'.repeat(CONTEXT_LIMITS.why / 2),
  })),
};

describe('what ddd says', () => {
  test('inside: a tag, one plan line that is no decision, and what the context is', () => {
    expect(tagOf(inside)).toEqual({ text: 'Orders', means: 'Stands in the bounded context Orders' });
    expect(planLinesOf(inside)).toEqual([
      { text: 'Stays in Orders: What a customer asked for, from the basket to the delivery day.' },
    ]);
    expect(pageLines(inside)).toEqual([
      'Orders: What a customer asked for, from the basket to the delivery day.',
      'What belongs to it: services/orders, web/checkout',
      'What it may use: Stock (for the free amount of a thing, through services/stock/api)',
    ]);
  });

  test('a step over the border is a decision of its own in the plan, and stands on the page', () => {
    expect(planLinesOf(over)).toEqual([
      { text: 'Stands in Orders: What a customer asked for, from the basket to the delivery day.' },
      { text: 'Crosses into Stock: needs the free amount', decision: true },
      { text: 'Door into Stock: services/stock/api' },
    ]);
    // A step into a part the contexts name no door for says so; the crossing line itself is the same to the letter.
    const noDoor: Mark = { ...over, crossings: [{ context: 'Payments', why: 'takes the money' }] };
    expect(planLinesOf(noDoor).map(line => line.text)).toEqual([
      'Stands in Orders: What a customer asked for, from the basket to the delivery day.',
      'Crosses into Payments: takes the money',
      'Door into Payments: no door named yet',
    ]);
    // Five crossings fill the six lines: none is left out, the doors are.
    const five: Mark = {
      ...over,
      crossings: Array.from({ length: 5 }, (_, at) => ({ context: 'Stock', why: `w${String(at)}` })),
    };
    const lines = planLinesOf(five).map(line => line.text);
    expect(lines).toHaveLength(6);
    expect(lines.filter(line => line.startsWith('Crosses into Stock:'))).toHaveLength(5);
    expect(lines.some(line => line.startsWith('Door into'))).toBe(false);
    expect(pageLines(over).at(-1)).toBe('Crosses into Stock: needs the free amount');
    expect(pageLines(over)).not.toContain('Stands in Orders.');
    const many = Array.from({ length: CONTEXT_LIMITS.crossings + 2 }, (_, at) => ({
      context: 'Stock',
      why: `w${String(at)}`,
    }));
    expect(pageLines({ ...over, crossings: many }).slice(-2)).toEqual([
      'Crosses into Stock: w4',
      'And 2 more crossings.',
    ]);
  });

  test('two contexts are both named, the row shows the first', () => {
    const two: Mark = { contexts: [orders, payments], crossings: [] };
    expect(tagOf(two)).toEqual({ text: 'Orders, …', means: 'Stands in the bounded context Orders and Payments' });
    expect(planLinesOf(two)[0]?.text).toBe('Stays in Orders and Payments.');
  });

  test('the ferret is told where it stands, what is agreed, how a step over is said, and that a folder of nobody is none', () => {
    const text = workText(over, 'F12', 'fy');
    for (const part of [
      'F12 stands in the context Orders of this project. Stay inside it.',
      'Begin each step of your plan\'s Approach with its context: "Orders: …".',
      'Folders: services/orders, web/checkout',
      'May use: Stock (for the free amount of a thing, through services/stock/api)',
      'Named crossings: Stock (needs the free amount)',
      'fy ddd set F12 "Orders" --cross "CONTEXT=why"',
      'A folder of no context (root files, docs, shared tools) is no crossing.',
    ])
      expect(text).toContain(part);
    expect(workText(inside, 'F12', 'fy')).not.toContain('Named crossings');
  });

  test('the reviewer is told the same border, what is a finding and what is not one by itself', () => {
    const text = reviewText(over, 'F12', 'fy');
    expect(text).toContain('Named crossings: Stock (needs the free amount)');
    expect(text).toContain('that is no named crossing is a finding of its own, never minor.');
    expect(text).toContain('A folder of no context (root files, docs, shared tools) is not one by itself.');
  });

  test('what the plan names is agreed, and what it does not name is asked for again', () => {
    const mark: Mark = { ...over, crossings: [...over.crossings, { context: 'Payments', why: 'takes the money' }] };
    const named =
      '## Where it stands\n\n- Stands in Orders: What a customer asked for.\n- Crosses into Stock: needs the free amount (new)\n- Door into Stock: no door named yet\n';
    expect(agreedIn(mark, named).crossings).toEqual(over.crossings);
    expect(agreedIn(mark, named.replace(' (new)', '')).crossings).toEqual([]);
    expect(agreedIn(mark, undefined).crossings).toEqual([]);
    expect(missingFrom(over, named, 'F12', 'fy')).toBeUndefined();
    expect(missingFrom(mark, named, 'F12', 'fy')).toBe(
      'The plan of F12 does not name a crossing, so no yes covers it. Write it again with `fy task spec`. Missing: Payments',
    );
    expect(PlaceSentenceSchema.safeParse(missingFrom(biggest, '', 'F123456', 'fy')).success).toBe(true);
  });

  test('a context that says only what it is gets only that', () => {
    const bare: Mark = {
      contexts: [{ name: 'Orders', desc: 'What was asked for.', folders: [], uses: [{ context: 'Stock' }] }],
      crossings: [],
    };
    expect(pageLines(bare)).toEqual(['Orders: What was asked for.', 'What it may use: Stock']);
    expect(workText(bare, 'F1', 'fy')).not.toContain('Folders:');
  });

  test('at every limit, each text still fits its place: a place drops one that does not, and a border must never be dropped', () => {
    const none: Mark = { ...biggest, crossings: [] };
    for (const mark of [biggest, none]) {
      expect(tagOf(mark).text.length).toBeLessThanOrEqual(CONTEXT_LIMITS.tag);
      expect(tagOf(mark).means.length).toBeLessThanOrEqual(CONTEXT_LIMITS.tagMeans);
      expect(pageLines(mark).every(line => line.length <= PLACE_LIMITS.line)).toBe(true);
      expect(planLinesOf(mark).length).toBeLessThanOrEqual(PLACE_LIMITS.planLines);
      for (const line of planLinesOf(mark)) expect(PlacePlanLineSchema.safeParse(line).success).toBe(true);
      for (const text of [workText(mark, 'F123456', 'fy'), reviewText(mark, 'F123456', 'fy')]) {
        expect(PlaceBorderSchema.safeParse(text).error?.issues).toBeUndefined();
        for (const each of mark.contexts) expect(text).toContain(each.name);
      }
    }
    for (const each of biggest.crossings) expect(reviewText(biggest, 'F1', 'fy')).toContain(each.context);
  });

  test('a task that names no context is asked for one, in one line that fits whatever the project has', () => {
    expect(askForMark(known, 'F12', 'triage', 'fy')).toBe(
      'This project has the contexts Orders, Stock, Payments. Name where F12 stands before its plan: fy ddd set F12 CONTEXT (a step into another one: --cross "CONTEXT=why").',
    );
    expect(askForMark(known, 'F12', 'spec', 'fy')).toContain('then write the plan again');
    const forty = Array.from({ length: 40 }, (_, n) => ({ ...orders, name: name(n) }));
    for (const verb of ['triage', 'spec'] as const) {
      const text = askForMark(forty, 'F123456', verb, 'fy');
      expect(PlaceSentenceSchema.safeParse(text).success).toBe(true);
      expect(text).toContain('more');
    }
  });
});
