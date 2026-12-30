import { describe, expect, test } from 'bun:test';
import { formatCutOnlyTurn, splitVoice } from '@ferretry/plugin-conversation/contract';
import { createLiveReader, type LiveRow } from '../../../app/lib/voice-mode/live-reader.ts';
import { speakableSegments } from '../../../app/lib/voice-chat/speakable.ts';
import { createTailReader } from '../../../contract/index.ts';

/**
 * Which `<voice>` lines of a streaming reply are new, which are KNOWN to be progress, and what became of each. Pure: no clock,
 * no browser.
 */

const person = (id = 'u1', text = '(voice) check the build'): LiveRow => ({ id, kind: 'user', text });
const ferret = (text: string, id = 'a1'): LiveRow => ({ id, kind: 'assistant', text });
const tool = (id = 't1'): LiveRow => ({ id, kind: 'tool', text: 'ran a command' });
const LIVE = { live: true, visible: true } as const;

describe('the reader of finished voice lines', () => {
  test('the first look only learns what is there: history is never said', () => {
    const reader = createLiveReader();
    const history = [person('u0'), ferret('<voice>Old news.</voice>', 'a0')];
    expect(reader.observe(history, LIVE).lines).toEqual([]);
    expect(reader.observe(history, LIVE).lines).toEqual([]);
  });

  test('a copy the daemon has not confirmed is looked at in silence, and the first live look is then a first look', () => {
    const reader = createLiveReader();
    const rows = [person(), ferret('<voice>Cached.</voice>')];
    expect(reader.observe(rows, { ...LIVE, live: false }).lines).toEqual([]);
    expect(reader.observe(rows, LIVE).lines).toEqual([]);
  });

  test('lines arrive in order as they close: the first of the turn, then the rest as plain lines', () => {
    const reader = createLiveReader();
    expect(reader.observe([person('u0')], LIVE).lines).toEqual([]);
    const ask = person('u1');
    expect(reader.observe([person('u0'), ask, ferret('<voice>On it.</voice>')], LIVE).lines).toEqual([
      { id: 'a1#0', text: 'On it.', kind: 'first' },
    ]);
    // The same text again says nothing more.
    expect(reader.observe([person('u0'), ask, ferret('<voice>On it.</voice>')], LIVE).lines).toEqual([]);
    const grown = ferret('<voice>On it.</voice>\n\nRan the tests.\n\n<voice>Tests are running.</voice>');
    expect(reader.observe([person('u0'), ask, grown], LIVE).lines).toEqual([
      { id: 'a1#1', text: 'Tests are running.', kind: 'line' },
    ]);
    const done = ferret('<voice>On it.</voice>\n\n<voice>Tests are running.</voice>\n\n<voice>All green.</voice>');
    expect(reader.observe([person('u0'), ask, done], LIVE).lines).toEqual([
      { id: 'a1#2', text: 'All green.', kind: 'line' },
    ]);
  });

  test('a line still being written (no closing tag) is not said until it closes', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const ask = person('u1');
    expect(reader.observe([person('u0'), ask, ferret('<voice>Half a sen')], LIVE).lines).toEqual([]);
    expect(reader.observe([person('u0'), ask, ferret('<voice>Half a sentence.</voice>')], LIVE).lines).toEqual([
      { id: 'a1#0', text: 'Half a sentence.', kind: 'first' },
    ]);
  });

  test('a new message from the person starts a new turn: its first line is first again', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const one = [person('u1'), ferret('<voice>One.</voice>', 'a1')];
    expect(reader.observe(one, LIVE).lines).toEqual([{ id: 'a1#0', text: 'One.', kind: 'first' }]);
    const two = [...one, person('u2'), ferret('<voice>Two.</voice>', 'a2')];
    expect(reader.observe(two, LIVE).lines).toEqual([{ id: 'a2#0', text: 'Two.', kind: 'first' }]);
  });

  test('code that teaches the tag, and a tab nobody is looking at, are never said', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const ask = person('u1');
    expect(reader.observe([person('u0'), ask, ferret('Use `<voice>hi</voice>` like so.')], LIVE).lines).toEqual([]);
    expect(
      reader.observe([person('u0'), ask, ferret('Use `<voice>hi</voice>` like so.\n\n<voice>Hidden.</voice>')], {
        ...LIVE,
        visible: false,
      }).lines,
    ).toEqual([]);
    // Consumed in silence: it is not said on return either.
    expect(
      reader.observe([person('u0'), ask, ferret('Use `<voice>hi</voice>` like so.\n\n<voice>Hidden.</voice>')], LIVE)
        .lines,
    ).toEqual([]);
  });
});

describe('which lines are KNOWN to be progress', () => {
  const begin = () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    return reader;
  };

  test('words the ferret worked past (a tool call came after them) are progress, once', () => {
    const reader = begin();
    const ask = person('u1');
    const narration = ferret('<voice>Reading the logs.</voice>', 'a1');
    // Said, and not progress yet: the turn may still end on it.
    expect(reader.observe([person('u0'), ask, narration], LIVE).progress).toEqual([]);
    expect(reader.observe([person('u0'), ask, narration, tool()], LIVE).progress).toEqual(['a1#0']);
    expect(reader.observe([person('u0'), ask, narration, tool()], LIVE).progress).toEqual([]);
  });

  test('the lines of the last message are never progress, however many there are', () => {
    const reader = begin();
    const ask = person('u1');
    const result = ferret('<voice>First part.</voice>\n\n<voice>Second part.</voice>', 'a2');
    const looked = reader.observe([person('u0'), ask, tool(), result], LIVE);
    expect(looked.lines.map(line => line.text)).toEqual(['First part.', 'Second part.']);
    expect(looked.progress).toEqual([]);
  });

  test('a message from before the next turn is not progress of that turn, and a tool of the next turn is not evidence about it', () => {
    const reader = begin();
    const ask = person('u1');
    const result = ferret('<voice>All green.</voice>', 'a1');
    expect(reader.observe([person('u0'), ask, result], LIVE).progress).toEqual([]);
    const next = person('u2');
    const rows = [person('u0'), ask, result, next, tool('t9'), ferret('<voice>Next one.</voice>', 'a2')];
    const looked = reader.observe(rows, LIVE);
    expect(looked.progress).toEqual([]);
  });

  test('a tool a turn ago says nothing about words after it', () => {
    const reader = begin();
    const ask = person('u1');
    const looked = reader.observe([person('u0'), ask, tool(), ferret('<voice>Done.</voice>', 'a2')], LIVE);
    expect(looked.progress).toEqual([]);
  });
});

describe('a closed block followed by an answer whose closing tag never came', () => {
  const row = '<voice>On it.</voice>\n\nWork is done. Everything passes.\n\n<voice>All three checks pass.';
  const pick = (markdown: string) => ({ markdown, rows: [{ id: 'a1', text: markdown }] });

  test('while the row is the last one it is still arriving: only the closed block is said', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const ask = person('u1');
    expect(reader.observe([person('u0'), ask, ferret(row)], LIVE).lines).toEqual([
      { id: 'a1#0', text: 'On it.', kind: 'first' },
    ]);
  });

  test('a row with anything after it is finished: its unclosed answer is a line of its own, once', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const ask = person('u1');
    reader.observe([person('u0'), ask, ferret(row)], LIVE);
    const looked = reader.observe([person('u0'), ask, ferret(row), tool()], LIVE);
    expect(looked.lines).toEqual([{ id: 'a1#1', text: 'All three checks pass.', kind: 'line' }]);
    expect(reader.observe([person('u0'), ask, ferret(row), tool()], LIVE).lines).toEqual([]);
  });

  test('at the end of the turn the answer is read once, with what was said live left out', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    reader.accepted('a1#0')('played');
    expect(reader.unsaid(pick(row))).toBe('<voice>All three checks pass.</voice>');
    expect(reader.unsaid(pick(row))).toBe('');
  });

  test('an answer that is only an unclosed block is read whole at the end of the turn', () => {
    const reader = createLiveReader();
    const only = '<voice>The whole answer, never closed.';
    expect(reader.unsaid(pick(only))).toBe(only);
  });
});

describe('what the end-of-turn reading still has to say', () => {
  const text = '<voice>On it.</voice>\n\n<voice>All green.</voice>';
  /** The reply the reading picked: one row, `a1`, whose lines are `a1#0` and `a1#1`. */
  const pick = (markdown: string, id = 'a1') => ({ markdown, rows: [{ id, text: markdown }] });

  test('voice mode speaks nothing that is not inside a <voice> block: a reply with none says nothing at the turn end (review 4015, round 1)', () => {
    const reader = createLiveReader();
    expect(reader.unsaid(pick(text))).toBe(text);
    expect(reader.unsaid(pick('No spoken lines here.'))).toBe('');
    expect(reader.unsaid(pick(''))).toBe('');
  });

  test('a line being said, or played, is not said again; when all of them were, nothing is', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const first = reader.accepted('a1#0');
    reader.accepted('a1#1');
    expect(reader.unsaid(pick(text))).toBe('');
    first('played');
    expect(reader.unsaid(pick(text))).toBe('');
  });

  test('a line that was not played (it failed, was talked over or the stream went) is read, and only that one', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    reader.accepted('a1#0')('played');
    reader.accepted('a1#1')('unplayed');
    expect(reader.unsaid(pick(text))).toBe('<voice>All green.</voice>');
  });

  test('a line hushed by the tab going to the background counts as said, heard or not: it is never read again', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    reader.accepted('a1#0')('hushed');
    reader.accepted('a1#1')('hushed');
    expect(reader.unsaid(pick(text))).toBe('');
  });

  test('a line dropped on purpose is never read again, a line never handed over is', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    reader.accepted('a1#0')('dropped');
    expect(reader.unsaid(pick(text))).toBe('<voice>All green.</voice>');
    reader.accepted('a1#1')('played');
    expect(reader.unsaid(pick(text))).toBe('');
  });

  test('what became of a line of an earlier turn is not taken for this turn’s', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const settle = reader.accepted('a1#1');
    reader.observe([person('u0'), person('u1')], LIVE);
    settle('played');
    expect(reader.unsaid(pick('<voice>All green.</voice>'))).toBe('<voice>All green.</voice>');
  });

  test('reset forgets everything: the next look is a first look', () => {
    const reader = createLiveReader();
    const rows = [person(), ferret('<voice>Hello.</voice>')];
    reader.observe([person()], LIVE);
    expect(reader.observe(rows, LIVE).lines).toHaveLength(1);
    reader.accepted('a1#0');
    reader.reset();
    expect(reader.unsaid(pick('<voice>Hello.</voice>'))).toBe('<voice>Hello.</voice>');
    expect(reader.observe(rows, LIVE).lines).toEqual([]);
  });
});

describe('a line is known by its id, not its words', () => {
  test('a result that opens with the very sentence a progress line said keeps its own line: only the progress line is progress', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const ask = person('u1');
    const progress = ferret('<voice>The build passed.</voice>', 'a1');
    reader.observe([person('u0'), ask, progress], LIVE);
    const result = ferret('<voice>The build passed.</voice>\n\n<voice>The release is ready.</voice>', 'a2');
    const looked = reader.observe([person('u0'), ask, progress, tool(), result], LIVE);
    expect(looked.lines.map(line => line.id)).toEqual(['a2#0', 'a2#1']);
    expect(looked.progress).toEqual(['a1#0']);
  });

  test('a repeated sentence in two rows is two lines: what became of one is not what became of the other', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    reader.accepted('a1#0')('played');
    const second = { markdown: '<voice>Same.</voice>', rows: [{ id: 'a2', text: '<voice>Same.</voice>' }] };
    expect(reader.unsaid(second)).toBe('<voice>Same.</voice>');
  });
});

describe('a reply that is still being said when the turn ends', () => {
  const reply = { markdown: '<voice>All green.</voice>', rows: [{ id: 'a1', text: '<voice>All green.</voice>' }] };

  test('a late failure of the only line hands the reading back, once, and it then says the line', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const settle = reader.accepted('a1#0');
    let again = 0;
    expect(reader.unsaid(reply, () => (again += 1))).toBe('');
    expect(again).toBe(0);
    settle('failed');
    expect(again).toBe(1);
    expect(reader.unsaid(reply)).toBe('<voice>All green.</voice>');
  });

  test('a line that plays, or is talked over, hands nothing back; what the reading took is not taken twice', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const settle = reader.accepted('a1#0');
    let again = 0;
    expect(reader.unsaid(reply, () => (again += 1))).toBe('');
    settle('played');
    expect(again).toBe(0);
    const other = createLiveReader();
    other.observe([person('u0')], LIVE);
    const failing = other.accepted('a1#0');
    other.accepted('a1#1');
    const two = {
      markdown: '<voice>On it.</voice>\n\n<voice>All green.</voice>',
      rows: [{ id: 'a1', text: '<voice>On it.</voice>\n\n<voice>All green.</voice>' }],
    };
    let retried = 0;
    expect(other.unsaid(two, () => (retried += 1))).toBe('');
    failing('failed');
    expect(retried).toBe(1);
    // The failed line is read now; the other is still being said, and a failure of it is handed back as well.
    expect(other.unsaid(two, () => (retried += 1))).toBe('<voice>On it.</voice>');
    expect(other.unsaid(two)).toBe('');
  });
});

describe('a peer message after the turn', () => {
  const peer = (id = 'p1'): LiveRow => ({ id, kind: 'user', text: 'a note from another ferret', peer: true });
  const answer = '<voice>Everything passes.';
  const pick = { markdown: answer, rows: [{ id: 'a1', text: answer }] };

  test('never replays an answer the end-of-turn reading already took', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const ask = person('u1');
    expect(reader.observe([person('u0'), ask, ferret(answer)], LIVE).lines).toEqual([]);
    expect(reader.unsaid(pick)).toBe(answer);
    expect(reader.observe([person('u0'), ask, ferret(answer), peer()], LIVE).lines).toEqual([]);
    expect(reader.observe([person('u0'), ask, ferret(answer), peer(), peer('p2')], LIVE).lines).toEqual([]);
  });

  test('does not finish a row still arriving: its open block stays silent', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const ask = person('u1');
    expect(reader.observe([person('u0'), ask, ferret('<voice>Half an ans'), peer()], LIVE).lines).toEqual([]);
  });
});

describe('a literal closing tag in inline code of an answer owed at the end of the turn', () => {
  const row = '<voice>On it.</voice>\n\n<voice>Type `</voice>` and then run the checks.';
  const closedLines = (text: string, final: boolean): readonly string[] =>
    splitVoice(text, { final }).flatMap(piece => (piece.kind === 'voice' && !piece.open ? [piece.text] : []));

  test('Auto-read says the whole answer, not the words before the tag', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    reader.accepted('a1#0')('played');
    const reading = reader.unsaid({ markdown: row, rows: [{ id: 'a1', text: row }] });
    expect(
      speakableSegments(reading)
        .segments.map(segment => segment.text)
        .join(' '),
    ).toContain('and then run the checks.');
  });

  test('the Tail stream says the whole answer too', () => {
    const reader = createTailReader(closedLines);
    reader.record({ recordId: 'u1', kind: 'user', text: 'go' });
    const opened = reader.record({ recordId: 'a1', kind: 'assistant-text', text: row });
    for (const line of opened.lines) reader.accepted(line.id);
    const ended = reader.record({ recordId: 'x1', kind: 'turn', text: 'end' });
    expect(closedLines(ended.reading ?? '', true)).toEqual(['Type </voice> and then run the checks.']);
  });
});

describe('the reply to a bare stop is shown and never spoken', () => {
  const stop = person('u1', formatCutOnlyTurn('[cut after: "Almost"]'));

  test('no live line of that turn is said, tagged or not, and the end-of-turn reading says nothing', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const rows = [person('u0'), stop, ferret('<voice>Waiting.</voice>')];
    expect(reader.observe(rows, LIVE).lines).toEqual([]);
    const plain = [person('u0'), stop, ferret('Waiting.')];
    expect(reader.unsaid({ markdown: 'Waiting.', rows: [{ id: 'a1', text: 'Waiting.' }] })).toBe('');
    expect(reader.unsaid({ markdown: 'Done. n.' })).toBe('');
    expect(reader.observe(plain, LIVE).lines).toEqual([]);
  });

  test('the next message of the person starts a turn that is spoken again', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    reader.observe([person('u0'), stop, ferret('Waiting.')], LIVE);
    const rows = [person('u0'), stop, ferret('Waiting.'), person('u2'), ferret('<voice>On it.</voice>', 'a2')];
    expect(reader.observe(rows, LIVE).lines).toEqual([{ id: 'a2#0', text: 'On it.', kind: 'first' }]);
  });

  test('a plain cut note alone (the mute) does not silence the reply to it', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const rows = [person('u0'), person('u1', '[cut after: "Almost"]'), ferret('<voice>Fine.</voice>')];
    expect(reader.observe(rows, LIVE).lines).toEqual([{ id: 'a1#0', text: 'Fine.', kind: 'first' }]);
  });
});

describe('a growing reply draft and the message that covers it (docs/reply-streaming.md)', () => {
  const draft = (text: string): LiveRow => ({ id: 'draft:d1', kind: 'assistant', text });
  const covering = (text: string): LiveRow => ({ id: 'a9', speechId: 'draft:d1', kind: 'assistant', text });
  /** What the voice hook does with each line: hands it to the voice, which plays it. */
  const hand = <Looked extends { lines: readonly { id: string }[] }>(
    reader: ReturnType<typeof createLiveReader>,
    looked: Looked,
  ): Looked => {
    for (const line of looked.lines) reader.accepted(line.id)('played');
    return looked;
  };

  test('draft grows -> 2 lines spoken -> final row with speechId lands -> nothing re-spoken -> turn end says only the unclosed rest', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const ask = person('u1');
    const one = '<voice>On it.</voice>\n\nLooking at the log.';
    expect(hand(reader, reader.observe([person('u0'), ask, draft(one)], LIVE)).lines).toEqual([
      { id: 'draft:d1#0', text: 'On it.', kind: 'first' },
    ]);
    const two = `${one}\n\n<voice>Found the cause.</voice>\n\nThe fix is small and`;
    expect(hand(reader, reader.observe([person('u0'), ask, draft(two)], LIVE)).lines).toEqual([
      { id: 'draft:d1#1', text: 'Found the cause.', kind: 'line' },
    ]);
    // The final row lands, in the same look the draft goes, under the draft's speech id: both lines are already said.
    const final = `${two} safe.`;
    const looked = reader.observe([person('u0'), ask, covering(final)], LIVE);
    expect(looked.lines).toEqual([]);
    // The turn ends: the reply has only the two closed lines and an unclosed rest, so the reading owes nothing of the lines said.
    const reading = reader.unsaid({ markdown: final, rows: [{ id: 'a9', speechId: 'draft:d1', text: final }] });
    expect(reading).toBe('');
  });

  test('a final answer whose block never closed is still said once at turn end; one with no block says nothing', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const ask = person('u1');
    const text = '<voice>The whole answer, written without a closing tag.';
    expect(hand(reader, reader.observe([person('u0'), ask, draft(text)], LIVE)).lines).toEqual([]);
    reader.observe([person('u0'), ask, covering(text)], LIVE);
    expect(reader.unsaid({ markdown: text, rows: [{ id: 'a9', speechId: 'draft:d1', text }] })).toBe(text);
    // The reply with no <voice> block at all: voice mode speaks nothing that is not inside one (review 4015, round 1).
    const plain = createLiveReader();
    plain.observe([person('u0')], LIVE);
    plain.observe([person('u0'), ask, covering('Plain words, no tag.')], LIVE);
    expect(
      plain.unsaid({
        markdown: 'Plain words, no tag.',
        rows: [{ id: 'a9', speechId: 'draft:d1', text: 'Plain words, no tag.' }],
      }),
    ).toBe('');
  });

  test('the unclosed block of the final message is the rest said at turn end, after the lines already spoken', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const ask = person('u1');
    hand(reader, reader.observe([person('u0'), ask, draft('<voice>On it.</voice>\n\nWorking.')], LIVE));
    const final = '<voice>On it.</voice>\n\nWorking.\n\n<voice>All done, it works.';
    expect(reader.observe([person('u0'), ask, covering(final)], LIVE).lines).toEqual([]);
    expect(reader.unsaid({ markdown: final, rows: [{ id: 'a9', speechId: 'draft:d1', text: final }] })).toBe(
      '<voice>All done, it works.</voice>',
    );
  });

  test('without a speech id the covering row is a new row (the keying is what prevents the double)', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const ask = person('u1');
    hand(reader, reader.observe([person('u0'), ask, draft('<voice>On it.</voice>')], LIVE));
    const plain: LiveRow = { id: 'a9', kind: 'assistant', text: '<voice>On it.</voice>' };
    expect(reader.observe([person('u0'), ask, plain], LIVE).lines).toEqual([
      { id: 'a9#0', text: 'On it.', kind: 'line' },
    ]);
  });

  test('a covering row after a tool call still reports progress under the draft id', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const ask = person('u1');
    const text = '<voice>Checking.</voice>';
    reader.observe([person('u0'), ask, covering(text)], LIVE);
    expect(reader.observe([person('u0'), ask, covering(text), tool()], LIVE).progress).toEqual(['draft:d1#0']);
  });
});

describe("a multi-block turn: an earlier block is not spoken again under the next block's draft id", () => {
  /** The rows the chat draws (`withDraft`): a block that was already there keeps its own id; the new draft is its own row. */
  const hand = <Looked extends { lines: readonly { id: string }[] }>(
    reader: ReturnType<typeof createLiveReader>,
    looked: Looked,
  ): Looked => {
    for (const line of looked.lines) reader.accepted(line.id)('played');
    return looked;
  };

  test('a1 spoken, tool, a2, tool, then draft d3 speaks ITS OWN first closed line live and nothing of a1 again', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const ask = person('u1');
    const a1 = ferret('<voice>Let me check the logs.</voice>', 'a1');
    const a2 = ferret('Reading the file now.', 'a2');
    expect(hand(reader, reader.observe([person('u0'), ask, a1], LIVE)).lines).toEqual([
      { id: 'a1#0', text: 'Let me check the logs.', kind: 'first' },
    ]);
    hand(reader, reader.observe([person('u0'), ask, a1, tool('t1'), a2, tool('t2')], LIVE));
    const base = [person('u0'), ask, a1, tool('t1'), a2, tool('t2')];
    // The draft's first frame is short: it is its own row and a1 stays a1 (not stamped with the draft's id).
    expect(
      hand(reader, reader.observe([...base, { id: 'draft:d3', kind: 'assistant', text: '<voice>Let me' }], LIVE)).lines,
    ).toEqual([]);
    // Its first line closes: spoken live, once, under the draft's id.
    const grown = '<voice>Let me see what the build says.</voice>\n\nChecking';
    expect(
      hand(reader, reader.observe([...base, { id: 'draft:d3', kind: 'assistant', text: grown }], LIVE)).lines,
    ).toEqual([{ id: 'draft:d3#0', text: 'Let me see what the build says.', kind: 'line' }]);
    // Its message lands (stamped with the draft's id): nothing of a1 or the draft's line is spoken again.
    const a3: LiveRow = { id: 'a3', speechId: 'draft:d3', kind: 'assistant', text: `${grown} the output.` };
    expect(reader.observe([...base, a3], LIVE).lines).toEqual([]);
    expect(reader.observe([...base, a3], LIVE).lines).toEqual([]);
  });
});

describe('a block is spoken as soon as it is final, in the draft or in the transcript, once (owner call 2026-12-20)', () => {
  const draft = (text: string, id = 'draft:d1'): LiveRow => ({ id, kind: 'assistant', text });
  /** The transcript's message that covered the draft: landed, and the same reply by `speechId`. */
  const landed = (text: string): LiveRow => ({ id: 'a9', speechId: 'draft:d1', kind: 'assistant', text, landed: true });
  const start = (): { reader: ReturnType<typeof createLiveReader>; ask: LiveRow } => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    return { reader, ask: person('u1') };
  };

  test('a draft block that closed is spoken from the draft; the transcript block that lands says only what the draft had not', () => {
    const { reader, ask } = start();
    expect(
      reader.observe([ask, draft('<voice>On it.</voice>\n\n<voice>Second.</voice>\n\nworking')], LIVE).lines,
    ).toEqual([
      { id: 'draft:d1#0', text: 'On it.', kind: 'first' },
      { id: 'draft:d1#1', text: 'Second.', kind: 'line' },
    ]);
    // The same reply lands as the transcript's message: the draft's two lines are not said again, the rest is said once.
    const final = '<voice>On it.</voice>\n\n<voice>Second.</voice>\n\nworking\n\n<voice>Done.</voice>';
    expect(reader.observe([ask, landed(final)], LIVE).lines).toEqual([
      { id: 'draft:d1#2', text: 'Done.', kind: 'line' },
    ]);
    expect(reader.observe([ask, landed(final)], LIVE).lines).toEqual([]);
  });

  test('a block the draft never closed is spoken the moment its transcript message lands, not at the end of the turn, and once', () => {
    const { reader, ask } = start();
    // The draft's tail is still open: it is drawn, never said.
    expect(reader.observe([ask, draft('<voice>Give me about a minute.')], LIVE).lines).toEqual([]);
    expect(reader.observe([ask, draft('<voice>Give me about a minute.')], LIVE).lines).toEqual([]);
    // The transcript's message lands (the draft is gone), its block unclosed, and NOTHING comes after it: it is final all the same.
    const message = landed('<voice>Give me about a minute.');
    expect(reader.observe([ask, message], LIVE).lines).toEqual([
      { id: 'draft:d1#0', text: 'Give me about a minute.', kind: 'first' },
    ]);
    reader.accepted('draft:d1#0')('played');
    // The reply's end finds it said: nothing is owed.
    expect(
      reader.unsaid({ markdown: message.text, rows: [{ id: 'a9', speechId: 'draft:d1', text: message.text }] }),
    ).toBe('');
  });

  test('a transcript message that was never a draft may still be growing: its unclosed last block waits for the end of the turn', () => {
    const { reader, ask } = start();
    const message: LiveRow = { id: 'a1', kind: 'assistant', text: '<voice>All green.' };
    expect(reader.observe([ask, message], LIVE).lines).toEqual([]);
    // The turn's end reading finds it owed and says it, once.
    expect(reader.unsaid({ markdown: message.text, rows: [{ id: 'a1', text: message.text }] })).toBe(
      message.text, // nothing was said live, so the whole reply is owed
    );
  });

  test("without `landed` (a draft, or the tail host's growing records) an unclosed last block still waits", () => {
    const { reader, ask } = start();
    expect(reader.observe([ask, ferret('<voice>Half a sen')], LIVE).lines).toEqual([]);
  });
});

describe('voice mode speaks only the `<voice>` blocks that arrive after it was turned on (owner call 2026-12-20)', () => {
  const ask = person('u1');
  const pickOf = (row: LiveRow) => ({ markdown: row.text, rows: [{ id: row.id, text: row.text }] });

  test('turned on mid-reply: the reply on screen is history, said by nobody, at the turn’s end either (its plain text is never read)', () => {
    const reader = createLiveReader();
    const onScreen = ferret('Plain text first.\n\n<voice>Old line.</voice>\n\nMore plain text.');
    // The first look finds the reply under way: nothing is said now…
    expect(reader.observe([ask, onScreen], LIVE).lines).toEqual([]);
    // …and the turn's end reading, which used to say the whole reply, owes nothing of it.
    expect(reader.unsaid(pickOf(onScreen))).toBe('');
  });

  test('the next new block of that very reply IS spoken, once, and only it is owed at the end', () => {
    const reader = createLiveReader();
    const onScreen = ferret('Plain text first.\n\n<voice>Old line.</voice>\n\nMore plain text.');
    reader.observe([ask, onScreen], LIVE);
    const grown = ferret(`${onScreen.text}\n\n<voice>New line.</voice>`);
    expect(reader.observe([ask, grown], LIVE).lines).toEqual([{ id: 'a1#1', text: 'New line.', kind: 'first' }]);
    reader.accepted('a1#1')('played');
    expect(reader.unsaid(pickOf(grown))).toBe('');
    // A line that failed is still owed, and only that one, as a voice block (never the old line or the plain text).
    const failing = createLiveReader();
    failing.observe([ask, onScreen], LIVE);
    failing.observe([ask, grown], LIVE);
    failing.accepted('a1#1')('failed');
    expect(failing.unsaid(pickOf(grown))).toBe('<voice>New line.</voice>');
  });

  test('a draft on screen when it was turned on is history; a new block closed in it afterwards, or in the transcript that covers it, is spoken once', () => {
    const reader = createLiveReader();
    const draft = (text: string): LiveRow => ({ id: 'draft:d1', kind: 'assistant', text });
    reader.observe([ask, draft('<voice>Old one.</voice>\n\n<voice>Half a sen')], LIVE);
    expect(
      reader.observe([ask, draft('<voice>Old one.</voice>\n\n<voice>Half a sentence.</voice>')], LIVE).lines,
    ).toEqual([{ id: 'draft:d1#1', text: 'Half a sentence.', kind: 'first' }]);
    const landed: LiveRow = {
      id: 'a9',
      speechId: 'draft:d1',
      kind: 'assistant',
      landed: true,
      text: '<voice>Old one.</voice>\n\n<voice>Half a sentence.</voice>\n\n<voice>Tail never closed',
    };
    expect(reader.observe([ask, landed], LIVE).lines).toEqual([
      { id: 'draft:d1#2', text: 'Tail never closed', kind: 'line' },
    ]);
  });

  test('a reply that began after it was turned on, with nothing said live, is read whole at its end, as before', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const fresh = ferret('Plain intro.\n\n<voice>All done.</voice>');
    reader.observe([ask, fresh], LIVE);
    reader.accepted('a1#0')('failed');
    expect(reader.unsaid(pickOf(fresh))).toBe(fresh.text);
  });
});

describe('every block is said once, as soon as it is final (review 4015, round 1)', () => {
  test('a block the transcript row left unclosed is said when the turn ends: its row is final then, with nothing after it', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const rows = [person('u0'), person('u1'), ferret('<voice>The answer, never closed.')];
    expect(reader.observe(rows, LIVE).lines).toEqual([]);
    const ended = reader.observe(rows, { ...LIVE, ended: true });
    expect(ended.lines).toEqual([{ id: 'a1#0', text: 'The answer, never closed.', kind: 'first' }]);
    reader.accepted('a1#0')('played');
    expect(reader.observe(rows, { ...LIVE, ended: true }).lines).toEqual([]);
    expect(reader.unsaid({ markdown: rows[2]?.text ?? '', rows: [{ id: 'a1', text: rows[2]?.text ?? '' }] })).toBe('');
  });

  test('voice mode turned on while the transcript reconnects: a block that closes after the switch-on is said when the daemon answers, never taken for history', () => {
    const reader = createLiveReader();
    const unconfirmed = { live: false, visible: true } as const;
    const old = [person('u0'), ferret('<voice>Old.</voice>', 'a0')];
    // The first look, whatever copy it is, is the history mark.
    expect(reader.observe(old, unconfirmed).lines).toEqual([]);
    const rows = [...old, person('u1'), ferret('<voice>New block.</voice>', 'a1')];
    expect(reader.observe(rows, unconfirmed).lines).toEqual([]);
    expect(reader.observe(rows, unconfirmed).lines).toEqual([]);
    expect(reader.observe(rows, LIVE).lines).toEqual([{ id: 'a1#0', text: 'New block.', kind: 'first' }]);
    // The old reply stays history: the end-of-turn reading owes nothing of it, and of the new one only what was not said.
    reader.accepted('a1#0')('played');
    expect(reader.unsaid({ markdown: 'x', rows: [{ id: 'a1', text: '<voice>New block.</voice>' }] })).toBe('');
    expect(reader.unsaid({ markdown: 'x', rows: [{ id: 'a0', text: '<voice>Old.</voice>' }] })).toBe('');
  });

  test("a block that closes in the same look as the person's next message is the turn before's: it is NEVER said (the person's message stops it)", () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const ask = person('u1');
    expect(
      reader.observe([person('u0'), ask, ferret('<voice>Part one.</voice>\n\n<voice>Final bit')], LIVE).lines,
    ).toEqual([{ id: 'a1#0', text: 'Part one.', kind: 'first' }]);
    const closed = ferret('<voice>Part one.</voice>\n\n<voice>Final bit.</voice>');
    const looked = reader.observe([person('u0'), ask, closed, person('u2')], LIVE);
    expect(looked.lines).toEqual([]);
    expect(looked.newTurn).toBe(true);

    // A whole reply that arrives together with the next message is not said either; the new turn's first line is first again.
    const fresh = createLiveReader();
    fresh.observe([person('u0')], LIVE);
    const both = fresh.observe(
      [person('u0'), ask, ferret('<voice>All of it.</voice>'), person('u2'), ferret('<voice>Next.</voice>', 'a2')],
      LIVE,
    );
    expect(both.lines).toEqual([{ id: 'a2#0', text: 'Next.', kind: 'first' }]);
    expect(both.newTurn).toBe(true);
  });

  test("a reply the person's bare stop began is never said, and what closed with it is not said either", () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const ask = person('u1');
    reader.observe([person('u0'), ask, ferret('<voice>Part one.</voice>\n\n<voice>Final bit')], LIVE);
    const looked = reader.observe(
      [
        person('u0'),
        ask,
        ferret('<voice>Part one.</voice>\n\n<voice>Final bit.</voice>'),
        person('u2', formatCutOnlyTurn('[cut after: "Almost"]')),
      ],
      LIVE,
    );
    expect(looked.lines).toEqual([]);
  });
});

describe('only the newest message speaks (owner 2026-12-24)', () => {
  const ask = person('u1');
  const one = ferret('<voice>On it.</voice>');

  test('several voice blocks of the SAME message are all said, in order, and say nothing of a newer message', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    expect(reader.observe([person('u0'), ask, one], LIVE).newer).toBeUndefined();
    const grown = ferret('<voice>On it.</voice>\n\n<voice>Checking.</voice>');
    const looked = reader.observe([person('u0'), ask, grown], LIVE);
    expect(looked.lines).toEqual([{ id: 'a1#1', text: 'Checking.', kind: 'line' }]);
    expect(looked.newer).toBeUndefined();
  });

  test('the first closed voice line of a NEWER message says `newer`: whatever the voice had of the older message stops', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    reader.observe([person('u0'), ask, one], LIVE);
    const looked = reader.observe([person('u0'), ask, one, tool(), ferret('<voice>Found it.</voice>', 'a2')], LIVE);
    expect(looked.newer).toBe(true);
    expect(looked.lines).toEqual([{ id: 'a2#0', text: 'Found it.', kind: 'line' }]);
    // Its second block is the same message: no second stop.
    const more = ferret('<voice>Found it.</voice>\n\n<voice>Fixed.</voice>', 'a2');
    const again = reader.observe([person('u0'), ask, one, tool(), more], LIVE);
    expect(again.newer).toBeUndefined();
    expect(again.lines).toEqual([{ id: 'a2#1', text: 'Fixed.', kind: 'line' }]);
  });

  test('a newer message with NO voice line stops nothing', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    reader.observe([person('u0'), ask, one], LIVE);
    const plain = ferret('Just plain words.', 'a2');
    const looked = reader.observe([person('u0'), ask, one, plain], LIVE);
    expect(looked.newer).toBeUndefined();
    expect(looked.lines).toEqual([]);
    // The message after it that DOES have one is newer than the one that spoke.
    expect(reader.observe([person('u0'), ask, one, plain, ferret('<voice>Done.</voice>', 'a3')], LIVE).newer).toBe(
      true,
    );
  });

  test('two messages that close in one look: only the newest is offered, the older is never said now or later', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const rows = [person('u0'), ask, one, ferret('<voice>Newest.</voice>', 'a2')];
    const looked = reader.observe(rows, LIVE);
    expect(looked.lines).toEqual([{ id: 'a2#0', text: 'Newest.', kind: 'first' }]);
    expect(looked.newer).toBeUndefined();
    expect(reader.observe(rows, LIVE).lines).toEqual([]);
  });

  test('the end-of-turn reading covers only the newest message, and never an older one once a newer one has spoken', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    reader.observe([person('u0'), ask, one], LIVE);
    reader.accepted('a1#0')('failed');
    const two = ferret('<voice>Found it.</voice>', 'a2');
    reader.observe([person('u0'), ask, one, two], LIVE);
    reader.accepted('a2#0')('played');
    const pickBoth = {
      markdown: 'x',
      rows: [
        { id: 'a1', text: one.text },
        { id: 'a2', text: two.text },
      ],
    };
    expect(reader.unsaid(pickBoth)).toBe('');
    // A late pick of only the older message (a failure that is told afterwards) says nothing either.
    expect(reader.unsaid({ markdown: 'x', rows: [{ id: 'a1', text: one.text }] })).toBe('');
  });

  test('nothing of the newest was said: only it is read, as its own voice lines', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const two = ferret('<voice>Found it.</voice>\n\n<voice>Fixed.</voice>', 'a2');
    const pickBoth = {
      markdown: 'x',
      rows: [
        { id: 'a1', text: one.text },
        { id: 'a2', text: two.text },
      ],
    };
    expect(reader.unsaid(pickBoth)).toBe('<voice>Found it.</voice>\n\n<voice>Fixed.</voice>');
  });
});

describe('barge-in memory (review 4015, round 2)', () => {
  test('a cut stays in force when the old block closes in the update that carries the next message: the cut block is never said', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    const ask = person('u1');
    expect(reader.observe([person('u0'), ask, ferret('<voice>Part one.</voice>')], LIVE).lines).toEqual([
      { id: 'a1#0', text: 'Part one.', kind: 'first' },
    ]);
    // The person talks over the voice: the rest of this turn is never said.
    reader.cut();
    const closed = ferret('<voice>Part one.</voice>\n\n<voice>The block the person cut off.</voice>');
    const looked = reader.observe([person('u0'), ask, closed, person('u2')], LIVE);
    expect(looked.lines).toEqual([]);
    // The next turn starts clean: its own blocks are said.
    const next = reader.observe(
      [person('u0'), ask, closed, person('u2'), ferret('<voice>A new answer.</voice>', 'a2')],
      LIVE,
    );
    expect(next.lines).toEqual([{ id: 'a2#0', text: 'A new answer.', kind: 'first' }]);
  });

  test('an unclosed finished reply seen in a cached copy is not said again when an identical authoritative copy arrives', () => {
    const reader = createLiveReader();
    const rows = [person('u0'), person('u1'), { ...ferret('<voice>Done, but never closed.'), landed: true as const }];
    expect(reader.observe(rows, { live: false, visible: true }).lines).toEqual([]);
    expect(reader.observe(rows, LIVE).lines).toEqual([]);
    expect(reader.observe(rows, { ...LIVE, ended: true }).lines).toEqual([]);
  });
});

const closedLinesOf = (text: string, final: boolean): readonly string[] =>
  splitVoice(text, { final }).flatMap(piece => (piece.kind === 'voice' && !piece.open ? [piece.text] : []));

describe('a message that is not the person’s stops nothing (castiel 2026-12-26, B1)', () => {
  const ask = person('u1');
  const answer = ferret('<voice>On it.</voice>\n\n<voice>Checking.</voice>');
  // Ferretry's own words and a hand-off pointer come as user rows with no sending ferret: a call's rows carry no send to say whose they are.
  const notices = {
    'an attention check': '[attention check] You ended the turn without a card.',
    'a board notice': '[board] &F12 was moved to Review.',
    'a hand-off pointer':
      'Read the queued message file at /home/x/.ferretry/state/sessions/s1/channel/queued-aaa.md completely now, then follow every instruction inside it.',
    'a turn pointer':
      'Read the file /home/x/.ferretry/state/sessions/s1/turns/turn-002.md now, then carefully follow every instruction inside it. This is your complete task for this turn.',
    'a cut note alone': '[cut after: "check the"]',
    'a ferret’s message': '[message from ferret lori (session s9)] hello',
    'a guest’s message': '[message from a guest, a phone — not from the owner]\n> stop',
  } as const;

  for (const [name, text] of Object.entries(notices))
    test(`${name} over an answer being said: no new turn, the answer goes on to its end, nothing is lost or said twice`, () => {
      const reader = createLiveReader();
      reader.observe([person('u0')], LIVE);
      const first = reader.observe([person('u0'), ask, ferret('<voice>On it.</voice>')], LIVE);
      expect(first.lines.map(line => line.text)).toEqual(['On it.']);
      const notice: LiveRow = { id: 'n1', kind: 'user', text };
      const during = reader.observe([person('u0'), ask, ferret('<voice>On it.</voice>'), notice], LIVE);
      expect(during.newTurn).toBeUndefined();
      expect(during.lines).toEqual([]);
      const later = reader.observe([person('u0'), ask, answer, notice], LIVE);
      expect(later.newTurn).toBeUndefined();
      expect(later.lines).toEqual([{ id: 'a1#1', text: 'Checking.', kind: 'line' }]);
      // The turn's end reads what was not said, once, and it is the answer's (the notice did not take its place).
      reader.accepted('a1#0')('played');
      reader.accepted('a1#1')('played');
      expect(reader.unsaid({ markdown: answer.text, rows: [{ id: 'a1', text: answer.text }] })).toBe('');
    });

  test('the person’s own message, typed or spoken, still begins a new turn', () => {
    for (const text of ['(voice) stop that', 'Yes.', 'check the build [cut after: "on it"]']) {
      const reader = createLiveReader();
      reader.observe([person('u0')], LIVE);
      reader.observe([person('u0'), ask, ferret('<voice>On it.</voice>')], LIVE);
      const looked = reader.observe(
        [person('u0'), ask, ferret('<voice>On it.</voice>'), { id: 'u2', kind: 'user', text }],
        LIVE,
      );
      expect(looked.newTurn).toBe(true);
    }
  });

  test('the Tail host: a notice record is no turn start, a person’s record is', () => {
    const tail = createTailReader(closedLinesOf);
    tail.record({ recordId: 'u1', kind: 'user', text: 'check the build' });
    tail.record({ recordId: 'a1', kind: 'assistant-text', text: '<voice>On it.</voice>\n\n<voice>Checking.</voice>' });
    const notice = tail.record({ recordId: 'u2', kind: 'user', text: '[attention check] Close the card.' });
    expect(notice.newTurn).toBeUndefined();
    expect(notice.lines).toEqual([]);
    expect(tail.record({ recordId: 'u3', kind: 'user', text: 'Yes.' }).newTurn).toBe(true);
  });
});

describe('Speak progress off: an answer that arrives with a later tool call is said at the end, once (castiel 2026-12-26, B1)', () => {
  const QUIET = { live: true, visible: true, quiet: true } as const;
  const ask = person('u1');

  test('[tool, answer + tool in one look, end]: nothing live, then said once at the end', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], QUIET);
    reader.observe([person('u0'), ask, tool('t1')], QUIET);
    const answer = ferret('<voice>It is done.</voice>', 'a1');
    const rows = [person('u0'), ask, tool('t1'), answer, tool('t2')];
    const looked = reader.observe(rows, QUIET);
    expect(looked.lines).toEqual([]);
    expect(looked.progress).toEqual(['a1#0']);
    const pick = { markdown: answer.text, rows: [{ id: 'a1', text: answer.text }] };
    expect(reader.unsaid(pick)).toBe('<voice>It is done.</voice>');
    // Said once: a second ask (the reading restarted) finds nothing owed.
    expect(reader.unsaid(pick)).toBe('');
  });

  test('the opener is never left out, and narration before a later answer is not read at the end (the answer is the newest)', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], QUIET);
    const opener = ferret('<voice>On it.</voice>', 'a1');
    expect(reader.observe([person('u0'), ask, opener], QUIET).lines.map(line => line.text)).toEqual(['On it.']);
    const narration = ferret('<voice>Reading the file.</voice>', 'a2');
    const withTool = [person('u0'), ask, opener, narration, tool('t1')];
    expect(reader.observe(withTool, QUIET).lines).toEqual([]);
    const final = ferret('<voice>All done.</voice>', 'a3');
    const looked = reader.observe([...withTool, final], QUIET);
    expect(looked.lines.map(line => line.text)).toEqual(['All done.']);
    reader.accepted('a3#0')('played');
    const pick = { markdown: final.text, rows: [{ id: 'a3', text: final.text }] };
    expect(reader.unsaid(pick)).toBe('');
  });

  test('a newer message that is left out entirely is no speaker: the older message that spoke stays the newest, nothing stops', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], QUIET);
    const first = ferret('<voice>On it.</voice>', 'a1');
    reader.observe([person('u0'), ask, first], QUIET);
    reader.accepted('a1#0')('played');
    const later = ferret('<voice>Reading the file.</voice>', 'a2');
    const looked = reader.observe([person('u0'), ask, first, tool('t1'), later, tool('t2')], QUIET);
    expect(looked.lines).toEqual([]);
    expect(looked.newer).toBeUndefined();
    // A message after it that does speak is `newer` than the one that spoke (the first), exactly once.
    const final = ferret('<voice>All done.</voice>', 'a3');
    const done = reader.observe([person('u0'), ask, first, tool('t1'), later, tool('t2'), final], QUIET);
    expect(done.newer).toBe(true);
  });
});

describe('how long a stop lasts: to the next user row of ANY kind (castiel 2026-12-26, second round)', () => {
  const ask = person('u1');
  const pointer: LiveRow = {
    id: 'p1',
    kind: 'user',
    text: 'Read the queued message file at /home/x/.ferretry/state/sessions/s1/channel/queued-aaa.md completely now, then follow every instruction inside it.',
  };
  const check: LiveRow = { id: 'n1', kind: 'user', text: '[attention check] Close the card.' };
  const two = ferret('<voice>On it.</voice>\n\n<voice>Checking.</voice>');
  const start = (): ReturnType<typeof createLiveReader> => {
    const reader = createLiveReader();
    reader.observe([person('u0')], LIVE);
    reader.observe([person('u0'), ask, ferret('<voice>On it.</voice>')], LIVE);
    return reader;
  };

  test('row 1: a cut, then a pointer row (his long message by file), then an answer: the answer is spoken', () => {
    const reader = start();
    reader.cut();
    const rows = [person('u0'), ask, ferret('<voice>On it.</voice>'), pointer];
    expect(reader.observe(rows, LIVE).lines).toEqual([]);
    const looked = reader.observe([...rows, ferret('<voice>Here is the answer.</voice>', 'a2')], LIVE);
    expect(looked.lines).toEqual([{ id: 'a2#0', text: 'Here is the answer.', kind: 'line' }]);
    expect(looked.newTurn).toBeUndefined();
  });

  test('row 2: a cut, then an attention check, and a late block of the OLD message is silent, also at the turn’s end; a new message after the check is spoken', () => {
    const reader = start();
    reader.cut();
    const rows = [person('u0'), ask, two, check];
    expect(reader.observe(rows, LIVE).lines).toEqual([]);
    expect(reader.unsaid({ markdown: two.text, rows: [{ id: 'a1', text: two.text }] })).toBe('');
    const looked = reader.observe([...rows, ferret('<voice>New answer.</voice>', 'a2')], LIVE);
    expect(looked.lines.map(line => line.text)).toEqual(['New answer.']);
    // The old message stays barred even if its text grows again.
    const grown = ferret('<voice>On it.</voice>\n\n<voice>Checking.</voice>\n\n<voice>Done.</voice>');
    expect(
      reader.observe([person('u0'), ask, grown, check, ferret('<voice>New answer.</voice>', 'a2')], LIVE).lines,
    ).toEqual([]);
  });

  test('row 3: two blocks in one message, `sent` after the first, the second closes: silent, also at the end; then his row and a new answer are spoken', () => {
    const reader = start();
    reader.retire();
    expect(reader.observe([person('u0'), ask, two], LIVE).lines).toEqual([]);
    expect(reader.unsaid({ markdown: two.text, rows: [{ id: 'a1', text: two.text }] })).toBe('');
    const rows = [person('u0'), ask, two, person('u2', 'Yes.'), ferret('<voice>New answer.</voice>', 'a2')];
    const looked = reader.observe(rows, LIVE);
    expect(looked.newTurn).toBe(true);
    expect(looked.lines.map(line => line.text)).toEqual(['New answer.']);
  });

  test('row 4: his row first, `sent` after it, then the answer: spoken (no speaker in the new turn yet, so nothing is marked)', () => {
    const reader = start();
    const rows = [person('u0'), ask, ferret('<voice>On it.</voice>'), person('u2', 'Yes.')];
    expect(reader.observe(rows, { ...LIVE, now: 60_000 }).newTurn).toBe(true);
    expect(reader.retire(60_400)).toBe(false);
    const looked = reader.observe([...rows, ferret('<voice>New answer.</voice>', 'a2')], LIVE);
    expect(looked.lines.map(line => line.text)).toEqual(['New answer.']);
  });

  test('a cut with nothing after it silences the rest of the turn, and the next turn (his row) starts clean as before', () => {
    const reader = start();
    reader.cut();
    expect(reader.observe([person('u0'), ask, two], LIVE).lines).toEqual([]);
    const rows = [person('u0'), ask, two, person('u2', 'Yes.'), ferret('<voice>Next.</voice>', 'a2')];
    expect(reader.observe(rows, LIVE).lines.map(line => line.text)).toEqual(['Next.']);
  });
});

describe('a turn that ends as sent, sound or no sound (jazmyn 2026-12-26, rows 5 and 6)', () => {
  const ask = person('u1');
  const two = ferret('<voice>On it.</voice>\n\n<voice>Checking.</voice>');
  const at = (now: number) => ({ ...LIVE, now }) as const;

  test('row 5: a line handed over, no sound yet, sent: the old answer is marked (nothing more of it is ever said); then his row and a new answer are spoken', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], at(1_000));
    expect(reader.observe([person('u0'), ask, ferret('<voice>On it.</voice>')], at(2_000)).lines).toHaveLength(1);
    // The row of an older, typed message is long past: it is nobody's pair.
    expect(reader.retire(60_000)).toBe(true);
    expect(reader.observe([person('u0'), ask, two], at(60_100)).lines).toEqual([]);
    const rows = [person('u0'), ask, two, person('u2', 'Yes.'), ferret('<voice>New answer.</voice>', 'a2')];
    const looked = reader.observe(rows, at(61_000));
    expect(looked.newTurn).toBe(true);
    expect(looked.lines.map(line => line.text)).toEqual(['New answer.']);
  });

  test('row 6: his row and the first line of the new answer are there, then sent arrives: nothing is marked and the new line is spoken', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], at(1_000));
    reader.observe([person('u0'), ask, ferret('<voice>On it.</voice>')], at(2_000));
    const rows = [person('u0'), ask, ferret('<voice>On it.</voice>'), person('u2', 'Yes.')];
    reader.observe(rows, at(60_000));
    const looked = reader.observe([...rows, ferret('<voice>New answer.</voice>', 'a2')], at(60_500));
    expect(looked.lines.map(line => line.text)).toEqual(['New answer.']);
    expect(reader.retire(61_000)).toBe(false);
    // Its second block is still said.
    const grown = ferret('<voice>New answer.</voice>\n\n<voice>And more.</voice>', 'a2');
    expect(reader.observe([...rows, grown], at(61_500)).lines.map(line => line.text)).toEqual(['And more.']);
  });

  test('a sent turn whose row arrives AFTER it is not counted twice: the next sent turn (row first) is still told apart', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], at(1_000));
    reader.observe([person('u0'), ask, ferret('<voice>On it.</voice>')], at(2_000));
    expect(reader.retire(60_000)).toBe(true);
    const rows1 = [person('u0'), ask, ferret('<voice>On it.</voice>'), person('u2', 'Yes.')];
    reader.observe(rows1, at(60_800));
    // The second sent turn: its row comes first this time.
    const rows2 = [...rows1, ferret('<voice>Answer.</voice>', 'a2'), person('u3', 'Thanks.')];
    reader.observe(rows2, at(90_000));
    expect(reader.retire(90_300)).toBe(false);
  });

  test('a typed message long ago pairs with nothing: a later sent turn still ends the answer', () => {
    const reader = createLiveReader();
    reader.observe([person('u0')], at(1_000));
    reader.observe([person('u0'), ask, ferret('<voice>On it.</voice>')], at(2_000));
    expect(reader.retire(1_000_000)).toBe(true);
  });
});

describe('a long message goes by file: its pointer row pairs with the sent turn like his own row (castiel 2026-12-26, rows 7 and 8)', () => {
  const ask = person('u1');
  const pointer: LiveRow = {
    id: 'p1',
    kind: 'user',
    text: 'Read the queued message file at /home/x/.ferretry/state/sessions/s1/channel/queued-aaa.md completely now, then follow every instruction inside it.',
  };
  const at = (now: number) => ({ ...LIVE, now }) as const;
  const start = (): ReturnType<typeof createLiveReader> => {
    const reader = createLiveReader();
    reader.observe([person('u0')], at(1_000));
    reader.observe([person('u0'), ask, ferret('<voice>On it.</voice>')], at(2_000));
    return reader;
  };
  const before = [person('u0'), ask, ferret('<voice>On it.</voice>')];

  test('row 7: a pointer row, `sent` 400 ms after it, then the answer: spoken', () => {
    const reader = start();
    reader.observe([...before, pointer], at(60_000));
    // The pointer hushed nothing by itself: the old answer in hand is hushed (true), and the answer to the pointer is the new one.
    expect(reader.retire(60_400)).toBe(true);
    const looked = reader.observe([...before, pointer, ferret('<voice>The answer.</voice>', 'a2')], at(61_000));
    expect(looked.lines.map(line => line.text)).toEqual(['The answer.']);
    expect(looked.newTurn).toBeUndefined();
  });

  test('row 8: `sent` first, the pointer 400 ms later, then the answer: spoken', () => {
    const reader = start();
    expect(reader.retire(60_000)).toBe(true);
    reader.observe([...before, pointer], at(60_400));
    const looked = reader.observe([...before, pointer, ferret('<voice>The answer.</voice>', 'a2')], at(61_000));
    expect(looked.lines.map(line => line.text)).toEqual(['The answer.']);
    // Its pointer paired with that sent turn: a later short word is told apart again.
    expect(reader.retire(90_000)).toBe(true);
  });

  test('row 9: a line of the old answer handed over, a pointer row, `sent`: the old answer is hushed and never offered again, also not at the end; the new answer is spoken', () => {
    const reader = start();
    const old = ferret('<voice>On it.</voice>\n\n<voice>Checking.</voice>');
    reader.observe([...before.slice(0, 2), old, pointer], at(60_000));
    expect(reader.retire(60_400)).toBe(true);
    // Nothing of the old message is offered or read at the end.
    const grown = ferret('<voice>On it.</voice>\n\n<voice>Checking.</voice>\n\n<voice>More.</voice>');
    expect(reader.observe([...before.slice(0, 2), grown, pointer], at(60_500)).lines).toEqual([]);
    expect(reader.unsaid({ markdown: grown.text, rows: [{ id: 'a1', text: grown.text }] })).toBe('');
    const looked = reader.observe(
      [...before.slice(0, 2), grown, pointer, ferret('<voice>The answer.</voice>', 'a2')],
      at(61_000),
    );
    expect(looked.lines.map(line => line.text)).toEqual(['The answer.']);
  });

  test('row 10: a pointer row, the first line of the new answer handed over, then `sent`: nothing is hushed and its second block is spoken too', () => {
    const reader = start();
    const rows = [...before, pointer];
    reader.observe(rows, at(60_000));
    const answer = ferret('<voice>The answer.</voice>', 'a2');
    expect(reader.observe([...rows, answer], at(60_200)).lines.map(line => line.text)).toEqual(['The answer.']);
    expect(reader.retire(60_400)).toBe(false);
    const grown = ferret('<voice>The answer.</voice>\n\n<voice>And more.</voice>', 'a2');
    expect(reader.observe([...rows, grown], at(60_600)).lines.map(line => line.text)).toEqual(['And more.']);
  });

  test('a pointer that was already on the page at the first look is history and pairs with nothing', () => {
    const reader = createLiveReader();
    reader.observe([person('u0'), pointer], at(1_000));
    reader.observe([person('u0'), pointer, ferret('<voice>On it.</voice>')], at(2_000));
    expect(reader.retire(2_500)).toBe(true);
  });
});
