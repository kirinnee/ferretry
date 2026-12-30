/** Which row is a Request: the program's word (kind, or raiser and raise key), never a ferret's, and how a Request and its twins find each other. */
import { describe, expect, test } from 'bun:test';
import {
  oneOffKey,
  oneOffTopicKey,
  requestFlag,
  requestMark,
  type RequestRowFacts,
  ringsAsNotice,
} from '../../contract/v2/index.ts';

const facts = (raiser: string, raiseKey: string | null, extra: Partial<RequestRowFacts> = {}): RequestRowFacts => ({
  type: 'task',
  raisedBy: 'daemon',
  raiser,
  raiseKey,
  ...extra,
});

describe('requestMark', () => {
  test('an approval and an input of the machine are Requests, whatever plugin raises them', () => {
    expect(requestMark(facts('tools', 'tools.need:p:jq:1', { type: 'permission' }))).toBe('own');
    expect(requestMark(facts('warden', 'warden-move.f1.a.b.verdict.e', { type: 'permission' }))).toBe('own');
    expect(requestMark(facts('vault', null, { type: 'input' }))).toBe('own');
  });

  test('a sign-in, an ended login, a held setting, a harness prompt and a paid call are, by raiser and key', () => {
    for (const [raiser, key] of [
      ['accounts', 'accounts.phone-approval:pa_1'],
      ['accounts', 'accounts.sign-in-grant:f1:p:r'],
      ['logins', 'logins.login-ended:work'],
      ['git-accounts', 'git-accounts.signed-out:g1:17'],
      ['mcp', 'mcp.sign-in:linear'],
      ['mcp', 'mcp.evening:2026-12-25'],
      ['kernel', 'config-held:warden.yaml:abc'],
      ['kernel', 'config-held-set:f1'],
      ['kernel', 'ferret-ask:0a1b2c'],
      ['access', 'pair-ask:0a1b2c3d'],
      ['conversation', 'conversation.prompt:p:permission:aa:bb'],
      ['conversation', 'conversation.prompt:p:dialog:aa'],
      ['conversation', 'conversation.prompt:g:f1'],
      ['warden', 'f.mx-1.warden-dialog:abc'],
      ['create', 'create-spend:e1'],
      // Every yes is a Request: a merge, a push, a GitHub command at Ask me and a tool a ferret asks for.
      ['git-accounts', 'merge-press:ab12:1'],
      ['git-accounts', 'gh-ask:ab12:1'],
      ['git-accounts', 'gh-ask:final:ab12:1'],
      ['git-accounts', 'gh-ask:leave:ab12:d1020:cd34:1'],
      ['tools', 'tool-ask:ab12'],
      ['tools', 'tools.update:p:jq:abc:1'],
      // A watch that waits for a yes.
      ['loops', 'loops.watch:F12:ab12'],
      ['loops', 'loops.watch:F12:ab12:2'],
    ] as const)
      expect([raiser, key, requestMark(facts(raiser, key, { type: 'notice' }))]).toEqual([raiser, key, 'own']);
  });

  test('a ferret makes none: not by an approval of its own, not by a key it copies', () => {
    expect(requestMark(facts('f1', null, { type: 'permission', raisedBy: 'agent' }))).toBeUndefined();
    expect(requestMark(facts('f1', null, { type: 'agenda', raisedBy: 'agent' }))).toBeUndefined();
    expect(requestMark(facts('accounts', 'accounts.phone-approval:x', { raisedBy: 'agent' }))).toBeUndefined();
    expect(requestMark(facts('vault', 'vault.input:x', { type: 'input', raisedBy: 'human' }))).toBeUndefined();
  });

  test('a plan, a notice, a ferret’s question at its prompt and another raiser’s look-alike key are none', () => {
    expect(requestMark(facts('board', 'board.plan:F1', { type: 'agenda' }))).toBeUndefined();
    expect(requestMark(facts('board', null, { type: 'agenda' }))).toBeUndefined();
    expect(requestMark(facts('usage', 'budget:work:week', { type: 'notice' }))).toBeUndefined();
    expect(requestMark(facts('logins', 'logins.limit:work', { type: 'notice' }))).toBeUndefined();
    expect(requestMark(facts('conversation', 'conversation.prompt:p:prompt:aa:bb'))).toBeUndefined();
    expect(requestMark(facts('board', 'accounts.phone-approval:x', { type: 'agenda' }))).toBeUndefined();
    expect(requestMark(facts('accounts', 'accountsX', { type: 'notice' }))).toBeUndefined();
    // Named by plugin AND key: a look-alike key of another plugin, or a ferret's copy of one, is none.
    expect(requestMark(facts('board', 'merge-press:ab12:1', { type: 'agenda' }))).toBeUndefined();
    expect(requestMark(facts('git-accounts', 'gh-askX:ab12', { type: 'agenda' }))).toBeUndefined();
    expect(requestMark(facts('git-accounts', 'merge-press:ab12:1', { raisedBy: 'agent' }))).toBeUndefined();
    expect(requestMark(facts('stranger', 'tool-ask:ab12', { type: 'agenda' }))).toBeUndefined();
    // Of Loops the watch alone: a stopped loop is a question with three answers, and a watch that began by itself is only told.
    expect(requestMark(facts('loops', 'loops.held:F12:g1:3', { type: 'yesno' }))).toBeUndefined();
    expect(requestMark(facts('loops', 'loops.alone:F12:g1', { type: 'notice' }))).toBeUndefined();
    expect(requestMark(facts('loops', 'loops.watch:F12:ab12', { raisedBy: 'agent' }))).toBeUndefined();
  });

  test('what an older build made beside a Request is no Request any more: an ordinary item the owner closes', () => {
    expect(requestMark(facts('logins', oneOffKey('logins.login-ended:work'), { type: 'agenda' }))).toBeUndefined();
    expect(requestMark(facts('logins', oneOffTopicKey('logins.login-ended:work'), { type: 'topic' }))).toBeUndefined();
    expect(requestMark(facts('board', oneOffKey('board.x:1'), { type: 'agenda' }))).toBeUndefined();
  });

  test('the sign-in ahead of time has no key: Logins’ own agenda is it, and the topics made beside it are no Request', () => {
    expect(requestMark(facts('logins', null, { type: 'agenda' }))).toBe('own');
    expect(requestMark(facts('logins', null, { type: 'topic' }))).toBeUndefined();
    expect(requestMark(facts('kernel', null, { type: 'topic' }))).toBeUndefined();
    expect(requestMark(facts('logins', null, { type: 'notice' }))).toBeUndefined();
  });
});

describe('what rings the phone by its weight', () => {
  const rings = (row: RequestRowFacts, urgency: number): boolean =>
    ringsAsNotice({ ...row, ...requestFlag(row), urgency });

  test('a line of the program that only tells does from 2 on', () => {
    const line = facts('board', 'board.not-shown:A7:1', { type: 'agenda' });
    expect([1, 2, 3].map(urgency => rings(line, urgency))).toEqual([false, true, true]);
  });

  test('no Request does, whoever raises it and whatever it weighs', () => {
    for (const [raiser, key] of [
      ['kernel', 'config-held:ab12'],
      ['kernel', 'config-held-set:f1'],
      ['kernel', 'ferret-ask:7'],
      ['access', 'pair-ask:7'],
      ['logins', null],
    ] as const)
      expect(
        [2, 3].map(urgency => rings(facts(raiser, key, { type: 'agenda' }), urgency)),
        `${raiser} ${String(key)}`,
      ).toEqual([false, false]);
  });

  test('a notice does as it always did, and an item of a ferret never', () => {
    expect(rings(facts('usage', 'usage.low:1', { type: 'notice' }), 2)).toBe(true);
    expect(rings(facts('usage', 'usage.low:1', { type: 'notice' }), 1)).toBe(false);
    expect(rings(facts('f1', null, { type: 'agenda', raisedBy: 'agent' }), 3)).toBe(false);
  });
});

describe('the short name of a Request', () => {
  test('is 16 hex characters that say nothing of the key; an item has none', () => {
    const own = requestFlag(facts('vault', 'vault.input:0123', { type: 'input' }));
    expect(own.requestKey).toMatch(/^[0-9a-f]{16}$/u);
    expect(requestFlag(facts('logins', null, { type: 'agenda' }))).toEqual({ request: 'own' });
    expect(requestFlag(facts('board', 'board.plan:F1', { type: 'agenda' }))).toEqual({});
  });
});
