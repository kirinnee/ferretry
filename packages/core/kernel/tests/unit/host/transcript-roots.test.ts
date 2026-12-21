import { describe, expect, it } from 'bun:test';
import { harnessTranscriptRoots } from '../../../host/hosted/adapters/real.ts';

describe('the homes the Tail host may read a transcript from', () => {
  it('names the user’s Claude and Codex homes, the runtime homes under the state home, and each private-home harness’s agent homes', () => {
    expect(harnessTranscriptRoots('/home/demo', '/state/fy')).toEqual([
      '/home/demo/.claude',
      '/home/demo/.codex',
      '/state/fy/fleet/homes',
      '/state/fy/state/copilot/agent-homes',
      '/state/fy/state/kiro/agent-homes',
      '/state/fy/state/opencode/agent-homes',
    ]);
  });

  it('names no folder of the state home as a whole: the devices’ and the vault’s files are beside the agent homes', () => {
    const roots = harnessTranscriptRoots('/home/demo', '/state/fy');
    for (const beside of [
      '/state/fy/state',
      '/state/fy/state/devices',
      '/state/fy/state/vault',
      '/state/fy/state/copilot',
      '/state/fy/state/kiro',
      '/state/fy/state/opencode',
    ])
      expect(roots).not.toContain(beside);
    expect(roots.every(root => root !== '/state/fy')).toBe(true);
  });
});
