import { describe, it } from 'bun:test';
import should from 'should';
import { AsksSignInStopNotifier, signInStopTellSendId } from '../../../../daemon/adapters/sign-in-stop/notifier.ts';

/** The words a stopped sign-in tells its ferret, through the Asks `tell` it is wired to: once per stop, and never loudly. */

const STOP = `ss_${'a'.repeat(24)}`;

describe('telling the ferret a sign-in stopped, through Asks', () => {
  it('should send the service’s words once per stop under the stop’s own send id', async () => {
    const sent: { ferret: string; message: string; id: string | undefined }[] = [];
    const notifier = new AsksSignInStopNotifier({
      tell: async (ferret: string, message: string, id?: string) => void sent.push({ ferret, message, id }),
    } as never);

    await notifier.tell('f1', STOP, 'stopped');

    should(sent).eql([{ ferret: 'f1', message: 'stopped', id: signInStopTellSendId('f1', STOP) }]);
  });

  it('should tell nobody, quietly, when Asks cannot tell or refuses', async () => {
    await new AsksSignInStopNotifier({} as never).tell('f1', STOP, 'stopped');
    await new AsksSignInStopNotifier({
      tell: async () => {
        throw new Error('busy');
      },
    } as never).tell('f1', STOP, 'stopped');
  });
});
