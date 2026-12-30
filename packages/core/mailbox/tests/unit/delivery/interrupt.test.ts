import { describe, it } from 'bun:test';
import should from 'should';
import { SessionInterrupt, type TurnStopped } from '../../../contract/index.ts';
import {
  SendRefused,
  type SendRepository,
  type SendTarget,
  type SendTransition,
  SendUnavailable,
} from '../../../contract/index.ts';
import { parseSessionId } from '../../../contract/index.ts';
import { KeyedSerialExecutor } from '../../../contract/index.ts';

const ID = parseSessionId('session-1');

function target(overrides: Partial<SendTarget> = {}): SendTarget {
  return { id: ID, status: 'running', mode: 'auto', turn: 3, ...overrides };
}

class FakeRepository implements Pick<SendRepository, 'read' | 'transition'> {
  readonly transitions: SendTransition[] = [];
  constructor(private current: SendTarget | undefined) {}

  async read(): Promise<SendTarget | undefined> {
    return this.current;
  }

  async transition(_id: string, change: SendTransition): Promise<SendTarget> {
    this.transitions.push(change);
    if (this.current === undefined) throw new Error('no session to transition');
    this.current = { ...this.current, ...(change.status === undefined ? {} : { status: change.status }) };
    return this.current;
  }
}

/** One interrupt over a fake session and a fake harness stop that answers `stopped` (or throws `refusal`). */
function parts(session: SendTarget | undefined, stopped: TurnStopped = { pressed: true, working: false }) {
  const repository = new FakeRepository(session);
  const stops: string[] = [];
  const asked: unknown[] = [];
  let refusal: Error | undefined;
  const service = new SessionInterrupt({
    repository,
    serial: new KeyedSerialExecutor(),
    stopTurn: async (id, options) => {
      stops.push(id);
      asked.push(options);
      if (refusal !== undefined) throw refusal;
      return stopped;
    },
  });
  return {
    service,
    repository,
    stops,
    asked,
    refuseWith: (error: Error) => {
      refusal = error;
    },
  };
}

describe('interrupt (the harness stop, behind the session layer’s own refusals)', () => {
  it('says whether the key was really pressed, and passes the caller’s options to the harness', async () => {
    const pressed = parts(target(), { pressed: true, working: false });
    const withheld = parts(target(), { pressed: false, working: true });
    should((await pressed.service.interrupt(ID, { refuseOverPrompt: true })).pressed).be.true();
    should((await withheld.service.interrupt(ID)).pressed).be.false();
    should(pressed.asked).eql([{ refuseOverPrompt: true }]);
    should(withheld.asked).eql([undefined]);
  });

  it('stops the turn and marks an auto session interrupted', async () => {
    const { service, stops, repository } = parts(target(), { pressed: true, working: false });
    const after = await service.interrupt(ID);
    should(stops).eql([ID]);
    should(repository.transitions[0]).match({
      event: 'control.interrupted',
      status: 'interrupted',
      promptReady: true,
      reason: 'interrupted by client',
      data: { pressed: true },
    });
    should(after.status).equal('interrupted');
  });

  it('3449 r1: refuses, changing nothing, when the harness withheld its key at a question form the watch has not stored', async () => {
    // Voice's speech-wins stop of an interactive Claude: the record has no question yet, the pane already draws one.
    const { service, repository } = parts(target({ mode: 'interactive', status: 'awaiting_user' }), {
      pressed: false,
      working: false,
      questionOpen: true,
    });
    const refused = await service.interrupt(ID).then(
      () => undefined,
      (error: unknown) => error,
    );
    should(refused).be.instanceOf(SendUnavailable);
    should(repository.transitions).be.empty();
    should((await repository.read())?.status).equal('awaiting_user');
  });

  it('hands an interactive terminal back to its human rather than marking it interrupted forever', async () => {
    const { service, repository } = parts(target({ mode: 'interactive' }), { pressed: true, working: false });
    const after = await service.interrupt(ID);
    should(repository.transitions[0]).match({ event: 'control.interrupted', status: 'awaiting_user' });
    should(repository.transitions[0]?.reason).be.undefined();
    should(after.status).equal('awaiting_user');
  });

  it('keeps `interrupted` for an interactive session that is still visibly working', async () => {
    const { service, repository } = parts(target({ mode: 'interactive' }), { pressed: true, working: true });
    await service.interrupt(ID);
    should(repository.transitions[0]?.status).equal('interrupted');
  });

  it('still records the interrupt when the pane could not be read afterwards (working absent proves nothing)', async () => {
    const { service, repository } = parts(target({ mode: 'interactive' }), { pressed: true });
    await service.interrupt(ID);
    should(repository.transitions[0]?.status).equal('interrupted');
  });

  it('writes nothing down as stopped where no key was pressed, or where the turn had come to its own end', async () => {
    for (const [mode, stopped] of [
      ['auto', { pressed: false, working: false }],
      ['interactive', { pressed: false, working: false }],
      ['auto', { pressed: true, working: false, turn: 'ended' }],
    ] as const) {
      const { service, repository } = parts(target({ mode }), stopped);
      should(await service.interrupt(ID)).match({ pressed: stopped.pressed, stopped: false, status: target().status });
      should(repository.transitions).be.empty();
    }
  });

  it('is a stop when the harness’s own log says so, and a refusal that names the reason when the turn goes on', async () => {
    const done = parts(target(), { pressed: true, working: false, turn: 'stopped' });
    should((await done.service.interrupt(ID)).stopped).be.true();
    should(done.repository.transitions).have.length(1);
    for (const [pressed, words] of [
      [true, /still goes on with its turn. Press Stop again/u],
      [false, /shows a prompt that Stop would answer, so nothing was pressed/u],
    ] as const) {
      const { service, repository } = parts(target(), { pressed, working: false, turn: 'runs' });
      await should(service.interrupt(ID)).be.rejectedWith(SendUnavailable);
      await should(service.interrupt(ID)).be.rejectedWith(words);
      should(repository.transitions).be.empty();
    }
  });

  it('refuses to abandon a rendered structured question by accident, BEFORE the harness is asked to press', async () => {
    const { service, stops, repository } = parts(target({ pendingQuestion: { toolUseId: 'tool-7' } }));
    await should(service.interrupt(ID)).be.rejectedWith(SendUnavailable);
    await should(service.interrupt(ID)).be.rejectedWith(/tool-7/u);
    should(stops).be.empty();
    should(repository.transitions).be.empty();
  });

  it('refuses a session whose shutdown was never confirmed, before any press', async () => {
    const { service, stops } = parts(target({ status: 'kill_failed' }));
    await should(service.interrupt(ID)).be.rejectedWith(SendUnavailable);
    await should(service.interrupt(ID)).be.rejectedWith(/was not confirmed/u);
    should(stops).be.empty();
  });

  it.each(['completed', 'stopped', 'failed'] as const)(
    'refuses a %s session: there is no running turn, and nothing is pressed',
    async status => {
      const { service, stops, repository } = parts(target({ status }));
      await should(service.interrupt(ID)).be.rejectedWith(SendRefused);
      await should(service.interrupt(ID)).be.rejectedWith(/no running turn/u);
      should(stops).be.empty();
      should(repository.transitions).be.empty();
    },
  );

  it('a refusal from the harness stop records nothing: no interrupted state for a stop that pressed nothing', async () => {
    const { service, repository, refuseWith } = parts(target());
    refuseWith(new SendRefused('the pane is held'));
    await should(service.interrupt(ID)).be.rejectedWith(/the pane is held/u);
    should(repository.transitions).be.empty();
  });

  it('refuses a session it cannot read', async () => {
    const { service, stops } = parts(undefined);
    await should(service.interrupt(ID)).be.rejectedWith(SendRefused);
    await should(service.interrupt(ID)).be.rejectedWith(/session not found/u);
    should(stops).be.empty();
  });
});
