import { describe, expect, test } from 'bun:test';
import { refuseSharedCache, allocatePrivateEngineDirs } from '../../realworld/voice-accuracy/private-engines.ts';

describe('the accuracy harness never gets the shared engine cache', () => {
  test('a path in or equal to the shared cache throws', () => {
    expect(() => refuseSharedCache('/tmp/claude-1000/vc-native-bench')).toThrow();
    expect(() => refuseSharedCache('/tmp/claude-1000/vc-native-bench/real/speech')).toThrow();
    expect(() => refuseSharedCache('/tmp/claude-1000/vc-native-bench/../vc-native-bench/real/reply')).toThrow();
  });

  test('a private path passes, and a missing one is allocated private', () => {
    expect(refuseSharedCache('/tmp/claude-1000/c59-acc/speech')).toBe('/tmp/claude-1000/c59-acc/speech');
    expect(refuseSharedCache('/tmp/claude-1000/vc-native-bench-other/x')).toBe(
      '/tmp/claude-1000/vc-native-bench-other/x',
    );
    const env: Record<string, string | undefined> = { FY_REPLY_VOICE_DIR: '/tmp/claude-1000/c59-acc/reply' };
    allocatePrivateEngineDirs(env);
    expect(env.FY_REPLY_VOICE_DIR).toBe('/tmp/claude-1000/c59-acc/reply');
    expect(env.FY_VOICE_ENGINE_DIR).toMatch(/voiceacc-FY_VOICE_ENGINE_DIR-/);
  });

  test('a shared path given through the environment throws before anything is installed', () => {
    expect(() =>
      allocatePrivateEngineDirs({ FY_VOICE_ENGINE_DIR: '/tmp/claude-1000/vc-native-bench/real/speech' }),
    ).toThrow();
  });
});
