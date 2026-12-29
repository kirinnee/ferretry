import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import {
  FerretSummarySchema,
  type FerretSummary,
  FerretTagsDocumentSchema,
  FerretTagsSchema,
  FleetRowSchema,
  fromFleetRow,
  MAX_FERRET_TAG_LENGTH,
  MAX_FERRET_TAGS,
  toFleetRow,
} from '../../../contract/index.ts';

const AT = '2026-12-29T20:00:00.000Z' as Instant;
const plain = FerretSummarySchema.parse({
  id: 'f1',
  name: 'juniper',
  role: 'helper',
  mode: 'auto',
  harness: 'claude',
  runner: 'tmux',
  folder: '/work/shop',
  state: 'idle',
  createdAt: AT,
  stateAt: AT,
}) as FerretSummary;

describe('the tags of a ferret', () => {
  test('are up to eight words of letters, digits and single hyphens, in any language', () => {
    for (const tag of ['garden', 'web-shop', 'q3', 'größe', 'a'.repeat(MAX_FERRET_TAG_LENGTH)])
      expect(FerretTagsSchema.safeParse([tag]).success).toBe(true);
    for (const tag of [
      '',
      '-garden',
      'garden-',
      'web--shop',
      'web shop',
      'a/b',
      'x\u202ey',
      'a'.repeat(MAX_FERRET_TAG_LENGTH + 1),
    ])
      expect(FerretTagsSchema.safeParse([tag]).success).toBe(false);
    const many = Array.from({ length: MAX_FERRET_TAGS + 1 }, (_, at) => `tag-${at}`);
    expect(FerretTagsSchema.safeParse(many.slice(1)).success).toBe(true);
    expect(FerretTagsSchema.safeParse(many).success).toBe(false);
    expect(FerretTagsSchema.safeParse([]).success).toBe(false);
  });

  test('ride the live row to the list; the row does not say who set them', () => {
    const row = toFleetRow({ ...plain, tags: ['garden', 'shop'], tagsByAgents: ['shop'] });
    expect(row.tags).toEqual(['garden', 'shop']);
    expect(row).not.toHaveProperty('tagsByAgents');
    expect(fromFleetRow('f1', FleetRowSchema.parse(row)).tags).toEqual(['garden', 'shop']);
  });

  test('are absent, not empty, on a ferret that has none, and a daemon that never says them is read as before', () => {
    expect(toFleetRow(plain)).not.toHaveProperty('tags');
    expect(FleetRowSchema.parse(toFleetRow(plain))).not.toHaveProperty('tags');
    expect(FerretSummarySchema.parse(plain)).not.toHaveProperty('tags');
  });

  test('a list this build cannot read is no tags: the ferret is still there, on its row and in its summary', () => {
    const nine = Array.from({ length: MAX_FERRET_TAGS + 1 }, (_, at) => `tag-${at}`);
    for (const tags of [nine, ['x'.repeat(MAX_FERRET_TAG_LENGTH + 1)], ['web shop'], 'garden', 3, null]) {
      const row = FleetRowSchema.parse({ ...toFleetRow(plain), tags });
      expect(row.name).toBe(plain.name);
      expect(row.tags).toBeUndefined();
      expect(FerretSummarySchema.parse({ ...plain, tags, tagsByAgents: tags })).toMatchObject({ id: 'f1' });
      expect(FerretSummarySchema.parse({ ...plain, tags }).tags).toBeUndefined();
    }
  });

  test('are stored with who set each: the host, which device, or an agent', () => {
    const at = AT;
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
    expect(FerretTagsDocumentSchema.parse(stored)).toEqual(stored as never);
    expect(FerretTagsDocumentSchema.safeParse({ ferrets: { f1: [{ tag: 'garden', at }] } }).success).toBe(false);
    expect(FerretTagsDocumentSchema.safeParse({ ferrets: { f1: [{ tag: 'shop', at, by: 'device' }] } }).success).toBe(
      false,
    );
  });
});
