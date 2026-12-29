import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import * as contract from '../../../contract/index.ts';
import { canonicalJson, loadToJsonSchema, sha256, toStableJson } from '../../../../../../scripts/gen/lib/hashes.ts';

/**
 * MIXED VERSIONS NEVER OPEN THE VOICE STREAM (review 3361 fix2, 1). An app and a daemon of different releases reach the stream
 * only if the voice plugin's contract hash is the same on both: the app's per-daemon client refuses every route call and SOCKET
 * OPEN of a package whose hash differs, `plugin_paused` and unsent (`packages/app/src/client/daemon-client.ts`, §9.6; proved for
 * any package's socket, both directions, in `packages/app/tests/integration/two-release`). That hash covers the JSON schema of
 * every zod schema the contract exports (`scripts/gen/lib/hashes.ts`). So what keeps a newer page's `timeline` start (and its
 * `heard` byte) from an older daemon, and a newer daemon's `began` from an older page, is that both new fields are IN that hash:
 * this suite proves they are, by hashing the contract as the generator does, and again as the release before them had it.
 */
describe('the stream fields that differ between releases are inside the voice contract hash', () => {
  const surface = async (exports: Record<string, unknown>): Promise<string> => {
    const toJsonSchema = await loadToJsonSchema();
    const schemas: Record<string, ReturnType<typeof toStableJson>> = {};
    for (const name of Object.keys(exports).sort()) {
      const value = exports[name];
      if (value instanceof z.ZodType) schemas[name] = toStableJson(value, toJsonSchema);
    }
    return sha256(canonicalJson(schemas));
  };

  test('the start record has `timeline` and the snapshot has `began`, in the JSON schema the hash reads', async () => {
    const toJsonSchema = await loadToJsonSchema();
    const start = JSON.stringify(toStableJson(contract.StreamStartSchema, toJsonSchema));
    const snapshot = JSON.stringify(toStableJson(contract.StreamSnapshotSchema, toJsonSchema));
    expect(start).toContain('"timeline"');
    expect(snapshot).toContain('"began"');
  });

  test('the uplink pre-roll mark is in that hash too, so a page never sends it to a daemon that would refuse it', async () => {
    const { UplinkPreRollSchema: _mark, ...without } = contract;
    expect(_mark).toBeInstanceOf(z.ZodType);
    expect(await surface(without)).not.toBe(await surface(contract));
  });

  test('the contract without them (the release before) hashes differently, so the guard pauses voice between the two', async () => {
    const before = {
      ...contract,
      StreamStartSchema: z.discriminatedUnion(
        'purpose',
        contract.StreamStartSchema.options.map(option =>
          (option as z.ZodObject).omit({ timeline: true }),
        ) as unknown as [z.ZodObject, ...z.ZodObject[]],
      ),
      StreamSnapshotSchema: contract.StreamSnapshotSchema.omit({ began: true }),
    };
    expect(await surface(before)).not.toBe(await surface(contract));
    // The same contract hashes the same: the difference is those two fields, not the method.
    expect(await surface({ ...contract })).toBe(await surface(contract));
  });

  test('the strictness level (the start key and the level frame) is in that hash, so a page with levels never opens a stream to a machine without them', async () => {
    const toJsonSchema = await loadToJsonSchema();
    expect(JSON.stringify(toStableJson(contract.StreamStartSchema, toJsonSchema))).toContain('"speakerLevel"');
    const { LevelFrameSchema: frame, ...withoutFrame } = contract;
    expect(frame).toBeInstanceOf(z.ZodType);
    expect(await surface(withoutFrame)).not.toBe(await surface(contract));
    const withoutKey = {
      ...contract,
      StreamStartSchema: z.discriminatedUnion(
        'purpose',
        contract.StreamStartSchema.options.map(option =>
          'speakerLevel' in (option as z.ZodObject).shape
            ? (option as z.ZodObject).omit({ speakerLevel: true })
            : option,
        ) as unknown as [z.ZodObject, ...z.ZodObject[]],
      ),
    };
    expect(await surface(withoutKey)).not.toBe(await surface(contract));
  });

  test('the played frame (what the person heard, in numbers) is in that hash, so a page that sends it never opens a stream to a machine that would refuse it', async () => {
    const { PlayedFrameSchema: frame, ...without } = contract;
    expect(frame).toBeInstanceOf(z.ZodType);
    expect(await surface(without)).not.toBe(await surface(contract));
  });
});
