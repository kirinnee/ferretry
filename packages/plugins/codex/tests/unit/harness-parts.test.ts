import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { codexHarness } from '../../daemon/adapters/codex-harness.ts';
import { harnessContext, type CodexHarnessOptions } from '../../daemon/harness/parts/context.ts';
import { CODEX_HARNESS_PARTS } from '../../daemon/harness/parts/list.ts';

/**
 * The harness's declared members, including the admission read: composing the parts must give exactly these. The registry's
 * merge through the real `git` is the integration file of this name (a unit test starts no program).
 */
const BASE_MEMBERS = [
  'accepts',
  'asksFirst',
  'backgroundWork',
  'conversations',
  'credentials',
  'deliver',
  'deliveryChannel',
  'discover',
  'fork',
  'facts',
  'launchSettings',
  'hasConversation',
  'packConversation',
  'historySources',
  'homeFor',
  'importConversation',
  'inject',
  'key',
  'prepareHome',
  'provedConversation',
  'queueGate',
  'replyDraft',
  'resume',
  'sendProtocol',
  'start',
  'startFailure',
  'stop',
  'transcript',
  'transcriptBytes',
  'transcriptStamp',
  'transcriptTail',
  'turnStop',
  'unpackConversation',
  'update',
  'usage',
].sort();

/** The pin: which part owns which members. A member moving to another part is a change to this table. */
const OWNERS: Record<string, string[]> = {
  backgroundPart: ['backgroundWork'],
  conversationPart: ['conversations', 'hasConversation', 'importConversation', 'provedConversation'],
  credentialsPart: ['credentials'],
  deliverPart: ['deliver'],
  discoverPart: ['discover', 'update'],
  draftPart: ['replyDraft'],
  forkPart: ['fork'],
  historyPart: ['historySources'],
  homePart: ['homeFor', 'prepareHome'],
  identityPart: ['accepts', 'facts', 'key', 'turnStop'],
  injectPart: ['deliveryChannel', 'inject', 'queueGate', 'sendProtocol'],
  launchSettingsPart: ['launchSettings'],
  lifecyclePart: ['asksFirst', 'resume', 'start', 'stop'],
  relocatePart: ['packConversation', 'unpackConversation'],
  runtimeSwitchPart: ['runtimeSwitch'],
  startFailurePart: ['startFailure'],
  transcriptPart: ['transcript', 'transcriptBytes', 'transcriptStamp', 'transcriptTail', 'usage'],
};

const withoutSwitch = {
  kernel: { roots: {}, log: {}, clock: {}, redaction: {}, state: {} },
  selected: async () => ({ settings: new Map() }),
  locate: async () => ({ outcome: 'absent' }),
  probe: {},
  update: {},
} as unknown as CodexHarnessOptions;
const withSwitch = { ...withoutSwitch, runtimeSwitch: () => ({}) } as unknown as CodexHarnessOptions;

describe('the Codex harness parts', () => {
  test('every member lives in exactly the part the pin names, and in no other', () => {
    const context = harnessContext(withSwitch);
    const found = Object.fromEntries(
      CODEX_HARNESS_PARTS.map(part => [part.name, Object.keys(part(context)).sort()] as const),
    );
    expect(found).toEqual(OWNERS);
    const all = Object.values(found).flat();
    expect(new Set(all).size).toBe(all.length);
  });

  test('the registry lists each part once, sorted by name', () => {
    const names = CODEX_HARNESS_PARTS.map(part => part.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual([...names].sort());
  });

  test('the composed harness has exactly the declared members', () => {
    expect(Object.keys(codexHarness(withoutSwitch)).sort()).toEqual(BASE_MEMBERS);
    expect(Object.keys(codexHarness(withSwitch)).sort()).toEqual([...BASE_MEMBERS, 'runtimeSwitch'].sort());
  });

  test('the registry is one sorted `export * as <name>` line per part and nothing else', async () => {
    const registry = await readFile(join(import.meta.dir, '../../daemon/harness/parts/index.ts'), 'utf8');
    const code = registry
      .split('\n')
      .filter(row => row.trim() !== '')
      .filter(row => !/^(\/\*\*| \*)/u.test(row));
    expect(code.every(row => /^export \* as [a-z][A-Za-z0-9]* from '\.\/[a-z-]+\.ts';$/u.test(row))).toBe(true);
    expect(code).toEqual([...code].sort());
    expect(code.length).toBe(CODEX_HARNESS_PARTS.length);
  });
});
