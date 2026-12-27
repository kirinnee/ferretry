import { describe, expect, test } from 'bun:test';
import { ownerStanding } from '@ferretry/core-gate/contract/testing';
import { ApiError } from '@ferretry/kernel/contract';
import { FAKE_HARNESS_FACTS } from '../../../../../contract/testing/index.ts';
import { FY_REQUEST_ID_HEADER } from '../../../../../daemon/lib/protocol/headers.ts';
import { MovePreflight } from '../../../../../daemon/lib/moves/preflight-service.ts';
import type { ProcessInventoryPort } from '../../../../../daemon/lib/moves/process-inventory-port.ts';
import { sessionMoveRoutes } from '../../../../../daemon/lib/runtime/mounts/session-move.ts';
import { sessionMoveModule } from '../../../../../daemon/modules/session-move.ts';
import { sessionView } from '../../../../support/daemon/session-view.ts';
import { requestOf } from '../../support/requests.ts';
import { sessionMoveNeedsForTest } from './fixture.ts';

/**
 * AN AGENT THAT KEEPS NO LOG (an ACP agent: Kiro, Antigravity, OpenCode, Copilot, dsh, Ferretry Free) has no open tool to find in
 * one, so the gate asks the agent's OWN runner, for a Restart and for a Change of login alike: a turn or a tool under way is
 * refused in the plain sentence (as a change of model is), an answer that cannot be got is NOT "free", an agent nothing runs is not
 * in anybody's way, and an idle one goes with its conversation kept.
 */

const AGENT = 'fake-agent';
const owner = ownerStanding();
const BUSY = 'The agent is in the middle of a turn. Try again when this turn has ended.';

type State = 'idle' | 'busy' | 'gone' | 'unanswered' | 'throws';

function mounted(state: State) {
  const view = sessionView(
    'wren',
    { harness: AGENT, agent: 'one', model: 'm1' },
    { status: 'running', turnState: 'your-turn' },
  );
  const relaunches: { readonly conversation: unknown; readonly onto: unknown }[] = [];
  const asked: string[] = [];
  const inventory: ProcessInventoryPort = { collect: async () => ({ kind: 'observed', processes: [] }) };
  const preflight = new MovePreflight(inventory, key => (key === AGENT ? FAKE_HARNESS_FACTS : undefined));
  const needs = sessionMoveNeedsForTest({
    storage: {
      findSession: () => ({}),
      readConfig: async () => view.config,
      readState: async () => view.state,
      updateConfig: async () => undefined,
      append: async () => undefined,
    } as never,
    sessions: { get: async () => view } as never,
    restart: {
      record: () => ({ runtime: 'one', harness: AGENT, handle: 'pane-1' }),
      relaunch: async (call: {
        readonly conversation: unknown;
        readonly onto?: unknown;
        committed: () => Promise<void>;
      }) => {
        await call.committed();
        relaunches.push({ conversation: call.conversation, onto: call.onto });
        return { disposition: 'revived' };
      },
    } as never,
    pane: () => ({ identify: async () => undefined, screen: async () => undefined }) as never,
    paneIdentity: async () => 'pane-1',
    preflight,
    login: {
      resolve: async () => ({ ok: true, harness: AGENT, runtime: 'two' }),
      catalog: async () => ({
        harness: AGENT,
        source: 'wrapper-inventory',
        choices: [{ value: 'm1', label: 'M1', reasoningEfforts: [] }],
      }),
      conversation: async () => ({ id: 'conv-1', present: true }),
    } as never,
    agentState: async () => {
      asked.push(state);
      if (state === 'throws') throw new Error('the runner did not answer');
      return state === 'throws' ? 'unanswered' : state;
    },
  });
  const routes = sessionMoveRoutes(sessionMoveModule.build(needs, undefined, undefined).provides, 1);
  const move = async (agent: string, requestId: string) => {
    const route = routes.find(candidate => candidate.path === '/v1/ferrets/:ferretId/move');
    if (route === undefined) throw new Error('no move route');
    return await route.handle(
      requestOf({
        method: 'POST',
        path: '/v1/ferrets/wren/move',
        params: { ferretId: 'wren' },
        headers: { [FY_REQUEST_ID_HEADER]: requestId },
        body: { agent },
        standing: owner,
      }),
    );
  };
  return { move, relaunches, asked };
}

async function refusal(work: Promise<unknown>): Promise<ApiError> {
  try {
    await work;
  } catch (error) {
    if (error instanceof ApiError) return error;
    throw error;
  }
  throw new Error('the route answered instead of refusing');
}

/** Restart is a move onto the runtime the ferret is on; Change login is one onto another. */
const WAYS = [
  ['Restart', 'one'],
  ['Change login', 'two'],
] as const;

describe.each(WAYS)('%s of an agent that keeps no log', (_way, agent) => {
  test('an idle agent goes, on the conversation it had', async () => {
    const m = mounted('idle');
    await m.move(agent, 'req-1');
    expect(m.asked).toEqual(['idle']);
    expect(m.relaunches).toHaveLength(1);
    expect(m.relaunches[0]?.conversation).toEqual({ kind: 'resume' });
  });

  test('a turn or a tool under way is refused in the plain sentence, and nothing is relaunched', async () => {
    const m = mounted('busy');
    const answered = await refusal(m.move(agent, 'req-1'));
    expect(answered.status).toBe(409);
    expect(answered.message).toContain(BUSY);
    expect(m.relaunches).toEqual([]);
  });

  test('a runner that does not answer is not "free": refused, and nothing is relaunched', async () => {
    for (const state of ['unanswered', 'throws'] as const) {
      const m = mounted(state);
      const answered = await refusal(m.move(agent, 'req-1'));
      expect(answered.status).toBe(409);
      expect(answered.message).toContain('did not answer');
      expect(m.relaunches).toEqual([]);
    }
  });

  test('an agent nothing runs is not in anybody’s way', async () => {
    const m = mounted('gone');
    await m.move(agent, 'req-1');
    expect(m.relaunches).toHaveLength(1);
  });
});
