import { describe, it } from 'bun:test';
import should from 'should';
import type { FerretSummary, MoveOptions } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { McpOAuthConnection } from '@ferretry/plugin-mcp/contract';
import { fakeConversation } from '@ferretry/plugin-conversation/contract/testing';
import { fakeRuntimes } from '@ferretry/plugin-runtimes/contract/testing';
import { fakeTerminals } from '@ferretry/plugin-terminals/contract/testing';
import { ok } from '@ferretry/std';
import type { BehindEvent } from '../../daemon/lib/mcp-behind.ts';
import { createWardenSubsystem } from '../../daemon/subsystem.ts';
import { wardenAsks } from '../support/asks.ts';
import { fakeKernel, wardenConfig } from '../support/kernel.ts';

/**
 * MCP behind through the real subsystem: the event reaches the feature and lands in the Warden's own status, by ferret and
 * server. Whatever the config says, nobody is restarted, moved, asked or messaged, and what is listed survives a restart.
 */

const START = '2026-12-20T20:00:00.000Z';
const TICK = 10_000;

function world(config: unknown = { enabled: true }) {
  const fake = fakeKernel({ config: wardenConfig(config), start: START });
  const ferrets = new FakeFerrets();
  const acts: string[] = [];
  Object.assign(ferrets, {
    move: async (ferret: string, runtime: string, _asked: MoveOptions) => {
      acts.push(`move ${ferret} ${runtime}`);
      return ok((await ferrets.get(ferretId(ferret))) as FerretSummary);
    },
    resume: async (ferret: string) => {
      acts.push(`resume ${ferret}`);
      return ok((await ferrets.get(ferretId(ferret))) as FerretSummary);
    },
  });
  const add = (id: string, mode: 'auto' | 'interactive', state: FerretSummary['state'] = 'idle') => {
    ferrets.add({ id: ferretId(id), mode, state, runtime: 'claude-a', model: 'claude-opus-5-5', effort: 'high' });
    ferrets.setPrompt(ferretId(id), { turnState: 'your-turn', turnStateAt: START });
  };
  add('own', 'interactive');
  add('auto', 'auto');
  const conversation = fakeConversation({ now: () => new Date(fake.clock.nowMs()).toISOString() as never });
  const { asks } = wardenAsks();
  const connections: McpOAuthConnection[] = [
    { component: 'linear', state: 'signed-in', renewable: true, origin: 'machine', secrets: [] } as never,
  ];
  let disarm: (() => void) | undefined;
  let behindListeners: ((event: BehindEvent) => Promise<void>)[] = [];
  let launchListeners: ((ferret: string, left: boolean) => void)[] = [];
  let status!: ReturnType<typeof createWardenSubsystem>['status'];
  const boot = () => {
    behindListeners = [];
    launchListeners = [];
    const subsystem = createWardenSubsystem({
      kernel: fake.kernel,
      behindListeners,
      launchListeners,
      ferrets,
      conversation,
      asks,
      usage: () => undefined,
      board: () => undefined,
      runtimes: () => fakeRuntimes(),
      terminals: () => fakeTerminals([], {}),
      mcp: () => ({ connections: async () => connections }),
      monotonicMs: () => fake.kernel.clock.nowMs(),
    });
    disarm = subsystem.arm();
    status = subsystem.status;
  };
  boot();
  const settle = async (): Promise<void> => {
    for (let turn = 0; turn < 6; turn += 1) await new Promise(resolve => setTimeout(resolve, 2));
  };
  return {
    ...fake,
    ferrets,
    acts,
    connections,
    conversation,
    asks,
    status: () => status(),
    scopedStatus: () => status({ mayRead: () => false }),
    behind: async (ids: readonly string[] = ['own', 'auto'], server = 'linear'): Promise<void> => {
      for (const listener of behindListeners) await listener({ server, reason: 'signed-in', ferrets: [...ids] });
      await settle();
    },
    launch: async (id: string): Promise<void> => {
      for (const listener of launchListeners) listener(id, false);
      await settle();
    },
    tick: async (times = 1): Promise<void> => {
      for (let turn = 0; turn < times; turn += 1) {
        await fake.clock.advance(TICK);
        await settle();
      }
    },
    restart: () => {
      disarm?.();
      boot();
    },
  };
}

const both = [
  { ferret: 'auto', servers: ['linear'] },
  { ferret: 'own', servers: ['linear'] },
];

describe('MCP behind in the Warden', () => {
  it('should list the ferrets that miss a server by name, and nothing else, for the owner only', async () => {
    const w = world();
    await w.behind();
    should((await w.status()).mcpOutdated).eql(both);
    should((await w.scopedStatus()).mcpOutdated).be.undefined();
  });

  it('should keep an interactive ferret listed over many ticks while it runs, and never act, with every switch on', async () => {
    const w = world({
      enabled: true,
      mayActAlone: {
        nudge: true,
        resume: true,
        restart: true,
        failover: true,
        stop: true,
        closeLeftovers: true,
        kill: true,
      },
    });
    await w.behind();
    await w.tick(12);
    should((await w.status()).mcpOutdated).eql(both);
    should(w.acts).eql([]);
    should((await w.conversation.sends(ferretId('own'))).sends).eql([]);
    should((await w.conversation.sends(ferretId('auto'))).sends).eql([]);
  });

  it('should list the same with the Warden off, and act on nobody', async () => {
    const w = world({ enabled: false });
    await w.behind();
    await w.tick(3);
    should((await w.status()).mcpOutdated).eql(both);
    should(w.acts).eql([]);
  });

  it('should keep the list across a daemon restart', async () => {
    const w = world();
    await w.behind();
    w.restart();
    await w.tick(3);
    should((await w.status()).mcpOutdated).eql(both);
    should(w.acts).eql([]);
  });

  it('should drop a row when its ferret restarts with the server, and when it stops', async () => {
    const w = world();
    await w.behind();
    await w.launch('own');
    should((await w.status()).mcpOutdated).eql([{ ferret: 'auto', servers: ['linear'] }]);
    w.ferrets.add({ id: ferretId('auto'), mode: 'auto', state: 'stopped', runtime: 'claude-a' });
    should((await w.status()).mcpOutdated).eql([]);
    should(w.acts).eql([]);
  });

  it('should hide a row while the server needs a sign-in, keep it, and show it again after the sign-in', async () => {
    const w = world();
    await w.behind();
    w.connections[0] = { ...w.connections[0]!, state: 'needs-sign-in' };
    should((await w.status()).mcpOutdated).eql([]);
    should((await w.status()).mcpOutdated).eql([]);
    // an event while it waits (a ferret that started against the refusal) adds its row too
    await w.behind(['auto']);
    w.restart();
    should((await w.status()).mcpOutdated).eql([]);
    w.connections[0] = { ...w.connections[0]!, state: 'signed-in' };
    should((await w.status()).mcpOutdated).eql(both);
  });

  it('should drop a row when the server is gone', async () => {
    const w = world();
    await w.behind();
    w.connections.length = 0;
    should((await w.status()).mcpOutdated).eql([]);
    should(w.acts).eql([]);
  });
});
