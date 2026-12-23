import { describe, expect, test } from 'bun:test';
import type { ModelMessage } from '../../../contract/index.ts';
import { withoutPictures } from '../../../agent/core/handoff.ts';
import {
  adoptEdit,
  afterSave,
  estimateTokens,
  freshTranscript,
  parseTranscript,
  restoreLastGood,
  serializeTranscript,
  sha256Hex,
  textSize,
  withNote,
  messageDigest,
  oversizeNote,
  resumeTail,
  roughTokens,
} from '../../../agent/modes/free/lib/transcript.ts';

const user = (text: string): ModelMessage => ({ role: 'user', content: text });
const items = [user('one'), user('two'), user('three')];

describe('transcript.json bytes', () => {
  test('{"messages": [...]}, one-space indent, trailing newline', () => {
    expect(serializeTranscript([user('a')])).toBe(
      '{\n "messages": [\n  {\n   "role": "user",\n   "content": "a"\n  }\n ]\n}\n',
    );
  });

  const one = { role: 'user', content: 'a' };
  test('parse takes the object form, the older "items" key and a bare list', () => {
    expect(parseTranscript(JSON.stringify({ messages: [one] }))).toEqual({ ok: true, items: [one as never] });
    expect(parseTranscript(JSON.stringify({ items: [one] }))).toEqual({ ok: true, items: [one as never] });
    expect(parseTranscript(JSON.stringify([one]))).toEqual({ ok: true, items: [one as never] });
  });

  test('and refuses anything else with a reason that names the message', () => {
    expect(parseTranscript('{"messages":[1]}')).toEqual({
      ok: false,
      reason: 'messages[0] is not a message (role user, assistant or tool)',
    });
    expect(parseTranscript(JSON.stringify({ messages: [one, { role: 'tool', callId: 'c' }] }))).toMatchObject({
      ok: false,
      reason: expect.stringContaining('messages[1]'),
    });
    expect(parseTranscript('{"messages":"no"}')).toMatchObject({ ok: false });
    expect(parseTranscript('{"other":1}')).toMatchObject({ ok: false });
    expect(parseTranscript('{oops')).toMatchObject({ ok: false });
  });
});

describe('adopting an edit (agent.py:1007-1040)', () => {
  const written = freshTranscript(items);
  const saved = serializeTranscript(items);

  test('an unchanged file changes nothing', () => {
    const r = adoptEdit(written, saved);
    expect(r.state).toBe(written);
    expect(r.edit).toBeUndefined();
  });

  test('an edited file replaces the history and says how many items, before and after', () => {
    const edited = serializeTranscript([items[0] as never, items[2] as never]);
    const r = adoptEdit(written, edited);
    expect(r.state.items).toEqual([items[0] as never, items[2] as never]);
    expect(r.state.editedPending).toBe(true);
    expect(r.state.edits).toBe(1);
    expect(r.state.notes).toEqual(['[harness] loaded your edited transcript.json (3 -> 2 items).']);
    expect(r.state.sha).toBe(sha256Hex(edited));
    expect(r.edit).toEqual({ before: 3, after: 2, tail: 0, bytesAfter: Buffer.byteLength(edited) });
  });

  test('items appended since the file was written stay, after the edited ones, and the note counts them', () => {
    const mid = { ...written, items: [...items, user('model output'), user('tool result')] };
    const edited = serializeTranscript([items[0] as never]);
    const r = adoptEdit(mid, edited);
    expect(r.state.items).toEqual([items[0] as never, user('model output'), user('tool result')]);
    expect(r.state.notes[0]).toBe(
      '[harness] loaded your edited transcript.json (3 -> 1 items; the 2 items of the current turn were appended after them).',
    );
    expect(r.edit?.tail).toBe(2);
  });

  test('a file that cannot be read keeps the history, notes why, and is not read again until it changes', () => {
    const r = adoptEdit(written, '{"messages": [');
    expect(r.state.items).toEqual(items);
    expect(r.state.editedPending).toBe(false);
    expect(r.state.notes[0]).toStartWith('[harness] transcript.json was edited but could not be loaded (');
    expect(r.state.notes[0]).toEndWith('); the previous transcript is used.');
    expect(adoptEdit(r.state, '{"messages": [').edit).toBeUndefined();
    expect(adoptEdit(r.state, '{"messages": [').state.notes.length).toBe(1);
  });

  test('two edits in a row each count', () => {
    const first = adoptEdit(written, serializeTranscript([items[0] as never, items[1] as never])).state;
    const second = adoptEdit({ ...first, savedLen: 2 }, serializeTranscript([items[0] as never])).state;
    expect(second.edits).toBe(2);
    expect(second.items).toEqual([items[0] as never]);
  });
});

describe('saving and restoring', () => {
  test('afterSave records the new length and hash', () => {
    const s = afterSave({ ...freshTranscript(items), items: [...items, user('four')] }, 'bytes');
    expect(s.savedLen).toBe(4);
    expect(s.sha).toBe(sha256Hex('bytes'));
  });

  test('restoring the last good history clears the pending edit and tells the model what the API said', () => {
    const edited = { ...freshTranscript([items[0] as never]), editedPending: true };
    const r = restoreLastGood(edited, items, 'HTTP 400', `bad request ${'x'.repeat(3000)}`);
    expect(r.items).toEqual(items);
    expect(r.editedPending).toBe(false);
    expect(r.notes[0]).toStartWith(
      '[harness] the API rejected your edited transcript (HTTP 400); the last accepted transcript was restored. Error: bad request x',
    );
    expect(r.notes[0]?.length).toBeLessThan(1700);
  });

  test('withNote appends', () => {
    expect(withNote(freshTranscript([]), 'a').notes).toEqual(['a']);
  });
});

describe('the context estimate after an edit (agent.py:390-416)', () => {
  const img = { type: 'image' as const, mediaType: 'image/png', data: 'A'.repeat(100_000) };
  const withImage: ModelMessage = { role: 'user', content: [img, { type: 'text', text: 'see' }] };

  test('images count as images, not as their base64', () => {
    expect(textSize([withImage])).toEqual({
      chars: JSON.stringify([{ role: 'user', content: [{ type: 'image' }, { type: 'text', text: 'see' }] }]).length,
      images: 1,
    });
    expect(roughTokens([withImage])).toBeLessThan(2000);
    expect(roughTokens([user('a'.repeat(400))])).toBeGreaterThanOrEqual(100);
  });

  test('the size is what JSON.stringify of the stripped value would be', () => {
    const value = [
      { a: 1, b: [true, null, 'x"y', { c: 'é', d: [] }, {}], e: undefined, type: 'text' },
      withImage,
      [undefined, 2.5],
    ];
    // the recursive version this replaced: images cut to {"type":"image"}, then JSON.stringify
    const strip = (v: unknown): unknown => {
      if (Array.isArray(v)) return v.map(strip);
      if (typeof v !== 'object' || v === null) return v;
      const record = v as Record<string, unknown>;
      if (record.type === 'image') return { type: 'image' };
      return Object.fromEntries(Object.entries(record).map(([k, x]) => [k, strip(x)]));
    };
    expect(textSize(value).chars).toBe(JSON.stringify(strip(value)).length);
    expect(textSize(value).images).toBe(1);
  });

  test('an input nested a million deep is measured without recursion', () => {
    let deep: unknown = 'x';
    for (let i = 0; i < 1_000_000; i += 1) deep = [deep];
    expect(textSize(deep)).toEqual({ chars: 2_000_000 + 3, images: 0 });
  });

  test('the note for a transcript over the load limit says how big it is', () => {
    expect(oversizeNote(20 * 1024 * 1024)).toBe(
      '[harness] transcript.json is 20.0 MB, over the 16 MB limit; not loaded, previous transcript used',
    );
  });

  test('halving the text halves the estimate', () => {
    const before = [user('a'.repeat(1000)), user('b'.repeat(1000))];
    const after = [user('a'.repeat(1000))];
    const est = estimateTokens(10_000, before, after);
    expect(est).toBeGreaterThan(4500);
    expect(est).toBeLessThan(5500);
  });

  test('nothing to scale from: null', () => {
    expect(estimateTokens(0, items, items)).toBeNull();
  });
});

describe('resuming: the loop has rebuilt its history from the journal', () => {
  const loop = [user('one'), user('two'), user('three'), user('four')];

  test('what the loop has after the anchor is what the file lacks', () => {
    expect(resumeTail(loop, messageDigest(user('three')))).toEqual([user('four')]);
    expect(resumeTail(loop, messageDigest(user('four')))).toEqual([]);
  });

  test('an anchor that appears twice is the last one', () => {
    expect(resumeTail([user('a'), user('b'), user('a'), user('c')], messageDigest(user('a')))).toEqual([user('c')]);
  });

  test('no anchor: the person’s last message is the one thing known to be new', () => {
    expect(resumeTail(loop, null)).toEqual([user('four')]);
    expect(resumeTail([user('a'), { role: 'tool', callId: 'c', text: 'o' }], null)).toEqual([]);
    expect(resumeTail([], null)).toEqual([]);
  });

  test('pictures taken out after the anchor was written do not hide it: the answer after them is kept', () => {
    const picture: ModelMessage = {
      role: 'user',
      content: [
        { type: 'text', text: 'Look.' },
        { type: 'image', mediaType: 'image/png', data: 'AAAA' },
      ],
    };
    const [bare] = withoutPictures([picture]) ?? [];
    const answer: ModelMessage = { role: 'assistant', parts: [{ type: 'text', text: 'My plan.' }] };
    expect(resumeTail([bare as ModelMessage, answer, user('go on')], messageDigest(picture))).toEqual([
      answer,
      user('go on'),
    ]);
  });

  test('an anchor the history does not have: the person’s new message is still taken', () => {
    expect(resumeTail(loop, messageDigest(user('elsewhere')))).toEqual([user('four')]);
    expect(resumeTail([user('a'), { role: 'tool', callId: 'c', text: 'o' }], messageDigest(user('b')))).toEqual([]);
  });
});
