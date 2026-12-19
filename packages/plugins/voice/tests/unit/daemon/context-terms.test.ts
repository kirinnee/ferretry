import { describe, expect, test } from 'bun:test';
import { applyGlossary } from '../../../daemon/lib/stream/glossary.ts';
import {
  CONTEXT_MAX_CHARS,
  CONTEXT_MAX_MESSAGES,
  extractTerms,
  repairWithTerms,
} from '../../../daemon/lib/stream/context-terms.ts';

/** What a ferret and its owner said last: files, a branch, a voice, a class and a snake_case helper. */
const CONVERSATION: readonly string[] = [
  'Please look at parakeet-session.ts and tell me how Kokoro speaks the reply.',
  'I opened `parakeet-session.ts`; the `ReplyOut` class hands each line to Kokoro. The helper speaker_gate lives on feat/voice-context-terms and sha256 sums the clip.',
];

const termsOf = (messages: readonly string[]): readonly string[] => extractTerms(messages).terms.map(t => t.text);
const repair = (text: string, messages: readonly string[] = CONVERSATION): string =>
  repairWithTerms(text, extractTerms(messages)).text;

describe('context terms: what is picked out of the conversation', () => {
  test('names, files, branches, CamelCase, snake_case and words with digits are terms', () => {
    const found = termsOf(CONVERSATION);
    for (const wanted of [
      'parakeet-session.ts',
      'Kokoro',
      'ReplyOut',
      'speaker_gate',
      'feat/voice-context-terms',
      'sha256',
    ])
      expect(found).toContain(wanted);
  });

  test('a capitalised word in the middle of a sentence is a name; at the start of one it is just a capital', () => {
    expect(termsOf(['We asked Parakeet about it.'])).toContain('Parakeet');
    expect(termsOf(['Parakeet is fast. Everything passes. Maybe tomorrow, Please.'])).toEqual([]);
  });

  test('everyday English is never a term, however it is written', () => {
    const prose = [
      'Please check the build. Everything passes and the Terminal is fine; the Branch is merged, the Machine is on, so we ship the Session.',
    ];
    expect(termsOf(prose)).toEqual([]);
    expect(termsOf(['Run `build` on the `machine` then check `terminal` and `session`.'])).toEqual([]);
  });

  test('plain lowercase prose has no terms at all', () => {
    expect(termsOf(['could you please look at it again tomorrow and tell me what you think about the plan'])).toEqual(
      [],
    );
  });

  test('only the last 8 messages are read', () => {
    const old = ['We talked about Zanzibarium.'];
    const filler = Array.from({ length: CONTEXT_MAX_MESSAGES }, (_, at) => `Filler ${String(at)} about nothing here.`);
    expect(termsOf([...old, ...filler])).not.toContain('Zanzibarium');
    expect(termsOf([...filler.slice(1), ...old])).toContain('Zanzibarium');
  });

  test('at most ~2000 characters are read, the newest ones', () => {
    const early = 'We said Zanzibarium early. ';
    const late = ' And then we said Quillonwick last.';
    const padding = 'x '.repeat(CONTEXT_MAX_CHARS);
    const found = termsOf([`${early}${padding}${late}`]);
    expect(found).not.toContain('Zanzibarium');
    expect(found).toContain('Quillonwick');
  });

  test('the Ferretry notices and hand-off pointers a ferret is sent are not conversation', () => {
    expect(termsOf(['[ferretry] We asked Zanzibarium about it.'])).toEqual([]);
    expect(termsOf(['[ferretry] one', 'We asked Quillonwick about it.'])).toEqual(['Quillonwick']);
  });

  test('a term the glossary would itself change is never a term (the glossary and the repair never fight)', () => {
    for (const term of termsOf(['Ask the demon-runner and furry-tri_helper about it.']))
      expect(applyGlossary(term)).toBe(term);
    expect(applyGlossary('furry-tri.ts')).toBe('Ferretry.ts');
    expect(termsOf(['We opened furry-tri.ts.'])).toEqual([]);
  });

  test('the same word in two messages is one term, spelled as it was said last', () => {
    expect(termsOf(['I opened Parakeet-Session.ts first.', 'Then parakeet-session.ts again.'])).toEqual([
      'parakeet-session.ts',
    ]);
  });
});

describe('context terms: what is repaired in a turn', () => {
  test('a file name that was heard as words is put back as the file', () => {
    expect(repair('open parakeet session dot ts please')).toBe('open parakeet-session.ts please');
    expect(repair('open parakeet session dot ts.')).toBe('open parakeet-session.ts.');
    expect(repair('Parakeet session.ts is the one')).toBe('parakeet-session.ts is the one');
  });

  test('a name heard as two everyday words is put back as the name', () => {
    expect(repair('the cocoa row voice sounds good')).toBe('the Kokoro voice sounds good');
  });

  test('a name heard as one made-up word is put back', () => {
    expect(repair('switch to cocoro now')).toBe('switch to Kokoro now');
    expect(repair('switch to Cocoro, then stop')).toBe('switch to Kokoro, then stop');
  });

  test('near-name substitutions, insertions and deletions stay within the allowed edit band', () => {
    const messages = ['We asked Zarbelmon about it.'];
    for (const said of ['zarbevmon', 'zarbelnmon', 'zabelmon', 'zavbevmon'])
      expect(repair(said, messages)).toBe('Zarbelmon');
    expect(repair('zavbevnon', messages)).toBe('zavbevnon');
    expect(repair('... [Zarbelmon] ???', messages)).toBe('... [Zarbelmon] ???');
  });

  test('a class and a helper heard as words are put back', () => {
    expect(repair('what does the class reply out do')).toBe('what does the class ReplyOut do');
    expect(repair('call speaker underscore gate first')).toBe('call speaker_gate first');
    // Said as plain words it is everyday speech: only a spoken mark (or a mark in the word) says it is the helper.
    expect(repair('call speaker gate first')).toBe('call speaker gate first');
  });

  test('a branch is put back whole', () => {
    expect(repair('push to feat slash voice dash context dash terms')).toBe('push to feat/voice-context-terms');
  });

  test('an ambiguous identifier needs an explicit code cue, not everyday prose', () => {
    const messages = ['I changed the ReplyOut class.'];
    for (const said of [
      'please read that reply out loud',
      'what does reply out do',
      'I went to class. reply out loud',
      'I left class, reply out loud',
      'class\nreply out loud',
    ])
      expect(repair(said, messages)).toBe(said);
    expect(repair('please check the class reply out', messages)).toBe('please check the class ReplyOut');
    expect(repair('please check reply underscore out', messages)).toBe('please check ReplyOut');
  });

  test('everyday speech is NEVER rewritten, even with Kokoro in the conversation', () => {
    for (const said of [
      'Can I get a coke of any size at the terminal?',
      'I would like some cocoa, a row of seats and a cook at home.',
      'The machine in the hall is on, please check the build.',
      'We will send the reply to the session after lunch.',
      'Give it a fair try and tell me what you think about the plan.',
    ])
      expect(repair(said)).toBe(said);
  });

  test('an everyday heard word is left alone even when it is one letter from a term', () => {
    expect(repair('the machine is on', ['We asked about Machina earlier.', 'Machina is the name.'])).toBe(
      'the machine is on',
    );
  });

  test('a term that is not in the conversation never appears', () => {
    expect(repair('open parakeet session dot ts', [])).toBe('open parakeet session dot ts');
    expect(repair('the cocoa row voice', ['We talked about the weather and a build.'])).toBe('the cocoa row voice');
    expect(repair('what does reply out do', ['Parakeet session.ts is the file.'])).not.toContain('ReplyOut');
    expect(repairWithTerms('the cocoa row voice', undefined)).toEqual({ text: 'the cocoa row voice', repairs: 0 });
  });

  test('a word that is a term already is left as it was (no churn)', () => {
    const said = 'open parakeet-session.ts and ask Kokoro about ReplyOut';
    expect(repairWithTerms(said, extractTerms(CONVERSATION))).toEqual({ text: said, repairs: 0 });
  });

  test('every repair is counted', () => {
    expect(
      repairWithTerms('open parakeet session dot ts and the cocoa row voice', extractTerms(CONVERSATION)).repairs,
    ).toBe(2);
  });

  test('pure and idempotent: the same text in is the same text out, and repairing twice is repairing once', () => {
    const terms = extractTerms([...CONVERSATION, 'Also parakeet-session.tsx and the Kokoros are rare.']);
    for (const said of [
      'open parakeet session dot ts please',
      'the cocoa row voice and reply out',
      'push to feat slash voice dash context dash terms',
      'Can I get a coke of any size?',
      'nothing to fix in this sentence at all',
    ]) {
      const once = repairWithTerms(said, terms).text;
      expect(repairWithTerms(said, terms).text).toBe(once);
      expect(repairWithTerms(once, terms).text).toBe(once);
      expect(applyGlossary(once)).toBe(once);
    }
  });

  test('the glossary then the repair is stable: running both twice is running both once', () => {
    const terms = extractTerms(CONVERSATION);
    const both = (text: string): string => repairWithTerms(applyGlossary(text), terms).text;
    const said = 'push the commit, the furry tries and the cocoa row voice from parakeet session dot ts';
    expect(both(both(said))).toBe(both(said));
  });
});

describe('context terms: bounded', () => {
  test('an oversize path stays untouched, while its basename can still be said on its own', () => {
    const part = 'transcript/context-correction/'.repeat(38);
    const messages = [`I opened ${part}snapshot.ts recently.`];
    const said = `please open ${part}snapshat.ts`;
    expect(repair(said, messages)).toBe(said);
    expect(repair('please open snapshat.ts', messages)).toBe('please open snapshot.ts');
  });

  test('a run of long unrelated words stays as heard', () => {
    const said = 'pneumonoultramicroscopicsilicovolcanoconiosis '.repeat(4);
    expect(repair(said)).toBe(said);
  });

  test('a huge turn is read only as far as the cap: the words beyond it are kept exactly as heard', () => {
    const terms = extractTerms(CONVERSATION);
    const huge = 'the cocoa row voice and some more everyday words '.repeat(2_000);
    const out = repairWithTerms(huge, terms);
    expect(out.repairs).toBeGreaterThan(0);
    expect(out.repairs).toBeLessThan(200);
    expect(out.text.endsWith('the cocoa row voice and some more everyday words ')).toBe(true);
  });

  test('no more than 64 terms are ever kept, newest first', () => {
    const many = Array.from({ length: 200 }, (_, at) => `file${String(at)}-name.ts`).join(' and ');
    const found = extractTerms([many]).terms.map(t => t.text);
    expect(found.length).toBeLessThanOrEqual(64);
  });
});
