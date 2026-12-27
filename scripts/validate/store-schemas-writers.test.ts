/**
 * A schema the check PUTS TOGETHER (`store-schemas.ts`: a named schema wrapped in the envelope its reader parses by hand)
 * must accept what the real writer writes, strictly, with no key left over. The writer here is the real service, not a copy.
 */
import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import { PERSON_ORIGIN, type RestartQueueEntry } from '../../packages/core/ferrets/contract/index.ts';
import { RestartService } from '../../packages/core/ferrets/daemon/lib/session/restart/service.ts';
import { LINE_SCHEMAS, schemaOf } from './store-schemas.ts';

const root = join(import.meta.dir, '..', '..');
const built = async (id: string) => {
  const entry = LINE_SCHEMAS[id];
  if (entry === undefined) throw new Error(`no map entry ${id}`);
  return schemaOf((await import(join(root, entry.file))) as Record<string, unknown>, entry);
};

describe('restarts.json: what the real restart service queues passes the check schema strictly', () => {
  test('a mid-turn restart asked by a ferret, written as { queued } the way restarts.feature writes it', async () => {
    let saved: readonly RestartQueueEntry[] = [];
    const service = new RestartService({
      subjects: async () => [
        { id: 'a', name: 'Wren', running: true, idle: false },
        { id: 'b', running: true, idle: false },
      ],
      subject: async () => undefined,
      outdated: async () => [{ kind: 'harness', words: 'Claude Code was upgraded (1 → 2)' }],
      restart: async () => undefined,
      gaveUp: async () => undefined,
      blocked: async () => undefined,
      queue: {
        load: async () => saved,
        save: async entries => {
          saved = [...entries];
        },
      },
      now: () => '2026-10-30T01:00:00.000Z',
    });
    await service.restart({ scope: 'outdated' }, PERSON_ORIGIN, 'req-1', 'session:abc');
    expect(saved.length).toBe(2);
    const schema = await built('ferrets:restarts.json');
    expect(schema?.safeParse({ queued: saved }).success).toBe(true);
    expect(schema?.safeParse({ queued: saved, extra: 1 }).success).toBe(false);
    expect(schema?.safeParse({ queued: [{ ...saved[0], extra: 1 }] }).success).toBe(false);
  });
});
