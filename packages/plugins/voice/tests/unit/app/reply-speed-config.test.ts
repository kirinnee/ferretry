import { describe, expect, it } from 'bun:test';
import { readReplySpeed, withReplySpeed } from '../../../app/lib/reply-speed-config.ts';
import { readReplyVoice, withReplyVoice } from '../../../app/lib/reply-voice-config.ts';

const FILE =
  '# yaml-language-server: $schema=./.schema/voice.json\n# mine\ndefaultEngine: parakeet\nreplyVoice:\n  provider: elevenlabs # keep\n';

describe("the computer's voice speed in voice.yaml", () => {
  it('is 1.0 from an empty file, from an old file, and from one that names no speed', () => {
    expect(readReplySpeed('')).toBe(1);
    expect(readReplySpeed(FILE)).toBe(1);
  });

  it('writes only its own key and keeps the owner’s comments and the other reply settings', () => {
    const next = withReplySpeed(FILE, 1.5) ?? '';
    expect(next).toContain('# mine');
    expect(next).toContain('provider: elevenlabs # keep');
    expect(next).toContain('defaultEngine: parakeet');
    expect(readReplySpeed(next)).toBe(1.5);
    expect(readReplyVoice(next)).toMatchObject({ provider: 'elevenlabs' });
  });

  it('choosing 1.0 deletes the key (an older daemon refuses a file that carries it) and an empty replyVoice goes with it', () => {
    const on = withReplySpeed('', 2) ?? '';
    expect(on).toContain('speed: 2');
    const back = withReplySpeed(on, 1) ?? '';
    expect(back).not.toContain('speed');
    expect(back).not.toContain('replyVoice');
    expect(readReplySpeed(back)).toBe(1);
    // The other reply settings stay when only the speed goes.
    const kept = withReplySpeed(withReplySpeed(FILE, 1.2) ?? '', 1) ?? '';
    expect(kept).toContain('provider: elevenlabs');
    expect(kept).not.toContain('speed');
  });

  it('a speed the voice does not take, or a file that does not check, is not written', () => {
    expect(withReplySpeed('', 2.5)).toBeNull();
    expect(withReplySpeed('', 1.25)).toBeNull();
    expect(withReplySpeed('replyVoice:\n  provider: openai\n', 1.5)).toBeNull();
    expect(readReplySpeed('replyVoice:\n  speed: 3\n')).toBeNull();
  });

  it('choosing the voice source afterwards leaves the speed alone', () => {
    const fast = withReplySpeed('', 1.7) ?? '';
    const next = withReplyVoice(fast, { provider: 'elevenlabs' }) ?? '';
    expect(readReplySpeed(next)).toBe(1.7);
    expect(readReplySpeed(withReplyVoice(next, { provider: 'kokoro' }) ?? '')).toBe(1.7);
  });
});
