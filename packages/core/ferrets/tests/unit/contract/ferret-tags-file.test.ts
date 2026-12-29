import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { FerretTagsFile } from '../../../contract/index.ts';

function must<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('the file has no schema');
  return value;
}

const at = '2026-01-02T03:04:05.000Z' as Instant;
const schema = must(FerretTagsFile.schema);
const reads = (body: unknown): boolean => schema.safeParse(body).success;

describe('the file the tags are kept in', () => {
  test('keeps who set each: the host, which device, or an agent', () => {
    const stored = {
      ferrets: {
        f1: [
          { tag: 'garden', at, by: 'host' },
          { tag: 'shop', at, by: 'device', device: 'd1' },
          { tag: 'night', at, by: 'agent', ferret: 'f0' },
          { tag: 'early', at, by: 'agent' },
        ],
      },
    };
    expect(schema.parse(stored)).toEqual(stored as never);
    expect(reads({ ferrets: {} })).toBe(true);
  });

  test('refuses a tag nobody set, a device without its id, an empty list and an unknown key', () => {
    expect(reads({ ferrets: { f1: [{ tag: 'garden', at }] } })).toBe(false);
    expect(reads({ ferrets: { f1: [{ tag: 'shop', at, by: 'device' }] } })).toBe(false);
    expect(reads({ ferrets: { f1: [] } })).toBe(false);
    expect(reads({ ferrets: {}, surprise: 1 })).toBe(false);
  });
});
