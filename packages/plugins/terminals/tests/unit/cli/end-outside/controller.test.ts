import { describe, it } from 'bun:test';
import { endpointsClient } from '@ferretry/kernel/manifest';
import should from 'should';
import { EndOutsideVerb } from '../../../../cli/lib/end-outside/controller.ts';
import type { IProcStart } from '../../../../cli/lib/end-outside/ports.ts';
import { startTicksOf } from '../../../../cli/lib/end-outside/start.ts';
import { TerminalsEndpoints } from '../../../../contract/index.ts';
import { capturedIo, invocation, recordingClient, type RecordedCall } from '../../../support/cli/doubles.ts';

const procs = (known: Record<number, string>): IProcStart => ({ startOf: async pid => known[pid] });

function harness(
  answer: (call: RecordedCall) => unknown,
  known: Record<number, string> = { 910: '9101', 911: '9111' },
) {
  const { calls, client } = recordingClient(answer);
  const io = capturedIo();
  return {
    calls,
    io,
    sut: new EndOutsideVerb(endpointsClient(TerminalsEndpoints, client), io, { procs: procs(known), sessionId: 'a1' }),
  };
}

const asked = () => ({ result: 'asked', ask: 'A12', expiresAt: '2026-12-25T03:15:00.000Z' });

describe('fy terminal end-outside', () => {
  it("reads each number's start itself and asks for the ferret it runs inside", async () => {
    const h = harness(asked);
    const code = await h.sut.endOutside(invocation(['910', '911'], { reason: 'my dev server is stuck' }));
    should(code).equal(0);
    should(h.calls).have.length(1);
    should(h.calls[0]?.params).eql({ ferretId: 'a1' });
    should(h.calls[0]?.body).eql({
      reason: 'my dev server is stuck',
      processes: [
        { pid: 910, startedAt: '9101' },
        { pid: 911, startedAt: '9111' },
      ],
    });
    should(h.io.printed.join('')).containEql('Nothing is ended unless the person says yes');
  });

  it('the asking sentence names --status', async () => {
    const h = harness(asked);
    await h.sut.endOutside(invocation(['910'], { reason: 'x' }));
    should(h.io.printed.join('')).containEql('fy terminal end-outside --status');
  });

  it('--status asks nothing: it reads what became of the last request, needs no reason and no number', async () => {
    const h = harness(() => ({ status: 'ended', sentence: 'ended 3, 1 not ended', ended: 3, notEnded: 1 }));
    should(await h.sut.endOutside(invocation([], { status: true }))).equal(0);
    should(h.calls).have.length(1);
    should(h.calls[0]?.params).eql({ ferretId: 'a1' });
    should(h.io.printed.join('')).containEql('ended 3, 1 not ended');
  });

  it('keeps one line of reason, drops a repeated number, and refuses numbers below 2', async () => {
    const h = harness(asked);
    await h.sut.endOutside(invocation(['910', '910'], { reason: 'two\n  lines' }));
    const sent = h.calls[0]?.body as { reason: string; processes: unknown[] } | undefined;
    should(sent?.reason).equal('two lines');
    should(sent?.processes).have.length(1);
    const refused = harness(asked);
    should(await refused.sut.endOutside(invocation(['1'], { reason: 'x' }))).equal(2);
    should(refused.calls).eql([]);
  });

  it('needs a reason and at least one number, and says so (exit 2), asking nothing', async () => {
    const h = harness(asked);
    should(await h.sut.endOutside(invocation(['910'], {}))).equal(2);
    should(await h.sut.endOutside(invocation([], { reason: 'x' }))).equal(2);
    should(await h.sut.endOutside(invocation(['abc'], { reason: 'x' }))).equal(2);
    should(h.calls).eql([]);
  });

  it('a number that is not running is refused before anything is asked', async () => {
    const h = harness(asked);
    should(await h.sut.endOutside(invocation(['910', '999'], { reason: 'x' }))).equal(2);
    should(h.io.errors.join('')).containEql('process 999 is not running');
    should(h.calls).eql([]);
  });

  it('without a ferret to act as, and without --session, it says so', async () => {
    const { calls, client } = recordingClient(asked);
    const io = capturedIo();
    const sut = new EndOutsideVerb(endpointsClient(TerminalsEndpoints, client), io, {
      procs: procs({ 910: '1' }),
      sessionId: undefined,
    });
    should(await sut.endOutside(invocation(['910'], { reason: 'x' }))).equal(2);
    should(calls).eql([]);
  });

  it('a refusal prints its sentence with the positions and exits 1', async () => {
    const h = harness(() => ({
      result: 'refused',
      why: 'never-list',
      sentence: 'Some of those can never be ended this way.',
      positions: [2],
    }));
    should(await h.sut.endOutside(invocation(['910', '911'], { reason: 'x' }))).equal(1);
    should(h.io.errors.join('')).containEql('(at: 2)');
  });

  it('a pass that ended everything exits 0; one that left rows exits 1 and names each', async () => {
    const all = harness(() => ({ result: 'ended', ended: [{ pid: 910, program: 'sleep' }], left: [] }));
    should(await all.sut.endOutside(invocation(['910'], { reason: 'x' }))).equal(0);
    const some = harness(() => ({
      result: 'ended',
      ended: [{ pid: 910, program: 'sleep' }],
      left: [{ pid: 911, program: 'sleep', why: 'still-running' }],
    }));
    should(await some.sut.endOutside(invocation(['910', '911'], { reason: 'x' }))).equal(1);
    should(some.io.printed.join('')).containEql('left 911 (sleep): still-running');
  });
});

describe('start ticks from /proc/<pid>/stat', () => {
  const stat = (name: string, start: string) =>
    `42 (${name}) S 1 ${Array.from({ length: 17 }, () => '0').join(' ')} ${start} 0 0`;

  it('is the 22nd field, counted after the LAST bracket (a name may hold spaces and brackets)', () => {
    should(startTicksOf(stat('sleep', '12345'))).equal('12345');
    should(startTicksOf(stat('a) S 1 (b', '777'))).equal('777');
  });

  it('is undefined for text that is not a stat line', () => {
    should(startTicksOf('')).be.undefined();
    should(startTicksOf('42 (x) S 1 2')).be.undefined();
    should(startTicksOf(stat('x', 'abc'))).be.undefined();
  });
});
