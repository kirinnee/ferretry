import { describe, expect, test } from 'bun:test';
import { StartableWatchSpecSchema, WATCH_CONFIG, WatchSettingsSchema } from '../../contract/index.ts';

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

  test('an http target that is not a URL is REFUSED, never a throw (a typo is a 400, not a 500)', () => {
    for (const target of ['not a url', 'http://', 'https://a b', '://x', 'example.com/health'])
      expect(() => refusal(base({ kind: 'http', target }))).not.toThrow();
    for (const target of ['not a url', 'http://', 'https://a b'])
      expect(refusal(base({ kind: 'http', target }))).toContain('URL');
  });

  test('a target or a wake with a control, bidirectional or zero-width character is refused: the owner must see what runs', () => {
    const hidden = [
      '\r',
      '\x1b',
      '\x07',
      '\x7f',
      '\x85',
      '\u202e',
      '\u2066',
      '\u200b',
      '\u200d',
      '\ufeff',
      '\u2028',
      '\n',
    ];
    for (const char of hidden) {
      for (const kind of ['command', 'file']) {
        expect(refusal(base({ kind, target: `tail -n 5 app.log${char}x` }))).toContain('control');
      }
      expect(refusal(base({ kind: 'http', target: `https://example.com/${char}` }))).toBeDefined();
      expect(refusal(base({ kind: 'command', target: 'true' }, { wake: `:aniya${char}` }))).toBeDefined();
    }
    // a tab is a space the eye sees; everything else printable is fine
    expect(refusal(base({ kind: 'command', target: 'awk\t-F: 1 f | head -n 2 # ünï ✓' }))).toBeUndefined();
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

describe('config/watch.yaml: a raise of a limit waits for the owner, a cut does not', () => {
  const settings = (over: Record<string, unknown>) => WatchSettingsSchema.parse(over);

  test('a larger maxProbes or brokenAfter is held, with its sentence; a smaller one or the same is not', () => {
    const base = settings({});
    expect(WATCH_CONFIG.loosens(base, settings({ maxProbes: 8 }))).toEqual([
      'the limit of watches that look at once goes up from 4 to 8',
    ]);
    expect(WATCH_CONFIG.loosens(base, settings({ brokenAfter: 50 }))).toEqual([
      'the number of failed looks after which a watch says it is broken goes up from 3 to 50',
    ]);
    expect(WATCH_CONFIG.loosens(base, settings({ maxProbes: 2, brokenAfter: 1 }))).toEqual([]);
    expect(WATCH_CONFIG.loosens(base, base)).toEqual([]);
  });
});
