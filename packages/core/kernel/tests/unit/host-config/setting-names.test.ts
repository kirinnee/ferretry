/** The plain names of settings a request says: each is of a setting its file really has, and what holds today can be said of it with nothing written. */
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import type { ConfigDef } from '../../../contract/define.ts';
import { resolve } from 'node:path';
import { loadManifests, loadWorkspace } from '../../../../../../scripts/gen/lib/workspace.ts';

type Node = { readonly properties?: Record<string, Node>; readonly additionalProperties?: Node | boolean };
/** The part of a schema a dotted name points at; `*` is any name of a record. */
const partOf = (def: ConfigDef, name: string): unknown =>
  name.split('.').reduce<unknown>(
    (node, part) => {
      const at = node as Node | undefined;
      return part === '*' ? at?.additionalProperties : at?.properties?.[part];
    },
    z.toJSONSchema(def.schema, { io: 'input', unrepresentable: 'any' }),
  );
const valueAt = (all: unknown, name: string): unknown =>
  name.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], all);

const { loaded } = await loadManifests(loadWorkspace(resolve(import.meta.dir, '../../../../../..')));
const NAMED = loaded
  .flatMap(
    ({ manifest }) => (manifest as { readonly data?: { readonly config?: readonly ConfigDef[] } }).data?.config ?? [],
  )
  .filter(def => def.names !== undefined);
const fileOf = (def: ConfigDef): string => (def.shape === 'file' ? def.file : def.collection);

describe('the plain names of settings', () => {
  for (const def of NAMED) {
    test(`${fileOf(def)}: every name is of a setting that is there`, () => {
      const names = Object.keys(def.names ?? {});
      expect(names.length).toBeGreaterThan(0);
      expect(names.filter(name => partOf(def, name) === undefined)).toEqual([]);
    });
  }

  test('what may be spent and what may run says what holds with nothing written', () => {
    const says = (file: string, name: string): unknown => {
      const def = NAMED.find(each => fileOf(each) === `${file}.yaml`);
      if (def === undefined) throw new Error(`${file}.yaml names no setting`);
      return valueAt(def.inForce?.(undefined, { memoryBytes: 64 * 1024 ** 3 }) ?? def.schema.parse({}), name);
    };
    expect(says('limits', 'fleet.memoryMax')).toBe('62 GB');
    expect(says('packs', 'limits.maxDepth')).toBeNumber();
    expect(says('packs', 'jev.usdPerDay')).toBeNumber();
    expect(says('warden', 'caps.investigationUsdPerDay')).toBe(2);
    expect(says('lessons', 'maxFerretsPerRun')).toBe(40);
    expect(says('usage', 'publicFeed')).toBe(false);
    expect(says('voice', 'replyVoice.elevenlabs.dailyChars')).toBeNumber();
    expect(says('agenda', 'deadlineWarnHours')).toBe(3);
  });
});
