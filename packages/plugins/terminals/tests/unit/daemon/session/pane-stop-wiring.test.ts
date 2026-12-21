import { expect, test } from 'bun:test';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import { TerminalsPort } from '../../../../contract/index.ts';
import { ferretTmuxSession } from '../../../../daemon/adapters/tmux/tmux-runner.ts';
import { FERRET, terminalsHalf } from '../../../support/daemon/half.ts';

async function subject() {
  const calls: (readonly string[])[] = [];
  let discover: (() => Promise<void>) | undefined;
  const half = await terminalsHalf({
    tmux: {
      execute: async args => {
        calls.push(args);
        if (args[0] === 'display-message') {
          await discover?.();
          return {
            code: 0,
            stderr: '',
            stdout: args.at(-1)?.includes('|') ? `%3|4242|0|${ferretTmuxSession(FERRET)}|1\n` : '%3 4242\n',
          };
        }
        return { code: 0, stderr: '', stdout: args[0] === 'capture-pane' ? `screen:${args.at(-1)}` : '' };
      },
    },
    processHost: { incarnation: { startOf: async () => 77 } },
  });
  half.as('owner');
  const plant = (paneId: string) =>
    half.host.state('terminals').files.set(
      'terminals.json',
      JSON.stringify({
        format: 1,
        panes: { [FERRET]: { tmuxSession: ferretTmuxSession(FERRET), paneId, pid: 4242, processStartTicks: 77 } },
        events: {},
      }),
    );
  plant('%3');
  return {
    half,
    calls,
    plant,
    terminals: half.host.provided(TerminalsPort),
    duringDiscovery: (work: () => Promise<void>) => {
      discover = work;
    },
  };
}

test('the provided stop claim fences snapshot, Console input and attach before their pane lookup', async () => {
  const w = await subject();
  try {
    const claim = w.terminals.claimForStop!(FERRET)!;
    expect(claim).toBeDefined();
    w.calls.length = 0;
    const responses = await Promise.all([
      w.half.host.request('GET', `/v1/ferrets/${FERRET}/snapshot`, { query: { live: 'true' } }),
      w.half.host.request('GET', `/v1/ferrets/${FERRET}/attach`),
      w.half.host.request('POST', `/v1/ferrets/${FERRET}/console/input`, { body: { data: 'x' } }),
    ]);
    for (const response of responses) {
      expect(response.status).toBe(409);
      expect(response.json<{ code: string }>().code).toBe('pane_restarting');
    }
    expect(w.calls).toEqual([]);
    claim.release();
    const read = await w.half.host.request('GET', `/v1/ferrets/${FERRET}/snapshot`, { query: { live: 'true' } });
    expect(read.status).toBe(200);
    expect(w.terminals.claimForStop!(FERRET)).toBeUndefined();
  } finally {
    await w.half.host.stop();
  }
});

test('Console arriving during the real runner display-message is told to retry, then reads the replacement', async () => {
  const w = await subject();
  try {
    const claim = w.terminals.claimForStop!(FERRET)!;
    expect(claim).toBeDefined();
    let acquisitions = 0;
    w.duringDiscovery(async () => {
      acquisitions++;
      const read = await w.half.host.request('GET', `/v1/ferrets/${FERRET}/snapshot`, { query: { live: 'true' } });
      expect(read.status).toBe(409);
      expect(read.json<{ code: string }>().code).toBe('pane_restarting');
    });
    await w.half.runner().stop('%3' as RunnerHandle, 'now', FERRET);
    expect(acquisitions).toBeGreaterThan(0);
    expect(w.calls.some(args => args[0] === 'kill-session')).toBe(true);
    expect(w.calls.some(args => args[0] === 'capture-pane')).toBe(false);
    w.plant('%4'); // replacement is recorded before the claim is released
    claim.release();
    const read = await w.half.host.request('GET', `/v1/ferrets/${FERRET}/snapshot`, { query: { live: 'true' } });
    expect(read.status).toBe(200);
    expect(String(read.body)).toContain('screen:%4');
  } finally {
    await w.half.host.stop();
  }
});
