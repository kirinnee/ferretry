/**
 * Every message to a lead is short. A text typed into Claude's box that is taller than the box (about 8 rows) is typed and never sent
 * (3 of 3 in the real wishes), so the longest message to a lead, `<task>: ` included, is 300 characters, whoever builds its parts.
 */
import { describe, expect, test } from 'bun:test';
import { HEAD_A } from '../support/rounds-facts.ts';
import { review, rig } from '../support/rounds-rig.ts';
import {
  LEAD_MESSAGE_MAX,
  clip,
  forLead,
  helpersWords,
  passWords,
  tripWords,
} from '../../daemon/lib/rounds/lead-words.ts';
import { busyToLead, startedToLead } from '../../daemon/lib/rounds/step-failing.ts';

const LONG = 'a reason that goes on and on without any end because somebody wrote a whole paragraph into it '.repeat(
  12,
);
const SHA = 'f758908d1234567890abcdef1234567890abcdef';

describe('the words to a lead are short', () => {
  test('the passed message of the example keeps the commit, the merge rule and the owner', () => {
    const text = forLead('F1', passWords({ task: 'F1', sha: SHA, moved: true, pr: null, prLinks: 0, notes: 2 }));
    expect(text).toContain('Rounds passed for F1 on f758908d.');
    expect(text).toContain('The task is built.');
    expect(text).toContain('Merge only this commit');
    expect(text).toContain("owner's yes");
    expect(text).toContain('2 small notes: fy round show F1');
    expect(text.length).toBeLessThanOrEqual(LEAD_MESSAGE_MAX);
  });

  test('the merge rule names the topic grant only while topics are on', () => {
    const input = { task: 'F1', sha: SHA, moved: true, pr: null, prLinks: 0, notes: 0 };
    expect(passWords(input)).toContain("with your topic's grant or the owner's yes");
    expect(passWords({ ...input, topics: true })).toContain("with your topic's grant or the owner's yes");
    const off = passWords({ ...input, topics: false });
    expect(off).toContain("Merge only this commit, with the owner's yes; else tell the owner.");
    expect(off).not.toMatch(/topic/iu);
  });

  test('the longest passed message (a long task, a long link, a Board refusal, notes) is at most 300 characters', () => {
    const task = 'F123456789';
    const text = forLead(
      task,
      passWords({
        task,
        sha: SHA,
        moved: false,
        reason: LONG,
        pr: `https://github.com/kirinnee/ferretry/pull/${'1'.repeat(200)}`,
        prLinks: 3,
        notes: 99,
      }),
    );
    expect(text.length).toBeLessThanOrEqual(LEAD_MESSAGE_MAX);
    expect(text).toContain('Merge only this commit');
  });

  test('a pull request address is never cut: the notes go first, then the address becomes a pointer', () => {
    const pr = 'https://github.com/an-organisation-with-a-long-name/a-repository-with-an-even-longer-name/pull/12345';
    const base = { task: 'F1', sha: SHA, moved: true, pr, prLinks: 1 } as const;
    const withNotes = passWords({ ...base, notes: 2 });
    expect(withNotes).toContain(pr);
    expect(forLead('F1', withNotes).length).toBeLessThanOrEqual(LEAD_MESSAGE_MAX);
    const tight = passWords({ ...base, task: 'F123456789', moved: false, reason: LONG, notes: 2 });
    expect(tight.includes(pr) || tight.includes('fy round show F123456789')).toBe(true);
    expect(forLead('F123456789', tight)).toBe(`F123456789: ${tight}`);
    const absurd = passWords({ ...base, pr: `${pr}/${'1'.repeat(300)}`, notes: 2 });
    expect(absurd).not.toContain('github.com');
    expect(absurd).toContain('fy round show F1');
    expect(forLead('F1', absurd).length).toBeLessThanOrEqual(LEAD_MESSAGE_MAX);
  });

  test('forLead never cuts inside an address', () => {
    const url = 'https://github.com/kirinnee/ferretry/pull/4928';
    const text = forLead('F1', `${'word '.repeat(54)}${url} and more words after it`);
    expect(text.length).toBeLessThanOrEqual(LEAD_MESSAGE_MAX);
    expect(text.includes('github.com') ? text.includes(url) : true).toBe(true);
  });

  test('the owner is never called "he" in the stopped words', () => {
    for (const stage of ['stalled', 'failed'])
      expect(tripWords({ task: 'F1', when: 'after round 2', text: 'x', stage, moved: true })).not.toMatch(
        /\b(he|his|him)\b/iu,
      );
  });

  test('every stopped message is at most 300 characters, whatever the reason and the Board said', () => {
    const cases = [
      { stage: 'stalled', moved: true },
      { stage: 'failed', moved: true },
      { stage: 'stalled', moved: false },
    ];
    for (const each of cases) {
      const text = forLead(
        'F123456789',
        tripWords({ task: 'F123456789', when: 'after round 12', text: LONG, reason: LONG, ...each }),
      );
      expect(text.length).toBeLessThanOrEqual(LEAD_MESSAGE_MAX);
      expect(text).toContain('Rounds stopped after round 12');
    }
  });

  test('the waits and starts, and any other long line, fit', () => {
    for (const cause of ['load', 'memory', 'daemon-memory', 'disk'] as const) {
      expect(forLead('F123456789', busyToLead(12, 'design-reviewer', cause)).length).toBeLessThanOrEqual(
        LEAD_MESSAGE_MAX,
      );
    }
    expect(forLead('F123456789', startedToLead(12, 'design-reviewer')).length).toBeLessThanOrEqual(LEAD_MESSAGE_MAX);
    const cut = forLead('F1', LONG);
    expect(cut.length).toBeLessThanOrEqual(LEAD_MESSAGE_MAX);
    expect(cut.endsWith('fy round show F1')).toBe(true);
  });

  test('the helpers that stop: all names when they fit, else a count, and always how to go on with one', () => {
    expect(helpersWords('F1', ['oak', 'elm'])).toContain('stop too: oak, elm. ');
    for (const count of [1, 9, 60])
      for (const name of ['oak', 'a-long-name-of-a-helper', 'x'.repeat(200)]) {
        const text = helpersWords('F123456789', Array<string>(count).fill(name));
        expect(forLead('F123456789', text)).toBe(`F123456789: ${text}`);
        expect(text).toContain('fy resume <name>');
        expect(text).toContain('the folders are in the notes of F123456789');
      }
    expect(helpersWords('F1', Array<string>(60).fill('maple'))).toMatch(/maple and \d+ more\./u);
    expect(helpersWords('F1', ['x'.repeat(200), 'oak'])).toContain('stop too: 2. ');
  });

  test('clip cuts at a word and never makes a part longer', () => {
    expect(clip('short', 10)).toBe('short');
    expect(clip('one two three four', 10).length).toBeLessThanOrEqual(10);
    expect(clip('one two three four', 10).endsWith('…')).toBe(true);
  });
});

describe('every message a run sends to its lead', () => {
  test('a run that passes sends nothing taller than the limit', async () => {
    const r = await rig();
    await r.ticks(1);
    await r.ticks(1);
    r.fakes.end(r.fakes.ferretOf(1, 'builder'));
    r.fakes.head = { ok: true, value: HEAD_A };
    await r.ticks(1);
    await r.ticks(1);
    await review(r, r.fakes.ferretOf(1, 'reviewer-0'), 1, HEAD_A, 'ready');
    r.fakes.checks = { kind: 'read', checks: [{ name: 'lint', sha: HEAD_A, status: 'pass' }] };
    await r.ticks(2);
    expect((await r.run())?.state).toBe('passed');
    const toLead = r.fakes.sent.filter(each => each.ferret === 'fy-lead');
    expect(toLead.length).toBeGreaterThan(0);
    for (const each of toLead) expect(String(each.message).length).toBeLessThanOrEqual(LEAD_MESSAGE_MAX);
  });
});
