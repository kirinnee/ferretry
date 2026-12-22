import { describe, it } from 'bun:test';
import should from 'should';
import {
  type GateFerret,
  type GatePrompt,
  type InterruptEpisode,
  type StuckGatePorts,
  liveGate,
} from '../../daemon/lib/index.ts';

const NOW = Date.parse('2026-12-18T18:00:00.000Z');
const AT = '2026-12-18T17:50:00.000Z';

const episode: InterruptEpisode = { episode: AT, at: AT, launch: 'L1', phase: 'pressed', pressedAt: AT };

/** A ferret that is working, autonomous, quiet, with nothing asked of anyone: every gate passes until a test changes one thing. */
function world(
  overrides: {
    ferret?: Partial<GateFerret> | 'unreadable';
    prompt?: Partial<GatePrompt> | 'unreadable';
    hold?: string;
    launch?: string | undefined;
    launchedSince?: boolean;
    fresh?: string;
  } = {},
): StuckGatePorts {
  const base: GateFerret = { state: 'working', mode: 'auto', waiting: false, finished: false };
  return {
    ferret: async () => (overrides.ferret === 'unreadable' ? undefined : { ...base, ...overrides.ferret }),
    prompt: async () => (overrides.prompt === 'unreadable' ? undefined : { turnState: 'working', ...overrides.prompt }),
    ownerHold: async () => overrides.hold,
    launch: async () => ('launch' in overrides ? overrides.launch : 'L1'),
    launchedSince: () => overrides.launchedSince ?? false,
    fresh: async () => overrides.fresh,
    compacting: () => false,
    nowMs: () => NOW,
  };
}

const ACTS = ['interrupt', 'message', 'stop'] as const;

describe('the live gate lets an act through only when everything reads clear', () => {
  it('should pass a working, autonomous, quiet ferret for each act', async () => {
    for (const act of ACTS)
      should(await liveGate(world(), 'f1', act, act === 'interrupt' ? undefined : episode)).be.undefined();
  });

  it('should refuse a ferret it cannot read, or that is not running', async () => {
    for (const act of ACTS) {
      should(await liveGate(world({ ferret: 'unreadable' }), 'f1', act, episode)).equal('it could not be read');
      for (const state of ['stopped', 'starting'] as const)
        should(await liveGate(world({ ferret: { state } }), 'f1', act, episode)).equal('it is not running');
    }
  });

  it('should refuse an interactive ferret, a declared wait and a ferret that said it is done', async () => {
    for (const act of ACTS) {
      should(await liveGate(world({ ferret: { mode: 'interactive' } }), 'f1', act, episode)).equal(
        'it is an interactive ferret',
      );
      should(await liveGate(world({ ferret: { waiting: true } }), 'f1', act, episode)).equal('it declared a wait');
      should(await liveGate(world({ ferret: { finished: true } }), 'f1', act, episode)).equal('it said it is done');
    }
  });

  it('should refuse declared long work (S1) — one declared AFTER the tick sampled it — and read a bad instant as long work', async () => {
    for (const act of ACTS) {
      should(await liveGate(world({ ferret: { workingUntil: '2026-12-18T18:30:00.000Z' } }), 'f1', act, episode)).equal(
        'it declared long work that has not ended',
      );
      should(await liveGate(world({ ferret: { workingUntil: 'soon' } }), 'f1', act, episode)).equal(
        'its declared long work could not be read',
      );
    }
  });

  it('should let it through once the declared long work has run out', async () => {
    should(
      await liveGate(world({ ferret: { workingUntil: '2026-12-18T17:59:00.000Z' } }), 'f1', 'stop', episode),
    ).be.undefined();
  });

  it('should refuse a ferret launched again: by the durable key, by a launch heard since, or when the launch cannot be told', async () => {
    for (const act of ACTS) {
      should(await liveGate(world({ launch: 'L2' }), 'f1', act, episode)).equal(
        'it was launched again since the episode began',
      );
      should(await liveGate(world({ launchedSince: true }), 'f1', act, episode)).equal(
        'it was launched again since the episode began',
      );
      should(await liveGate(world({ launch: undefined }), 'f1', act, episode)).equal('its launch could not be told');
    }
  });

  it('should refuse an episode whose start it cannot read', async () => {
    should(await liveGate(world(), 'f1', 'stop', { ...episode, at: 'never' })).equal(
      'it was launched again since the episode began',
    );
  });

  it('should refuse a message or a stop with no episode, and let the first Escape be asked without one', async () => {
    should(await liveGate(world(), 'f1', 'stop', undefined)).equal('there is no episode for it');
    should(await liveGate(world(), 'f1', 'message', undefined)).equal('there is no episode for it');
    should(await liveGate(world(), 'f1', 'interrupt', undefined)).be.undefined();
  });

  it('should refuse a screen it cannot read, a prompt, a dialog, a permission or a question', async () => {
    for (const act of ACTS) {
      should(await liveGate(world({ prompt: 'unreadable' }), 'f1', act, episode)).equal(
        'what its screen asks could not be read',
      );
      for (const prompt of [
        { turnState: 'needs-input' as const },
        { permissionRequest: { tool: 'Bash' } },
        { dialog: { kind: 'login' } },
        { prompt: 'Allow this?' },
      ])
        should(await liveGate(world({ prompt }), 'f1', act, episode)).equal(
          'it is waiting on a prompt, a dialog or a permission',
        );
    }
  });

  it('should refuse Escape at a ferret that is not in the middle of a turn: idle, or its prompt came back', async () => {
    should(await liveGate(world({ ferret: { state: 'idle' } }), 'f1', 'interrupt', undefined)).equal(
      'it is not in the middle of a turn',
    );
    should(await liveGate(world({ prompt: { turnState: 'your-turn' } }), 'f1', 'interrupt', undefined)).equal(
      'it is not in the middle of a turn',
    );
    should(await liveGate(world({ prompt: { turnState: undefined } }), 'f1', 'interrupt', undefined)).equal(
      'it is not in the middle of a turn',
    );
  });

  it('should let the words and the stop through at an idle prompt: that is what Escape leaves', async () => {
    for (const act of ['message', 'stop'] as const)
      should(
        await liveGate(world({ ferret: { state: 'idle' }, prompt: { turnState: 'your-turn' } }), 'f1', act, episode),
      ).be.undefined();
  });

  it('should refuse anything the owner holds, and say what', async () => {
    for (const act of ACTS)
      should(await liveGate(world({ hold: 'someone has a terminal of it open' }), 'f1', act, episode)).equal(
        'someone has a terminal of it open',
      );
  });

  it('should refuse when a fresh look shows the ferret alive or could not read it', async () => {
    for (const act of ACTS)
      should(await liveGate(world({ fresh: 'a command is running under it' }), 'f1', act, episode)).equal(
        'a command is running under it',
      );
  });
});

it('ordinary nudges still refuse an idle turn; only the explicit pickup proof admits it', async () => {
  const proof = { ...episode, pickup: { sendId: 'pickup-1', endedAt: Date.parse(AT) } };
  const idle = { ferret: { state: 'idle' as const }, prompt: { turnState: 'your-turn' as const, turnStateAt: AT } };
  should(await liveGate(world(idle), 'f1', 'nudge', episode)).equal('it is not in the middle of a turn');
  should(await liveGate(world(idle), 'f1', 'nudge', proof)).be.undefined();
  for (const patch of [
    { hold: 'owner holds it' },
    { launch: 'other-launch' },
    { ferret: { state: 'working' as const } },
    { ferret: { state: 'idle' as const, mode: 'interactive' as const } },
    { prompt: { turnState: 'needs-input' as const } },
    { prompt: { turnState: 'your-turn' as const, turnStateAt: 'bad' } },
    { prompt: { turnState: 'your-turn' as const, turnStateAt: new Date(NOW).toISOString() } },
    { prompt: { turnState: 'your-turn' as const, turnStateAt: AT, dialog: { kind: 'trust' } } },
  ])
    should(await liveGate(world({ ...idle, ...patch }), 'f1', 'nudge', proof)).not.be.undefined();
  const ports = world(idle);
  let reads = 0;
  ports.ownerHold = async () => (++reads === 2 ? 'late hold' : undefined);
  should(await liveGate(ports, 'f1', 'nudge', proof)).equal('late hold');
});
