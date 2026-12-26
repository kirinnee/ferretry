/** Which row is a Request: the program's word (kind, or raiser and raise key), never a ferret's, and how a Request and its twins find each other. */
import { describe, expect, test } from 'bun:test';
import {
  type AskRow,
  oneOffKey,
  oneOffTopicKey,
  requestFlag,
  requestMark,
  type RequestRowFacts,
  withoutTwins,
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
      ['conversation', 'conversation.prompt:p:permission:aa:bb'],
      ['conversation', 'conversation.prompt:p:dialog:aa'],
      ['conversation', 'conversation.prompt:g:f1'],
      ['warden', 'f.mx-1.warden-dialog:abc'],
      ['create', 'create-spend:e1'],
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
  });

  test('what was made beside a Request is its twin; the same made beside anything else is an item', () => {
    expect(requestMark(facts('logins', oneOffKey('logins.login-ended:work'), { type: 'agenda' }))).toBe('twin');
    expect(requestMark(facts('logins', oneOffTopicKey('logins.login-ended:work'), { type: 'topic' }))).toBe('twin');
    expect(requestMark(facts('board', oneOffKey('board.x:1'), { type: 'agenda' }))).toBeUndefined();
  });

  test('the sign-in ahead of time has no key: Logins’ own agenda is it, and the topics made for it and for a held setting are twins', () => {
    expect(requestMark(facts('logins', null, { type: 'agenda' }))).toBe('own');
    expect(requestMark(facts('logins', null, { type: 'topic' }))).toBe('twin');
    expect(requestMark(facts('kernel', null, { type: 'topic' }))).toBe('twin');
    expect(requestMark(facts('logins', null, { type: 'notice' }))).toBeUndefined();
  });
});

describe('a Request and its twins', () => {
  const key = 'vault.input:0123';
  const own = requestFlag(facts('vault', key, { type: 'input' }));
  const twin = requestFlag(facts('vault', oneOffKey(key), { type: 'agenda' }));
  const topic = requestFlag(facts('vault', oneOffTopicKey(key), { type: 'topic' }));

  test('share one short name that says nothing of the key; an item has none', () => {
    expect(own.requestKey).toMatch(/^[0-9a-f]{16}$/u);
    expect([twin.requestKey, topic.requestKey]).toEqual([own.requestKey, own.requestKey]);
    expect(requestFlag(facts('logins', null, { type: 'agenda' }))).toEqual({ request: 'own' });
    expect(requestFlag(facts('board', 'board.plan:F1', { type: 'agenda' }))).toEqual({});
  });

  test('a twin is left out while its Request is there, and stays when it is the only one that says it', () => {
    const row = (id: string, flag: Pick<AskRow, 'request' | 'requestKey'>) => ({ id, ...flag });
    const other = requestFlag(facts('vault', oneOffKey('vault.input:9999'), { type: 'agenda' }));
    const keyless = requestFlag(facts('logins', null, { type: 'topic' }));
    const rows = [row('own', own), row('twin', twin), row('other', other), row('keyless', keyless), row('item', {})];
    expect(withoutTwins(rows).map(each => each.id)).toEqual(['own', 'other', 'keyless', 'item']);
    expect(withoutTwins([row('twin', twin)]).map(each => each.id)).toEqual(['twin']);
  });
});
