import { describe, expect, test } from 'bun:test';
import { extractTerms, repairWithTerms } from '../../../daemon/lib/stream/context-terms.ts';

/**
 * Round-5 review of PR 3627 (fourth round of one class): two endings that begin with the same letter ("-ent" / "-ency",
 * "-ant" / "-ance") must not be missed because only the LONGEST shared prefix was tried. "it is consistent" is not a
 * mishearing of `Consistency`. The table is the review's reproductions: [term in the conversation, everyday word].
 */
const repairIn = (said: string, messages: readonly string[]): string =>
  repairWithTerms(said, extractTerms(messages)).text;

const PAIRS: readonly (readonly [string, string])[] = [
  ['Consistency', 'consistent'],
  ['Efficiency', 'efficient'],
  ['Frequency', 'frequent'],
  ['Relevance', 'relevant'],
  ['Compliance', 'compliant'],
  ['Tolerance', 'tolerant'],
  ['Performance', 'performant'],
  ['Confidence', 'confident'],
  ['Dependency', 'dependent'],
  ['Dependence', 'dependent'],
  ['Existence', 'existent'],
  ['Persistence', 'persistent'],
  ['Persister', 'persistent'],
  ['Assistant', 'assistance'],
  ['Assistance', 'assistant'],
  ['Attendant', 'attendance'],
  ['Attendance', 'attendant'],
  ['Resident', 'residence'],
  ['Residence', 'resident'],
  ['Emergency', 'emergent'],
  ['Insurance', 'insurant'],
  ['Consistent', 'consistency'],
  ['Efficient', 'efficiency'],
  ['Relevant', 'relevance'],
];

describe('an -ent / -ence / -ency / -ant / -ance word is left alone next to its family', () => {
  test.each(PAIRS)('next to %s, %p stays as said', (term, heard) => {
    const messages = [`We use the ${term} here.`];
    expect(extractTerms(messages).terms.map(entry => entry.text)).toContain(term);
    const said = `it is ${heard} now`;
    expect(repairIn(said, messages)).toBe(said);
    expect(repairIn(`${heard}.`, messages)).toBe(`${heard}.`);
  });
});
