import { describe, expect, it } from 'bun:test';
import { agentMarkText } from '../../../src/ui/agent-row.tsx';

describe('the mark in front of an agent', () => {
  it('tells Claude Code and Codex apart', () => {
    expect(agentMarkText('Claude Code')).toBe('CC');
    expect(agentMarkText('Codex')).toBe('CO');
    expect(agentMarkText('Claude Code')).not.toBe(agentMarkText('Codex'));
  });
  it('takes two initials of a long name, two letters of a short one, nothing of an empty one', () => {
    expect(agentMarkText('Open Code Agent')).toBe('OC');
    expect(agentMarkText('Kiro')).toBe('KI');
    expect(agentMarkText('  ')).toBe('');
  });
});
