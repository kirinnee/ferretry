import { describe, expect, test } from 'bun:test';
import type { BusPeer, ProcessKind, ProcessState } from '../../../contract/bus/index.ts';
import type { PluginId } from '../../../contract/ids.ts';
import { HostedRegistry, type RegisteredSupervisor } from '../../../host/hosted/lib/registry.ts';

const KIND = 'tails' as ProcessKind;
const OWNER = 'ferrets' as PluginId;
const OTHER = 'chat' as PluginId;

const supervisor = (state: ProcessState = 'up') => {
  const asked: unknown[] = [];
  const subject: RegisteredSupervisor = {
    peer: (who: unknown) => {
      asked.push(who);
      return { marker: true } as unknown as BusPeer<never>;
    },
    status: () => ({ state }) as never,
  };
  return { subject, asked };
};

describe('the hosted registry', () => {
  test('hands a plugin a peer only for the process it owns, made for that plugin as the owner', () => {
    const registry = new HostedRegistry();
    const { subject, asked } = supervisor();
    registry.register(KIND, OWNER, subject);
    expect(registry.portFor(OWNER).peer('tails')).toEqual({ marker: true } as never);
    expect(asked).toEqual([{ caller: OWNER, principal: { kind: 'owner' } }]);
    expect(registry.portFor(OTHER).peer('tails')).toBeUndefined();
    expect(registry.portFor(OWNER).peer('work')).toBeUndefined();
  });

  test('tells a listener the state now and at each change, until it cancels; another plugin hears nothing', () => {
    const registry = new HostedRegistry();
    registry.register(KIND, OWNER, supervisor('starting').subject);
    const heard: ProcessState[] = [];
    const cancel = registry.portFor(OWNER).onState('tails', state => heard.push(state));
    registry.notify(KIND, 'up');
    cancel();
    registry.notify(KIND, 'draining');
    expect(heard).toEqual(['starting', 'up']);
    const stranger: ProcessState[] = [];
    registry.portFor(OTHER).onState('tails', state => stranger.push(state))();
    registry.portFor(OTHER).onState('tails', state => stranger.push(state));
    registry.notify(KIND, 'up');
    expect(stranger).toEqual([]);
  });

  test('a listener that throws does not stop the others; a kind nobody registered notifies nobody', () => {
    const registry = new HostedRegistry();
    registry.register(KIND, OWNER, supervisor().subject);
    const heard: ProcessState[] = [];
    const port = registry.portFor(OWNER);
    let first = true;
    port.onState('tails', () => {
      if (!first) throw new Error('listener bug');
      first = false;
    });
    port.onState('tails', state => heard.push(state));
    registry.notify(KIND, 'restarting');
    registry.notify('work' as ProcessKind, 'up');
    expect(heard).toEqual(['up', 'restarting']);
  });
});

describe('the hosted registry: processes that come and go', () => {
  test('names the owner of a registered kind, and nobody for one that is not', () => {
    const registry = new HostedRegistry();
    registry.register(KIND, OWNER, supervisor().subject);
    expect(registry.ownerOf(KIND)).toBe(OWNER);
    expect(registry.ownerOf('work' as ProcessKind)).toBeUndefined();
  });

  test('unregistering tells listeners the process stopped, then forgets it', () => {
    const registry = new HostedRegistry();
    const { subject } = supervisor();
    registry.register(KIND, OWNER, subject);
    const heard: ProcessState[] = [];
    registry.portFor(OWNER).onState('tails', state => heard.push(state));
    registry.unregister(KIND, subject);
    expect(heard).toEqual(['up', 'stopped']);
    expect(registry.ownerOf(KIND)).toBeUndefined();
    expect(registry.portFor(OWNER).peer('tails')).toBeUndefined();
  });

  test('a process that was replaced cannot unregister the one that replaced it', () => {
    const registry = new HostedRegistry();
    const old = supervisor().subject;
    const current = supervisor().subject;
    registry.register(KIND, OWNER, old);
    registry.register(KIND, OWNER, current);
    registry.unregister(KIND, old);
    expect(registry.ownerOf(KIND)).toBe(OWNER);
    registry.unregister(KIND, current);
    expect(registry.ownerOf(KIND)).toBeUndefined();
  });
});
