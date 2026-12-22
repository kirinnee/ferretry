import { describe, expect, it } from 'bun:test';
import type { SharedRegistryManifestEntry, SharedRedeemResponse } from '../../../../contract/wire/index.ts';
import { DaemonCallError } from '@ferretry/app';
import {
  JOIN_REFUSED_SENTENCE,
  passkeyWindow,
  redeemRefusal,
  WINDOW_CLOSED_SENTENCE,
} from '../../../../app/features/shared/shared-model.ts';
import {
  ENDED_ACCESS_SENTENCE,
  endedAccessInstalledLine,
  cardState,
  registryBlock,
  createPasskeyFor,
  INVITE_SENDER,
  isRefused,
  itemLine,
  joinFacts,
  kindLabel,
  nameProblem,
  noPasskeyHere,
  plainSentence,
  REDEEM_LOCKED_SENTENCE,
  redeemView,
  shareHost,
  signInWithPasskey,
  signingInAs,
  UNLOCK_THEN_LINK,
  windowAnnouncement,
  withdrawnInstalledLine,
  withdrawnSummary,
  savedCopyAge,
  savedCopySize,
  withoutSavedCopy,
} from '../../../../app/features/shared/shared-screens-model.ts';
import { fingerprintHead } from '../../../../app/lib/member-keys.ts';
import { testSubscription } from '../support/member-keys.ts';
import { failedAttempt, okAttempt, refusedAttempt, SEED, sharedItemFixture } from '../support/shared-screens.ts';

const entry = (change: Partial<SharedRegistryManifestEntry> = {}): SharedRegistryManifestEntry =>
  ({
    itemId: `itm_${'s'.repeat(22)}`,
    kind: 'skill',
    name: 'pdf-tools',
    summary: 'Split and merge',
    version: 3,
    digest: `sha256:${'ab'.repeat(32)}`,
    size: 10,
    publishedAt: '2026-10-31T09:00:00.000Z',
    ...change,
  }) as SharedRegistryManifestEntry;

const RLO = String.fromCodePoint(0x202e);
const ZWSP = String.fromCodePoint(0x200b);

describe('saved-copy status and removal', () => {
  it('says the last successful answer age and scales the saved size', () => {
    const at = '2026-12-20T12:00:00.000Z';
    expect(savedCopyAge(at, new Date(at))).toBe('just now');
    expect(savedCopyAge(at, new Date('2026-12-20T12:01:00Z'))).toBe('1 minute ago');
    expect(savedCopyAge(at, new Date('2026-12-20T15:00:00Z'))).toBe('3 hours ago');
    expect(savedCopyAge(at, new Date('2026-12-21T12:00:00Z'))).toBe('1 day ago');
    expect([savedCopySize(20), savedCopySize(2048), savedCopySize(1024 * 1024)]).toEqual(['20 B', '2.0 KB', '1.0 MB']);
  });

  it('removal clears the copied list in memory but keeps a live publisher list', async () => {
    const shared = await sharedItemFixture();
    const offline = { ...shared.view, offline: true };
    expect(withoutSavedCopy(cardState(okAttempt({ registries: [offline] })), offline.registryId)).toEqual({
      kind: 'offline',
    });
    expect(withoutSavedCopy({ kind: 'locked' }, offline.registryId)).toEqual({ kind: 'locked' });
    const live = cardState(okAttempt(shared.browse));
    expect(withoutSavedCopy(live, 'unrelated')).toEqual(live);
    expect(withoutSavedCopy(live, shared.view.registryId)).toEqual(live);
  });
});

describe('the facts to compare before joining', () => {
  it('reads the host of the publisher address, and hands back text that is not an address as it is', () => {
    expect(shareHost('https://box.example.test:8443/x')).toBe('box.example.test:8443');
    expect(shareHost('not an address')).toBe('not an address');
  });

  it('gives the host, the first 20 characters of the fingerprint and the whole of it', () => {
    const facts = joinFacts(SEED);
    expect(facts.host).toBe('box.example.test');
    expect(facts.fingerprint).toBe(fingerprintHead(SEED.daemonId));
    expect(facts.fingerprint).toHaveLength(20);
    expect(facts.fingerprintFull).toBe(SEED.daemonId);
  });
});

describe('the countdown said aloud', () => {
  const ends = '2026-10-31T10:10:00.000Z';
  it('says nothing while there is time, then once under a minute, then that it is over', () => {
    expect(windowAnnouncement(passkeyWindow(ends, new Date('2026-10-31T10:01:00.000Z')))).toBe('');
    expect(windowAnnouncement(passkeyWindow(ends, new Date('2026-10-31T10:09:30.000Z')))).toBe(
      'Less than a minute left to add a passkey.',
    );
    expect(windowAnnouncement(passkeyWindow(ends, new Date('2026-10-31T10:10:00.000Z')))).toBe(WINDOW_CLOSED_SENTENCE);
  });
});

describe('a name for a publisher', () => {
  it('keeps 1 to 60 characters after trimming and says otherwise', () => {
    expect(nameProblem('Work')).toBeNull();
    expect(nameProblem('x'.repeat(60))).toBeNull();
    expect(nameProblem('   ')).toBe('Use between 1 and 60 characters.');
    expect(nameProblem('x'.repeat(61))).toBe('Use between 1 and 60 characters.');
  });
});

describe('an item line', () => {
  it('names the kind in words', () => {
    expect(kindLabel('skill')).toBe('Skill');
    expect(kindLabel('mcp')).toBe('MCP server');
    expect(kindLabel('artifact')).toBe('File');
    expect(kindLabel('tool')).toBe('Tool');
    expect(kindLabel('plugin')).toBe('Code plugin');
  });

  it('shows the name, kind and version, with the summary apart, and writes hidden characters out', () => {
    const line = itemLine(entry({ name: `pdf${RLO}tools`, summary: `a${ZWSP}b` }));
    expect(line.title).toMatch(/ · Skill$/u);
    expect(line.title).not.toContain('version');
    expect(line.title).not.toContain(RLO);
    expect(line.summary).not.toContain(ZWSP);
  });
});

describe('a registry block', () => {
  it('lists the items of a registry that verified, and nothing but its problem for one that did not', async () => {
    const shared = await sharedItemFixture();
    const ok = registryBlock(shared.view);
    expect(ok.kind).toBe('ok');
    expect(ok.kind === 'ok' ? ok.items.map(item => item.entry.itemId) : []).toEqual(shared.entries.map(e => e.itemId));
    const problem = registryBlock({
      registryId: shared.view.registryId,
      name: 'Broken',
      revision: 1,
      problem: 'Not signed.',
    });
    expect(problem).toEqual({
      kind: 'problem',
      registryId: shared.view.registryId,
      name: 'Broken',
      sentence: 'Not signed.',
    });
    expect(registryBlock({ registryId: shared.view.registryId, name: 'Odd', revision: 1 })).toMatchObject({
      kind: 'problem',
      sentence: '',
    });
  });
});

describe('a publisher card', () => {
  it('turns each answer into one state', async () => {
    const shared = await sharedItemFixture();
    expect(cardState(refusedAttempt())).toEqual({ kind: 'refused' });
    expect(cardState(failedAttempt('locked', 'Unlock with your passkey first.'))).toEqual({ kind: 'locked' });
    expect(cardState(failedAttempt('unreachable', 'offline'))).toEqual({ kind: 'offline' });
    expect(cardState(failedAttempt('other', 'That did not work.'))).toEqual({
      kind: 'failed',
      sentence: 'That did not work.',
    });
    expect(cardState(okAttempt(shared.browse))).toMatchObject({ kind: 'ok' });
  });

  it('is refused only when the key was marked refused', async () => {
    expect(isRefused(await testSubscription('a', { status: 'refused' }))).toBe(true);
    expect(isRefused(await testSubscription('a'))).toBe(false);
  });
});

describe('opening a link with a key already here', () => {
  it('says what was added', () => {
    const response = { added: [{ name: 'Team tools' }] } as unknown as SharedRedeemResponse;
    expect(redeemView({ kind: 'added', response })).toEqual({ kind: 'added', sentence: 'Added Team tools.' });
  });

  it('says its own sentence when refused, a default when there is none', () => {
    expect(redeemView({ kind: 'refused', sentence: 'Used up.' })).toEqual({ kind: 'refused', sentence: 'Used up.' });
    expect(redeemView({ kind: 'refused' })).toEqual({ kind: 'refused', sentence: JOIN_REFUSED_SENTENCE });
    expect(redeemView({ kind: 'added' })).toEqual({ kind: 'refused', sentence: JOIN_REFUSED_SENTENCE });
  });

  it('asks to unlock first when the controller said the key is locked', () => {
    expect(redeemView({ kind: 'refused', sentence: REDEEM_LOCKED_SENTENCE })).toEqual({
      kind: 'locked',
      sentence: UNLOCK_THEN_LINK,
    });
  });

  it('keeps the locked sentence in step with the one the controller says', () => {
    const locked = new DaemonCallError(403, 'member_locked', 'locked');
    expect(redeemRefusal(locked, 'https://app.example.test')).toBe(REDEEM_LOCKED_SENTENCE);
  });
});

describe('withdrawnSummary', () => {
  it('counts the withdrawn items nobody installed here, in plain words', () => {
    expect(withdrawnSummary([{ itemId: 'a' }], new Map()).rest).toBe(
      "1 item was withdrawn by the publisher. It can't be installed.",
    );
    expect(withdrawnSummary([{ itemId: 'a' }, { itemId: 'b' }], new Map()).rest).toBe(
      "2 items were withdrawn by the publisher. They can't be installed.",
    );
  });
  it('says nothing when nothing was withdrawn', () => {
    expect(withdrawnSummary([], new Map())).toEqual({ installed: [], rest: null });
  });
  it('matches an installed item by id, names it from the record and marks hidden characters', () => {
    const summary = withdrawnSummary([{ itemId: 'a' }, { itemId: 'b' }], new Map([['a', 'pdf\u202Etools']]));
    expect(summary.installed).toHaveLength(1);
    expect(summary.installed[0]?.itemId).toBe('a');
    expect(summary.installed[0]?.name).not.toContain('\u202E');
    expect(summary.rest).toBe("1 more item was withdrawn by the publisher. It can't be installed.");
    expect(withdrawnInstalledLine('standup', true)).toContain('code plugin is parked');
    expect(withdrawnInstalledLine('standup', true)).not.toContain('keeps working');
    expect(withdrawnInstalledLine('pdf-merge')).toBe(
      "pdf-merge was withdrawn by the publisher. If you installed it, it keeps working but gets no updates; it can't be installed again.",
    );
  });
  it('never invents a name for an item it knows only by id', () => {
    expect(withdrawnSummary([{ itemId: 'zzz' }], new Map([['other', 'x']])).installed).toEqual([]);
  });
});

describe('the sentences of an invite for a named person', () => {
  it('should say who they are signing in as and where, in three pieces and in one', () => {
    const sentence = signingInAs('alice', 'box.example.test');
    expect(sentence).toEqual({ before: "You're signing in as ", name: 'alice', after: ' on box.example.test.' });
    expect(plainSentence(sentence)).toBe("You're signing in as alice on box.example.test.");
  });

  it('should say what a first invite does and what a later one does, to the word', () => {
    expect(plainSentence(createPasskeyFor('alice'))).toBe("Create a passkey for alice. You'll use it to sign in here.");
    expect(plainSentence(signInWithPasskey('alice'))).toBe('Sign in with your alice passkey to add this browser.');
  });

  it('should say who the invite is for and who to ask, to the word', () => {
    expect(plainSentence(noPasskeyHere('alice', INVITE_SENDER))).toBe(
      'This invite is for alice. Use alice\'s passkey (on another device: choose "use a phone or tablet"), or ask the person who sent you this link to let you set up a new one.',
    );
  });

  it('should spell out a hidden character in the name and in the machine, never show it raw', () => {
    const hidden = 'al\u202Eice';
    for (const sentence of [
      signingInAs(hidden, 'Stu\u202Edio'),
      createPasskeyFor(hidden),
      signInWithPasskey(hidden),
      noPasskeyHere(hidden, INVITE_SENDER),
    ])
      expect(plainSentence(sentence)).not.toContain('\u202E');
  });
});

describe('the sentence when the publisher ended access', () => {
  it('says it once, and names the copy it is about', () => {
    expect(ENDED_ACCESS_SENTENCE).toBe('The publisher ended your access. No more updates.');
    expect(endedAccessInstalledLine('pdf-tools')).toBe('pdf-tools: The publisher ended your access. No more updates.');
  });
});
