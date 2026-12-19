import { describe, expect, it } from 'bun:test';
import type { HarnessTranscriptBytes } from '@ferretry/core-ferrets/contract';
import type { ScrubBatch } from '../../../daemon/links/lib/conversation-index.ts';
import { SOURCE_TEXT_MAX } from '../../../daemon/links/lib/conversation-text.ts';
import { readFromHandle, TitleFollower } from '../../../daemon/links/lib/title-follower.ts';
import { claudeRecord, PARSERS } from '../../support/history-tree.ts';
import { describeGaps, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';

/**
 * CORE-4c-2 (title follower): the row named "title-follower head (256 KiB)" as a masking caller. It is not one: the head only
 * goes to the PARSER; what reaches the scope is a title made from a name or a first message, both cut to SOURCE_TEXT_MAX
 * (20,000 characters, D: conversation-text.ts / conversation-name.ts) BEFORE any scrub. So no text the follower hands the
 * vault can pass the 64 KiB the synchronous masks refuse, and the scrub chain stays synchronous (anitra, 2026-12-09).
 * This pins the cap by measurement, and the max gap of a follow over the largest head.
 */
const AT = '2026-02-01T09:00:00.000Z';
const KEY = `sk-ant-api03-${'k7Qz'.repeat(24)}`;
const encoder = new TextEncoder();

describe('a title follower never hands the vault a large text, and never holds the thread for long', () => {
  it('a 256 KiB head (a 250,000-character first message and a 100,000-character generated name): every scrub input is within SOURCE_TEXT_MAX and the p99 gap is under 60 ms', async () => {
    const text =
      `${claudeRecord('user', `${'please look at the deploy script and its failures '.repeat(5200)} ${KEY}`, AT)}\n` +
      `${claudeRecord('assistant', 'done', AT)}\n` +
      `${JSON.stringify({ type: 'ai-title', aiTitle: `${'Fix the flaky deploy '.repeat(5000)} ${KEY}` })}\n`;
    const bytes = encoder.encode(text);
    const handle: HarnessTranscriptBytes = {
      format: 'claude',
      file: 'file-1',
      size: bytes.length,
      mtimeMs: 1,
      read: async (offset, length) => bytes.slice(offset, offset + length),
      stat: async () => ({ size: bytes.length, mtimeMs: 1 }),
      close: async () => {},
    };
    let widest = 0;
    let calls = 0;
    const scrubbing: ScrubBatch = async work =>
      work(input => {
        calls += 1;
        widest = Math.max(widest, input.length);
        return input.split(KEY).join('[redacted:KEY]');
      });
    const offered: string[] = [];
    const follower = new TitleFollower({
      readFrom: readFromHandle(async () => handle),
      parsers: PARSERS,
      scrubbing,
      adoptTitle: async (_ferret, title) => {
        offered.push(title);
        return 'adopted';
      },
    });
    await follower.follow(new Set(['ms-1'])); // warm

    widest = 0;
    calls = 0;
    // A follower remembers where it read to, so each run builds a fresh one: every run follows the whole head.
    const { gaps, ticks, runs } = await gapsOfRepeated(async () => {
      const second = new TitleFollower({
        readFrom: readFromHandle(async () => handle),
        parsers: PARSERS,
        scrubbing,
        adoptTitle: async () => 'adopted',
      });
      await second.follow(new Set(['ms-1']));
    });
    console.log(
      `title follower, ${(bytes.length / 1024).toFixed(0)} KiB transcript: widest scrub input ${widest} (cap ${SOURCE_TEXT_MAX}), ${calls} scrubs over ${runs} runs, ${ticks} ticks, ${describeGaps(gaps, 60)}`,
    );
    expect(offered.length).toBeGreaterThan(0);
    expect(offered.join('')).not.toContain(KEY);
    expect(widest).toBeGreaterThan(0);
    expect(widest).toBeLessThanOrEqual(SOURCE_TEXT_MAX);
    expect(holdProblems(gaps, 60)).toEqual([]);
  }, 120_000);
});
