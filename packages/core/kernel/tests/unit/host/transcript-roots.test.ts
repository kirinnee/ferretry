import { describe, expect, it } from 'bun:test';
import { harnessTranscriptRoots, ownTranscriptRoots } from '../../../host/hosted/adapters/real.ts';

describe('the homes the Tail host may read a transcript from', () => {
  it('names the user’s Claude and Codex homes, the runtime homes under the state home, and each private-home harness’s agent homes', () => {
    expect(harnessTranscriptRoots('/home/demo', '/state/fy')).toEqual([
      '/home/demo/.claude',
      '/home/demo/.codex',
      '/state/fy/fleet/homes',
      '/state/fy/state/copilot/agent-homes',
      '/state/fy/state/kiro/agent-homes',
      '/state/fy/state/opencode/agent-homes',
      '/state/fy/state/acp/transcripts',
    ]);
  });

  it('adds, for this daemon’s own Tail host alone, the conversations of the Claude and Codex pools and the homes that could not be pooled', () => {
    expect(ownTranscriptRoots('/home/demo', '/state/fy')).toEqual([
      ...harnessTranscriptRoots('/home/demo', '/state/fy'),
      '/state/fy/state/claude-code/history-pool/projects',
      '/state/fy/state/claude-code/agent-homes',
      '/state/fy/state/codex/history-pool/sessions',
      '/state/fy/state/codex/agent-homes',
    ]);
  });

  it('names no folder of the state home as a whole: the devices’ and the vault’s files are beside the agent homes', () => {
    const roots = ownTranscriptRoots('/home/demo', '/state/fy');
    for (const beside of [
      '/state/fy/state',
      '/state/fy/state/devices',
      '/state/fy/state/vault',
      '/state/fy/state/copilot',
      '/state/fy/state/kiro',
      '/state/fy/state/opencode',
      '/state/fy/state/claude-code',
      '/state/fy/state/codex',
      // The pool also holds pasted text, shell snapshots and Codex's own database: only the conversations are read.
      '/state/fy/state/claude-code/history-pool',
      '/state/fy/state/codex/history-pool',
      // The ACP runner's own folder: only its record files are read, never its pending turns, children or sequence numbers.
      '/state/fy/state/acp',
      '/state/fy/state/acp/pending',
      '/state/fy/state/acp/children',
      '/state/fy/state/acp/high-seq',
    ])
      expect(roots).not.toContain(beside);
    expect(roots.every(root => root !== '/state/fy')).toBe(true);
  });
});
