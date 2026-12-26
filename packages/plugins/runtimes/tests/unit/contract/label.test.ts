import { describe, expect, it } from 'bun:test';
import {
  AccountChangeSchema,
  labelTaken,
  labelTakenSentence,
  RUNTIME_LABEL_MAX,
  RuntimeFileSchema,
  RuntimeLabelSchema,
  runtimeWords,
  RuntimesFileSchema,
  isMachineMadeRuntimeName,
} from '../../../contract/index.ts';

describe('the label a person gives a runtime', () => {
  it('is trimmed, any letters and spaces, 1 to 60 characters', () => {
    expect(RuntimeLabelSchema.parse('  GLM work  ')).toBe('GLM work');
    expect(RuntimeLabelSchema.parse('Ünïcode — 日本 ok')).toBe('Ünïcode — 日本 ok');
    expect(RuntimeLabelSchema.parse('a'.repeat(RUNTIME_LABEL_MAX))).toHaveLength(RUNTIME_LABEL_MAX);
    for (const bad of ['', '   ', 'a'.repeat(RUNTIME_LABEL_MAX + 1)])
      expect(RuntimeLabelSchema.safeParse(bad).success).toBe(false);
  });

  it('holds no control character or line break', () => {
    for (const bad of [
      'two\nlines',
      'cr\rhere',
      'tab\there',
      'nul\u0000',
      'del\u007f',
      'c1\u0085',
      'a\u2028b',
      'a\u2029b',
    ])
      expect(RuntimeLabelSchema.safeParse(bad).success).toBe(false);
  });

  it('is an optional key of a runtime file, and the wire takes it on a put and as its own change', () => {
    expect(RuntimeFileSchema.parse({ login: 'a', profile: 'p', label: ' Mine ' }).label).toBe('Mine');
    expect(RuntimeFileSchema.safeParse({ login: 'a', profile: 'p', label: '' }).success).toBe(false);
    expect(RuntimeFileSchema.parse({ login: 'a', profile: 'p' })).not.toHaveProperty('label');
    expect(AccountChangeSchema.safeParse({ kind: 'runtime.label', name: 'x', label: 'Name' }).success).toBe(true);
    expect(AccountChangeSchema.safeParse({ kind: 'runtime.label', name: 'x', label: '\n' }).success).toBe(false);
    const put = { kind: 'runtime.put', name: 'x', credential: 'c', profile: 'p', create: true };
    expect(AccountChangeSchema.safeParse({ ...put, label: 'L', model: 'm' }).success).toBe(true);
    expect(AccountChangeSchema.safeParse({ ...put, model: '' }).success).toBe(false);
  });

  it('says two runtimes may not show one name, ignoring case', () => {
    expect(labelTaken([undefined, 'GLM work'], 'glm WORK')).toBe(true);
    expect(labelTaken(['Other', undefined], 'glm work')).toBe(false);
    expect(labelTaken([], 'x')).toBe(false);
    expect(labelTakenSentence('Mine')).toBe('Mine is already the name of another runtime.');
  });
});

describe('runtimes.yaml withoutRuntime', () => {
  it('is an optional list of login ids, and a file without it parses to a file without it', () => {
    expect(RuntimesFileSchema.parse({ withoutRuntime: ['claude-you'] }).withoutRuntime).toEqual(['claude-you']);
    expect(RuntimesFileSchema.parse({ autoResume: false })).toEqual({ autoResume: false });
  });
});

describe('the label in the words a person reads', () => {
  const base = {
    name: 'claude-you',
    harness: 'claude-code' as const,
    credential: { id: 'claude-you', store: 'host' as const, label: 'the login’s own label' },
  };

  it('wins over every other word, and the login’s label is a different thing', () => {
    const named = (runtime: typeof base & { label?: string; namedByOwner?: true }) =>
      runtimeWords([runtime], undefined).get(runtime.name)?.name;
    expect(named({ ...base, label: 'GLM work' })).toBe('GLM work');
    expect(named({ ...base, label: 'GLM work', namedByOwner: true })).toBe('GLM work');
    // The login's own label is the second half of ITS name, never a way of signing in.
    expect(named(base)).toBe('Claude · the login’s own label');
  });

  it('is never read as a machine-made name', () => {
    expect(isMachineMadeRuntimeName(base)).toBe(true);
    expect(isMachineMadeRuntimeName({ ...base, label: 'GLM work' })).toBe(false);
  });
});
