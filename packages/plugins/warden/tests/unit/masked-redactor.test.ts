import { describe, expect, test } from 'bun:test';
import type { Redaction, RedactionScope } from '@ferretry/kernel/contract';
import { maskedRedactor } from '../../daemon/lib/masked-redactor.ts';
import { redactTriageSnapshot, triageSnapshotOf } from '../../daemon/lib/triage.ts';

/**
 * CORE-4c-6: the snapshot a Jev guard is shown is masked through the sliced `textAsync` (the summary is a flag's own
 * reason, uncapped), with the same masks the synchronous `text` gave, and a vault that fails gives nothing.
 */
const SECRET = 'hunter2-warden-secret';
const star = (text: string): string => text.split(SECRET).join('[redacted:KEY]');
const redaction = (overrides: Partial<RedactionScope> = {}): Redaction => ({
  read: async fn =>
    await fn({
      text: text => {
        if (text.length > 64 * 1024)
          throw new Error(`${text.length} characters are too large for the synchronous text`);
        return star(text);
      },
      textAsync: async text => star(text),
      cells: grid => grid,
      lines: lines => lines.map(star),
      ...overrides,
    }),
});
const flag = (detail: string) => ({
  kind: 'sus_thinking' as const,
  sessionId: 's1',
  status: 'thinking' as const,
  detail,
});

describe('the Jev snapshot is masked through the sliced text', () => {
  test('a 200 KiB reason, a turn and a screen: every string masked, and the sync text is never asked', async () => {
    const reason = `${SECRET} ${'because '.repeat(25_000)}${SECRET}`;
    expect(reason.length).toBeGreaterThan(64 * 1024);
    const snapshot = triageSnapshotOf(flag(reason), {
      recentTurns: [`used ${SECRET}`],
      paneTail: `export KEY=${SECRET}`,
    });
    const actual = await redactTriageSnapshot(snapshot, maskedRedactor(redaction()));
    expect(actual.summary).toBe(star(reason));
    expect(actual.recentTurns).toEqual([`used [redacted:KEY]`]);
    expect(actual.paneTail).toBe('export KEY=[redacted:KEY]');
    expect(JSON.stringify(actual)).not.toContain(SECRET);
  });

  test('a short snapshot is masked as before (same result as the synchronous text), and a snapshot with no screen has none', async () => {
    const snapshot = triageSnapshotOf(flag(`token ${SECRET}`), { recentTurns: [] });
    const actual = await redactTriageSnapshot(snapshot, maskedRedactor(redaction()));
    expect(actual.summary).toBe(star(snapshot.summary));
    expect(actual).not.toHaveProperty('paneTail');
  });

  test('a scope with no textAsync answers the synchronous text, as it always did', async () => {
    const actual = await redactTriageSnapshot(
      triageSnapshotOf(flag(`token ${SECRET}`), { recentTurns: [] }),
      maskedRedactor(redaction({ textAsync: undefined })),
    );
    expect(actual.summary).toBe('token [redacted:KEY]');
  });

  test('a mask that fails fails the snapshot: nothing unmasked comes back', async () => {
    const act = redactTriageSnapshot(
      triageSnapshotOf(flag(`token ${SECRET}`), { recentTurns: [] }),
      maskedRedactor(
        redaction({
          textAsync: async () => {
            throw new Error('the vault is damaged');
          },
        }),
      ),
    );
    await expect(act).rejects.toThrow('the vault is damaged');
  });
});
