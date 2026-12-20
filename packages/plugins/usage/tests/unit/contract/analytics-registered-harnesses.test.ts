import { expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { HARNESS_PLUGIN_IDS, Harnesses } from '@ferretry/core-ferrets/contract';
import { loadManifests, loadWorkspace } from '../../../../../../scripts/gen/lib/workspace.ts';
import { normalizeAnalyticsTokens } from '../../../contract/analytics-token-schema.ts';

test('every registered harness key has a deliberate schema-4 accounting expectation', async () => {
  const workspace = loadWorkspace(fileURLToPath(new URL('../../../../../../', import.meta.url)));
  const manifests = await loadManifests({
    ...workspace,
    subsystems: workspace.subsystems.filter(pkg => HARNESS_PLUGIN_IDS.includes(pkg.id ?? '')),
  });
  expect(manifests.failures).toEqual([]);
  const registered = manifests.loaded.flatMap(({ manifest }) =>
    (manifest.hooks?.takes ?? []).flatMap(take =>
      take.hook.name === Harnesses.name && take.key !== undefined ? [take.key] : [],
    ),
  );
  const gross = { inputTokens: 300, tokens: 1250 };
  const uncached = { inputTokens: 1200, tokens: 2150 };
  // Unsplit or unreported harnesses had no cache evidence. A cached row under one is ambiguous.
  const ambiguous = { inputTokens: null, tokens: null };
  const expected = new Map<string, ReturnType<typeof normalizeAnalyticsTokens>>([
    ['claude-code', uncached],
    ['codex', gross],
    ['copilot', gross],
    ['opencode', uncached],
    ['dsh', ambiguous],
    ['ferretry-free', ambiguous],
    ['ferretry-strict', ambiguous],
    ['kiro', ambiguous],
    ['antigravity', ambiguous],
  ]);
  expect(registered.toSorted()).toEqual([...expected.keys()].toSorted());
  for (const harness of registered) {
    const row = {
      harness,
      inputTokens: 1200,
      tokens: 1250,
      outputTokens: 50,
      cachedInputTokens: 900,
      cacheWriteInputTokens: 0,
    };
    const expectedCounts = expected.get(harness);
    if (expectedCounts === undefined) throw new Error(`missing schema-4 expectation for ${harness}`);
    expect(normalizeAnalyticsTokens(row, 4)).toEqual(expectedCounts);
    expect(normalizeAnalyticsTokens({ ...row, cachedInputTokens: 0 }, 4)).toEqual({ inputTokens: 1200, tokens: 1250 });
  }
  expect(
    normalizeAnalyticsTokens(
      {
        harness: 'claude',
        inputTokens: 1200,
        tokens: 1250,
        outputTokens: 50,
        cachedInputTokens: 900,
        cacheWriteInputTokens: 0,
      },
      4,
    ),
  ).toEqual(ambiguous);
});
