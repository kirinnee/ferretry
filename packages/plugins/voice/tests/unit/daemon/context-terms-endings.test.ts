import { describe, expect, test } from 'bun:test';
import { extractTerms, repairWithTerms } from '../../../daemon/lib/stream/context-terms.ts';

/**
 * Round-4 review of PR 3627 (third round of one class): an everyday word is never collapsed onto a term it shares a stem
 * with. "generate the report" is not a mishearing of `Generator`. The rule is general (a shared stem that differs only by
 * an English ending), so the table below is ordinary verb / agent-noun / participle / plural / -ation / -ive pairs.
 */
const repairIn = (said: string, messages: readonly string[]): string =>
  repairWithTerms(said, extractTerms(messages)).text;

describe('round-4 reviewer repros', () => {
  test.each([
    ['The Generator is new.', 'generate the report'],
    ['The Validator is new.', 'validate the input'],
    ['The Writer is new.', 'it is written down'],
  ] as const)('%p, said %p, stays as said', (context, said) => {
    expect(repairIn(said, [context])).toBe(said);
  });
});

/** [term as written in the conversation, everyday words that share its stem]. */
const STEMS: readonly (readonly [string, readonly string[]])[] = [
  ['Generator', ['generate', 'generates', 'generated', 'generating', 'generation', 'generations']],
  ['Validator', ['validate', 'validates', 'validated', 'validating', 'validation']],
  ['Translator', ['translate', 'translated', 'translation']],
  ['Aggregator', ['aggregate', 'aggregated', 'aggregation']],
  ['Calculator', ['calculate', 'calculated', 'calculation']],
  ['Coordinator', ['coordinate', 'coordinated', 'coordination']],
  ['Allocator', ['allocate', 'allocated', 'allocation']],
  ['Navigator', ['navigate', 'navigated', 'navigation']],
  ['Simulator', ['simulate', 'simulated', 'simulation']],
  ['Activator', ['activate', 'activated', 'activation']],
  ['Integrator', ['integrate', 'integrated', 'integration']],
  ['Operator', ['operate', 'operated', 'operation']],
  ['Creator', ['create', 'created', 'creation', 'creative']],
  ['Executor', ['execute', 'executed', 'execution', 'executive']],
  ['Collector', ['collect', 'collected', 'collection', 'collective']],
  ['Connector', ['connect', 'connected', 'connection']],
  ['Detector', ['detect', 'detected', 'detection', 'detective']],
  ['Selector', ['select', 'selected', 'selection', 'selective']],
  ['Inspector', ['inspect', 'inspected', 'inspection']],
  ['Director', ['direct', 'directed', 'direction']],
  ['Protector', ['protect', 'protected', 'protection', 'protective']],
  ['Corrector', ['correct', 'corrected', 'correction', 'corrective']],
  ['Reflector', ['reflect', 'reflected', 'reflection', 'reflective']],
  ['Writer', ['written', 'writes', 'writing']],
  ['Driver', ['driven', 'drives', 'driving']],
  ['Chooser', ['chosen', 'chooses', 'choosing']],
  ['Giver', ['given', 'gives', 'giving']],
  ['Taker', ['taken', 'takes', 'taking']],
  ['Parser', ['parse', 'parsed', 'parsing', 'parses']],
  ['Handler', ['handle', 'handled', 'handling', 'handles']],
  ['Scheduler', ['schedule', 'scheduled', 'scheduling']],
  ['Encoder', ['encode', 'encoded', 'encoding']],
  ['Decoder', ['decode', 'decoded', 'decoding']],
  ['Provider', ['provide', 'provided', 'providing']],
  ['Compiler', ['compile', 'compiled', 'compilation']],
  ['Transformer', ['transform', 'transformed', 'transformation']],
  ['Publisher', ['publish', 'published', 'publishing']],
  ['Formatter', ['format', 'formatted', 'formatting']],
  ['Reporter', ['report', 'reported', 'reporting']],
  ['Renderer', ['render', 'rendered', 'renders']],
  ['Listener', ['listen', 'listened', 'listening']],
  ['Tracker', ['track', 'tracked', 'tracking']],
  ['Emitter', ['emit', 'emitted', 'emitting']],
  ['Editor', ['edit', 'edited', 'editing']],
  ['Loader', ['load', 'loaded', 'loading']],
  ['Exporter', ['export', 'exported', 'exporting']],
  ['Dispatcher', ['dispatch', 'dispatched', 'dispatching']],
  ['Monitor', ['monitors', 'monitored', 'monitoring']],
  ['Socket', ['sockets']],
  ['Channel', ['channels', 'channeled']],
  ['Buffer', ['buffers', 'buffered', 'buffering']],
  ['Ferret', ['ferrets', 'ferreted']],
];

const PAIRS = STEMS.flatMap(([term, heards]) => heards.map(heard => [term, heard] as const));

describe('an everyday word that shares a stem with a term is left alone', () => {
  test('there are at least 100 ordinary pairs', () => {
    expect(PAIRS.length).toBeGreaterThanOrEqual(100);
  });

  test.each(STEMS.map(([term]) => term))('%s is a term the conversation would offer', term => {
    const terms = extractTerms([`The ${term} is new.`]);
    expect(terms.terms.map(entry => entry.text)).toContain(term);
  });

  test.each(PAIRS)('next to %s, %p stays as said', (term, heard) => {
    const said = `please ${heard} the report today`;
    expect(repairIn(said, [`The ${term} is new.`])).toBe(said);
    expect(repairIn(`${heard}.`, [`The ${term} is new.`])).toBe(`${heard}.`);
    // The ending of the whole phrase: the word first, and then speech.
    const first = `${heard} the input`;
    expect(repairIn(first, [`We shipped the ${term} today.`])).toBe(first);
  });
});

describe('a real misheard name is still put right', () => {
  test.each([
    ['We talked to Kokoro today.', 'ask kokono about it', 'ask Kokoro about it'],
    ['We talked to Kokoro today.', 'say cocoro again', 'say Kokoro again'],
    ['I changed the Snapshot module.', 'open the snapshat file', 'open the Snapshot file'],
    ['We fixed the Parakeet today.', 'the parakeat is slow', 'the Parakeet is slow'],
    ['We asked Kansell today.', 'we asked cansell', 'we asked Kansell'],
    ['We asked Kansell today.', 'we asked kansel', 'we asked Kansell'],
    ['The Validator is new.', 'the valedator is new', 'the Validator is new'],
    ['The Generator is new.', 'the genarator is new', 'the Generator is new'],
    ['The Aggregator is new.', 'the aggrigator is new', 'the Aggregator is new'],
  ] as const)('%p, said %p', (context, said, fixed) => {
    expect(repairIn(said, [context])).toBe(fixed);
  });
});
