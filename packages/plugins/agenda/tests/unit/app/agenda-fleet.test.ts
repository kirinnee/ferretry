/**
 * THE DEVICE'S AGENDA OVER EVERY MACHINE: one ask store and one answer outbox shared by every machine's runtime, each call
 * routed to the client of the machine it is for, with a background client offered while no page has made its own.
 */
import { describe, expect, test } from 'bun:test';
import { noteClientDaemon } from '@ferretry/app/testing';
import { AgendaFleet, fleetIn } from '../../../app/lib/agenda-fleet.ts';
import type { RuntimeClient } from '../../../app/lib/agenda-runtime.ts';
import { AGENDA_QUERY } from '../../../app/lib/ask-find.ts';
import { daemonId } from '../../../app/lib/machine.ts';
import { askWorld, page, row } from '../../support/app/ask-world.ts';
import { flush } from '../../support/app/outbox-harness.ts';

const A = daemonId('daemon-a');
const dismiss = { action: 'dismiss', id: 'A1' } as const;

/** A machine's client, made by the shell for `daemon`. */
const pageClient = (
  world = askWorld({ '': page([row(1)]) }),
  daemon = 'daemon-a',
): { world: typeof world; client: RuntimeClient } => {
  const client: RuntimeClient = { ...world.client(), subscribe: (() => () => undefined) as never };
  noteClientDaemon(client, daemon);
  return { world, client };
};

const posts = (world: ReturnType<typeof askWorld>) => world.daemon.asked.filter(each => each.route.startsWith('POST'));

describe('a machine that cannot be reached', () => {
  test('keeps the answer queued, with the device saying so, until a client is offered', async () => {
    const fleet = new AgendaFleet();
    const given = fleet.answers.give(A, row(1), dismiss);
    await flush();
    expect(fleet.answers.outbox.snapshot().map(each => each.phase)).toEqual(['queued']);
    expect(fleet.clientOf(A)).toBeUndefined();

    const background = pageClient();
    fleet.offerBackground(A, background.client);
    expect(await given).toBe('sent');
    expect(posts(background.world)).toHaveLength(1);
    fleet.answers.outbox.stop();
  });
});

describe('the background client', () => {
  test('carries an answer only while no page has made the machine’s own, and is taken back when withdrawn', async () => {
    const fleet = new AgendaFleet();
    const background = pageClient();
    const withdraw = fleet.offerBackground(A, background.client);
    await fleet.answers.give(A, row(1), dismiss);
    expect(posts(background.world)).toHaveLength(1);

    const own = pageClient();
    fleet.runtimeOf(own.client).dispose();
    await fleet.answers.give(A, row(1), dismiss);
    expect(posts(own.world)).toHaveLength(1);
    expect(posts(background.world)).toHaveLength(1);

    withdraw();
    withdraw();
    fleet.answers.outbox.stop();
  });

  test('is not taken away by withdrawing one that was already replaced', async () => {
    const fleet = new AgendaFleet();
    const first = pageClient();
    const second = pageClient();
    const withdrawFirst = fleet.offerBackground(A, first.client);
    const withdrawSecond = fleet.offerBackground(A, second.client);
    withdrawFirst();
    await fleet.answers.give(A, row(1), dismiss);
    expect(posts(second.world)).toHaveLength(1);
    withdrawSecond();
    const given = fleet.answers.give(A, row(1), dismiss);
    await flush();
    expect(fleet.answers.outbox.snapshot()).toHaveLength(1);
    fleet.answers.outbox.stop();
    void given;
  });
});

describe('a machine’s runtime', () => {
  test('is one per client, shared by every view, and its client is the machine’s own', () => {
    const fleet = new AgendaFleet();
    const { client } = pageClient();
    const runtime = fleet.runtimeOf(client);
    expect(fleet.runtimeOf(client)).toBe(runtime);
    expect(runtime.store).toBe(fleet.store);
    expect(runtime.answers).toBe(fleet.answers);
    expect(fleet.clientOf(A)).toBe(client);
    expect(fleet.clientOf(daemonId('other'))).toBeUndefined();
    runtime.dispose();
    fleet.answers.outbox.stop();
  });

  test('takes over when the machine is paired again, and what the old client read is dropped', async () => {
    const fleet = new AgendaFleet();
    const old = pageClient();
    const runtime = fleet.runtimeOf(old.client);
    await fleet.store.read(A, old.client, AGENDA_QUERY);
    expect(fleet.store.list(A, AGENDA_QUERY).rows).toHaveLength(1);
    const fresh = pageClient();
    const next = fleet.runtimeOf(fresh.client);
    expect(next).not.toBe(runtime);
    expect(fleet.store.list(A, AGENDA_QUERY).rows).toEqual([]);
    expect(fleet.clientOf(A)).toBe(fresh.client);
    runtime.dispose();
    next.dispose();
    fleet.answers.outbox.stop();
  });

  test('reads the machine’s lists again when an answer is given', async () => {
    const fleet = new AgendaFleet();
    const { world, client } = pageClient();
    const runtime = fleet.runtimeOf(client);
    await fleet.store.read(A, client, AGENDA_QUERY);
    const lists = () => world.daemon.asked.filter(each => each.route === 'GET /v1/agenda/asks').length;
    const before = lists();
    await fleet.answers.give(A, row(1), dismiss);
    await flush();
    expect(lists()).toBe(before + 1);
    runtime.dispose();
    fleet.answers.outbox.stop();
  });
});

describe('the fleet of a half', () => {
  test('is made once per holder and kept', () => {
    const holder = {};
    const fleet = fleetIn(holder);
    expect(fleetIn(holder)).toBe(fleet);
    expect(fleetIn({})).not.toBe(fleet);
    fleet.answers.outbox.stop();
  });
});
