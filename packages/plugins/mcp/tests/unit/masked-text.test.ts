import { describe, expect, it } from 'bun:test';
import { maskedText } from '../../daemon/masked-text.ts';
import { slicedRedaction, type SlicedCalls } from '../support/sliced-redaction.ts';

/**
 * CORE-4c-4: a check's server and tool names (a response body of up to 4 MiB, `adapters/probe.ts` MAX_BODY_BYTES) and a
 * project file's command, args and variables (up to 1 MiB) are masked by the Vault's sliced `textAsync`.
 */
const SECRET = 'hunter2-server-secret';
const text = `a server called ${SECRET} that says ${SECRET} twice`;

describe('the MCP check and project-file mask', () => {
  it('gives the same text as the synchronous door did and never asks the synchronous door', async () => {
    const old: SlicedCalls = { sync: [], sliced: [] };
    const now: SlicedCalls = { sync: [], sliced: [] };
    const before = await slicedRedaction(SECRET, old).read(scope => scope.text(text));
    const after = await maskedText(slicedRedaction(SECRET, now))(text);
    expect(after).toBe(before);
    expect(after).not.toContain(SECRET);
    expect(now.sync).toEqual([]);
    expect(now.sliced).toEqual([text]);
  });

  it("masks with the scope's own text when it has no sliced door, and a Vault that cannot open fails the mask", async () => {
    const inner = slicedRedaction(SECRET, { sync: [], sliced: [] });
    const plain = {
      read: async (fn: Parameters<typeof inner.read>[0]) =>
        await inner.read(scope => fn({ ...scope, textAsync: undefined })),
    };
    expect(await maskedText(plain as typeof inner)(text)).not.toContain(SECRET);
    const failing = {
      read: async () => {
        throw new Error('vault unavailable');
      },
    };
    await expect(maskedText(failing as unknown as typeof inner)(text)).rejects.toThrow('vault unavailable');
  });
});
