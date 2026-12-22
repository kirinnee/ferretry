import { expect, test } from 'bun:test';
import { z } from 'zod';
import { defineState } from '../../../contract/index.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { MemoryStateFolder } from '../../../testing/state.ts';

const log = defineState({
  name: 'invented-log',
  path: '*/attempts.jsonl',
  store: 'jsonl',
  format: 1,
  schema: z.object({ value: z.number() }),
  mode: 0o600,
  onDamaged: 'subsystem',
});

test('the memory filesystem durability step never creates absent state and rejects directories or paths outside its root', async () => {
  const fs = createMemoryHostFs();
  await fs.makeDurable('/invented/state/one/attempts.jsonl', '/invented/state');
  expect(fs.snapshot().size).toBe(0);
  expect(fs.directoryModes().size).toBe(0);
  fs.seed('/invented/state/one/attempts.jsonl', '{"value":1}\n');
  await fs.makeDurable('/invented/state/one/attempts.jsonl', '/invented/state');
  expect(fs.snapshot().get('/invented/state/one/attempts.jsonl')).toBe('{"value":1}\n');
  await expect(fs.makeDurable('/invented/state/one', '/invented/state')).rejects.toThrow();
  await expect(fs.makeDurable('/invented/outside', '/invented/state')).rejects.toThrow();
});

test('the memory StatePort keeps declaration, member-path and crash guards on explicit durability calls', async () => {
  const folder = new MemoryStateFolder();
  const state = folder.port([log]);
  await state.makeDurable(log, 'missing');
  expect(folder.files.size).toBe(0);
  await expect(state.makeDurable({ ...log, name: 'not-declared' }, 'one')).rejects.toThrow();
  await expect(state.makeDurable(log, '../outside')).rejects.toThrow();
  await state.append(log, { value: 1 }, 'one');
  const before = folder.raw(log, 'one');
  await state.makeDurable(log, 'one');
  expect(folder.raw(log, 'one')).toBe(before);
  folder.armCrash();
  await expect(state.append(log, { value: 2 }, 'one')).rejects.toThrow('simulated crash');
  await expect(state.makeDurable(log, 'one')).rejects.toThrow('simulated crash');
  folder.revive();
  await state.makeDurable(log, 'one');
});
