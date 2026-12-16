import { describe, expect, test } from 'bun:test';
import { StartableWatchSpecSchema } from '../../contract/index.ts';

const base = (probe: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
  probe: { timeoutSec: 10, ...probe },
  everySec: 60,
  window: 'forever',
  rules: [{ kind: 'contains', text: 'x' }],
  wake: ':aniya',
  decisionApi: false,
  modelFilter: false,
  ...over,
});
const refusal = (input: unknown): string | undefined => {
  const parsed = StartableWatchSpecSchema.safeParse(input);
  return parsed.success ? undefined : parsed.error.issues[0]?.message;
};

describe('a watch spec is checked when it is written (D6)', () => {
  test('a blank command, file or github target is refused', () => {
    for (const kind of ['command', 'file', 'github']) expect(refusal(base({ kind, target: '   ' }))).toContain('blank');
  });

  test('a NUL byte is refused', () => {
    expect(refusal(base({ kind: 'command', target: 'echo\0hi' }))).toContain('NUL');
  });

  test('a github target is owner/repo or owner/repo#n, nothing else', () => {
    expect(refusal(base({ kind: 'github', target: 'kirinnee/ferretry' }))).toBeUndefined();
    expect(refusal(base({ kind: 'github', target: 'kirinnee/ferretry#12' }))).toBeUndefined();
    for (const bad of ['ferretry', 'a/b/c', 'a/b#', 'a/b#0', '-a/b', 'a/b c', 'https://github.com/a/b'])
      expect(refusal(base({ kind: 'github', target: bad }))).toContain('owner/repo');
  });

  test('a URL with a name or password in it is refused: a watch carries no secret', () => {
    expect(refusal(base({ kind: 'http', target: 'https://user:pw@example.com/x' }))).toContain('secret');
    expect(refusal(base({ kind: 'http', target: 'https://example.com/health' }))).toBeUndefined();
  });

  test('a file probe stays inside the lead folder', () => {
    expect(refusal(base({ kind: 'file', target: '/etc/passwd' }))).toContain('inside');
    expect(refusal(base({ kind: 'file', target: '../../etc/passwd' }))).toContain('inside');
    expect(refusal(base({ kind: 'file', target: 'logs/app.log' }))).toBeUndefined();
  });

  test('Part D still refuses what it refused: a rule-less watch, exit-nonzero on a file probe', () => {
    expect(refusal(base({ kind: 'command', target: 'true' }, { rules: [] }))).toBeDefined();
    expect(refusal(base({ kind: 'file', target: 'a' }, { rules: [{ kind: 'exit-nonzero' }] }))).toBeDefined();
  });
});
