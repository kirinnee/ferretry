import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import { buildSnapshot } from '@ferretry/kernel/host';
import { splitVoice } from '@ferretry/plugin-conversation/contract';
import manifest from '../../manifest.ts';

/**
 * The words a lead ferret reads about voice mode (`instructions/voice.md`): pinned exactly so a change shows in review,
 * and checked against the `<voice>` grammar they teach (Conversation's `contract/voice-tag.ts`: closed segments, lower
 * case, never inside code), so the teaching cannot drift from what the page draws and the voice says.
 */
const PACKAGE = join(import.meta.dir, '../..');
const read = (path: string): string | undefined => readFileSync(join(PACKAGE, path), 'utf8');
const TEXT = read('instructions/voice.md')?.trim() ?? '';

describe('the Voice instruction', () => {
  test('says exactly this', () => {
    expect(TEXT).toBe(
      'Voice: a message that starts with `(voice)` was spoken aloud. The person only listens and is not looking at the screen: they hear only your `<voice>…</voice>` lines. A message that starts with `(voice mode on)` switches this on. Never open with a bare acknowledgement like "OK" or "Sure". Before any tool, send one short message with real content: `<voice>one short line</voice>` saying what you will do and about how long, like "I will check the sign-in code and the tests, give me a minute". If the ask is unclear, ask one short question there instead and wait. Then work in silence and give the answer as its own message: `<voice>up to 6 plain sentences</voice>`. No tool needed: just answer. Never filler. Never wait for speech to finish. Inside the tags: no code, tables, long lists, paths or IDs; keep lines short. When you point at something on screen, say it is put in our chat. Close every line in the same paragraph, never inside code. Text outside the tags is shown, not spoken. After `(voice mode off)` voice mode is gone: stop writing `<voice>` lines and answer in normal text. If a message begins with `[cut after: "…"]`, the person cut your reply off after those words: do not repeat what they heard.',
    );
  });

  test('V1: teaches each rule of voice mode, in the order a ferret meets them', () => {
    const rules = [
      'was spoken aloud',
      'is not looking at the screen',
      'message that starts with `(voice mode on)` switches this on',
      'Never open with a bare acknowledgement like "OK" or "Sure"',
      'Before any tool, send one short message with real content',
      'saying what you will do and about how long',
      'If the ask is unclear, ask one short question there instead and wait',
      'Then work in silence and give the answer as its own message',
      'up to 6 plain sentences',
      'No tool needed: just answer',
      'Never filler',
      'Never wait for speech to finish',
      'no code, tables, long lists, paths or IDs',
      'say it is put in our chat',
      'After `(voice mode off)` voice mode is gone',
      'stop writing `<voice>` lines and answer in normal text',
      'If a message begins with `[cut after: "…"]`',
      'do not repeat what they heard',
    ];
    let at = -1;
    for (const rule of rules) {
      const found = TEXT.indexOf(rule);
      expect(found).toBeGreaterThan(at);
      at = found;
    }
  });

  test('V2: never opens with a bare acknowledgement, and gives no example of one', () => {
    expect(TEXT).toContain('Never open with a bare acknowledgement');
    expect(TEXT).not.toContain('say nothing before you start');
    expect(TEXT).not.toContain('Sure, checking');
    expect(TEXT).not.toContain('very first output');
    expect(TEXT).not.toContain('before you call any tool');
  });

  test('is one paragraph, short enough to read every turn, with nothing `printf` would eat', () => {
    expect(TEXT).not.toContain('\n');
    expect(TEXT.length).toBeLessThan(1_300);
    expect(TEXT).not.toMatch(/['%]/u);
  });

  test("is Voice's own, declared once for a lead on every harness (a helper never talks to the person)", () => {
    expect(manifest.instructions?.filter(entry => entry.id === 'voice')).toHaveLength(1);
    expect(manifest.instructions?.find(entry => entry.id === 'voice')).toEqual({
      id: 'voice',
      text: 'instructions/voice.md',
      when: { role: 'lead' },
    });
  });

  test('the real snapshot built from this manifest and the real file carries it', () => {
    const snapshot = buildSnapshot([manifest], [], (plugin, path) => (plugin === 'voice' ? read(path) : undefined));
    const entry = snapshot.instructions.find(each => each.id === 'voice');
    expect(String(entry?.plugin)).toBe('voice');
    expect(entry?.when).toEqual({ role: 'lead' });
    expect(entry?.text.trim()).toBe(TEXT);
  });
});

describe('the Voice instruction teaches the grammar the page reads', () => {
  const examples = [...TEXT.matchAll(/`(<voice>[^`]*<\/voice>)`/gu)].map(match => match[1] ?? '');

  test('names the tag three times in code, and the prompt itself is no spoken reply', () => {
    expect(examples).toHaveLength(3);
    expect(splitVoice(TEXT).filter(piece => piece.kind === 'voice')).toEqual([]);
  });

  test('each closed example is exactly one finished spoken line', () => {
    for (const example of examples.slice(1)) {
      const lines = splitVoice(example).filter(piece => piece.kind === 'voice');
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({ kind: 'voice', open: false });
    }
  });

  test('a reply that follows it (a line first, work, a line last) has two spoken lines', () => {
    const reply = '<voice>Let me check.</voice>\n\nI ran the tests; all pass.\n\n<voice>All tests pass.</voice>';
    expect(
      splitVoice(reply)
        .filter(piece => piece.kind === 'voice')
        .map(piece => [piece.text, piece.open]),
    ).toEqual([
      ['Let me check.', false],
      ['All tests pass.', false],
    ]);
  });

  test('a line that runs across paragraphs is one spoken line; one that sits in code is not spoken', () => {
    expect(
      splitVoice('<voice>First half.\n\nsecond half.</voice>').flatMap(piece =>
        piece.kind === 'voice' ? [piece.text] : [],
      ),
    ).toEqual(['First half. second half.']);
    expect(splitVoice('```\n<voice>Quoted.</voice>\n```').filter(piece => piece.kind === 'voice')).toEqual([]);
  });
});
