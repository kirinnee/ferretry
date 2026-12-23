// This import MUST come first: it captures Bun's WebSocket, WebCrypto and fetch before anything replaces the globals.
import { nativeFetch, NativeResponse } from '../../../../app/tests/integration/two-release/native-socket.ts';
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { HOSTED_APP_ORIGIN } from '@ferretry/kernel/contract';
import { type StartedDaemon, startDaemon } from '../../../../../scripts/test/two-release/daemon.ts';
import type { DaemonRegistry } from '../../../../../scripts/test/two-release/releases.ts';
import { realDaemonRegistry } from '../../../../../scripts/test/two-release/real-release.ts';
import { type AppSession, openApp } from '../../../../app/tests/integration/two-release/session.ts';
import type { SurfaceEntry } from '../../../../app/src/surfaces/registry.ts';
import {
  attestationObject,
  attestedCredential,
  authData,
  cbor,
  clientData,
  es256Authenticator,
  sha256,
} from '../../../access/tests/support/daemon/passkey-authenticator.ts';
import { FerretRecordSchema } from '../../../../core/ferrets/contract/ids.ts';
import { runSocketPath } from '../../../../core/kernel/host/listener.ts';
import { requiredSections, triageDepth, type TriageRecord, workLaneOfTask } from '../../contract/index.ts';
import { withEvent } from '../../daemon/lib/board/task-actions.ts';
import { requireValidTask } from '../../daemon/lib/board/service.ts';
import { boardDbRig } from '../support/board-db-rig.ts';

/**
 * THE BOARD'S HOLD ROUTE ON A REAL PAIRED DEVICE (Work 3): `POST /v1/board/tasks/:taskId/hold`.
 *
 * Nothing here is a fake gate. The daemon is the real kernel host over the real generated registry, with the real Gate.
 * Every device is paired over the real direct carrier with a real device key, and every call is a call of that device's own
 * sealed session. A device is UNLOCKED by the real ceremony: the owner opens the passkey window, the device registers a
 * passkey (a software ES256 authenticator that signs the daemon's own random challenge) and proves it at `/v1/unlock`.
 *
 * A stalled task with an owner hold is a state only a tripped round makes, and no command reaches it: it is written with
 * the Board's own store while the daemon is down (the real task, made by the owner's own routes, is moved to `stalled` with
 * the hold a trip leaves), and the daemon is then booted over that home. A ferret is a real bearer: its token digest is in
 * the ferrets' own `tokens.json`, so Gate authenticates it as a ferret.
 */

const ORIGIN = HOSTED_APP_ORIGIN;
const CASES = ['locked', 'unlocked', 'limited', 'narrowed', 'ferret', 'stepup', 'replay'] as const;
type Case = (typeof CASES)[number];

const CLEAR: TriageRecord = {
  kind: 'make',
  size: 'small',
  clarity: {
    answers: {
      doneCheckable: true,
      placeKnown: true,
      approachKnown: true,
      inputsReachable: true,
      noBlockingUnknowns: true,
      easyToUndo: true,
    },
    goalUnclear: false,
  },
  discovery: null,
  assumptions: [],
  risk: { level: 'low', tags: [] },
  emergency: false,
};

const TRIP_WORDS = 'The same needs stayed open (same-needs-open)';
const FERRET = 'pine-ferret';
const FERRET_TOKEN = `fys_${randomBytes(32).toString('base64url')}`;

let registry: DaemonRegistry;
let surfaces: readonly SurfaceEntry[];
let appVersion: string;
let daemon: StartedDaemon;
const originalResponse = globalThis.Response;
const taskOf = {} as Record<Case, string>;
const askOf = {} as Record<Case, string>;
const sessions: AppSession[] = [];

interface Answer {
  readonly status: number;
  readonly body: unknown;
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};

/** An owner call: the host's admin token over loopback (ungoverned, the person at the machine). */
async function owner(host: StartedDaemon, method: string, path: string, body?: unknown): Promise<Answer> {
  const token = await host.adminToken();
  const response = await nativeFetch(`${host.url}${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-ferretry-client': 'cli' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // an answer that is not JSON is shown as its text
  }
  return { status: response.status, body: parsed };
}

/** A call of a paired device, over its own sealed session. */
async function device(session: AppSession, method: string, path: string, body?: unknown): Promise<Answer> {
  const answered = await session.recording().request({ method, path, ...(body === undefined ? {} : { body }) });
  return { status: answered.status, body: answered.body };
}

/** The ferret's own bearer on the loopback listener. */
async function ferret(path: string, body: unknown): Promise<Answer> {
  // A ferret reaches the daemon on its owner-only Unix socket (the privileged local listener), never the loopback port.
  const response = await nativeFetch(`http://localhost${path}`, {
    unix: runSocketPath(daemon.home),
    method: 'POST',
    headers: { authorization: `Bearer ${FERRET_TOKEN}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: unknown = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // shown as text
  }
  return { status: response.status, body: parsed };
}

const b64u = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url');
const fromB64u = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'base64url'));

const must = (answer: Answer, what: string): Answer => {
  if (answer.status < 200 || answer.status >= 300)
    throw new Error(`${what} answered ${String(answer.status)}: ${JSON.stringify(answer.body).slice(0, 500)}`);
  return answer;
};

/** The software authenticator a device holds, so a later step-up can be signed by the SAME passkey. */
interface Passkey {
  readonly authenticator: Awaited<ReturnType<typeof es256Authenticator>>;
  readonly credentialId: Uint8Array;
}
const passkeys = new Map<string, Passkey>();

/** Signs the daemon's own options (`/v1/unlock/options` or `/v1/step-up/options`) and sends the assertion to `path`. */
async function prove(session: AppSession, passkey: Passkey, optionsPath: string, path: string, act?: string) {
  const options = must(
    await device(session, 'POST', optionsPath, { origin: ORIGIN, ...(act === undefined ? {} : { act }) }),
    optionsPath,
  );
  const wire = asRecord(options.body);
  const authenticatorData = await authData({ rpId: String(wire.rpId), signCount: Math.floor(Date.now() / 1000) });
  const clientDataJSON = clientData('webauthn.get', { challenge: String(wire.challenge), origin: ORIGIN });
  const signature = await passkey.authenticator.sign(
    new Uint8Array(Buffer.concat([authenticatorData, await sha256(clientDataJSON)])),
  );
  return await device(session, 'POST', path, {
    credentialId: b64u(passkey.credentialId),
    clientDataJSON: b64u(clientDataJSON),
    authenticatorData: b64u(authenticatorData),
    signature: b64u(signature),
  });
}

/** The real ceremony: the owner opens the window, the device registers its passkey, then unlocks the machine. */
async function unlock(session: AppSession): Promise<void> {
  const deviceId = session.device.deviceId;
  must(await owner(daemon, 'POST', '/v1/passkeys/registration-window', { deviceId }), 'the registration window');
  const options = must(await device(session, 'POST', '/v1/passkeys/options', { origin: ORIGIN }), 'passkey options');
  const wire = asRecord(options.body);
  const authenticator = await es256Authenticator();
  const credentialId = new Uint8Array(randomBytes(16));
  const auth = await authData({
    rpId: String(asRecord(wire.rp).id),
    flags: 0x45,
    attested: attestedCredential(cbor(authenticator.coseKey), credentialId),
  });
  const clientDataJSON = clientData('webauthn.create', { challenge: String(wire.challenge), origin: ORIGIN });
  must(
    await device(session, 'POST', '/v1/passkeys', {
      credentialId: b64u(credentialId),
      clientDataJSON: b64u(clientDataJSON),
      attestationObject: b64u(attestationObject(auth)),
    }),
    'passkey registration',
  );
  const passkey: Passkey = { authenticator, credentialId };
  passkeys.set(deviceId, passkey);
  must(await prove(session, passkey, '/v1/unlock/options', '/v1/unlock'), 'the unlock');
}

const stored = async (id: string): Promise<{ stage: string; hold: string | undefined; events: number }> => {
  const read = must(await owner(daemon, 'GET', `/v1/board/tasks/${id}`), `reading ${id}`);
  const body = asRecord(read.body);
  const task = asRecord(body.task ?? body);
  const work = asRecord(task.work);
  const hold = asRecord(work.ownerHold).ask;
  return {
    stage: String(work.stage),
    hold: typeof hold === 'string' ? hold : undefined,
    events: Array.isArray(task.history) ? task.history.length : -1,
  };
};

const hold = (id: string, choice: 'more-rounds' | 'new-spec' | 'drop', words?: string) => ({
  ask: askOf[CASES.find(name => taskOf[name] === id) as Case],
  choice,
  ...(words === undefined ? {} : { words }),
});

beforeAll(async () => {
  // The daemon in this process answers through the global `Response`, and `Bun.serve` accepts only Bun's own.
  globalThis.Response = NativeResponse;
  registry = await realDaemonRegistry();
  const generated = (await import('../../../../app/src/generated/surfaces.ts')) as unknown as {
    generated: { appVersion: string; surfaces: readonly SurfaceEntry[] };
  };
  surfaces = generated.generated.surfaces;
  appVersion = generated.generated.appVersion;

  // 1. A daemon with Work on; the owner makes one real task per case through the Board's own routes.
  const first = await startDaemon({ name: 'A', daemon: registry } as never, { version: appVersion, workOn: true });
  const sections = requiredSections('make', triageDepth(CLEAR));
  const markdown = ['# Spec', ...sections.flatMap(name => [`## ${name}`, 'said', ''])].join('\n');
  for (const name of CASES) {
    const made = must(
      await owner(first, 'POST', '/v1/board/tasks', {
        kind: 'feature',
        title: `Oak ledger ${name}`,
        assignee: FERRET,
        ask: { text: `Tidy the oak ledger (${name}).`, source: 'owner' },
      }),
      `making the ${name} task`,
    );
    const id = String(asRecord(asRecord(made.body).task).id);
    taskOf[name] = id;
    askOf[name] = `loops.trip:${id}:g1:3`;
    must(await owner(first, 'POST', `/v1/board/tasks/${id}/triage`, { triage: CLEAR }), `triage ${id}`);
    must(await owner(first, 'POST', `/v1/board/tasks/${id}/stage`, { stage: 'spec' }), `stage spec ${id}`);
    must(await owner(first, 'PUT', `/v1/board/tasks/${id}/spec`, { markdown }), `spec ${id}`);
    must(await owner(first, 'POST', `/v1/board/tasks/${id}/spec/approve`, {}), `approve ${id}`);
  }

  // Approval moves a task to work in the background of its own answer (the daemon itself stalls one past its capacity of live tasks, which is how the real breaker meets a task too): wait until every one has settled at work or stalled.
  for (const name of CASES) {
    let stage = '';
    for (let tries = 0; stage !== 'work' && stage !== 'stalled' && tries < 100; tries += 1) {
      const read = must(await owner(first, 'GET', `/v1/board/tasks/${taskOf[name]}`), `reading ${name}`);
      const body = asRecord(read.body);
      stage = String(asRecord(asRecord(body.task ?? body).work).stage);
      if (stage !== 'work' && stage !== 'stalled') await new Promise<void>(resolve => setTimeout(resolve, 100));
    }
    if (stage !== 'work' && stage !== 'stalled') throw new Error(`the ${name} task ${taskOf[name]} stands at ${stage}, not at work`);
  }

  // 2. While nothing answers: every task is stalled under the owner hold a tripped round leaves, and a ferret's token is
  //    written the way the ferrets' own directory keeps it (a digest, never the token).
  daemon = await first.restart(undefined, async () => {
    const rig = await boardDbRig(first.home);
    try {
      for (const name of CASES) {
        const id = taskOf[name] as never;
        await rig.store.write(id, async current => {
          if (current === undefined) throw new Error(`no task ${String(id)} to stall`);
          const now = new Date().toISOString();
          const work = {
            ...current.work,
            stage: 'stalled' as const,
            ownerHold: { by: 'rounds' as const, ask: askOf[name], since: now, words: TRIP_WORDS },
            resumeTo: current.work.stage === 'stalled' ? current.work.resumeTo : current.work.stage,
            roundTrips: [askOf[name]],
          };
          const laneId = workLaneOfTask({ work, assignee: current.assignee });
          const next = requireValidTask(
            withEvent(
              { ...current, work, laneId },
              { type: 'staged', from: current.work.stage, to: 'stalled', reason: TRIP_WORDS, lane: laneId },
              { now, actor: { kind: 'daemon' } },
            ),
          );
          return { task: next, result: undefined };
        });
      }
    } finally {
      await rig.dispose();
    }
    // The ferret is a real record (a stopped or absent ferret's bearer authenticates nobody), as the real-daemon rig plants it.
    await mkdir(join(first.home, 'state', 'ferrets', FERRET), { recursive: true });
    const stamp = new Date().toISOString();
    await writeFile(
      join(first.home, 'state', 'ferrets', FERRET, 'ferret.json'),
      JSON.stringify(
        FerretRecordSchema.parse({
          format: 1,
          id: FERRET,
          name: FERRET,
          role: 'lead',
          harness: 'codex',
          runner: 'tmux',
          folder: first.home,
          state: 'starting',
          birth: 'person',
          createdAt: stamp,
          stateAt: stamp,
        }),
      ),
      { mode: 0o600 },
    );
    await writeFile(
      join(first.home, 'state', 'ferrets', 'tokens.json'),
      JSON.stringify({
        format: 1,
        tokens: [
          {
            ferret: FERRET,
            digest: createHash('sha256').update(FERRET_TOKEN, 'utf8').digest('hex'),
            issuedAt: new Date().toISOString(),
          },
        ],
      }),
      { mode: 0o600 },
    );
  });
}, 300_000);

afterAll(async () => {
  for (const session of sessions) session.close();
  await daemon?.stop();
  globalThis.Response = originalResponse;
});

describe('the hold route on a real paired device', () => {
  let full: AppSession;
  let limited: AppSession;
  let narrowed: AppSession;

  beforeAll(async () => {
    full = await openApp(daemon, { surfaces, appVersion }, { grants: 'full' });
    limited = await openApp(daemon, { surfaces, appVersion }, { grants: 'limited' });
    narrowed = await openApp(daemon, { surfaces, appVersion }, { grants: 'full' });
    sessions.push(full, limited, narrowed);
    await Promise.all([full.ready(), limited.ready(), narrowed.ready()]);
  }, 120_000);

  test('the seeded tasks are stalled under their own owner hold', async () => {
    for (const name of CASES) {
      expect(await stored(taskOf[name])).toMatchObject({ stage: 'stalled', hold: askOf[name] });
    }
  });

  test('(1) a LOCKED device (paired, not unlocked) is refused, and nothing is written', async () => {
    const before = await stored(taskOf.locked);
    const answer = await device(full, 'POST', `/v1/board/tasks/${taskOf.locked}/hold`, hold(taskOf.locked, 'drop'));
    console.log(`CASE 1 locked: ${String(answer.status)} ${JSON.stringify(answer.body)}`);
    expect(answer.status).toBe(401);
    expect(asRecord(answer.body).code).toBe('unlock_required');
    expect(await stored(taskOf.locked)).toEqual(before);
  });

  test('(2) an UNLOCKED device with the default grants answers: 200, the hold is cleared, the task moved', async () => {
    await unlock(full);
    const answer = await device(
      full,
      'POST',
      `/v1/board/tasks/${taskOf.unlocked}/hold`,
      hold(taskOf.unlocked, 'more-rounds', 'try the smaller plan'),
    );
    console.log(`CASE 2 unlocked: ${String(answer.status)} ${JSON.stringify(answer.body).slice(0, 300)}`);
    expect(answer.status).toBe(200);
    const after = await stored(taskOf.unlocked);
    expect(after.stage).toBe('work');
    expect(after.hold).toBeUndefined();
  });

  test('(3) a LIMITED device (fleet.use only) is allowed: the route needs fleet.use', async () => {
    await unlock(limited);
    const answer = await device(
      limited,
      'POST',
      `/v1/board/tasks/${taskOf.limited}/hold`,
      hold(taskOf.limited, 'new-spec', 'the goal was wrong'),
    );
    console.log(`CASE 3 limited: ${String(answer.status)} ${JSON.stringify(answer.body).slice(0, 300)}`);
    expect(answer.status).toBe(200);
    const after = await stored(taskOf.limited);
    expect(after.stage).toBe('parked');
    expect(after.hold).toBeUndefined();
  });

  test('(4) a device whose fleet.use was narrowed away is refused, and nothing is written', async () => {
    await unlock(narrowed);
    must(
      await owner(daemon, 'PATCH', `/v1/pair/devices/${narrowed.device.deviceId}/grants`, { fleet: { use: false } }),
      'narrowing the grants',
    );
    const before = await stored(taskOf.narrowed);
    const answer = await device(
      narrowed,
      'POST',
      `/v1/board/tasks/${taskOf.narrowed}/hold`,
      hold(taskOf.narrowed, 'drop'),
    );
    console.log(`CASE 4 narrowed: ${String(answer.status)} ${JSON.stringify(answer.body)}`);
    expect(answer.status).toBe(403);
    expect(await stored(taskOf.narrowed)).toEqual(before);
  });

  test('(5) a ferret caller is refused (person-only), and nothing is written', async () => {
    const before = await stored(taskOf.ferret);
    const answer = await ferret(`/v1/board/tasks/${taskOf.ferret}/hold`, hold(taskOf.ferret, 'drop'));
    console.log(`CASE 5 ferret: ${String(answer.status)} ${JSON.stringify(answer.body)}`);
    expect(answer.status).toBe(403);
    expect(asRecord(answer.body).code).toBe('owner_only');
    expect(await stored(taskOf.ferret)).toEqual(before);
  });

  test('(7) the same press twice: the second is 409 already answered and writes nothing', async () => {
    const path = `/v1/board/tasks/${taskOf.replay}/hold`;
    const first = await device(full, 'POST', path, hold(taskOf.replay, 'new-spec', 'first press'));
    expect(first.status).toBe(200);
    const after = await stored(taskOf.replay);
    const second = await device(full, 'POST', path, hold(taskOf.replay, 'new-spec', 'first press'));
    console.log(`CASE 7 second press: ${String(second.status)} ${JSON.stringify(second.body)}`);
    expect(second.status).toBe(409);
    expect(JSON.stringify(second.body)).toContain('already answered');
    expect(await stored(taskOf.replay)).toEqual(after);
  });

  test('(6) per-act step-up ON: a step-up use route is refused, but the hold route (fleet.use) still answers with no fresh passkey', async () => {
    must(await owner(daemon, 'PATCH', '/v1/security', { stepUpOnActions: true, stepUpWindowMinutes: 0 }), 'turning the per-act step-up on, with no window');
    // CONTROL: the switch is real. With no step-up window, a step-up use route (terminal.use) of the same unlocked device now wants a fresh passkey.
    // The daemon applies the settings change a moment after it answers: ask until it shows (at most 10 s), never assume.
    let control = await device(full, 'GET', '/v1/terminals');
    for (let tries = 0; control.status === 200 && tries < 100; tries += 1) {
      await new Promise<void>(resolve => setTimeout(resolve, 100));
      control = await device(full, 'GET', '/v1/terminals');
    }
    console.log(`CASE 6 control terminal.use: ${String(control.status)} ${JSON.stringify(control.body).slice(0, 300)}`);
    expect(control.status).toBe(403);
    expect(asRecord(control.body).code).toBe('grant_step_up_required');
    // THE ROUTE: it asks `fleet.use`, which is not in STEP_UP_USE_CAPABILITIES (terminal, browser, pairing, secrets,
    // sharing, device), so the per-act switch does not reach it: an unlocked device answers with no fresh proof.
    const answered = await device(full, 'POST', `/v1/board/tasks/${taskOf.stepup}/hold`, hold(taskOf.stepup, 'drop'));
    console.log(`CASE 6 hold, per-act on, no fresh passkey: ${String(answered.status)} ${JSON.stringify(answered.body).slice(0, 200)}`);
    expect(answered.status).toBe(200);
    expect((await stored(taskOf.stepup)).stage).toBe('dropped');
  });
});
