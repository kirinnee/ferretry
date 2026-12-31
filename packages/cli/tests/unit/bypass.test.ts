/** `fy bypass`: one line to the daemon, which holds the refused call; nothing of that call is sent again. */
import { describe, it } from 'bun:test';
import should from 'should';
import { registry } from '../../src/generated/commands.ts';
import { runFy } from '../../src/lib/run.ts';
import { fakeWorld, inventoryOf, RecordingTransport } from './fakes.ts';

const run = async (words: readonly string[], told: unknown = { told: 'The owner is asked.' }) => {
  const transport = new RecordingTransport();
  transport.replies.push({ status: 200, body: told });
  const { world, io } = fakeWorld({
    registry,
    environment: { FY_SESSION_ID: 'ferret-1' },
    inventory: inventoryOf(
      { id: 'kernel', contract: registry.kernel.contract },
      ...registry.plugins.map(({ id, contract }) => ({ id, contract })),
    ),
    transport,
  });
  const exit = await runFy(['bypass', ...words], world);
  return { exit, out: io.stdout(), err: io.stderr(), sent: transport.sent };
};

describe('fy bypass', () => {
  it('should send the code and the reason, and print what the ferret is told', async () => {
    const { exit, out, err, sent } = await run(['a1b2c3', '--why', 'The project is finished.']);
    should([exit, err]).deepEqual([0, '']);
    should(out).equal('The owner is asked.\n');
    should(sent).deepEqual([
      { method: 'POST', path: '/v1/bypass', body: { code: 'a1b2c3', why: 'The project is finished.' } },
    ]);
  });

  it('should ask for the last refused call when no code is given', async () => {
    should((await run(['--why', 'It is needed.'])).sent[0]?.body).deepEqual({ why: 'It is needed.' });
  });

  it('should say how to give a reason when there is none, and send nothing', async () => {
    const { exit, err, sent } = await run(['a1b2c3']);
    should(exit).equal(2);
    should(err).containEql('bypass <code> --why');
    should(sent).deepEqual([]);
  });

  it('should fail on an answer it can not read', async () => {
    should((await run(['a1b2c3', '--why', 'x'], { other: 1 })).exit).equal(1);
  });
});
