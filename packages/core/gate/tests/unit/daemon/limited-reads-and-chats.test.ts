import { expect, test } from 'bun:test';
import {
  DEFAULT_GATE_CONFIG,
  FULL_DEVICE_GRANTS,
  LIMITED_DEVICE_GRANTS,
  LIMITED_DEVICE_WORDS,
} from '../../../contract/index.ts';
import { ADMIN, admit, carried, declaredRoute, declaredRoutes, FERRET_TOKEN, local, world } from './support.ts';

/**
 * A device paired with `fy pair --limited` reads and chats and nothing else (owner, 2026-12-24). The doors that ANSWER or decide on
 * the agenda say so with `grantOnly`: the grant must be held (the device's own and the machine's), never a passkey, and the handler is
 * given no grants. Every row runs the REAL `GateAdmission` over the route as the shipped manifests declare it.
 */

/** The answer doors: the only routes that say `grantOnly`. One test pins this list, so a new one is a deliberate act. */
const ANSWER_DOORS = [
  'POST /v1/agendas/:id/answer',
  'POST /v1/ferrets/:ferretId/agenda',
  'POST /v1/machine/agenda',
  'POST /v1/topics',
  'PUT /v1/topics/:id',
  // Closing a topic and opening it again: the owner's word, so a limited device may not give it.
  'POST /v1/topics/:id/close',
  'POST /v1/topics/:id/open',
  // Taking a topic out of every list (it comes back for 30 days): the same word, so a limited device may not give it either.
  'POST /v1/topics/:id/delete',
  // Joining topics and taking a join back: the same word, so a limited device may not give it either.
  'POST /v1/topics/:id/merge',
  'POST /v1/topics/:id/unmerge',
  // Writing, ticking and ending: a word given in the owner's name, too.
  'POST /v1/agendas',
  'PUT /v1/agendas/:id',
  'PUT /v1/agendas/:id/ticks',
  // Joining agenda items into one and taking it back: a device that only reads and chats does neither.
  'POST /v1/agendas/:id/merge',
  'POST /v1/agendas/:id/unmerge',
  'PUT /v1/ferrets/:ferretId/agenda/:id',
  'POST /v1/ferrets/:ferretId/agenda-rules',
  'POST /v1/requests/:id/end',
  // The Requests page: Later, and taking an ended login or a signed-out account off the page.
  'POST /v1/requests/:id/later',
  'POST /v1/requests/:id/put-away',
  // The button of a yes that rests while its ferret reads what the person wrote.
  'POST /v1/agendas/:id/show-button',
  'POST /v1/agenda/clear-agents',
  // A look at a notice that only tells, and one Got it for the older ones: both end or put away what waits for the owner.
  'POST /v1/agenda/notices',
  // What an item is put off for: the Later that follows is an answer, and so is this.
  'PUT /v1/agenda/waits/:ask',
  'POST /v1/lessons/proposals/:id',
  // Whether a ferret's questions come to the agenda at all, and whether it makes tasks and topics of its own.
  // Topics ON is a person's alone on top of this grant: the route itself refuses every other caller (`mode-switch.test.ts`).
  'PATCH /v1/ferrets/:ferretId/agenda-mode',
  'PATCH /v1/ferrets/:ferretId/work-mode',
  'PATCH /v1/ferrets/:ferretId/topics-mode',
  // A ferret's question to run commands on a worker computer, what that computer reaches, and ending it. The passkey is the worker's to check.
  'POST /v1/worker-access/asks/:ask/press',
  'POST /v1/worker-access/asks/:ask/answer',
  'POST /v1/worker-access/workers/:worker/press',
  'POST /v1/worker-access/workers/:worker/reaches',
  'DELETE /v1/worker-access/grants/:worker/:ferret',
] as const;

/** Of these, the doors a ferret uses with its own credential: it must be let in at each, as before (one row each below). */
const OWNERS_ALONE: readonly string[] = [
  'POST /v1/machine/agenda',
  'POST /v1/agenda/clear-agents',
  'POST /v1/agenda/notices',
  'PUT /v1/agenda/waits/:ask',
  'POST /v1/requests/:id/later',
  'POST /v1/requests/:id/put-away',
  'POST /v1/agendas/:id/show-button',
  'POST /v1/worker-access/asks/:ask/press',
  'POST /v1/worker-access/asks/:ask/answer',
  'POST /v1/worker-access/workers/:worker/press',
  'POST /v1/worker-access/workers/:worker/reaches',
  'DELETE /v1/worker-access/grants/:worker/:ferret',
];
const FERRET_DOORS = ANSWER_DOORS.filter(key => !OWNERS_ALONE.includes(key));

/** The one door that is no answer: "Update now" (`update-press.test.ts` holds what it lets in). */
const UPDATE_PRESS = 'POST /v1/update-door';

test('exactly the answer doors listed above and "Update now" say grantOnly, and no other route does', async () => {
  const said = [...(await declaredRoutes()).entries()]
    .filter(([, route]) => route.capability?.grantOnly === true)
    .map(([key]) => key)
    .sort();
  expect(said).toEqual([...ANSWER_DOORS, UPDATE_PRESS].sort());
  for (const key of ANSWER_DOORS)
    expect((await declaredRoute(key)).capability).toMatchObject({
      capability: 'fleet',
      axis: 'configure',
      grantOnly: true,
    });
});

for (const key of ANSWER_DOORS) {
  test(`${key}: a --limited device is refused in the words it can read, every other caller is let in with no grants handed on`, async () => {
    const route = await declaredRoute(key);
    const w = world();
    w.enrol('full', FULL_DEVICE_GRANTS);
    w.enrol('limited', LIMITED_DEVICE_GRANTS);

    const limited = admit(w, route, { device: 'limited' });
    expect(limited.outcome).toBe('403 grant_device_not_granted');
    if (limited.decision.outcome !== 'refused') throw new Error('the limited device was admitted');
    expect(String(limited.decision.response.body)).toContain(LIMITED_DEVICE_WORDS);

    for (const [who, options] of [
      ['a full device', { device: 'full' }],
      ['the host', { bearer: ADMIN, arrival: local() }],
      ['the admin token from outside', { bearer: ADMIN, arrival: carried('relay') }],
      ['a ferret', { bearer: FERRET_TOKEN, arrival: local(true) }],
    ] as const) {
      // The machine's own agenda is a person's door (caller: 'person'), as it was: a ferret never reached it.
      if (who === 'a ferret' && route.caller === 'person') continue;
      const answered = admit(w, route, options);
      expect(`${who}: ${answered.outcome}`).toBe(`${who}: admitted`);
      // The handler is given no grants: the call looks as it did before the door asked for the grant.
      if (answered.decision.outcome === 'admitted') expect(answered.decision.standing.governance).toBeUndefined();
    }
  });

  test(`${key}: with "ask again for each act" on, a full device is asked no passkey and none is claimed`, async () => {
    const route = await declaredRoute(key);
    const w = world({
      policy: { ...DEFAULT_GATE_CONFIG, security: { ...DEFAULT_GATE_CONFIG.security, stepUpOnActions: true } },
    });
    w.enrol('full', FULL_DEVICE_GRANTS);
    const answered = admit(w, route, { device: 'full' });
    expect(answered.outcome).toBe('admitted');
    if (answered.decision.outcome === 'admitted')
      expect(answered.decision.standing.claimFreshStepUp?.() ?? false).toBe(false);
  });
}

test('"Update now": a --limited device is refused in words that say to UPDATE elsewhere, not to answer, and the refusal is the same one', async () => {
  const route = await declaredRoute(UPDATE_PRESS);
  const w = world();
  w.enrol('limited', LIMITED_DEVICE_GRANTS);
  const refused = admit(w, route, { device: 'limited' });
  expect(refused.outcome).toBe('403 grant_device_not_granted');
  if (refused.decision.outcome !== 'refused') throw new Error('the limited device was admitted');
  const body = String(refused.decision.response.body);
  expect(body).toContain('This device can read and chat. Update from another one, or at the computer.');
  expect(body).not.toContain(LIMITED_DEVICE_WORDS);
});

for (const key of FERRET_DOORS)
  test(`${key}: a ferret with its own credential is let in as before, also with fleet.configure turned off for every device`, async () => {
    const route = await declaredRoute(key);
    expect(route.caller).toBe('any');
    const off = {
      ...DEFAULT_GATE_CONFIG,
      grants: { ...DEFAULT_GATE_CONFIG.grants, fleet: { use: true, configure: false } },
    };
    for (const w of [world(), world({ policy: off })])
      expect(admit(w, route, { bearer: FERRET_TOKEN, arrival: local(true) }).outcome).toBe('admitted');
  });

test('filing a lesson is no answer door: a ferret files one as before', async () => {
  expect((await declaredRoute('POST /v1/lessons/suggest')).capability).toBeUndefined();
});

test('with fleet.configure turned off for the whole machine nobody is let in by a device, and the refusal says the operator did it, not that the device is limited', async () => {
  const route = await declaredRoute('POST /v1/agendas/:id/answer');
  const w = world({
    policy: {
      ...DEFAULT_GATE_CONFIG,
      grants: { ...DEFAULT_GATE_CONFIG.grants, fleet: { use: true, configure: false } },
    },
  });
  w.enrol('full', FULL_DEVICE_GRANTS);
  const refused = admit(w, route, { device: 'full' });
  expect(refused.outcome).toBe('403 grant_not_granted');
  if (refused.decision.outcome !== 'refused') throw new Error('the full device was admitted');
  expect(String(refused.decision.response.body)).not.toContain(LIMITED_DEVICE_WORDS);
});

/** What can cost a file for good: the purge itself, the yes that lets the setting delete by age, and letting go of a ferret the owner kept. */
for (const key of [
  'POST /v1/retention/purge',
  'POST /v1/archived-ferrets/deleting',
  'POST /v1/archived-ferrets/let-go',
] as const)
  test(`${key}: a --limited device and a ferret are refused, a full device and the host are let in`, async () => {
    const route = await declaredRoute(key);
    expect(route.capability).toMatchObject({ capability: 'fleet', axis: 'configure' });
    // Not as an answer door: the purge's own strength, a passkey for each act where the owner switched that on.
    expect(route.capability?.grantOnly).toBeUndefined();
    const w = world();
    w.enrol('full', FULL_DEVICE_GRANTS);
    w.enrol('limited', LIMITED_DEVICE_GRANTS);
    expect(admit(w, route, { device: 'limited' }).outcome).toBe('403 grant_device_not_granted');
    expect(admit(w, route, { bearer: FERRET_TOKEN, arrival: local(true) }).outcome).toStartWith('403');
    expect(admit(w, route, { device: 'full' }).outcome).toBe('admitted');
    expect(admit(w, route, { bearer: ADMIN, arrival: local() }).outcome).toBe('admitted');
  });

test('Keep only saves: a --limited device may press it and read the list; a ferret may read it and press nothing', async () => {
  const w = world();
  w.enrol('limited', LIMITED_DEVICE_GRANTS);
  const [read, keep] = [
    await declaredRoute('GET /v1/archived-ferrets'),
    await declaredRoute('POST /v1/archived-ferrets/keep'),
  ];
  const ferret = { bearer: FERRET_TOKEN, arrival: local(true) };
  expect([admit(w, read, { device: 'limited' }).outcome, admit(w, keep, { device: 'limited' }).outcome]).toEqual([
    'admitted',
    'admitted',
  ]);
  expect(admit(w, read, ferret).outcome).toBe('admitted');
  expect(admit(w, keep, ferret).outcome).toStartWith('403');
});

test('a --limited device still reads the agenda and still chats: those doors name no answer', async () => {
  const w = world();
  w.enrol('limited', LIMITED_DEVICE_GRANTS);
  for (const key of ['GET /v1/topics', 'GET /v1/ferrets/:ferretId/agenda', 'POST /v1/ferrets/:ferretId/send'] as const)
    expect([key, admit(w, await declaredRoute(key), { device: 'limited' }).outcome]).toEqual([key, 'admitted']);
});
