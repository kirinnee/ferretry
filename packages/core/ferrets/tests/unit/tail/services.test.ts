import { describe, expect, test } from 'bun:test';
import type { TailImplementation } from '@ferretry/kernel/contract';
import type { BusPayload, ProcessIdentity, TailService, TailServiceContext } from '@ferretry/kernel/contract/bus';
import { fixedClock } from '@ferretry/kernel/testing';
import { milliseconds } from '@ferretry/std';
import { mergeTailServices, TAIL_SERVICE_STOP_MS } from '../../../tail/lib/services.ts';

const answer = async () => ({ ok: true as const, value: null });

function service(name: string, log: string[] = [], extra: Partial<TailService> = {}): TailService {
  return {
    methods: { [`${name}.go`]: { effect: 'none' } },
    handlers: { [`${name}.go`]: answer },
    start: () => void log.push(`${name} start`),
    stop: async () => void log.push(`${name} stop`),
    ...extra,
  };
}

const half = (plugin: string, build: (context: TailServiceContext) => TailService): TailImplementation => ({
  half: 'tail',
  plugin,
  service: build,
});

function setup(halves: readonly TailImplementation[], taken: string[] = [], linked?: true) {
  const said: string[] = [];
  const announced: { topic: string; body: BusPayload }[] = [];
  const clock = fixedClock();
  const context: TailServiceContext = {
    clock,
    say: line => said.push(line),
    identity: {} as ProcessIdentity,
    environment: {},
    ...(linked === undefined ? {} : { linked }),
    host: (async () => ({ ok: true, value: null })) as never,
    announce: (topic, body) => announced.push({ topic, body }),
  };
  return { clock, said, announced, services: mergeTailServices({ halves, context, taken: new Set(taken) }) };
}

describe('the services other plugins run in the Tail host', () => {
  test('a host linked from another machine runs none: nothing is built, started or answered there', async () => {
    const log: string[] = [];
    const { services } = setup(
      [
        half('mcp', () => {
          log.push('built');
          return service('mcp', log);
        }),
      ],
      [],
      true,
    );
    services.start();
    await services.stop();
    expect(log).toEqual([]);
    expect(services.methods).toEqual({});
    expect(services.handlers).toEqual({});
  });

  test('a service whose stop never settles is left behind after a bound, said once, and never holds the others up', async () => {
    const log: string[] = [];
    const { services, said, clock } = setup([
      half('slow', () => service('slow', log, { stop: () => new Promise<void>(() => undefined) })),
      half('ok', () => service('ok', log)),
    ]);
    const stopping = services.stop();
    await new Promise(resolve => setImmediate(resolve));
    await clock.advance(milliseconds(TAIL_SERVICE_STOP_MS));
    await stopping;
    expect(log).toEqual(['ok stop']);
    expect(said).toEqual(['the slow service did not stop in time in the Tail host; going on without it']);
    expect(clock.pending()).toBe(0);
  });

  test('merges the methods and handlers of every service and starts and stops them', async () => {
    const log: string[] = [];
    const { services, said } = setup([
      half('mcp', () => service('mcp', log)),
      half('other', () => service('other', log)),
      { half: 'tail', plugin: 'codex', translator: { harness: 'codex', translate: () => ({}) as never } },
    ]);
    expect(Object.keys(services.methods).sort()).toEqual(['mcp.go', 'other.go']);
    expect(Object.keys(services.handlers).sort()).toEqual(['mcp.go', 'other.go']);
    services.start();
    await services.stop();
    expect(log).toEqual(['mcp start', 'other start', 'mcp stop', 'other stop']);
    expect(said).toEqual([]);
  });

  test('a service with no start is fine', async () => {
    const { services } = setup([half('mcp', () => ({ ...service('mcp'), start: undefined }))]);
    services.start();
    await services.stop();
  });

  test('leaves out, once and in words, a service that names another plugin or a name the host holds', () => {
    const { services, said } = setup(
      [
        half('mcp', () => service('mcp', [], { methods: { 'tails.read': { effect: 'none' } }, handlers: {} })),
        half('a', () => service('a')),
        half('a', () => service('a')),
        half('b', () => service('b')),
      ],
      ['b.go'],
    );
    expect(Object.keys(services.methods)).toEqual(['a.go']);
    expect(said).toEqual([
      'the mcp service names "tails.read", which is not its own (mcp.…); left out of the Tail host',
      'the a service names "a.go", which the Tail host already answers; left out',
      'the b service names "b.go", which the Tail host already answers; left out',
    ]);
  });

  test('a service that throws while built, started or stopped never stops the others', async () => {
    const log: string[] = [];
    const { services, said } = setup([
      half('bad', () => {
        throw new Error('no wrapper program');
      }),
      half('weird', () => {
        throw 'plain text';
      }),
      half('s', () =>
        service('s', log, {
          start: () => {
            throw new Error('start broke');
          },
          stop: async () => {
            throw new Error('stop broke');
          },
        }),
      ),
      half('ok', () => service('ok', log)),
    ]);
    services.start();
    await services.stop();
    expect(log).toEqual(['ok start', 'ok stop']);
    expect(said).toEqual([
      'the bad service could not start in the Tail host (no wrapper program); left out',
      'the weird service could not start in the Tail host (plain text); left out',
      'the s service failed to start in the Tail host (start broke)',
      'the s service failed to stop in the Tail host (stop broke)',
    ]);
  });

  test('a service announces only topics of its own name', () => {
    let given: TailServiceContext | undefined;
    const { said, announced } = setup([
      half('mcp', context => {
        given = context;
        return service('mcp');
      }),
    ]);
    given?.announce('mcp.wrapper.exit', { wrapper: 'w' });
    given?.announce('tails.registers', {});
    given?.announce('tails.registers', {});
    expect(announced).toEqual([{ topic: 'mcp.wrapper.exit', body: { wrapper: 'w' } }]);
    expect(said).toEqual([
      'the mcp service in the Tail host announced "tails.registers", which is not its own name; dropped',
    ]);
  });
});
