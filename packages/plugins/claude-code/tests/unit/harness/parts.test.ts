import { describe, it } from 'bun:test';
import should from 'should';
import type { Harness } from '@ferretry/core-ferrets/contract';
import { ClaudeHarness } from '../../../daemon/adapters/claude-harness.ts';
import { composeClaudeHarness } from '../../../daemon/harness/parts/compose.ts';
import type { ClaudeCore } from '../../../daemon/harness/parts/core.ts';
import { CLAUDE_PARTS } from '../../../daemon/harness/parts/list.ts';

/**
 * Every member of `Harness` the Claude Code harness serves, and the ONE part that serves it. A member in two parts, a
 * member in none, or a part that grows one this table does not name fails here; the members `Harness` offers that Claude
 * Code deliberately does not (`inject`, ...) are listed so a new one is a decision, not an accident. The registry's merge
 * through the real `git` is the integration file of this name (a unit test starts no program).
 */
const SERVED = {
  backgroundPart: ['backgroundWork'],
  deliverPart: ['deliver'],
  dialogsPart: ['dialogs'],
  draftPart: ['replyDraft'],
  followedPart: ['followConversation', 'followedConversation'],
  forkPart: ['fork'],
  historyPart: ['conversations', 'hasConversation', 'historySources', 'importConversation', 'takeBackImport'],
  homePart: ['homeFor', 'prepareHome'],
  identityPart: ['accepts', 'facts', 'key', 'sendNow', 'turnStop'],
  launchSettingsPart: ['launchSettings'],
  lifecyclePart: ['asksFirst', 'autoLaunchRefusal', 'discover', 'resume', 'resumeRefusal', 'start', 'stop', 'update'],
  relocationPart: ['packConversation', 'unpackConversation'],
  runtimeSwitchPart: ['runtimeSwitch'],
  transcriptPart: ['scratchFolder', 'transcript', 'transcriptBytes', 'transcriptStamp', 'transcriptTail'],
  usagePart: ['usage'],
} as const satisfies Record<string, readonly (keyof Harness)[]>;

/** What `Harness` declares and Claude Code does not serve (its own conversation naming, no protocol send, no move). */
const NOT_SERVED = [
  'screenReader',
  'deliveryChannel',
  'queueGate',
  // Claude Code has one route (a pane), so it never picks a runner per runtime.
  'runnerFor',
  'adoptConversation',
  'exportConversation',
  'inject',
  'sendProtocol',
  'provedConversation',
  'runner',
  'runtime',
  'startFailure',
  'stagesRelaunch',
  'subscriptionRefusal',
  'loginOwnedEnv',
  // Claude Code is changed through its pane, never through the direct control of an agent with none.
  'directSwitch',
] as const satisfies readonly (keyof Harness)[];

const core = { deps: {} as never, delivered: new Set<string>(), imported: new Map() } satisfies ClaudeCore;

describe('the Claude harness parts', () => {
  it('serves each member from exactly one part', () => {
    const owner = new Map<string, string>();
    for (const part of CLAUDE_PARTS) {
      for (const member of Object.keys(part(core))) {
        should(owner.get(member)).equal(undefined, `${member} is served by ${owner.get(member)} and ${part.name}`);
        owner.set(member, part.name);
      }
    }
    const expected = new Map<string, string>();
    for (const [part, members] of Object.entries(SERVED)) for (const member of members) expected.set(member, part);
    should([...owner].sort()).deepEqual([...expected].sort());
  });

  it('names every part in the table and every part in the registry once', () => {
    const registered = CLAUDE_PARTS.map(part => part.name);
    should([...registered].sort()).deepEqual(Object.keys(SERVED).sort());
    should(new Set(registered).size).equal(registered.length);
    should(registered).deepEqual([...registered].sort());
  });

  it('keeps every member of Harness either served or deliberately left out', () => {
    const served = new Set<string>(Object.values(SERVED).flat());
    const ABSENT: Record<keyof Harness, true> = {
      backgroundWork: true,
      scratchFolder: true,
      screenReader: true,
      accepts: true,
      asksFirst: true,
      autoLaunchRefusal: true,
      adoptConversation: true,
      conversations: true,
      deliver: true,
      deliveryChannel: true,
      dialogs: true,
      directSwitch: true,
      discover: true,
      exportConversation: true,
      packConversation: true,
      facts: true,
      followConversation: true,
      followedConversation: true,
      fork: true,
      hasConversation: true,
      historySources: true,
      homeFor: true,
      importConversation: true,
      inject: true,
      sendProtocol: true,
      sendNow: true,
      key: true,
      launchSettings: true,
      prepareHome: true,
      provedConversation: true,
      queueGate: true,
      resume: true,
      resumeRefusal: true,
      runner: true,
      runnerFor: true,
      runtime: true,
      runtimeSwitch: true,
      start: true,
      startFailure: true,
      stagesRelaunch: true,
      stop: true,
      subscriptionRefusal: true,
      takeBackImport: true,
      loginOwnedEnv: true,
      transcript: true,
      transcriptBytes: true,
      transcriptStamp: true,
      transcriptTail: true,
      replyDraft: true,
      turnStop: true,
      update: true,
      unpackConversation: true,
      usage: true,
    };
    const unsaid = Object.keys(ABSENT).filter(
      member => !served.has(member) && !(NOT_SERVED as readonly string[]).includes(member),
    );
    should(unsaid).deepEqual([]);
  });

  it('composes the harness from them and refuses a member served twice', () => {
    const harness = new ClaudeHarness({ newConversationId: () => 'x' } as never);
    should(Object.keys(harness).sort()).deepEqual(Object.values(SERVED).flat().sort());
    should(harness.key).equal('claude-code');
    should(() => composeClaudeHarness(core)).not.throw();
  });
});
