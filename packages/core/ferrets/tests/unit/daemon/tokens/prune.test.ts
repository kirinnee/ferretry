import { describe, expect, test } from 'bun:test';
import type { BearerDigest } from '@ferretry/core-gate/contract';
import { instantFromEpochMs } from '@ferretry/std';
import type { FerretId } from '../../../../contract/index.ts';
import { FerretTokensSchema } from '../../../../contract/state/tokens.state.ts';
import { FerretTokenDirectory, issueToken, REVOKED_TOKEN_KEEP_MS } from '../../../../daemon/lib/tokens/tokens.ts';

const DAY = 24 * 60 * 60 * 1000;
const START = Date.parse('2026-11-01T00:00:00.000Z');
const at = (ms: number) => instantFromEpochMs(ms);
const sizeOf = (directory: FerretTokenDirectory): number =>
  Buffer.byteLength(JSON.stringify({ format: 1, tokens: directory.snapshot() }));

describe('revoked ferret tokens are pruned by age', () => {
  test('30k tokens issued and revoked over 30 days leave only the last 7 days in tokens.json', () => {
    // Arrange: 1000 issues a day over 100 ferrets, so each issue revokes that ferret's previous token.
    const directory = new FerretTokenDirectory();
    const ferrets = Array.from({ length: 100 }, (_, index) => `f${index}` as FerretId);
    const first = new Map<number, string>();
    const perDay = 1000;

    // Act
    for (let day = 0; day < 30; day += 1)
      for (let issue = 0; issue < perDay; issue += 1) {
        const ferret = ferrets[issue % ferrets.length] as FerretId;
        const issued = issueToken(ferret, at(START + day * DAY + issue * 1000));
        directory.add(issued.entry);
        if (issue === 0) first.set(day, issued.entry.digest);
      }

    // Assert: the last 7 days plus the live token of each ferret, not 30k rows
    const rows = directory.snapshot();
    expect(rows.length).toBeLessThanOrEqual(7 * perDay + ferrets.length + 1);
    expect(rows.length).toBeGreaterThan(6 * perDay);
    expect(rows.filter(row => row.revoked !== true)).toHaveLength(ferrets.length);
    expect(sizeOf(directory)).toBeLessThan(7 * perDay * 300 + 100_000);
    expect(FerretTokensSchema.safeParse({ format: 1, tokens: rows }).success).toBe(true);
  }, 60_000);

  test('a token revoked 8 days ago is still refused, kept or dropped', () => {
    // Arrange
    const directory = new FerretTokenDirectory();
    const old = issueToken('f1' as FerretId, at(START));
    directory.add(old.entry);
    expect(directory.ferretFor(old.entry.digest as BearerDigest)).toBe('f1' as FerretId);
    directory.revoke('f1' as FerretId, at(START + 1000));

    // Act: another ferret's issue 8 days later is the write that touches the store
    const later = issueToken('f2' as FerretId, at(START + 8 * DAY));
    directory.add(later.entry);

    // Assert
    expect(directory.snapshot().some(row => row.digest === old.entry.digest)).toBe(false);
    expect(directory.ferretFor(old.entry.digest as BearerDigest)).toBeUndefined();
    expect(directory.holds('f1' as FerretId)).toBe(false);
    expect(directory.ferretFor(later.entry.digest as BearerDigest)).toBe('f2' as FerretId);
  });

  test('a token revoked 6 days ago is kept until it is 7 days old', () => {
    const directory = new FerretTokenDirectory();
    const old = issueToken('f1' as FerretId, at(START));
    directory.add(old.entry);
    directory.revoke('f1' as FerretId, at(START));
    directory.add(issueToken('f2' as FerretId, at(START + 6 * DAY)).entry);
    expect(directory.snapshot().some(row => row.digest === old.entry.digest)).toBe(true);
    directory.add(issueToken('f2' as FerretId, at(START + REVOKED_TOKEN_KEEP_MS + 1)).entry);
    expect(directory.snapshot().some(row => row.digest === old.entry.digest)).toBe(false);
  });

  test("an owner's cut-off mark is never pruned, however old", () => {
    const directory = new FerretTokenDirectory();
    directory.add(issueToken('f1' as FerretId, at(START)).entry);
    directory.cutOff('f1' as FerretId, at(START));
    directory.add(issueToken('f2' as FerretId, at(START + 40 * DAY)).entry);
    expect(directory.isCutOff('f1' as FerretId)).toBe(true);
    expect(directory.holds('f1' as FerretId)).toBe(false);
  });
});
