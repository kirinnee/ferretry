import { afterEach, describe, expect, it } from 'bun:test';
import { mount, must } from '@ferretry/app/testing';
import type { AgentProcessFacts } from '@ferretry/app';
import { AgentProcessCard, agentProcessOf } from '../../../../../app/features/workspace/agent-process-card.tsx';

/**
 * THE AGENT PROCESS CARD: what a ferret with no pane (dsh, on the ACP runner) shows where the Console would be. It says what is
 * true (no terminal, so no typing; the chat is the way in), the process's state, when it started, its last turn, and — said out
 * loud — a turn a daemon restart cut off. It is never a pane, a field or a blank box.
 */

const BASE: AgentProcessFacts = { state: 'idle', startedAt: '2026-12-02T10:00:00.000Z' };
const CUT = 'the daemon restarted while this turn was running; it was not finished';

describe('the Agent process card', () => {
  const mounted: { unmount: () => Promise<void> }[] = [];
  afterEach(async () => {
    for (const view of mounted.splice(0)) await view.unmount();
  });
  const draw = async (facts: AgentProcessFacts) => {
    const view = await mount(<AgentProcessCard facts={facts} />);
    mounted.push(view);
    return view.container;
  };
  const row = (card: HTMLElement, name: string): string =>
    must(card.querySelector(`[data-agent-process-row="${name}"]`), `the ${name} row`).textContent ?? '';

  it('says there is no terminal and that Chat is the way in, with no pane and no typing field', async () => {
    const card = await draw(BASE);
    expect(card.querySelector('[data-agent-process]')?.getAttribute('aria-label')).toBe('Agent process');
    expect(card.textContent).toContain('not in a terminal');
    expect(card.textContent).toContain('Chat');
    expect(card.querySelector('input, textarea, [data-console-input], pre')).toBeNull();
  });

  it('says its state in plain words for each of the four states', async () => {
    const words: Record<AgentProcessFacts['state'], string> = {
      starting: 'Starting',
      working: 'Working on a turn',
      idle: 'Waiting for your next message',
      stopped: 'Stopped',
    };
    for (const state of Object.keys(words) as AgentProcessFacts['state'][]) {
      const card = await draw({ ...BASE, state });
      expect(row(card, 'state')).toContain(words[state]);
    }
  });

  it('shows when it started and its last turn as times, or says there was no turn yet', async () => {
    const withTurn = await draw({ ...BASE, lastTurnAt: '2026-12-02T10:05:00.000Z' });
    expect(withTurn.querySelector('[data-agent-process-row="started"] time')?.getAttribute('datetime')).toBe(
      '2026-12-02T10:00:00.000Z',
    );
    expect(withTurn.querySelector('[data-agent-process-row="last-turn"] time')?.getAttribute('datetime')).toBe(
      '2026-12-02T10:05:00.000Z',
    );
    const none = await draw({ state: 'starting' });
    expect(row(none, 'started')).toContain('Not recorded');
    expect(row(none, 'last-turn')).toContain('No turn yet');
  });

  it('says out loud a turn a daemon restart cut off, as a status, and says nothing when there was none', async () => {
    const cut = await draw({ ...BASE, interrupted: CUT });
    const status = must(cut.querySelector('[data-agent-process-interrupted]'), 'the interrupted sentence');
    expect(status.getAttribute('role')).toBe('status');
    expect(status.textContent).toBe(CUT);
    const clean = await draw(BASE);
    expect(clean.querySelector('[data-agent-process-interrupted]')).toBeNull();
  });
});

describe('what the card reads from its panel props', () => {
  it('takes facts only in the shape the chat hands over', () => {
    expect(agentProcessOf({ agentProcess: { state: 'working', startedAt: 'x', interrupted: CUT } })).toEqual({
      state: 'working',
      startedAt: 'x',
      interrupted: CUT,
    });
    expect(agentProcessOf({ agentProcess: { state: 'stopped' } })).toEqual({ state: 'stopped' });
  });

  it('answers nothing for anything else, so a tmux ferret keeps its Console', () => {
    expect(agentProcessOf({})).toBeUndefined();
    expect(agentProcessOf(undefined)).toBeUndefined();
    expect(agentProcessOf({ agentProcess: 'idle' })).toBeUndefined();
    expect(agentProcessOf({ agentProcess: { state: 'exploded' } })).toBeUndefined();
    expect(agentProcessOf({ agentProcess: { state: 'idle', startedAt: 7 } })).toEqual({ state: 'idle' });
  });
});
