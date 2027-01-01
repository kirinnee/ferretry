import { describe, it } from 'bun:test';
import should from 'should';
import {
  reconcileHostedRelayReservations,
  releaseHostedRelayReservation,
  requestHostedRelayDecision,
  type HostedRelayControlNamespace,
} from '../../../worker/src/adapters/hosted-control.ts';
import { HostedRelayControlDurableObject } from '../../../worker/src/adapters/worker.ts';
import {
  DEFAULT_HOSTED_RELAY_LIMITS,
  HOSTED_RELAY_DAY_MILLISECONDS,
  HOSTED_RELAY_RESERVATION_HANDOFF_GRACE_MILLISECONDS,
  HOSTED_RELAY_RESERVATION_LEASE_MILLISECONDS,
  type HostedRelayConfigurationInput,
  type HostedRelayDaemonMetrics,
  initialHostedRelayDaemonMetrics,
  initialHostedRelayGlobalMetrics,
  MAX_FRAME_BYTES,
  SESSION_CLOSE_CODES,
  SUPERSEDED_HOSTED_RELAY_LIMITS,
} from '../../../worker/src/lib/index.ts';
import { FakeHostedRelayControlStorage } from '../../support/worker/hosted-control-fakes.ts';
import { guarantee } from '../../support/guarantee.ts';

const daemonId = `fy_daemon_${'a'.repeat(43)}`;
const otherDaemonId = `fy_daemon_${'b'.repeat(43)}`;

function enabledConfiguration(
  overrides: Partial<HostedRelayConfigurationInput['limits']> = {},
): HostedRelayConfigurationInput {
  return {
    version: 1,
    relayUrl: 'https://relay.example',
    limits: { ...DEFAULT_HOSTED_RELAY_LIMITS, ...overrides },
  };
}

function makeObject() {
  const storage = new FakeHostedRelayControlStorage();
  const runtime = { clock: 1_000, now: () => runtime.clock };
  const object = new HostedRelayControlDurableObject({ storage }, {}, runtime);
  return { storage, runtime, object };
}

function request(path: string, method = 'GET', body?: unknown): Request {
  return new Request(`https://relay-control.invalid${path}`, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { 'Content-Type': 'application/json' },
          body: typeof body === 'string' ? body : JSON.stringify(body),
        }),
  });
}

async function configure(harness: ReturnType<typeof makeObject>, input = enabledConfiguration()): Promise<void> {
  const response = await harness.object.fetch(request('/operator/configuration', 'PUT', input));
  should(response.status).equal(200);
}

describe('hosted relay control Durable Object', () => {
  it('should expose a known disabled virgin state without mistaking stray evidence for empty', async () => {
    const harness = makeObject();
    const publicResponse = await harness.object.fetch(request('/public/configuration'));
    should(publicResponse.status).equal(200);
    should(publicResponse.headers.get('Access-Control-Allow-Origin')).equal('*');
    should(await publicResponse.json()).deepEqual({ version: 1, relayUrl: null });

    const operator = await harness.object.fetch(request('/operator/configuration'));
    should(await operator.json()).match({ configured: false, configuration: { relayUrl: null } });
    const metrics = await harness.object.fetch(request('/operator/metrics'));
    should(await metrics.json()).match({ configured: false, global: { trackedDaemons: 0 }, daemons: [] });

    for (const [path, body] of [
      ['/internal/reserve', { daemonId, reservationId: 'reservation_0001' }],
      ['/internal/meter', { daemonId, bytes: 1 }],
      ['/internal/inspect', { daemonId }],
    ] as const) {
      should(await (await harness.object.fetch(request(path, 'POST', body))).json()).match({
        ok: false,
        code: SESSION_CLOSE_CODES.hostedDisabled,
      });
    }

    harness.storage.values.set('metrics:daemon:orphan', {});
    should((await harness.object.fetch(request('/public/configuration'))).status).equal(503);
  });

  guarantee(
    ['R12', 'R14'],
    'should validate, normalize and replace runtime configuration without a deploy',
    async () => {
      const harness = makeObject();
      should((await harness.object.fetch(request('/operator/configuration', 'PUT', '{'))).status).equal(400);
      should(
        (
          await harness.object.fetch(
            request('/operator/configuration', 'PUT', { ...enabledConfiguration(), relayUrl: 'http://relay.example' }),
          )
        ).status,
      ).equal(400);

      await configure(harness, { ...enabledConfiguration(), relayUrl: 'https://relay.example/' });
      const configured = (await (await harness.object.fetch(request('/operator/configuration'))).json()) as {
        configuration: { relayUrl: string | null; updatedAt: number };
      };
      should(configured.configuration).match({ relayUrl: 'https://relay.example', updatedAt: 1_000 });

      harness.runtime.clock = 2_000;
      await configure(harness, { ...enabledConfiguration(), relayUrl: null });
      should(await (await harness.object.fetch(request('/public/configuration'))).json()).deepEqual({
        version: 1,
        relayUrl: null,
      });
    },
  );

  it('should reserve, meter, inspect, release and report one daemon atomically', async () => {
    const harness = makeObject();
    await configure(harness);
    harness.runtime.clock += 1;

    const reserved = await harness.object.fetch(
      request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
    );
    should(await reserved.json()).deepEqual({ ok: true });
    // The same identifier again is a retry of a lost answer, and the stored reservation is the proof
    // it was already admitted. Saying yes again must not move a counter — see the metrics below.
    const retried = await harness.object.fetch(
      request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
    );
    should(await retried.json()).deepEqual({ ok: true });

    harness.runtime.clock += 1;
    should(
      await (await harness.object.fetch(request('/internal/meter', 'POST', { daemonId, bytes: 4_096 }))).json(),
    ).deepEqual({ ok: true });
    should(await (await harness.object.fetch(request('/internal/inspect', 'POST', { daemonId }))).json()).deepEqual({
      ok: true,
    });

    const metrics = (await (await harness.object.fetch(request('/operator/metrics'))).json()) as {
      global: { requestCount: number; bytesRelayed: number; concurrentConnections: number };
      daemons: { daemonId: string; requestCount: number; bytesRelayed: number; concurrentConnections: number }[];
    };
    should(metrics.global).match({ requestCount: 2, bytesRelayed: 4_096, concurrentConnections: 1 });
    should(metrics.daemons).deepEqual([
      { ...metrics.daemons[0], daemonId, requestCount: 2, bytesRelayed: 4_096, concurrentConnections: 1 },
    ]);

    harness.runtime.clock += 1;
    should(
      await (
        await harness.object.fetch(request('/internal/release', 'POST', { reservationId: 'reservation_0001' }))
      ).json(),
    ).deepEqual({ ok: true });
    should(
      await (
        await harness.object.fetch(request('/internal/release', 'POST', { reservationId: 'reservation_0001' }))
      ).json(),
    ).deepEqual({ ok: true });
    should(
      (
        (await (await harness.object.fetch(request('/operator/metrics'))).json()) as {
          global: { concurrentConnections: number };
        }
      ).global.concurrentConnections,
    ).equal(0);
  });

  it('should fail closed at connection and bandwidth ceilings and after the kill switch flips', async () => {
    const harness = makeObject();
    await configure(
      harness,
      enabledConfiguration({
        maxConcurrentConnectionsPerDaemon: 1,
        maxConcurrentConnectionsGlobal: 1,
        maxBytesPerMinutePerDaemon: 10,
        maxBytesPerMinuteGlobal: 10,
        maxBytesPerDayPerDaemon: 10,
        maxBytesPerDayGlobal: 10,
      }),
    );
    should(
      await (
        await harness.object.fetch(
          request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
        )
      ).json(),
    ).deepEqual({ ok: true });
    should(
      await (
        await harness.object.fetch(
          request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0002' }),
        )
      ).json(),
    ).match({ ok: false, code: SESSION_CLOSE_CODES.hostedCapacity });
    should(
      await (await harness.object.fetch(request('/internal/meter', 'POST', { daemonId, bytes: 10 }))).json(),
    ).deepEqual({
      ok: true,
    });
    should(await (await harness.object.fetch(request('/internal/meter', 'POST', { daemonId, bytes: 1 }))).json()).match(
      { ok: false, code: SESSION_CLOSE_CODES.hostedBandwidth },
    );

    await configure(harness, { ...enabledConfiguration(), relayUrl: null });
    should(await (await harness.object.fetch(request('/internal/inspect', 'POST', { daemonId }))).json()).match({
      ok: false,
      code: SESSION_CLOSE_CODES.hostedDisabled,
    });
    should(
      await (
        await harness.object.fetch(
          request('/internal/reserve', 'POST', { daemonId: otherDaemonId, reservationId: 'reservation_0003' }),
        )
      ).json(),
    ).match({ ok: false, code: SESSION_CLOSE_CODES.hostedDisabled });
  });

  it('should lift a stored first-deployment ceiling on the next read and keep a customised one', async () => {
    const [firstDeployment] = SUPERSEDED_HOSTED_RELAY_LIMITS;
    if (firstDeployment === undefined) throw new Error('no superseded default set');
    const mebibyte = 1024 * 1024;
    const harness = makeObject();
    // The operator endpoint stores what it is given, so this is the document a first deploy left behind.
    await configure(harness, { ...enabledConfiguration(), limits: firstDeployment });
    should(harness.storage.values.get('control:configuration')).match({ limits: firstDeployment });
    should(await (await harness.object.fetch(request('/operator/configuration'))).json()).match({
      configuration: { limits: DEFAULT_HOSTED_RELAY_LIMITS },
    });

    should(
      await (
        await harness.object.fetch(
          request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
        )
      ).json(),
    ).deepEqual({ ok: true });
    // 1.2 GiB across three minutes: refused at 64 MiB under the old minute ceiling and at 1 GiB under
    // the old day ceiling, carried under the current defaults.
    for (const bytes of [500 * mebibyte, 500 * mebibyte, 230 * mebibyte]) {
      // One report is a batch of frames, each at most MAX_FRAME_BYTES.
      const events = Math.ceil(bytes / MAX_FRAME_BYTES);
      should(
        await (await harness.object.fetch(request('/internal/meter', 'POST', { daemonId, bytes, events }))).json(),
      ).match({ ok: true });
      harness.runtime.clock += 60_000;
    }
    should(await (await harness.object.fetch(request('/internal/inspect', 'POST', { daemonId }))).json()).match({
      ok: true,
    });
    const metrics = await (await harness.object.fetch(request('/operator/metrics'))).json();
    should(metrics).match({ configuration: { limits: DEFAULT_HOSTED_RELAY_LIMITS }, daemons: [{ daemonId }] });

    const customised = { ...firstDeployment, maxBytesPerDayPerDaemon: 2 * firstDeployment.maxBytesPerDayPerDaemon };
    await configure(harness, { ...enabledConfiguration(), limits: customised });
    should(await (await harness.object.fetch(request('/operator/configuration'))).json()).match({
      configuration: { limits: customised },
    });
  });

  it('should lift the stored defaults of every former connection ceiling, and keep all of them once one field was chosen', async () => {
    const before = SUPERSEDED_HOSTED_RELAY_LIMITS.at(-1);
    should(before).match({ maxConcurrentConnectionsPerDaemon: 24, maxBytesPerDayPerDaemon: 20 * 1024 * 1024 * 1024 });
    if (before === undefined) throw new Error('no superseded default set');
    const reserved = async (limits: typeof before) => {
      const harness = makeObject();
      await configure(harness, { ...enabledConfiguration(), limits });
      const answers: { ok: boolean; code?: number }[] = [];
      for (let index = 0; index <= DEFAULT_HOSTED_RELAY_LIMITS.maxConcurrentConnectionsPerDaemon; index += 1) {
        harness.runtime.clock += 1;
        const reservationId = `reservation_${String(index).padStart(4, '0')}`;
        const answer = await harness.object.fetch(request('/internal/reserve', 'POST', { daemonId, reservationId }));
        answers.push((await answer.json()) as { ok: boolean; code?: number });
      }
      const shown = (await (await harness.object.fetch(request('/operator/metrics'))).json()) as {
        configuration: { limits: typeof before };
      };
      return { admitted: answers.filter(answer => answer.ok).length, last: answers.at(-1), shown: shown.configuration };
    };

    // Stored exactly as the former defaults: read as today's, and the operator's own read says so.
    const lifted = await reserved(before);
    should(lifted).match({ admitted: 48, last: { ok: false, code: SESSION_CLOSE_CODES.hostedCapacity } });
    should(lifted.shown.limits).deepEqual(DEFAULT_HOSTED_RELAY_LIMITS);

    // The ceiling before that one is lifted too, for a relay nobody has touched since.
    const older = SUPERSEDED_HOSTED_RELAY_LIMITS.at(-2);
    if (older === undefined) throw new Error('no older default set');
    should(older.maxConcurrentConnectionsPerDaemon).equal(16);
    should(await reserved(older)).match({ admitted: 48, shown: { limits: DEFAULT_HOSTED_RELAY_LIMITS } });

    // One chosen field is a choice about the whole document: twenty-four stays twenty-four.
    const chosen = { ...before, maxBytesPerDayGlobal: before.maxBytesPerDayGlobal + 1 };
    const kept = await reserved(chosen);
    should(kept).match({ admitted: 24, last: { ok: false, code: SESSION_CLOSE_CODES.hostedCapacity } });
    should(kept.shown.limits).deepEqual(chosen);
  });

  it('should reject malformed internal calls and unknown routes', async () => {
    const harness = makeObject();
    await configure(harness);
    for (const path of ['/internal/reserve', '/internal/meter', '/internal/release', '/internal/inspect']) {
      should((await harness.object.fetch(request(path, 'POST', {}))).status).equal(400);
    }
    should((await harness.object.fetch(request('/unknown'))).status).equal(404);
    should((await harness.object.fetch(request('/unknown', 'POST', {}))).status).equal(404);
    should((await harness.object.fetch(request('/internal/reserve', 'GET'))).status).equal(404);
  });

  it('should surface damaged configuration, global, daemon and reservation state', async () => {
    const harness = makeObject();
    await configure(harness);
    const configuration = harness.storage.values.get('control:configuration');
    harness.storage.values.delete('metrics:global');
    should((await harness.object.fetch(request('/operator/configuration'))).status).equal(503);

    harness.storage.values.set('metrics:global', initialHostedRelayGlobalMetrics(harness.runtime.clock));
    harness.storage.values.set('control:configuration', { broken: true });
    should((await harness.object.fetch(request('/operator/configuration'))).status).equal(503);
    harness.storage.values.set('control:configuration', configuration);
    harness.storage.values.set(`metrics:daemon:${daemonId}`, { daemonId, broken: true });
    should(
      (
        await harness.object.fetch(
          request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
        )
      ).status,
    ).equal(503);

    harness.storage.values.set(`metrics:daemon:${daemonId}`, initialHostedRelayDaemonMetrics(daemonId, 1_000));
    harness.storage.values.set('reservation:reservation_0001', { broken: true });
    should(
      (await harness.object.fetch(request('/internal/release', 'POST', { reservationId: 'reservation_0001' }))).status,
    ).equal(503);
  });

  it('should refuse a metering event for a daemon whose metrics row is gone, rather than invent one', async () => {
    const harness = makeObject();
    await configure(harness);

    const answer = await harness.object.fetch(request('/internal/meter', 'POST', { daemonId, bytes: 1 }));

    should(await answer.json()).deepEqual({
      ok: false,
      code: SESSION_CLOSE_CODES.relayInternal,
      reason: 'daemon metrics are lost',
    });
  });

  it('should refuse a metrics snapshot holding a daemon row that is unreadable or filed under another key', async () => {
    const harness = makeObject();
    await configure(harness);
    harness.storage.values.set('metrics:global', { ...initialHostedRelayGlobalMetrics(1_000), trackedDaemons: 1 });

    harness.storage.values.set(`metrics:daemon:${daemonId}`, { daemonId, broken: true });
    const unreadable = await harness.object.fetch(request('/operator/metrics'));
    harness.storage.values.set(`metrics:daemon:${daemonId}`, initialHostedRelayDaemonMetrics(otherDaemonId, 1_000));
    const misfiled = await harness.object.fetch(request('/operator/metrics'));

    for (const response of [unreadable, misfiled]) {
      should(response.status).equal(503);
      should(await response.json()).deepEqual({ error: 'daemon metrics are damaged' });
    }
  });

  guarantee(['R144'], 'should refuse a metrics snapshot when durable keys and counters disagree', async () => {
    const harness = makeObject();
    await configure(harness);
    harness.storage.values.set(`metrics:daemon:${daemonId}`, initialHostedRelayDaemonMetrics(daemonId, 1_000));
    should((await harness.object.fetch(request('/operator/metrics'))).status).equal(503);

    harness.storage.values.set('metrics:global', { ...initialHostedRelayGlobalMetrics(1_000), trackedDaemons: 1 });
    harness.storage.values.set('reservation:not_the_record_id', {
      reservationId: 'reservation_0001',
      daemonId,
      openedAt: 1_000,
    });
    should((await harness.object.fetch(request('/operator/metrics'))).status).equal(503);
  });

  it('should page through every daemon metric row deterministically', async () => {
    const harness = makeObject();
    await configure(harness);
    for (let index = 0; index < 1_000; index += 1) {
      const id = `fy_daemon_${String(index).padStart(43, 'a')}`;
      harness.storage.values.set(`metrics:daemon:${id}`, initialHostedRelayDaemonMetrics(id, 1_000));
    }
    harness.storage.values.set('metrics:global', { ...initialHostedRelayGlobalMetrics(1_000), trackedDaemons: 1_000 });
    const response = await harness.object.fetch(request('/operator/metrics'));
    should(response.status).equal(200);
    should(((await response.json()) as { daemons: unknown[] }).daemons.length).equal(1_000);
  });

  it('should keep the operator snapshot readable after a first-time daemon is refused at the global cap', async () => {
    const harness = makeObject();
    await configure(
      harness,
      enabledConfiguration({ maxConcurrentConnectionsPerDaemon: 1, maxConcurrentConnectionsGlobal: 1 }),
    );
    should(
      await (
        await harness.object.fetch(
          request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
        )
      ).json(),
    ).deepEqual({ ok: true });

    harness.runtime.clock += 1;
    should(
      await (
        await harness.object.fetch(
          request('/internal/reserve', 'POST', { daemonId: otherDaemonId, reservationId: 'reservation_0002' }),
        )
      ).json(),
    ).match({ ok: false, code: SESSION_CLOSE_CODES.hostedCapacity });

    // The refusal must not have left an uncounted row behind, or this snapshot 503s forever.
    should(harness.storage.values.has(`metrics:daemon:${otherDaemonId}`)).be.false();
    const snapshot = await harness.object.fetch(request('/operator/metrics'));
    should(snapshot.status).equal(200);
    const body = (await snapshot.json()) as {
      global: { trackedDaemons: number; connectionRefusals: number };
      daemons: { daemonId: string }[];
    };
    should(body.global.trackedDaemons).equal(body.daemons.length);
    should(body.daemons.map(daemon => daemon.daemonId)).deepEqual([daemonId]);
    should(body.global.connectionRefusals).equal(1);
  });
});

describe('hosted relay daemon row cap recovery', () => {
  const staleClock = 1_000;
  const laterDay = HOSTED_RELAY_DAY_MILLISECONDS * 3 + 5_000;

  /** One census of `rows` stored rows with matching global counters, so the snapshot is consistent. */
  async function atRowCap(
    rows: readonly HostedRelayDaemonMetrics[],
    reservations: readonly HostedRelayReservationRow[],
    census = rows.length,
  ) {
    const harness = makeObject();
    await configure(harness, enabledConfiguration({ maxTrackedDaemons: Math.max(census, 1) }));
    for (const row of rows) harness.storage.values.set(`metrics:daemon:${row.daemonId}`, row);
    for (const reservation of reservations) {
      harness.storage.values.set(`reservation:${reservation.reservationId}`, reservation);
    }
    harness.storage.values.set('metrics:global', {
      ...initialHostedRelayGlobalMetrics(staleClock),
      requestCount: 41,
      bytesRelayed: 4_096,
      trackedDaemons: census,
      concurrentConnections: reservations.length,
      peakConcurrentConnections: reservations.length,
      ...(reservations.length === 0 ? {} : { lastActivityAt: staleClock, firstActivityAt: staleClock }),
    });
    harness.runtime.clock = laterDay;
    return harness;
  }

  interface HostedRelayReservationRow {
    readonly reservationId: string;
    readonly daemonId: string;
    readonly openedAt: number;
  }

  function staleRow(id: string): HostedRelayDaemonMetrics {
    return { ...initialHostedRelayDaemonMetrics(id, staleClock), requestCount: 7, lastActivityAt: staleClock };
  }

  guarantee(['R162'], 'should reclaim an idle row from a completed day and admit the new daemon', async () => {
    const harness = await atRowCap([staleRow(otherDaemonId)], []);
    should(
      await (
        await harness.object.fetch(
          request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
        )
      ).json(),
    ).deepEqual({ ok: true });

    should(harness.storage.values.has(`metrics:daemon:${otherDaemonId}`)).be.false();
    should(harness.storage.values.has(`metrics:daemon:${daemonId}`)).be.true();
    const snapshot = await harness.object.fetch(request('/operator/metrics'));
    should(snapshot.status).equal(200);
    const body = (await snapshot.json()) as {
      global: { trackedDaemons: number; requestCount: number; bytesRelayed: number };
      daemons: { daemonId: string }[];
    };
    should(body.global.trackedDaemons).equal(1);
    should(body.daemons.map(daemon => daemon.daemonId)).deepEqual([daemonId]);
    // Forgetting a row tidies the census, never the bill the account already ran up.
    should(body.global.requestCount).be.above(41);
    should(body.global.bytesRelayed).equal(4_096);
  });

  it('should refuse rather than reclaim a row that is live or still inside the current day', async () => {
    const live = await atRowCap(
      [{ ...staleRow(otherDaemonId), concurrentConnections: 1 }],
      [{ reservationId: 'reservation_live001', daemonId: otherDaemonId, openedAt: staleClock }],
    );
    should(
      await (
        await live.object.fetch(request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }))
      ).json(),
    ).match({ ok: false, code: SESSION_CLOSE_CODES.hostedCapacity });
    should(live.storage.values.has(`metrics:daemon:${otherDaemonId}`)).be.true();
    should((await live.object.fetch(request('/operator/metrics'))).status).equal(200);

    const today = await atRowCap(
      [
        {
          ...staleRow(otherDaemonId),
          lastActivityAt: laterDay,
          day: { startedAt: HOSTED_RELAY_DAY_MILLISECONDS * 3, bytes: 128 },
        },
      ],
      [],
    );
    should(
      await (
        await today.object.fetch(request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0002' }))
      ).json(),
    ).match({ ok: false, code: SESSION_CLOSE_CODES.hostedCapacity });
    should(today.storage.values.has(`metrics:daemon:${otherDaemonId}`)).be.true();
  });

  guarantee(['R163'], 'should keep an unstamped row instead of reclaiming evidence it cannot account for', async () => {
    const harness = await atRowCap([{ ...staleRow(otherDaemonId), lastActivityAt: null }], []);
    should(
      await (
        await harness.object.fetch(
          request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
        )
      ).json(),
    ).match({ ok: false, code: SESSION_CLOSE_CODES.hostedCapacity });
    should(harness.storage.values.has(`metrics:daemon:${otherDaemonId}`)).be.true();
  });

  it('should fail closed on a damaged row rather than delete what it cannot read', async () => {
    const harness = await atRowCap([staleRow(otherDaemonId)], []);
    harness.storage.values.set(`metrics:daemon:${otherDaemonId}`, { daemonId: otherDaemonId, broken: true });
    const refused = await harness.object.fetch(
      request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
    );
    should(refused.status).equal(503);
    should(harness.storage.values.has(`metrics:daemon:${otherDaemonId}`)).be.true();
    should(harness.storage.values.has(`metrics:daemon:${daemonId}`)).be.false();
  });

  it('should recover a stale row wherever its fingerprint happens to sort', async () => {
    // Every row busy except the very last one in key order. A sweep that only read a leading window
    // would never reach it, and the ceiling would stay full for the life of the deployment.
    const busy = Array.from({ length: 200 }, (_unused, index) => ({
      ...staleRow(`fy_daemon_${String(index).padStart(43, 'a')}`),
      lastActivityAt: laterDay,
      day: { startedAt: HOSTED_RELAY_DAY_MILLISECONDS * 3, bytes: 1 },
    }));
    const lastInOrder = staleRow(`fy_daemon_${'z'.repeat(43)}`);
    const harness = await atRowCap([...busy, lastInOrder], []);

    should(
      await (
        await harness.object.fetch(
          request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
        )
      ).json(),
    ).deepEqual({ ok: true });
    should(harness.storage.values.has(`metrics:daemon:${lastInOrder.daemonId}`)).be.false();
    should(harness.storage.values.has(`metrics:daemon:fy_daemon_${'0'.padStart(43, 'a')}`)).be.true();
    should((await harness.object.fetch(request('/operator/metrics'))).status).equal(200);
  });

  it('should count the whole census even when it may only forget one batch of it', async () => {
    // More stale rows than one batch may forget. Filling the batch must not stop the counting, since
    // the count is the only thing that proves the census before anything is deleted.
    const crowded = Array.from({ length: 70 }, (_unused, index) =>
      staleRow(`fy_daemon_${String(index).padStart(43, 'a')}`),
    );
    const harness = await atRowCap(crowded, []);

    const admitted = await harness.object.fetch(
      request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
    );
    should(await admitted.json()).deepEqual({ ok: true });

    // 64 forgotten, 6 left, plus the daemon just admitted — and the census still agrees with storage.
    const snapshot = await harness.object.fetch(request('/operator/metrics'));
    should(snapshot.status).equal(200);
    const body = (await snapshot.json()) as { global: { trackedDaemons: number }; daemons: unknown[] };
    should(body.daemons.length).equal(7);
    should(body.global.trackedDaemons).equal(7);
  });

  it('should refuse to tidy rows while the census already disagrees with what storage holds', async () => {
    // The census claims two rows; storage holds one. Deleting the stale row would bury that, not fix it.
    const harness = await atRowCap([staleRow(otherDaemonId)], [], 2);
    const refused = await harness.object.fetch(
      request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
    );
    should(refused.status).equal(503);
    should(await refused.json()).deepEqual({ error: 'relay metrics and daemon rows disagree' });
    should(harness.storage.values.has(`metrics:daemon:${otherDaemonId}`)).be.true();
  });

  it('should refuse a deficit no bounded window could ever have proved', async () => {
    // An operator-raised census far past any single-window budget, one row short of what it claims.
    // A sweep reading only a window would see fewer rows than the census and delete anyway, shedding
    // rows on every admission while the deficit itself survived untouched.
    const short = Array.from({ length: 12_001 }, (_unused, index) =>
      staleRow(`fy_daemon_${String(index).padStart(43, 'a')}`),
    );
    const harness = await atRowCap(short, [], 12_002);

    const refused = await harness.object.fetch(
      request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
    );
    should(refused.status).equal(503);
    should(await refused.json()).deepEqual({ error: 'relay metrics and daemon rows disagree' });
    should([...harness.storage.values.keys()].filter(key => key.startsWith('metrics:daemon:')).length).equal(12_001);
  });

  it('should refuse a surplus of rows the census never accounted for', async () => {
    // The mirror image: more stored rows than the census claims. Counting stops as soon as the
    // surplus is proved, which is also what bounds the sweep.
    const harness = await atRowCap([staleRow(otherDaemonId), staleRow(`fy_daemon_${'c'.repeat(43)}`)], [], 1);
    const refused = await harness.object.fetch(
      request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
    );
    should(refused.status).equal(503);
    should(await refused.json()).deepEqual({ error: 'relay metrics and daemon rows disagree' });
    should(harness.storage.values.has(`metrics:daemon:${otherDaemonId}`)).be.true();
  });

  it('should fail closed when a row key disagrees with the fingerprint inside it', async () => {
    const harness = await atRowCap([staleRow(otherDaemonId)], []);
    harness.storage.values.delete(`metrics:daemon:${otherDaemonId}`);
    harness.storage.values.set(`metrics:daemon:${otherDaemonId}`, staleRow(`fy_daemon_${'c'.repeat(43)}`));
    should(
      (
        await harness.object.fetch(
          request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
        )
      ).status,
    ).equal(503);
  });

  it('should page a mixed-case census correctly and reclaim from it', async () => {
    // Fingerprints are base64url, so mixed case is the norm, and byte order disagrees with locale
    // order on exactly that. Spanning more than one page is what turns the disagreement into either a
    // lost row or an invented census mismatch.
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const mixedCase = Array.from({ length: 1_001 }, (_unused, index) => {
      const suffix = `${alphabet[index % alphabet.length]}${alphabet[(index * 7) % alphabet.length]}${String(index).padStart(3, '0')}`;
      return staleRow(`fy_daemon_${suffix.padEnd(43, 'Z')}`);
    });
    const harness = await atRowCap(mixedCase, []);
    should(new Set(mixedCase.map(row => row.daemonId)).size).equal(1_001);

    // A healthy census, so it must be accepted rather than reported as damaged.
    should(
      await (
        await harness.object.fetch(
          request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
        )
      ).json(),
    ).deepEqual({ ok: true });
    const remaining = [...harness.storage.values.keys()].filter(key => key.startsWith('metrics:daemon:'));
    should(remaining.length).equal(1_001 - 64 + 1);
    should((await harness.object.fetch(request('/operator/metrics'))).status).equal(200);
  });
});

describe('hosted relay barren sweep marker', () => {
  const day = HOSTED_RELAY_DAY_MILLISECONDS;

  /** A full census of `count` rows that were all active today, so nothing is reclaimable. */
  async function fullOfBusyRows(count: number, clock: number) {
    const harness = makeObject();
    await configure(harness, enabledConfiguration({ maxTrackedDaemons: count }));
    for (let index = 0; index < count; index += 1) {
      const id = `fy_daemon_${String(index).padStart(43, 'a')}`;
      harness.storage.values.set(`metrics:daemon:${id}`, {
        ...initialHostedRelayDaemonMetrics(id, clock),
        lastActivityAt: clock,
      });
    }
    harness.storage.values.set('metrics:global', {
      ...initialHostedRelayGlobalMetrics(clock),
      trackedDaemons: count,
      lastActivityAt: clock,
      firstActivityAt: clock,
    });
    harness.runtime.clock = clock;
    harness.storage.listCalls = 0;
    return harness;
  }

  const reserve = (harness: ReturnType<typeof makeObject>, id: string) =>
    harness.object.fetch(request('/internal/reserve', 'POST', { daemonId, reservationId: id }));

  it('should refuse a second arrival without re-reading a prefix it already found barren', async () => {
    const clock = day * 4 + 7_000;
    const harness = await fullOfBusyRows(3, clock);

    should(await (await reserve(harness, 'reservation_0001')).json()).match({
      ok: false,
      code: SESSION_CLOSE_CODES.hostedCapacity,
    });
    const swept = harness.storage.listCalls;
    should(swept).be.above(0);
    should(harness.storage.values.get('control:reclaim-barren')).deepEqual({ coveredDay: day * 4 });

    // Nothing was freed, and nothing can become reclaimable today, so the scan must not repeat.
    harness.storage.listCalls = 0;
    should(await (await reserve(harness, 'reservation_0002')).json()).match({
      ok: false,
      code: SESSION_CLOSE_CODES.hostedCapacity,
    });
    should(harness.storage.listCalls).equal(0);
  });

  it('should sweep again once the UTC day the marker covered is over', async () => {
    const harness = await fullOfBusyRows(3, day * 4 + 7_000);
    should(await (await reserve(harness, 'reservation_0001')).json()).match({ ok: false });

    // Same rows, next day: they are now stale, so the marker must not hold the sweep back.
    harness.runtime.clock = day * 5 + 1_000;
    harness.storage.listCalls = 0;
    should(await (await reserve(harness, 'reservation_0002')).json()).deepEqual({ ok: true });
    should(harness.storage.listCalls).be.above(0);
    // A sweep that freed rows leaves no stale marker behind.
    should(harness.storage.values.has('control:reclaim-barren')).be.false();
    should((await harness.object.fetch(request('/operator/metrics'))).status).equal(200);
  });

  it('should fail closed on a marker nobody could have written rather than ignore it', async () => {
    const harness = await fullOfBusyRows(3, day * 4 + 7_000);
    for (const damaged of [
      { coveredDay: day * 4 + 1 }, // not a UTC day boundary
      { coveredDay: -1 },
      { coveredDay: day * 4, extra: true },
      { broken: true },
      'not-an-object',
    ]) {
      harness.storage.values.set('control:reclaim-barren', damaged);
      should((await reserve(harness, 'reservation_0001')).status).equal(503);
    }
  });

  it('should not let a marker survive as the only trace of a control object', async () => {
    const harness = makeObject();
    harness.storage.values.set('control:reclaim-barren', { coveredDay: 0 });
    // Virgin state plus a sweep marker is not an unused account; it is one that lost the rest.
    should((await harness.object.fetch(request('/public/configuration'))).status).equal(503);
  });

  it('should ignore a barren day entirely once the operator raises the ceiling', async () => {
    const harness = await fullOfBusyRows(3, day * 4 + 7_000);
    should(await (await reserve(harness, 'reservation_0001')).json()).match({ ok: false });
    should(harness.storage.values.has('control:reclaim-barren')).be.true();

    // Room above the census means there is nothing to reclaim for, so no sweep and no marker check.
    await configure(harness, enabledConfiguration({ maxTrackedDaemons: 4 }));
    harness.storage.listCalls = 0;
    should(await (await reserve(harness, 'reservation_0002')).json()).deepEqual({ ok: true });
    should(harness.storage.listCalls).equal(0);
  });

  it('should never record a barren day for a census it could not account for', async () => {
    const harness = await fullOfBusyRows(3, day * 4 + 7_000);
    // One row short of what the census claims: damaged, so nothing may be cached about it.
    harness.storage.values.delete(`metrics:daemon:fy_daemon_${'0'.padStart(43, 'a')}`);
    const refused = await reserve(harness, 'reservation_0001');
    should(refused.status).equal(503);
    should(await refused.json()).deepEqual({ error: 'relay metrics and daemon rows disagree' });
    should(harness.storage.values.has('control:reclaim-barren')).be.false();
  });
});

describe('hosted relay reservation retries', () => {
  it('should treat the same identifier as proof of the admission it already granted', async () => {
    const harness = makeObject();
    await configure(harness);
    const first = await harness.object.fetch(
      request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
    );
    should(await first.json()).deepEqual({ ok: true });
    const before = await (await harness.object.fetch(request('/operator/metrics'))).json();

    harness.runtime.clock += 5;
    should(
      await (
        await harness.object.fetch(
          request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
        )
      ).json(),
    ).deepEqual({ ok: true });
    // Answering a retry must move nothing: not the counters, not the reservation, not the clock stamps.
    should(await (await harness.object.fetch(request('/operator/metrics'))).json()).match({
      global: (before as { global: unknown }).global,
    });
    should([...harness.storage.values.keys()].filter(key => key.startsWith('reservation:')).length).equal(1);
  });

  it('should refuse a duplicate identifier whose evidence belongs elsewhere or cannot be read', async () => {
    const harness = makeObject();
    await configure(harness);
    harness.storage.values.set('reservation:reservation_0001', {
      reservationId: 'reservation_0001',
      daemonId: otherDaemonId,
      openedAt: 1_000,
    });
    should(
      await (
        await harness.object.fetch(
          request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
        )
      ).json(),
    ).match({ ok: false, code: SESSION_CLOSE_CODES.relayInternal });

    harness.storage.values.set('reservation:reservation_0001', { broken: true });
    should(
      (
        await harness.object.fetch(
          request('/internal/reserve', 'POST', { daemonId, reservationId: 'reservation_0001' }),
        )
      ).status,
    ).equal(503);
    // Neither refusal invented a daemon row or a counter.
    should(harness.storage.values.has(`metrics:daemon:${daemonId}`)).be.false();
  });
});

describe('hosted relay operator configuration contract', () => {
  it('should refuse a stored document echoed back and accept the same edit without the server-owned stamp', async () => {
    const harness = makeObject();
    await configure(harness);
    const stored = (await (await harness.object.fetch(request('/operator/configuration'))).json()) as {
      configuration: Record<string, unknown>;
    };
    should(stored.configuration).have.property('updatedAt');

    // Echoing the GET document straight back is what silently disabled the kill switch.
    const echoed = await harness.object.fetch(
      request('/operator/configuration', 'PUT', { ...stored.configuration, relayUrl: null }),
    );
    should(echoed.status).equal(400);
    should(await echoed.json()).deepEqual({ error: 'invalid hosted relay configuration' });
    should(await (await harness.object.fetch(request('/public/configuration'))).json()).match({
      relayUrl: 'https://relay.example',
    });

    harness.runtime.clock = 5_000;
    const { updatedAt: _ignored, ...operatorOwned } = stored.configuration;
    const projected = await harness.object.fetch(
      request('/operator/configuration', 'PUT', { ...operatorOwned, relayUrl: null }),
    );
    should(projected.status).equal(200);
    should(await projected.json()).match({ configured: true, configuration: { relayUrl: null, updatedAt: 5_000 } });
    should(await (await harness.object.fetch(request('/public/configuration'))).json()).deepEqual({
      version: 1,
      relayUrl: null,
    });
  });
});

describe('hosted relay control clients', () => {
  it('should parse decisions and make releases through the named singleton', async () => {
    const harness = makeObject();
    await configure(harness);
    const names: string[] = [];
    const namespace: HostedRelayControlNamespace = {
      idFromName: name => {
        names.push(name);
        return name;
      },
      get: () => ({ fetch: request => harness.object.fetch(request) }),
    };
    should(
      await requestHostedRelayDecision(namespace, 'reserve', { daemonId, reservationId: 'reservation_0001' }),
    ).deepEqual({ ok: true });
    should(await requestHostedRelayDecision(namespace, 'meter', { daemonId, bytes: 1 })).deepEqual({ ok: true });
    should(await requestHostedRelayDecision(namespace, 'inspect', { daemonId })).deepEqual({ ok: true });
    should(await releaseHostedRelayReservation(namespace, 'reservation_0001')).be.true();
    should(names.every(name => name === 'ferretry-relay-control/v1')).be.true();
  });

  it('should retry one ambiguous release answer with the same reservation', async () => {
    let attempts = 0;
    const namespace: HostedRelayControlNamespace = {
      idFromName: name => name,
      get: () => ({
        fetch: async () => {
          attempts += 1;
          return attempts === 1 ? new Response(null, { status: 503 }) : Response.json({ ok: true });
        },
      }),
    };

    should(await releaseHostedRelayReservation(namespace, 'reservation_0001')).be.true();
    should(attempts).equal(2);
  });

  it('should treat transport, status and body ambiguity as unavailable', async () => {
    const namespace = (response: () => Promise<Response>): HostedRelayControlNamespace => ({
      idFromName: name => name,
      get: () => ({ fetch: response }),
    });
    should(
      await requestHostedRelayDecision(
        namespace(async () => new Response(null, { status: 503 })),
        'inspect',
        {},
      ),
    ).be.null();
    should(
      await requestHostedRelayDecision(
        namespace(async () => new Response('{}')),
        'inspect',
        {},
      ),
    ).be.null();
    should(
      await requestHostedRelayDecision(
        namespace(async () => Promise.reject(new Error('down'))),
        'inspect',
        {},
      ),
    ).be.null();
    should(
      await releaseHostedRelayReservation(
        namespace(async () => new Response(null, { status: 503 })),
        'valid_id_0000001',
      ),
    ).be.false();
    should(
      await releaseHostedRelayReservation(
        namespace(async () => new Response('{}')),
        'valid_id_0000001',
      ),
    ).be.false();
    should(
      await releaseHostedRelayReservation(
        namespace(async () => Promise.reject(new Error('down'))),
        'valid_id_0000001',
      ),
    ).be.false();
  });
});

describe('hosted relay reservations heal themselves', () => {
  const reserve = async (harness: ReturnType<typeof makeObject>, reservationId: string, owner = daemonId) =>
    (await harness.object.fetch(request('/internal/reserve', 'POST', { daemonId: owner, reservationId }))).json();
  const reconcile = async (harness: ReturnType<typeof makeObject>, live: readonly string[], owner = daemonId) =>
    harness.object.fetch(request('/internal/reconcile', 'POST', { daemonId: owner, live }));
  const snapshot = async (harness: ReturnType<typeof makeObject>) => {
    const response = await harness.object.fetch(request('/operator/metrics'));
    should(response.status).equal(200);
    return (await response.json()) as {
      global: { concurrentConnections: number };
      daemons: { daemonId: string; concurrentConnections: number }[];
    };
  };
  const reservations = (harness: ReturnType<typeof makeObject>) =>
    [...harness.storage.values.keys()].filter(key => key.startsWith('reservation:')).sort();
  const reservationId = (index: number) => `leaked_reservation_${String(index).padStart(2, '0')}`;

  /**
   * THE INCIDENT, AS IT WAS STORED. Sixteen reservations a rendezvous lost without a close callback,
   * counters that agree with them, and not one socket anywhere holding any of it. Every dial for
   * fourteen thousand attempts was `4432`.
   */
  async function lockedOut(rows = 16) {
    const harness = makeObject();
    // That day's ceiling, as an operator's own document: 16 beside the other defaults would read as today's default.
    const incident = { maxConcurrentConnectionsPerDaemon: 16, maxTrackedDaemons: 9_999 };
    await configure(harness, enabledConfiguration(incident));
    for (let index = 0; index < 16; index += 1) {
      harness.runtime.clock += 1;
      should(await reserve(harness, reservationId(index))).deepEqual({ ok: true });
    }
    for (let index = rows; index < 16; index += 1) harness.storage.values.delete(`reservation:${reservationId(index)}`);
    if (rows === 0) return harness;
    harness.runtime.clock += 1;
    should(await reserve(harness, 'refused_reservation1')).match({
      ok: false,
      code: SESSION_CLOSE_CODES.hostedCapacity,
      reason: 'hosted relay per-daemon connection ceiling is reached',
    });
    return harness;
  }

  it('should admit the next dial once the stuck reservations outlive their lease, with no operator', async () => {
    const harness = await lockedOut();
    harness.runtime.clock += HOSTED_RELAY_RESERVATION_LEASE_MILLISECONDS;
    should(await reserve(harness, 'recovered_reservation')).deepEqual({ ok: true });
    should(reservations(harness)).deepEqual(['reservation:recovered_reservation']);
    const metrics = await snapshot(harness);
    should(metrics.global.concurrentConnections).equal(1);
    should(metrics.daemons[0]?.concurrentConnections).equal(1);
  });

  guarantee(['R150'], 'should admit at once when the counters say full but no reservation backs them', async () => {
    // Counters that drifted on their own: no row to reclaim, only a cache to correct.
    const harness = await lockedOut(0);
    should(await reserve(harness, 'recovered_reservation')).deepEqual({ ok: true });
    should((await snapshot(harness)).global.concurrentConnections).equal(1);
  });

  it('should keep refusing a ceiling that live, leased reservations really fill', async () => {
    const harness = await lockedOut();
    harness.runtime.clock += HOSTED_RELAY_RESERVATION_LEASE_MILLISECONDS - 100;
    should(await reserve(harness, 'still_refused_reserv')).match({
      ok: false,
      code: SESSION_CLOSE_CODES.hostedCapacity,
    });
    should(reservations(harness)).have.length(16);
    should((await snapshot(harness)).global.concurrentConnections).equal(16);
  });

  it('R167 should reclaim at once what the rendezvous says no socket holds, renew what it does, and spare a handoff', async () => {
    const harness = await lockedOut();
    harness.runtime.clock += HOSTED_RELAY_RESERVATION_HANDOFF_GRACE_MILLISECONDS;
    should(await reserve(harness, 'other_daemon_reserv1', otherDaemonId)).deepEqual({ ok: true });
    const response = await reconcile(harness, [reservationId(0)]);
    should(response.status).equal(200);
    should(await response.json()).deepEqual({ reclaimed: 15, corrected: 2 });
    should(reservations(harness)).deepEqual([`reservation:${reservationId(0)}`, 'reservation:other_daemon_reserv1']);
    should(harness.storage.values.get(`reservation:${reservationId(0)}`)).match({ confirmedAt: harness.runtime.clock });
    const metrics = await snapshot(harness);
    should(metrics.global.concurrentConnections).equal(2);
    should(metrics.daemons.map(daemon => daemon.concurrentConnections)).deepEqual([1, 1]);

    // A reservation the Worker just took is not in the rendezvous's report yet, and must survive it.
    harness.runtime.clock += 1;
    should(await reserve(harness, 'in_flight_reservation')).deepEqual({ ok: true });
    should(await (await reconcile(harness, [reservationId(0)])).json()).deepEqual({ reclaimed: 0, corrected: 0 });
    should(reservations(harness)).containEql('reservation:in_flight_reservation');

    // A renewed reservation outlives the lease it would otherwise have run out of.
    harness.runtime.clock += HOSTED_RELAY_RESERVATION_LEASE_MILLISECONDS - 1;
    should(await reserve(harness, 'unaffected_reservation', otherDaemonId)).deepEqual({ ok: true });
    should(reservations(harness)).containEql(`reservation:${reservationId(0)}`);
  });

  it('should release a reservation whose counters disagree instead of keeping it for ever', async () => {
    const harness = makeObject();
    await configure(harness);
    harness.runtime.clock += 1;
    should(await reserve(harness, 'drifted_reservation1')).deepEqual({ ok: true });
    const key = `metrics:daemon:${daemonId}`;
    harness.storage.values.set(key, { ...(harness.storage.values.get(key) as object), concurrentConnections: 0 });
    harness.runtime.clock += 1;
    const released = await harness.object.fetch(
      request('/internal/release', 'POST', { reservationId: 'drifted_reservation1' }),
    );
    should(released.status).equal(200);
    should(reservations(harness)).deepEqual([]);
    should((await snapshot(harness)).global.concurrentConnections).equal(0);

    // A reservation whose daemon row vanished is the same: the row goes, and the global count with it.
    should(await reserve(harness, 'orphaned_reservation')).deepEqual({ ok: true });
    harness.storage.values.delete(key);
    harness.storage.values.set('metrics:global', {
      ...(harness.storage.values.get('metrics:global') as object),
      trackedDaemons: 0,
    });
    should(
      (await harness.object.fetch(request('/internal/release', 'POST', { reservationId: 'orphaned_reservation' })))
        .status,
    ).equal(200);
    should(reservations(harness)).deepEqual([]);
    should(
      (harness.storage.values.get('metrics:global') as { concurrentConnections: number }).concurrentConnections,
    ).equal(0);
  });

  /** Every line the object writes to the Worker log while `run` executes. */
  async function logged(run: () => Promise<void>): Promise<string[]> {
    const lines: string[] = [];
    const methods = ['log', 'info', 'warn', 'error', 'debug'] as const;
    const originals = methods.map(method => console[method]);
    for (const method of methods) {
      console[method] = (...args: unknown[]) => {
        lines.push(args.map(arg => (typeof arg === 'string' ? arg : Bun.inspect(arg))).join(' '));
      };
    }
    try {
      await run();
    } finally {
      methods.forEach((method, index) => {
        console[method] = originals[index] as never;
      });
    }
    return lines;
  }

  guarantee(
    ['R151'],
    'should fail an audit closed on a reservation it cannot read, and leave the refusal standing',
    async () => {
      const harness = await lockedOut();
      harness.storage.values.set('reservation:unreadable_reservation', { reservationId: 'nope' });
      harness.runtime.clock += HOSTED_RELAY_RESERVATION_LEASE_MILLISECONDS;
      const lines = await logged(async () => {
        should(await reserve(harness, 'still_refused_reserv')).match({
          ok: false,
          code: SESSION_CLOSE_CODES.hostedCapacity,
        });
        should((await reconcile(harness, [])).status).equal(503);
      });
      should(reservations(harness)).have.length(17);
      // The failure is said out loud, and the fingerprint is not part of what is said.
      should(lines.length).be.above(0);
      for (const line of lines) {
        should(line).not.containEql(daemonId);
        should(line).not.containEql('fy_daemon_');
      }
    },
  );

  guarantee(
    ['R151'],
    'should change only the concurrent counts when an audit heals, and log counts without a fingerprint',
    async () => {
      const harness = await lockedOut();
      harness.runtime.clock += HOSTED_RELAY_RESERVATION_HANDOFF_GRACE_MILLISECONDS;
      const withoutConcurrency = (value: unknown): unknown =>
        JSON.parse(JSON.stringify(value), (key, inner: unknown) =>
          key === 'concurrentConnections' ? undefined : inner,
        );
      const before = await snapshot(harness);
      should(before.global.concurrentConnections).equal(16);
      const lines = await logged(async () => {
        should(await (await reconcile(harness, [])).json()).deepEqual({ reclaimed: 16, corrected: 2 });
      });
      const after = await snapshot(harness);
      // Only the derived counters moved; every cumulative total, window, peak and refusal count is as it was.
      should(after.global.concurrentConnections).equal(0);
      should(after.daemons[0]?.concurrentConnections).equal(0);
      should(withoutConcurrency(after.global)).deepEqual(withoutConcurrency(before.global));
      should(withoutConcurrency(after.daemons)).deepEqual(withoutConcurrency(before.daemons));
      should(reservations(harness)).deepEqual([]);
      should(lines).have.length(1);
      should(lines[0]).match(/reclaimed 16 unheld reservation\(s\), corrected 2 counter\(s\)/u);
      should(lines[0]).not.containEql(daemonId);
    },
  );

  it('should reject a malformed report, and answer an unconfigured relay without touching anything', async () => {
    const harness = makeObject();
    should((await harness.object.fetch(request('/internal/reconcile', 'POST', { daemonId }))).status).equal(400);
    should(await (await reconcile(harness, [])).json()).deepEqual({ reclaimed: 0, corrected: 0 });
    should(harness.storage.values.size).equal(0);
  });

  it('should carry a report through the named singleton and say when it could not', async () => {
    const harness = await lockedOut();
    harness.runtime.clock += HOSTED_RELAY_RESERVATION_HANDOFF_GRACE_MILLISECONDS;
    const namespace: HostedRelayControlNamespace = {
      idFromName: name => name,
      get: () => ({ fetch: request => harness.object.fetch(request) }),
    };
    should(await reconcileHostedRelayReservations(namespace, daemonId, [])).deepEqual({ reclaimed: 16, corrected: 2 });
    for (const failing of [
      async () => new Response(null, { status: 503 }),
      async () => Response.json({ reclaimed: -1 }),
      async () => Promise.reject(new Error('down')),
    ]) {
      should(
        await reconcileHostedRelayReservations(
          { idFromName: name => name, get: () => ({ fetch: failing }) },
          daemonId,
          [],
        ),
      ).be.null();
    }
  });
});
