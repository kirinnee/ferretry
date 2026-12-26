import { describe, expect, it } from 'bun:test';
import { RuntimeCatalogSchema } from '@ferretry/plugin-runtimes/contract';
import { readyRuntimes } from '../../../app/views/first-ferret-model.ts';

const runtime = (name: string, extra: { launch?: object; harness?: string } = {}) => ({
  id: `rt-${name}`,
  name,
  wrapper: name,
  harness: 'claude-code' as const,
  credential: { id: `login-${name}`, store: 'host', status: 'ready' },
  profile: 'Default',
  stack: {
    harness: extra.harness ?? 'claude-code',
    available: { available: true },
    applied: [],
    skipped: [],
    conflicts: [],
    partial: [],
  },
  modelSet: { source: 'harness-default' },
  launch: { available: true },
  sameAs: [],
  ...extra,
});
const answer = (...rows: ReturnType<typeof runtime>[]) =>
  RuntimeCatalogSchema.parse({ format: 'present', runtimes: rows });
const login = (id: string, email: string) => ({ id, harness: 'claude-code', store: 'host' as const, email });

describe('readyRuntimes: the tools a first ferret can start on, by the one name every screen gives them', () => {
  it('names the second "Claude 2" and says its tool beside it when the FIRST of two logins is signed out', () => {
    const rows = answer(
      runtime('claude-a', { launch: { available: false, reason: 'Sign in first.' } }),
      runtime('claude-b'),
    );
    const ready = readyRuntimes(rows, [
      login('login-claude-a', 'a@example.test'),
      login('login-claude-b', 'b@example.test'),
    ]);
    expect(ready).toEqual([{ wrapper: 'claude-b', label: 'Claude 2', hint: 'Claude Code · b@example.test' }]);
    // The logins not read: the same names, no account to say.
    expect(readyRuntimes(rows, undefined)).toEqual([{ wrapper: 'claude-b', label: 'Claude 2', hint: 'Claude Code' }]);
  });

  it('says a Codex login "ChatGPT" and its tool "Codex", so nothing is left saying which tool it is', () => {
    const codex = { ...runtime('codex-a'), harness: 'codex' as const };
    expect(readyRuntimes(answer(codex), undefined)).toEqual([{ wrapper: 'codex-a', label: 'ChatGPT', hint: 'Codex' }]);
  });

  it('reads nothing from an answer that is not a catalog', () => {
    expect(readyRuntimes({ nonsense: true }, undefined)).toEqual([]);
  });
});
