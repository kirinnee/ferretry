import { describe, expect, test } from 'bun:test';
import { WORKER_SWITCH_SENT, WorkerSwitchSchema, WorkerSwitchSentDetailSchema } from '../../contract/index.ts';

const ON = {
  v: 2,
  state: 'configured',
  generation: 1,
  name: 'us1',
  url: 'http://proxy.example:8080',
  onDown: 'stop',
  scope: ['browsers'],
};

describe('the worker switch command', () => {
  test('is a proxy address with what to do when it is down, or a sentence that blocks', () => {
    expect(WorkerSwitchSchema.safeParse(ON).success).toBe(true);
    expect(WorkerSwitchSchema.safeParse({ ...ON, credentials: { username: 'u', password: 'p' } }).success).toBe(true);
    expect(
      WorkerSwitchSchema.safeParse({
        v: 2,
        state: 'blocked',
        generation: 1,
        name: 'us1',
        scope: ['browsers'],
        blocked: 'No secret.',
      }).success,
    ).toBe(true);
  });

  test('refuses an address that carries a sign-in, another scope and anything it does not name', () => {
    expect(WorkerSwitchSchema.safeParse({ ...ON, url: 'http://u:p@proxy.example:8080' }).success).toBe(false);
    expect(WorkerSwitchSchema.safeParse({ ...ON, scope: ['everything'] }).success).toBe(false);
    expect(WorkerSwitchSchema.safeParse({ ...ON, scope: [] }).success).toBe(false);
    expect(WorkerSwitchSchema.safeParse({ ...ON, extra: 1 }).success).toBe(false);
    expect(
      WorkerSwitchSchema.safeParse({
        v: 2,
        state: 'blocked',
        generation: 1,
        name: 'x',
        scope: ['browsers'],
        blocked: '',
      }).success,
    ).toBe(false);
  });

  test('its audit record names the worker’s device id and no value', () => {
    expect(String(WORKER_SWITCH_SENT)).toContain('proxies.worker-switch.sent');
    expect(WorkerSwitchSentDetailSchema.safeParse({ worker: 'fy_device_id_abc', proxy: 'us1' }).success).toBe(true);
    expect(WorkerSwitchSentDetailSchema.safeParse({ worker: 'fy_device_id_abc', password: 'x' }).success).toBe(false);
    expect(WorkerSwitchSentDetailSchema.safeParse({ worker: 'mac-mini' }).success).toBe(false);
  });
});

test('held worker consent uses the same visible-name grammar as the worker hello', async () => {
  const { HelloShape } = await import('@ferretry/plugin-remotes/contract');
  const { ProxiesFileSchema } = await import('../../contract/index.ts');
  const signIn = { url: 'http://proxy.example:8080' };
  for (const name of [
    'Mac mini',
    'Ubuntu workstation',
    'worker 🤖',
    'Mac\nmini',
    `Mac${String.fromCodePoint(0x202e)}mini`,
    'x'.repeat(65),
  ]) {
    const input = {
      pool: { us1: signIn },
      machine: {
        via: 'off',
        workerApprovals: [{ worker: `fy_device_id_${'w'.repeat(22)}`, workerName: name, proxy: 'us1', signIn }],
      },
    };
    expect(ProxiesFileSchema.safeParse(input).success).toBe(HelloShape.shape.name.safeParse(name).success);
  }
});
