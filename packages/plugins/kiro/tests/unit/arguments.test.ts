import { describe, expect, test } from 'bun:test';
import { kiroArguments, refuseCloud } from '../../daemon/harness.ts';

describe('the Kiro launch argv', () => {
  test('skip mode trusts all tools; auto mode keeps Kiro’s own prompts; neither trusts the workspace by itself', () => {
    expect(kiroArguments({ permissionMode: 'skip' })).toEqual(['chat', '--trust-all-tools']);
    expect(kiroArguments({ permissionMode: 'auto' })).toEqual(['chat']);
  });
  test('the workspace is trusted only when the owner turned that on, in either mode', () => {
    expect(kiroArguments({ permissionMode: 'auto', trustWorkspace: true })).toEqual(['chat', '--trust-workspace']);
    expect(kiroArguments({ permissionMode: 'skip', trustWorkspace: true })).toEqual([
      'chat',
      '--trust-workspace',
      '--trust-all-tools',
    ]);
    expect(kiroArguments({ permissionMode: 'auto', trustWorkspace: false })).toEqual(['chat']);
  });
  test('model, effort and a resumed session ride as their own flags', () => {
    expect(
      kiroArguments({
        permissionMode: 'auto',
        model: 'auto',
        effort: 'high',
        resume: '3f2b8c1e-9a4d-4e6f-8b7a-0c1d2e3f4a5b',
      }),
    ).toEqual(['chat', '--resume-id', '3f2b8c1e-9a4d-4e6f-8b7a-0c1d2e3f4a5b', '--model', 'auto', '--effort', 'high']);
  });
  test('the argv can never carry the cloud sandbox flags, whatever the inputs', () => {
    for (const mode of ['auto', 'skip'] as const)
      for (const input of [
        {},
        { model: 'claude-sonnet-4.5' },
        { effort: 'max' },
        { resume: 'abc-123' },
        { model: 'a', effort: 'low', resume: 'b' },
      ]) {
        const args = kiroArguments({ permissionMode: mode, ...input });
        expect(args.some(arg => /^--(?:cloud|repo)\b/u.test(arg))).toBe(false);
      }
  });
  test('a value that could read as a flag, or an unknown effort, is refused before launch', () => {
    expect(() => kiroArguments({ permissionMode: 'skip', model: '--cloud' })).toThrow('plain id');
    expect(() => kiroArguments({ permissionMode: 'skip', model: '-a' })).toThrow('plain id');
    expect(() => kiroArguments({ permissionMode: 'skip', resume: '--cloud' })).toThrow('not a valid session ID');
    expect(() => kiroArguments({ permissionMode: 'skip', resume: '--repo=x' })).toThrow('not a valid session ID');
    expect(() => kiroArguments({ permissionMode: 'skip', effort: 'turbo' })).toThrow('effort levels');
  });
  test('the cloud guard refuses any argv that names the sandbox, in either spelling, and passes the rest through', () => {
    for (const bad of [['--cloud'], ['chat', '--repo', 'x'], ['--cloud=1'], ['--repo=a/b']])
      expect(() => refuseCloud(bad)).toThrow('never used');
    expect(refuseCloud(['chat', '--trust-workspace'])).toEqual(['chat', '--trust-workspace']);
  });
});
