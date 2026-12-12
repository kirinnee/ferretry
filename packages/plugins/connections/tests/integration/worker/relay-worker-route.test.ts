import { describe, it } from 'bun:test';
import should from 'should';
import type { HostedRelayControlNamespace } from '../../../worker/src/adapters/hosted-control.ts';
import { relayFetch, type RelayEnvironment } from '../../../worker/src/adapters/worker.ts';
import relayWorker, { HostedRelayControlDurableObject } from '../../../worker/src/adapters/worker.ts';
import {
  type ControlMessage,
  decodeControlMessage,
  DEFAULT_HOSTED_RELAY_LIMITS,
  SESSION_CLOSE_CODES,
  RELAY_PROTOCOL_ID,
  type SessionFrame,
} from '../../../worker/src/lib/index.ts';
import { FakeHostedRelayControlStorage } from '../../support/worker/hosted-control-fakes.ts';
import { type TestRuntime, testRuntime } from '../../support/worker/workers-fakes.ts';
import { guarantee } from '../../support/guarantee.ts';

const daemonId = `fy_daemon_${'a'.repeat(43)}`;
const stranger = `fy_daemon_${'b'.repeat(43)}`;

function environment(configured?: string) {
  const routed: string[] = [];
  const value: RelayEnvironment = {
    RENDEZVOUS: {
      idFromName: name => {
        routed.push(String(name));
        return name;
      },
      get: () => ({ fetch: async () => new Response('durable', { status: 101 }) }),
    },
    RELAY_DAEMON_IDS: configured,
  };
  return { value, routed };
}

function upgrade(path: string): Request {
  return new Request(`https://relay.example${path}`, { headers: { Upgrade: 'WebSocket' } });
}

interface HostedOverrides {
  readonly controlFetch?: (request: Request) => Promise<Response>;
  readonly rendezvousFetch?: (request: Request) => Promise<Response>;
  readonly operatorToken?: string;
}

function hostedEnvironment(overrides: HostedOverrides = {}) {
  const routed: string[] = [];
  const controlRequests: Request[] = [];
  const rendezvousRequests: Request[] = [];
  const controlFetch =
    overrides.controlFetch ??
    (async (request: Request) => {
      const path = new URL(request.url).pathname;
      if (path === '/public/configuration') return Response.json({ version: 1, relayUrl: 'https://relay.example' });
      if (path === '/operator/configuration') {
        return Response.json({ configured: true, configuration: { relayUrl: 'https://relay.example' } });
      }
      if (path === '/operator/metrics') return Response.json({ global: { requestCount: 1 }, daemons: [] });
      return Response.json({ ok: true });
    });
  const value: RelayEnvironment = {
    RELAY_MODE: 'hosted',
    RELAY_OPERATOR_TOKEN: overrides.operatorToken,
    RELAY_CONTROL: {
      idFromName: name => name,
      get: () => ({
        fetch: async request => {
          controlRequests.push(request);
          return controlFetch(request);
        },
      }),
    },
    RENDEZVOUS: {
      idFromName: name => {
        routed.push(String(name));
        return name;
      },
      get: () => ({
        fetch: async request => {
          rendezvousRequests.push(request);
          return (overrides.rendezvousFetch ?? (async () => new Response('durable', { status: 101 })))(request);
        },
      }),
    },
  };
  return { value, routed, controlRequests, rendezvousRequests };
}

function controlOf(frame: SessionFrame | undefined): ControlMessage | null {
  return frame === undefined ? null : decodeControlMessage(frame.payload);
}

function refusal(runtime: TestRuntime): { readonly control: ControlMessage | null; readonly code?: number } {
  const socket = runtime.pairs[0]?.server;
  if (socket === undefined) throw new Error('worker did not create a refusal socket');
  should(socket.accepted).be.true();
  return { control: controlOf(socket.frames()[0]), code: socket.closed?.code };
}

describe('relay worker route', () => {
  guarantee(['R42'], 'should route an allowed daemon to its own durable rendezvous', async () => {
    const { value, routed } = environment(daemonId);
    const response = await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/daemon`), value);
    should(response.status).equal(101);
    should(routed).deepEqual([`${RELAY_PROTOCOL_ID}:${daemonId}`]);
  });

  guarantee(
    ['R113'],
    'should refuse a fingerprint this deployment does not carry, without allocating anything',
    async () => {
      const { value, routed } = environment(daemonId);
      const response = await relayFetch(upgrade(`/v1/rendezvous/${stranger}/client`), value);
      should(response.status).equal(404);
      should(routed).deepEqual([]);
    },
  );

  guarantee(['R122'], 'should serve nobody when the deployment lists nobody', async () => {
    const { value, routed } = environment(undefined);
    should((await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/client`), value)).status).equal(404);
    should(routed).deepEqual([]);
  });

  it('should answer a path that is not a rendezvous exactly as it answers an unknown daemon', async () => {
    const { value } = environment(daemonId);
    should((await relayFetch(upgrade('/'), value)).status).equal(404);
    should((await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/admin`), value)).status).equal(404);
  });

  it('should refuse a plain request to a socket route', async () => {
    const { value, routed } = environment(daemonId);
    const response = await relayFetch(new Request(`https://relay.example/v1/rendezvous/${daemonId}/client`), value);
    should(response.status).equal(426);
    should(routed).deepEqual([]);
  });

  it('should expose the same handler as the module default the platform loads', async () => {
    const { value } = environment(daemonId);
    should((await relayWorker.fetch(upgrade(`/v1/rendezvous/${daemonId}/daemon`), value)).status).equal(101);
  });

  it('should answer a hosted upgrade through the default export when the platform passes its context', async () => {
    // Workers calls `fetch(request, env, ctx)`. When the export was `relayFetch` itself, `ctx` became
    // its `runtime` and every hosted upgrade threw reading `ctx.crypto.randomBytes` (1101 in
    // production, for daemon and browser alike). This is the call shape the platform really makes.
    const harness = hostedEnvironment();
    const platformContext = { waitUntil: () => undefined, passThroughOnException: () => undefined };
    const call = relayWorker.fetch as (request: Request, env: RelayEnvironment, ctx: unknown) => Promise<Response>;
    for (const side of ['daemon', 'client'] as const) {
      const response = await call(upgrade(`/v1/rendezvous/${daemonId}/${side}`), harness.value, platformContext);
      should(response.status).equal(101);
    }
    should(harness.rendezvousRequests).have.length(2);
    for (const request of harness.rendezvousRequests) {
      should(request.headers.get('x-ferretry-relay-reservation')).match(/^[A-Za-z0-9_-]{22}$/);
    }
  });

  it('should answer an escaped exception with a typed error rather than the platform 1101', async () => {
    const throwing: RelayEnvironment = {
      RELAY_DAEMON_IDS: daemonId,
      RENDEZVOUS: {
        idFromName: () => {
          throw new TypeError('binding exploded');
        },
        get: () => ({ fetch: async () => new Response(null, { status: 101 }) }),
      },
    };
    const originalError = console.error;
    const logged: unknown[] = [];
    console.error = (...args: unknown[]) => {
      logged.push(args);
    };
    try {
      const response = await relayWorker.fetch(upgrade(`/v1/rendezvous/${daemonId}/daemon`), throwing);
      should(response.status).equal(500);
      should(response.headers.get('Cache-Control')).equal('no-store, max-age=0');
      should(await response.json()).deepEqual({ error: 'relay worker failed unexpectedly' });
      should(logged).have.length(1);
    } finally {
      console.error = originalError;
    }
  });

  it('should keep an explicit self-hosted mode on the existing allowlist path', async () => {
    const { value } = environment(daemonId);
    const explicit = { ...value, RELAY_MODE: 'self-hosted' };
    should((await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/daemon`), explicit)).status).equal(101);
    should((await relayFetch(upgrade(`/v1/rendezvous/${stranger}/daemon`), explicit)).status).equal(404);
  });

  it('should fail closed on an unknown deployment mode', async () => {
    const { value } = environment(daemonId);
    const response = await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/daemon`), {
      ...value,
      RELAY_MODE: 'typo',
    });
    should(response.status).equal(503);
  });
});

describe('hosted relay worker routes', () => {
  guarantee(
    ['R114', 'R129', 'R155'],
    'should reserve globally before routing any valid daemon and pass only the minted reservation',
    async () => {
      const harness = hostedEnvironment();
      const runtime = testRuntime();
      const response = await relayFetch(upgrade(`/v1/rendezvous/${stranger}/client`), harness.value, runtime);
      should(response.status).equal(101);
      should(harness.routed).deepEqual([`${RELAY_PROTOCOL_ID}:${stranger}`]);
      should(new URL(harness.controlRequests[0]?.url ?? '').pathname).equal('/internal/reserve');
      const reservation = harness.rendezvousRequests[0]?.headers.get('x-ferretry-relay-reservation');
      should(reservation?.length).be.above(10);
    },
  );

  guarantee(
    ['R114'],
    'should accept a refusal socket, explain a capacity denial, and allocate no rendezvous',
    async () => {
      const harness = hostedEnvironment({
        controlFetch: async () =>
          Response.json({ ok: false, code: SESSION_CLOSE_CODES.hostedCapacity, reason: 'global connection ceiling' }),
      });
      const runtime = testRuntime();
      should((await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/client`), harness.value, runtime)).status).equal(
        200,
      );
      should(refusal(runtime)).match({
        control: { t: 'error', code: SESSION_CLOSE_CODES.hostedCapacity, reason: 'global connection ceiling' },
        code: SESSION_CLOSE_CODES.hostedCapacity,
      });
      should(harness.routed).deepEqual([]);
    },
  );

  it('R133 should refuse every arrival with the kill-switch code before any rendezvous object is allocated', async () => {
    // The real control object, never configured: the runtime kill switch is off, so nothing is admitted.
    const control = new HostedRelayControlDurableObject(
      { storage: new FakeHostedRelayControlStorage() },
      {},
      { now: () => 1_000 },
    );
    const routed: string[] = [];
    const value: RelayEnvironment = {
      RELAY_MODE: 'hosted',
      RELAY_CONTROL: { idFromName: name => name, get: () => ({ fetch: request => control.fetch(request) }) },
      RENDEZVOUS: {
        idFromName: name => {
          routed.push(String(name));
          return name;
        },
        get: () => ({ fetch: async () => new Response('durable', { status: 101 }) }),
      },
    };
    for (const side of ['daemon', 'client'] as const) {
      const runtime = testRuntime();
      await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/${side}`), value, runtime);
      should(refusal(runtime)).match({
        control: { t: 'error', code: SESSION_CLOSE_CODES.hostedDisabled },
        code: SESSION_CLOSE_CODES.hostedDisabled,
      });
    }
    // The arrival never reached `RENDEZVOUS`: no object was named, so none was allocated or woken.
    should(routed).deepEqual([]);
  });

  guarantee(['R134'], 'should make missing, failed or malformed accounting a clear internal refusal', async () => {
    const cases: RelayEnvironment[] = [
      { ...hostedEnvironment().value, RELAY_CONTROL: undefined },
      hostedEnvironment({ controlFetch: async () => new Response(null, { status: 503 }) }).value,
      hostedEnvironment({ controlFetch: async () => Response.json({ maybe: true }) }).value,
      hostedEnvironment({ controlFetch: async () => Promise.reject(new Error('down')) }).value,
    ];
    for (const value of cases) {
      const runtime = testRuntime();
      await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/client`), value, runtime);
      should(refusal(runtime)).match({
        control: { t: 'error', code: SESSION_CLOSE_CODES.relayInternal },
        code: SESSION_CLOSE_CODES.relayInternal,
      });
    }
  });

  it('should release a reservation and explain a failed rendezvous handoff', async () => {
    for (const rendezvousFetch of [
      async () => new Response('no upgrade', { status: 503 }),
      async () => Promise.reject(new Error('down')),
    ]) {
      const harness = hostedEnvironment({ rendezvousFetch });
      const runtime = testRuntime();
      await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/client`), harness.value, runtime);
      should(harness.controlRequests.map(request => new URL(request.url).pathname)).deepEqual([
        '/internal/reserve',
        '/internal/release',
      ]);
      should(refusal(runtime).code).equal(SESSION_CLOSE_CODES.relayInternal);
    }
  });

  it('should reject a non-upgrade before spending a control-plane request', async () => {
    const harness = hostedEnvironment();
    const response = await relayFetch(
      new Request(`https://relay.example/v1/rendezvous/${daemonId}/client`),
      harness.value,
      testRuntime(),
    );
    should(response.status).equal(426);
    should(harness.controlRequests).deepEqual([]);
  });

  guarantee(['R119', 'R131'], 'should expose a no-store public advertisement with a CORS preflight', async () => {
    const harness = hostedEnvironment();
    const advertised = await relayFetch(new Request('https://relay.example/v1/default-relay'), harness.value);
    should(advertised.status).equal(200);
    should(await advertised.json()).deepEqual({ version: 1, relayUrl: 'https://relay.example' });

    const preflight = await relayFetch(
      new Request('https://relay.example/v1/default-relay', { method: 'OPTIONS' }),
      harness.value,
    );
    should(preflight.status).equal(204);
    should(preflight.headers.get('Access-Control-Allow-Origin')).equal('*');
    should(
      (await relayFetch(new Request('https://relay.example/v1/default-relay', { method: 'PUT' }), harness.value))
        .status,
    ).equal(405);
  });

  guarantee(
    ['R119'],
    'should keep metrics behind the operator bearer and write no client address into anything it sends on',
    async () => {
      const clientIp = '203.0.113.77';
      const harness = hostedEnvironment({ operatorToken: 'operator-secret' });

      // Metrics: no bearer, a wrong bearer and a bearer-shaped other scheme are all refused, and never reach the object.
      const asked = (headers: Record<string, string> = {}) =>
        relayFetch(new Request('https://relay.example/v1/operator/metrics', { headers }), harness.value);
      const refusedHeaders: Record<string, string>[] = [
        {},
        { Authorization: 'Bearer wrong' },
        { Authorization: 'Basic operator-secret' },
      ];
      for (const headers of refusedHeaders) {
        should((await asked(headers)).status).equal(401);
      }
      should(
        harness.controlRequests.filter(request => new URL(request.url).pathname === '/operator/metrics'),
      ).deepEqual([]);
      should((await asked({ Authorization: 'Bearer operator-secret' })).status).equal(200);

      // Against the real control object: the advertisement is no-store and says only version + relay address,
      // the metrics are no-store, and what the meter stores holds no client address.
      const storage = new FakeHostedRelayControlStorage();
      const control = new HostedRelayControlDurableObject({ storage }, {}, { now: () => 1_000 });
      const real: RelayEnvironment = {
        RELAY_MODE: 'hosted',
        RELAY_OPERATOR_TOKEN: 'operator-secret',
        RELAY_CONTROL: { idFromName: name => name, get: () => ({ fetch: request => control.fetch(request) }) },
        RENDEZVOUS: {
          idFromName: name => name,
          get: () => ({ fetch: async () => new Response('durable', { status: 101 }) }),
        },
      };
      const bearer = { Authorization: 'Bearer operator-secret', 'Content-Type': 'application/json' };
      should(
        (
          await relayFetch(
            new Request('https://relay.example/v1/operator/config', {
              method: 'PUT',
              headers: bearer,
              body: JSON.stringify({
                version: 1,
                relayUrl: 'https://relay.example',
                limits: DEFAULT_HOSTED_RELAY_LIMITS,
              }),
            }),
            real,
          )
        ).status,
      ).equal(200);
      const advertised = await relayFetch(new Request('https://relay.example/v1/default-relay'), real);
      should(advertised.headers.get('Cache-Control')).match(/no-store/u);
      should(Object.keys((await advertised.json()) as object).sort()).deepEqual(['relayUrl', 'version']);
      const metrics = await relayFetch(
        new Request('https://relay.example/v1/operator/metrics', { headers: bearer }),
        real,
      );
      should(metrics.status).equal(200);
      should(metrics.headers.get('Cache-Control')).match(/no-store/u);
      const admitted = await relayFetch(
        new Request(`https://relay.example/v1/rendezvous/${daemonId}/client`, {
          headers: { Upgrade: 'WebSocket', 'CF-Connecting-IP': clientIp, 'X-Forwarded-For': clientIp },
        }),
        real,
        testRuntime(),
      );
      should(admitted.status).equal(101);
      should(storage.values.size).be.above(0);
      should(JSON.stringify([...storage.values])).not.containEql(clientIp);
      should(
        await (
          await relayFetch(new Request('https://relay.example/v1/operator/metrics', { headers: bearer }), real)
        ).text(),
      ).not.containEql(clientIp);

      // A client's address reaches neither the control object (reserve/meter) nor the rendezvous it is routed to.
      const response = await relayFetch(
        new Request(`https://relay.example/v1/rendezvous/${daemonId}/client`, {
          headers: { Upgrade: 'WebSocket', 'CF-Connecting-IP': clientIp, 'X-Forwarded-For': clientIp },
        }),
        harness.value,
        testRuntime(),
      );
      should(response.status).equal(101);
      // The rendezvous receives the upgrade as it came (it stores no address: see the R117 state-shape test);
      // the control object, which meters and reserves, is sent none.
      should(harness.controlRequests.length).be.above(0);
      for (const request of harness.controlRequests) {
        should(request.headers.get('CF-Connecting-IP')).be.null();
        should(request.headers.get('X-Forwarded-For')).be.null();
        should(await request.clone().text()).not.containEql(clientIp);
        should(request.url).not.containEql(clientIp);
      }
    },
  );

  it('should fail public discovery closed when its control state cannot be read', async () => {
    should(
      (
        await relayFetch(new Request('https://relay.example/v1/default-relay'), {
          ...hostedEnvironment().value,
          RELAY_CONTROL: undefined,
        })
      ).status,
    ).equal(503);
    should(
      (
        await relayFetch(
          new Request('https://relay.example/v1/default-relay'),
          hostedEnvironment({ controlFetch: async () => Promise.reject(new Error('down')) }).value,
        )
      ).status,
    ).equal(503);
  });

  guarantee(
    ['R132'],
    'should authenticate and proxy operator configuration and metrics without exposing its secret',
    async () => {
      const harness = hostedEnvironment({ operatorToken: 'operator-secret' });
      should((await relayFetch(new Request('https://relay.example/v1/operator/config'), harness.value)).status).equal(
        401,
      );
      const authorized = (path: string, init: RequestInit = {}) =>
        new Request(`https://relay.example${path}`, {
          ...init,
          headers: { Authorization: 'Bearer operator-secret', ...init.headers },
        });
      should((await relayFetch(authorized('/v1/operator/config'), harness.value)).status).equal(200);
      should((await relayFetch(authorized('/v1/operator/metrics'), harness.value)).status).equal(200);
      should(
        (
          await relayFetch(
            authorized('/v1/operator/config', { method: 'PUT', body: JSON.stringify({ version: 1 }) }),
            harness.value,
          )
        ).status,
      ).equal(200);
      should((await relayFetch(authorized('/v1/operator/metrics', { method: 'PUT' }), harness.value)).status).equal(
        405,
      );
      should(harness.controlRequests.map(request => new URL(request.url).pathname)).deepEqual([
        '/operator/configuration',
        '/operator/metrics',
        '/operator/configuration',
      ]);
    },
  );

  it('should fail operator access closed when authentication or control is unavailable', async () => {
    const missing = hostedEnvironment();
    should((await relayFetch(new Request('https://relay.example/v1/operator/config'), missing.value)).status).equal(
      503,
    );

    const unavailable = hostedEnvironment({ operatorToken: 'secret', controlFetch: async () => Promise.reject() });
    should(
      (
        await relayFetch(
          new Request('https://relay.example/v1/operator/config', {
            headers: { Authorization: 'Bearer secret' },
          }),
          unavailable.value,
        )
      ).status,
    ).equal(503);
    should(
      (
        await relayFetch(
          new Request('https://relay.example/v1/operator/config', {
            headers: { Authorization: 'Bearer secret' },
          }),
          { ...hostedEnvironment({ operatorToken: 'secret' }).value, RELAY_CONTROL: undefined },
        )
      ).status,
    ).equal(503);
  });
});

describe('a relay that requires daemons able to hibernate', () => {
  const OLD = '';
  const NEW = '?features=claim-probe,claim-handover,hibernate-v1';
  const withGate = <T extends RelayEnvironment>(value: T, setting = 'hibernate-v1'): T => ({
    ...value,
    REQUIRE_DAEMON_CAPS: setting,
  });

  it('should serve an old daemon exactly as before while the requirement is off (the default)', async () => {
    const hosted = hostedEnvironment();
    const response = await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/daemon${OLD}`), hosted.value);
    should(response.status).equal(101);
    should(hosted.rendezvousRequests).have.length(1);

    const selfHosted = environment(daemonId);
    should(
      (await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/daemon`), withGate(selfHosted.value, ''))).status,
    ).equal(101);
  });

  it('should refuse an old daemon with 4434 and its reason, before any control request or object is touched', async () => {
    const hosted = hostedEnvironment();
    const runtime = testRuntime();
    await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/daemon${OLD}`), withGate(hosted.value), runtime);

    should(refusal(runtime)).match({
      control: { t: 'error', code: SESSION_CLOSE_CODES.upgradeRequired, reason: /requires a newer Ferretry/u },
      code: SESSION_CLOSE_CODES.upgradeRequired,
    });
    // Nothing was reserved and nothing woken: a daemon that keeps redialling keeps no object awake.
    should(hosted.controlRequests).have.length(0);
    should(hosted.routed).deepEqual([]);
    should(hosted.rendezvousRequests).have.length(0);

    // A daemon that announced some other feature but not this one is still too old.
    const other = testRuntime();
    await relayFetch(
      upgrade(`/v1/rendezvous/${daemonId}/daemon?features=claim-probe,claim-handover`),
      withGate(hosted.value),
      other,
    );
    should(refusal(other).code).equal(SESSION_CLOSE_CODES.upgradeRequired);
  });

  it('should refuse the same on a self-hosted relay that turned the requirement on', async () => {
    const { value, routed } = environment(daemonId);
    const runtime = testRuntime();
    await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/daemon`), withGate(value), runtime);
    should(refusal(runtime).code).equal(SESSION_CLOSE_CODES.upgradeRequired);
    should(routed).deepEqual([]);
  });

  it('should serve an updated daemon, and every client, normally — a new device can still pair', async () => {
    const hosted = hostedEnvironment();
    const gated = withGate(hosted.value);
    const daemon = await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/daemon${NEW}`), gated);
    should(daemon.status).equal(101);
    // A phone announces no features and is never refused for it; pairing is a session carried over that arrival.
    const client = await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/client`), gated);
    should(client.status).equal(101);
    should(hosted.rendezvousRequests).have.length(2);
  });

  it('should leave an updated daemon alone on a Worker that never heard of the requirement (mixed versions)', async () => {
    // The setting is just not there: today's Worker ignores both the variable and the feature name.
    const hosted = hostedEnvironment();
    const response = await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/daemon${NEW}`), hosted.value);
    should(response.status).equal(101);
  });
});

describe('hosted relay reservations whose answer is lost', () => {
  /**
   * A real control object behind a stub that commits and *then* loses the reply.
   *
   * This is the shape output gates do not protect against: they keep the callee's own state
   * consistent, not the caller's knowledge of it. The reservation identifier the Worker minted is the
   * only thing that can ever release the slot, and nothing else in the system has ever seen it.
   */
  async function lossyControl(reserveFails: () => boolean) {
    const storage = new FakeHostedRelayControlStorage();
    const runtime = { clock: 1_000, now: () => runtime.clock };
    const control = new HostedRelayControlDurableObject({ storage }, {}, runtime);
    const configured = await control.fetch(
      new Request('https://relay-control.invalid/operator/configuration', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ version: 1, relayUrl: 'https://relay.example', limits: DEFAULT_HOSTED_RELAY_LIMITS }),
      }),
    );
    should(configured.status).equal(200);

    let reserves = 0;
    const reservationIds: string[] = [];
    const namespace: HostedRelayControlNamespace = {
      idFromName: name => name,
      get: () => ({
        fetch: async (request: Request) => {
          const path = new URL(request.url).pathname;
          if (path === '/internal/reserve') {
            const sent = (await request.clone().json()) as { reservationId: string };
            reservationIds.push(sent.reservationId);
          }
          const response = await control.fetch(request);
          if (path === '/internal/reserve') {
            reserves += 1;
            if (reserveFails()) throw new Error('durable object connection lost');
          }
          return response;
        },
      }),
    };
    const value: RelayEnvironment = {
      RELAY_MODE: 'hosted',
      RELAY_CONTROL: namespace,
      RENDEZVOUS: {
        idFromName: name => name,
        get: () => ({ fetch: async () => new Response('durable', { status: 101 }) }),
      },
    };
    return { storage, value, reserves: () => reserves, reservationIds: () => reservationIds };
  }

  const held = (storage: FakeHostedRelayControlStorage) =>
    [...storage.values.keys()].filter(key => key.startsWith('reservation:')).length;
  const concurrent = (storage: FakeHostedRelayControlStorage) =>
    (storage.values.get('metrics:global') as { concurrentConnections: number }).concurrentConnections;

  it('R146 should recover a committed reservation by asking again with the same identifier', async () => {
    let lose = true;
    const hosted = await lossyControl(() => {
      const failing = lose;
      lose = false;
      return failing;
    });

    const response = await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/client`), hosted.value, testRuntime());
    // The retry proved the first attempt had been admitted, so the socket is served, not refused.
    should(response.status).equal(101);
    should(hosted.reserves()).equal(2);
    // ONE retry, and the SAME reservation identifier: that is what makes the ask idempotent.
    const [first, second] = hosted.reservationIds();
    should(hosted.reservationIds()).have.length(2);
    should(second).equal(first);
    // Exactly one reservation and one connection: a retry must not double count.
    should(held(hosted.storage)).equal(1);
    should(concurrent(hosted.storage)).equal(1);
  });

  it('should give the slot back rather than strand it when the answer stays lost', async () => {
    let lose = true;
    const hosted = await lossyControl(() => lose);

    // Sixteen ambiguous outcomes is exactly the per-daemon ceiling. Before the compensating release
    // they were sixteen phantom connections nobody could clear, and the fingerprint was locked out.
    for (let attempt = 0; attempt < 16; attempt += 1) {
      const refused = await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/client`), hosted.value, testRuntime());
      should(refused.status).equal(200);
      should(held(hosted.storage)).equal(0);
      should(concurrent(hosted.storage)).equal(0);
    }

    // The daemon is still admittable, which is the whole point.
    lose = false;
    const served = await relayFetch(upgrade(`/v1/rendezvous/${daemonId}/client`), hosted.value, testRuntime());
    should(served.status).equal(101);
    should(concurrent(hosted.storage)).equal(1);
    should(await (await relayFetch(new Request('https://relay.example/v1/default-relay'), hosted.value)).json()).match({
      relayUrl: 'https://relay.example',
    });
  });
});
