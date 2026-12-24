import { expect, test } from 'bun:test';
import { auditShortId, type OwnerValueSubject } from '@ferretry/core-gate/contract';
import type { AccessApi, Buzz } from '../../../../contract/index.ts';
import { ownerValueAlert } from '../../../../daemon/lib/push/owner-value-alert.ts';
import { stepUpRoutes } from '../../../../daemon/lib/routes/step-up.ts';
import type { StepUpService } from '../../../../daemon/lib/step-up/index.ts';
import { respond } from '../../../support/daemon/call.ts';

const subject = `rv_${'1'.repeat(24)}` as OwnerValueSubject;
const phone = { deviceId: `fy_device_id_${'p'.repeat(22)}`, appSession: 'app' };

test('reveal passkey options check a live stage for this device and bind the proof to it', async () => {
  let live = true;
  const claims: unknown[][] = [];
  const service = {
    stepUpOptions: async (...args: unknown[]) => {
      claims.push(args);
      return { ok: false, refusal: 'no-passkey' };
    },
  } as unknown as StepUpService;
  const routes = stepUpRoutes(service, undefined, undefined, undefined, undefined, undefined, undefined, undefined, {
    subjectOf: (id, device) => (live && id === subject && device === phone.deviceId ? subject : undefined),
  });
  const body = JSON.stringify({ origin: 'https://app.example.test', act: 'reveal-value', subject });
  for (const overrides of [{ host: true }, { device: { ...phone, deviceId: `fy_device_id_${'q'.repeat(22)}` } }]) {
    const denied = await respond(routes, 'POST /v1/step-up/options', { body, ...overrides });
    expect(JSON.parse(denied.body).code).toBe('stage_not_found');
  }
  expect(claims).toHaveLength(0);
  const answer = await respond(routes, 'POST /v1/step-up/options', { body, device: phone });
  expect(JSON.parse(answer.body).code).toBe('step_up_no_passkey');
  expect(claims[0]?.slice(2)).toEqual(['reveal-value', subject]);
  live = false;
  const revoked = await respond(routes, 'POST /v1/step-up/options', { body, device: phone });
  expect(JSON.parse(revoked.body).code).toBe('stage_not_found');
  expect(claims).toHaveLength(1);
});

test('every reveal alerts other devices by name only and excludes the device that revealed', async () => {
  const buzzes: Buzz[] = [];
  const access = {
    devices: async () => [{ id: phone.deviceId, name: 'My phone' }],
    buzz: async (message: Buzz) => {
      buzzes.push(message);
      return 1;
    },
  } as unknown as AccessApi;
  await ownerValueAlert(access, {
    device: phone.deviceId,
    target: { kind: 'account', account: 'WORK', field: 'password' },
  });
  await ownerValueAlert(access, {
    device: 'other',
    target: { kind: 'secret', name: 'API_KEY', scope: 'project', scopeId: 'shop' },
  });
  await ownerValueAlert(access, {
    device: phone.deviceId,
    target: { kind: 'secret', name: 'TOKEN', scope: 'machine' },
  });
  expect(buzzes.map(each => [each.body, each.exceptDevice])).toEqual([
    ['My phone revealed WORK · password', phone.deviceId],
    [`A device without a name (${auditShortId('other')}) revealed API_KEY · project:shop`, 'other'],
    ['My phone revealed TOKEN · machine', phone.deviceId],
  ]);
  expect(JSON.stringify(buzzes)).not.toMatch(/prefix|length|hash/u);
});

test('a live staged reveal can receive passkey options', async () => {
  const options = {
    challenge: 'AQIDBA',
    rpId: 'app.example.test',
    allowCredentials: [{ type: 'public-key', id: 'AQIDBA' }],
    timeout: 60000,
  };
  const service = { stepUpOptions: async () => ({ ok: true, value: options }) } as unknown as StepUpService;
  const routes = stepUpRoutes(service, undefined, undefined, undefined, undefined, undefined, undefined, undefined, {
    subjectOf: () => subject,
  });
  const answer = await respond(routes, 'POST /v1/step-up/options', {
    device: phone,
    body: JSON.stringify({ origin: 'https://app.example.test', act: 'reveal-value', subject }),
  });
  expect(answer.status).toBe(200);
  expect(JSON.parse(answer.body)).toEqual(options);
});

test('exports use their own live stage and alert the other devices without selection digests or values', async () => {
  const subject = `ax_${'1'.repeat(64)}_${'2'.repeat(24)}` as OwnerValueSubject;
  let asked: unknown[] = [];
  const service = {
    stepUpOptions: async (...args: unknown[]) => {
      asked = args;
      return { ok: false, refusal: 'no-passkey' };
    },
  } as unknown as StepUpService;
  const routes = stepUpRoutes(service, undefined, undefined, undefined, undefined, undefined, undefined, undefined, {
    subjectOf: (id, who, act) =>
      id === subject && who === phone.deviceId && act === 'export-accounts' ? subject : undefined,
  });
  const answer = await respond(routes, 'POST /v1/step-up/options', {
    device: phone,
    body: JSON.stringify({ origin: 'https://app.example.test', act: 'export-accounts', subject }),
  });
  expect(JSON.parse(answer.body).code).toBe('step_up_no_passkey');
  expect(asked.slice(2)).toEqual(['export-accounts', subject]);
  const buzzes: Buzz[] = [];
  const access = {
    devices: async () => [],
    buzz: async (buzz: Buzz) => {
      buzzes.push(buzz);
      return 1;
    },
  } as unknown as AccessApi;
  await ownerValueAlert(access, {
    device: phone.deviceId,
    target: { kind: 'export', accounts: ['A', 'B', 'C', 'D'], seeds: false, recoveryCodes: true },
  });
  expect(buzzes[0]?.exceptDevice).toBe(phone.deviceId);
  expect(buzzes[0]?.body).toContain('exported A, B, C and other selected accounts');
  expect(JSON.stringify(buzzes)).not.toContain(subject);
});

test('an export without a live stage provider receives no passkey options', async () => {
  const service = {
    stepUpOptions: async () => {
      throw new Error('no export stage exists');
    },
  } as unknown as StepUpService;
  const routes = stepUpRoutes(service);
  const answer = await respond(routes, 'POST /v1/step-up/options', {
    device: phone,
    body: JSON.stringify({
      origin: 'https://app.example.test',
      act: 'export-accounts',
      subject: `ax_${'1'.repeat(64)}_${'2'.repeat(24)}`,
    }),
  });
  expect(JSON.parse(answer.body).code).toBe('stage_not_found');
});

test('an export passkey asked for a missing or expired stage names the export, not a reveal', async () => {
  const service = { stepUpOptions: async () => ({ ok: false, refusal: 'no-passkey' }) } as unknown as StepUpService;
  const routes = stepUpRoutes(service, undefined, undefined, undefined, undefined, undefined, undefined, undefined, {
    subjectOf: () => undefined,
  });
  const body = JSON.stringify({
    origin: 'https://app.example.test',
    act: 'export-accounts',
    subject: `ax_${'1'.repeat(64)}_${'2'.repeat(24)}`,
  });
  const gone = await respond(routes, 'POST /v1/step-up/options', { body, device: phone });
  expect([gone.status, JSON.parse(gone.body).code]).toEqual([404, 'stage_not_found']);
  expect(JSON.parse(gone.body).error).toContain('That export expired');
});
