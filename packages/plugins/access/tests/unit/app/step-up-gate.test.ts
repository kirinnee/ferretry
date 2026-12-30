/**
 * The step-up gate: one prompt per machine however many requests wait, a ceremony that starts only on
 * the button, and a settled prompt that hands the screen to the next machine.
 */

import { describe, it } from 'bun:test';
import {
  STEP_UP_ACTS,
  STEP_UP_REQUIRED_CODE,
  type StepUpAct,
  StepUpActSchema,
  StepUpRequiredBodySchema,
} from '@ferretry/core-gate/contract';
import should from 'should';
import { type DaemonConnection, daemonConnection } from '../../../app/shell-grants.ts';
import { STEP_UP_FALLBACK_ACT as FALLBACK, grantRefusalNotice, stepUpAct } from '../../../app/lib/grants.ts';
import { StepUpGate, type StepUpSubject } from '../../../app/lib/step-up-gate.ts';

type TwoFactorStageId = StepUpSubject;

const machine = (name: string): DaemonConnection =>
  daemonConnection({ daemonId: `daemon-${name}`, baseUrl: `https://${name}.example`, deviceId: 'device-one' });

const first = machine('first');
const second = machine('second');

/** A ceremony the test settles by hand, so "busy" is an observable state rather than a race. */
function manualCeremony() {
  const calls: DaemonConnection[] = [];
  const pending: { resolve: () => void; reject: (reason: unknown) => void }[] = [];
  const ceremony = (daemon: DaemonConnection): Promise<void> => {
    calls.push(daemon);
    return new Promise<void>((resolve, reject) => pending.push({ resolve, reject }));
  };
  return { calls, pending, ceremony };
}

const gateWith = (ceremony: (daemon: DaemonConnection, act?: StepUpAct) => Promise<void>) =>
  new StepUpGate({ ceremony, describe: reason => `described: ${String(reason)}` });

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
};

describe('asking for a step-up', () => {
  it('should open nothing until a request asks', () => {
    // Arrange, Act
    const gate = gateWith(async () => undefined);

    // Assert
    should(gate.snapshot()).be.null();
  });

  it('G105 should open ONE prompt for a machine however many requests wait on it', async () => {
    // Arrange
    const { ceremony, calls, pending } = manualCeremony();
    const gate = gateWith(ceremony);
    const answers: boolean[] = [];
    let changes = 0;
    gate.subscribe(() => {
      changes += 1;
    });

    // Act
    const waiting = [gate.require(first), gate.require(first), gate.require(first)].map(async wait => {
      answers.push(await wait);
    });
    await flush();

    // Assert — one prompt, nobody resolved, no ceremony started by itself.
    should(changes).equal(1);
    should(gate.snapshot()).eql({ daemon: first, acts: [FALLBACK], busy: false });
    should(answers).eql([]);
    should(calls).eql([]);

    // Act — the button runs one ceremony and settles all three.
    const confirming = gate.confirm();
    pending[0]?.resolve();
    await confirming;
    await Promise.all(waiting);

    // Assert
    should(calls).eql([first]);
    should(answers).eql([true, true, true]);
    should(gate.snapshot()).be.null();
  });
});

describe('stamping the proof with the act', () => {
  const acts = () => {
    const stamped: (StepUpAct | undefined)[] = [];
    const gate = gateWith(async (_daemon, act) => {
      stamped.push(act);
    });
    return { gate, stamped };
  };

  it('should run the ceremony for the one act every waiting request named', async () => {
    // Arrange
    const { gate, stamped } = acts();
    const waiting = [
      gate.require(first, 'install a catalog item', 'explicit', STEP_UP_ACTS.registryInstall),
      gate.require(first, 'install a catalog item', 'explicit', STEP_UP_ACTS.registryInstall),
    ];

    // Act
    await gate.confirm();
    await Promise.all(waiting);

    // Assert
    should(stamped).eql(['registry-install']);
  });

  it('P61 raises the one passkey prompt for a `grant_step_up_required` add-device refusal, and lets it retry once', async () => {
    // Arrange: the daemon's refusal, as the wire carries it.
    const body = StepUpRequiredBodySchema.parse({
      error: 'adding a device needs your passkey',
      code: STEP_UP_REQUIRED_CODE,
      demand: { capability: 'pairing', axis: 'use', act: 'add-device' },
    });
    const notice = grantRefusalNotice({ status: 403, code: body.code, message: body.error });
    const { gate, stamped } = acts();
    const act = body.demand.act === undefined ? undefined : StepUpActSchema.parse(body.demand.act);

    // Act
    const retried = gate.require(first, stepUpAct(body.demand), 'explicit', act);
    const prompt = gate.snapshot();
    await gate.confirm();

    // Assert: one prompt naming the act, one ceremony stamped with it, one `true` for the one retry.
    should(notice?.refusal).equal('step-up-required');
    should(notice?.guidance.offersStepUp).be.true();
    should(prompt?.acts).eql(['add a device']);
    should(stamped).eql(['add-device']);
    should(await retried).be.true();
    should(gate.snapshot()).be.null();
  });

  it('should leave the proof unstamped when a request named no act, or several acts share the prompt', async () => {
    // Arrange
    const unnamed = acts();
    const named = unnamed.gate.require(first, 'install a catalog item', 'explicit', STEP_UP_ACTS.registryInstall);
    const other = unnamed.gate.require(first);
    const mixed = acts();
    const one = mixed.gate.require(first, 'install a catalog item', 'explicit', STEP_UP_ACTS.registryInstall);
    const two = mixed.gate.require(first, 'loosen a file', 'explicit', STEP_UP_ACTS.loosenConfig);

    // Act
    await unnamed.gate.confirm();
    await mixed.gate.confirm();
    await Promise.all([named, other, one, two]);

    // Assert
    should(unnamed.stamped).eql([undefined]);
    should(mixed.stamped).eql([undefined]);
  });
});

describe('binding the proof to one staged key', () => {
  const STAGE_ONE = `st_${'1'.repeat(24)}` as TwoFactorStageId;
  const STAGE_TWO = `st_${'2'.repeat(24)}` as TwoFactorStageId;
  const subjects = () => {
    const stamped: { act?: StepUpAct; subject?: TwoFactorStageId }[] = [];
    const gate = new StepUpGate({
      ceremony: async (_daemon, act, subject) => {
        stamped.push({ act, subject });
      },
      describe: reason => `described: ${String(reason)}`,
    });
    return { gate, stamped };
  };

  it('should run the ceremony for the one staged key every waiting request named', async () => {
    // Arrange
    const { gate, stamped } = subjects();
    const waiting = gate.require(first, 'save codes', 'explicit', STEP_UP_ACTS.addTwoFactorKey, STAGE_ONE);

    // Act
    await gate.confirm();
    await waiting;

    // Assert
    should(stamped).eql([{ act: 'add-2fa-key', subject: STAGE_ONE }]);
  });

  it('should leave the proof unstamped when two staged keys share the prompt, so neither is saved by it', async () => {
    // Arrange
    const { gate, stamped } = subjects();
    const one = gate.require(first, 'save codes', 'explicit', STEP_UP_ACTS.addTwoFactorKey, STAGE_ONE);
    const two = gate.require(first, 'save codes', 'explicit', STEP_UP_ACTS.addTwoFactorKey, STAGE_TWO);

    // Act
    await gate.confirm();
    await Promise.all([one, two]);

    // Assert
    should(stamped).eql([{ act: undefined, subject: undefined }]);
  });
});

describe('confirming', () => {
  it('G105 should be busy while the ceremony runs, then resolve every waiter true and close', async () => {
    // Arrange
    const { ceremony, pending } = manualCeremony();
    const gate = gateWith(ceremony);
    const one = gate.require(first);
    const two = gate.require(first);

    // Act
    const confirming = gate.confirm();

    // Assert — the prompt says so while the passkey sheet is up.
    should(gate.snapshot()).eql({ daemon: first, acts: [FALLBACK], busy: true });
    pending[0]?.resolve();
    await confirming;
    should(await one).be.true();
    should(await two).be.true();
    should(gate.snapshot()).be.null();
  });

  it('should keep the prompt, say why and stop being busy when the ceremony fails', async () => {
    // Arrange
    const { ceremony, pending } = manualCeremony();
    const gate = gateWith(ceremony);
    let settled: boolean | undefined;
    const waiting = gate.require(first).then(answer => {
      settled = answer;
    });

    // Act
    const confirming = gate.confirm();
    pending[0]?.reject(new Error('sheet closed'));
    await confirming;
    await flush();

    // Assert — the request still waits; the person can try again.
    should(gate.snapshot()).eql({
      daemon: first,
      acts: [FALLBACK],
      busy: false,
      failure: 'described: Error: sheet closed',
    });
    should(settled).be.undefined();

    // Act — a second try that works clears the failure and resolves the waiter.
    const retrying = gate.confirm();
    should(gate.snapshot()).eql({ daemon: first, acts: [FALLBACK], busy: true });
    pending[1]?.resolve();
    await retrying;
    await waiting;
    should(settled).be.true();
    should(gate.snapshot()).be.null();
  });

  it('should do nothing with no prompt, and nothing while a ceremony is already running', async () => {
    // Arrange
    const { ceremony, calls, pending } = manualCeremony();
    const gate = gateWith(ceremony);

    // Act, Assert — no prompt.
    await gate.confirm();
    should(calls).eql([]);

    // Act — a second tap while busy.
    const waiting = gate.require(first);
    const confirming = gate.confirm();
    await gate.confirm();

    // Assert
    should(calls).have.length(1);
    pending[0]?.resolve();
    await confirming;
    await waiting;
  });
});

describe('dismissing', () => {
  it('should resolve every waiter on the machine false and close', async () => {
    // Arrange
    const gate = gateWith(async () => undefined);
    const one = gate.require(first);
    const two = gate.require(first);

    // Act
    gate.dismiss();

    // Assert
    should(await one).be.false();
    should(await two).be.false();
    should(gate.snapshot()).be.null();
  });

  it('should do nothing with no prompt', () => {
    // Arrange
    const gate = gateWith(async () => undefined);
    let changes = 0;
    gate.subscribe(() => {
      changes += 1;
    });

    // Act
    gate.dismiss();

    // Assert
    should(changes).equal(0);
  });

  it('should do nothing while a ceremony is running', async () => {
    // Arrange
    const { ceremony, pending } = manualCeremony();
    const gate = gateWith(ceremony);
    let answer: boolean | undefined;
    const waiting = gate.require(first).then(value => {
      answer = value;
    });
    const confirming = gate.confirm();

    // Act
    gate.dismiss();
    await flush();

    // Assert — still busy, nobody resolved.
    should(gate.snapshot()).eql({ daemon: first, acts: [FALLBACK], busy: true });
    should(answer).be.undefined();
    pending[0]?.resolve();
    await confirming;
    await waiting;
    should(answer).be.true();
  });
});

describe('two machines asking', () => {
  it('should queue the second and show it once the first settles', async () => {
    // Arrange
    const { ceremony, calls, pending } = manualCeremony();
    const gate = gateWith(ceremony);
    const answers: Record<string, boolean> = {};
    const waitingFirst = gate.require(first).then(value => {
      answers.first = value;
    });
    const waitingSecond = gate.require(second).then(value => {
      answers.second = value;
    });

    // Assert — only the first is on screen.
    should(gate.snapshot()).eql({ daemon: first, acts: [FALLBACK], busy: false });

    // Act — the first is confirmed.
    const confirming = gate.confirm();
    pending[0]?.resolve();
    await confirming;
    await waitingFirst;

    // Assert — the second takes the screen, unsettled and not busy.
    should(answers).eql({ first: true });
    should(gate.snapshot()).eql({ daemon: second, acts: [FALLBACK], busy: false });

    // Act — the second is dismissed.
    gate.dismiss();
    await waitingSecond;

    // Assert
    should(answers).eql({ first: true, second: false });
    should(calls).eql([first]);
    should(gate.snapshot()).be.null();
  });
});

describe('watching the gate', () => {
  it('should tell a subscriber about each change until it unsubscribes', () => {
    // Arrange
    const gate = gateWith(async () => undefined);
    let changes = 0;
    const stop = gate.subscribe(() => {
      changes += 1;
    });

    // Act
    void gate.require(first);
    should(changes).equal(1);
    stop();
    gate.dismiss();

    // Assert — the dismissal changed the prompt, and nobody was told.
    should(changes).equal(1);
    should(gate.snapshot()).be.null();
  });

  it('should hand back the same snapshot object until something changes', () => {
    // Arrange
    const gate = gateWith(async () => undefined);
    void gate.require(first);

    // Act, Assert — `useSyncExternalStore` needs stability between changes.
    should(gate.snapshot()).equal(gate.snapshot());
  });
});

describe('naming the act', () => {
  it('should keep the act a request named, and fall back to "make this change" when it named none', () => {
    // Arrange
    const named = gateWith(async () => undefined);
    const unnamed = gateWith(async () => undefined);

    // Act
    void named.require(first, 'open a terminal');
    void unnamed.require(first);

    // Assert
    should(named.snapshot()?.acts).eql(['open a terminal']);
    should(unnamed.snapshot()?.acts).eql([FALLBACK]);
    should(FALLBACK).equal('make this change');
  });

  it('should add each distinct act of one machine to the one prompt, once, keeping its state', async () => {
    // Arrange
    const { ceremony, pending } = manualCeremony();
    const gate = gateWith(ceremony);
    let changes = 0;
    gate.subscribe(() => {
      changes += 1;
    });
    void gate.require(first, 'open a terminal');
    void gate.confirm();
    await flush();
    changes = 0;

    // Act — a second request, then the same act again.
    void gate.require(first, 'open the remote browser');
    void gate.require(first, 'open the remote browser');
    void gate.require(first, 'open a terminal');

    // Assert — one prompt, both acts once, and it is still busy.
    should(gate.snapshot()).eql({ daemon: first, acts: ['open a terminal', 'open the remote browser'], busy: true });
    should(changes).equal(1);
    pending[0]?.resolve();
  });

  it('should show a queued machine its own acts, not the first machine’s', async () => {
    // Arrange
    const { ceremony, pending } = manualCeremony();
    const gate = gateWith(ceremony);
    void gate.require(first, 'open a terminal');
    void gate.require(second, 'run a command with a stored secret');
    void gate.require(second, 'open a terminal');

    // Act — the first machine is confirmed.
    const confirming = gate.confirm();
    pending[0]?.resolve();
    await confirming;

    // Assert
    should(gate.snapshot()).eql({
      daemon: second,
      acts: ['run a command with a stored secret', 'open a terminal'],
      busy: false,
    });
  });

  it('should not touch the prompt when an act joins a machine that is waiting but not on screen', () => {
    // Arrange
    const gate = gateWith(async () => undefined);
    void gate.require(first, 'open a terminal');
    void gate.require(second, 'open the remote browser');
    const before = gate.snapshot();

    // Act
    void gate.require(second, 'open a terminal');

    // Assert — the screen still shows the first machine, unchanged.
    should(gate.snapshot()).equal(before);
  });
});

describe('what a confirmation buys, read when the prompt opens', () => {
  const withScope = (scope: (daemon: DaemonConnection) => Promise<string>, ceremony = manualCeremony().ceremony) =>
    new StepUpGate({ ceremony, describe: reason => `described: ${String(reason)}`, scope });

  it('should read it once for the prompt on screen and keep it through busy and a failure', async () => {
    const { ceremony, pending } = manualCeremony();
    const reads: string[] = [];
    const gate = withScope(async daemon => {
      reads.push(daemon.daemonId);
      return 'It stays unlocked for 8 hours.';
    }, ceremony);

    void gate.require(first);
    should(gate.snapshot()?.scope).be.undefined();
    await flush();
    should(gate.snapshot()?.scope).equal('It stays unlocked for 8 hours.');
    void gate.confirm();
    should(gate.snapshot()?.scope).equal('It stays unlocked for 8 hours.');
    pending[0]?.reject(new Error('no'));
    await flush();

    should(gate.snapshot()?.failure).equal('described: Error: no');
    should(gate.snapshot()?.scope).equal('It stays unlocked for 8 hours.');
    should(reads).eql(['daemon-first']);
  });

  it('should leave the prompt without a scope when the read fails, and never block the confirmation on it', async () => {
    const { ceremony, pending } = manualCeremony();
    const gate = withScope(async () => {
      throw new Error('offline');
    }, ceremony);

    const answer = gate.require(first);
    await flush();
    should(gate.snapshot()?.scope).be.undefined();
    void gate.confirm();
    pending[0]?.resolve();

    should(await answer).be.true();
  });

  it('should drop a read that lands after the prompt was dismissed', async () => {
    let release: (scope: string) => void = () => undefined;
    const gate = withScope(() => new Promise<string>(resolve => (release = resolve)));

    void gate.require(first);
    gate.dismiss();
    release('late');
    await flush();

    should(gate.snapshot()).be.null();
  });
});

describe('a device that may add its first passkey, read when the prompt opens', () => {
  it('should mark the prompt so it leads with setting one up, and say nothing when the read fails', async () => {
    // Arrange
    const offered = new StepUpGate({
      ceremony: manualCeremony().ceremony,
      describe: String,
      firstPasskey: async () => true,
    });
    const unknown = new StepUpGate({
      ceremony: manualCeremony().ceremony,
      describe: String,
      firstPasskey: async () => {
        throw new Error('offline');
      },
    });

    // Act
    void offered.require(first);
    void unknown.require(first);
    await flush();

    // Assert
    should(offered.snapshot()?.firstPasskey).be.true();
    should(unknown.snapshot()?.firstPasskey).be.undefined();
  });
});

describe('a prompt comes from the machine on screen', () => {
  it('G95 should hold a background request for a machine off screen, list it, and ask once it comes on screen', async () => {
    // Arrange — B19: with two machines paired, a locked second machine's background read raised its
    // prompt over the first machine's page.
    const gate = gateWith(async () => undefined);
    gate.focus(first.daemonId);
    const answers: boolean[] = [];

    // Act
    const waiting = gate.require(second, FALLBACK, 'background').then(answer => answers.push(answer));
    const held = gate.snapshot();
    const listed = gate.waitingDaemons();
    gate.focus(second.daemonId);
    const shown = gate.snapshot()?.daemon;
    await gate.confirm();
    await waiting;

    // Assert
    should(held).be.null();
    should(listed).deepEqual([second.daemonId]);
    should(shown).equal(second);
    should(answers).deepEqual([true]);
    should(gate.waitingDaemons()).have.length(0);
  });

  it('G95 should ask at once for the machine on screen, and for a request a person started anywhere', () => {
    // Arrange
    const onScreen = gateWith(async () => undefined);
    onScreen.focus(first.daemonId);
    const pressed = gateWith(async () => undefined);
    pressed.focus(first.daemonId);

    // Act
    void onScreen.require(first, FALLBACK, 'background');
    void pressed.require(second);

    // Assert
    should(onScreen.snapshot()?.daemon).equal(first);
    should(pressed.snapshot()?.daemon).equal(second);
  });

  it('should open a held machine when a person starts a request on it, and pass over it to the next', async () => {
    // Arrange
    const gate = gateWith(async () => undefined);
    gate.focus(first.daemonId);
    void gate.require(second, FALLBACK, 'background');
    void gate.require(first, FALLBACK, 'background');

    // Act — the machine on screen asks first; the held one is not shown when it settles.
    const before = gate.snapshot()?.daemon;
    gate.dismiss();
    const afterSettle = gate.snapshot();
    void gate.require(second, 'open a terminal');

    // Assert
    should(before).equal(first);
    should(afterSettle).be.null();
    should(gate.snapshot()?.daemon).equal(second);
    should(gate.snapshot()?.acts).deepEqual([FALLBACK, 'open a terminal']);
  });

  it('should send a background prompt back to waiting when its machine leaves the screen, unless it is being answered', async () => {
    // Arrange
    const { ceremony, pending } = manualCeremony();
    const gate = gateWith(ceremony);
    gate.focus(first.daemonId);
    void gate.require(first, FALLBACK, 'background');
    const busy = gateWith(ceremony);
    busy.focus(first.daemonId);
    void busy.require(first, FALLBACK, 'background');
    const confirming = busy.confirm();

    // Act
    gate.focus(second.daemonId);
    busy.focus(second.daemonId);
    const left = gate.snapshot();
    const answering = busy.snapshot()?.busy;
    gate.focus(first.daemonId);
    gate.focus(first.daemonId);

    // Assert
    should(left).be.null();
    should(gate.waitingDaemons()).deepEqual([first.daemonId]);
    should(answering).be.true();
    should(gate.snapshot()?.daemon).equal(first);
    pending[0]?.resolve();
    await confirming;
  });

  it('should keep what one machine said off another machine’s prompt', async () => {
    // Arrange
    const reads: ((scope: string) => void)[] = [];
    const gate = new StepUpGate({
      ceremony: async () => undefined,
      describe: String,
      scope: () => new Promise<string>(resolve => reads.push(resolve)),
    });
    gate.focus(second.daemonId);
    void gate.require(second, FALLBACK, 'background');
    gate.focus(first.daemonId);
    void gate.require(first);

    // Act — the held machine's read lands while the other machine's prompt is on screen.
    reads[0]?.('for the held machine');
    await flush();

    // Assert
    should(gate.snapshot()?.daemon).equal(first);
    should(gate.snapshot()?.scope).be.undefined();
  });
});

describe('a cancelled prompt stays cancelled (triage row 50)', () => {
  it('should not reopen when the page reads again in the background after Cancel', async () => {
    // Arrange — the machine is on screen, a read of its is refused, the person cancels.
    const gate = gateWith(async () => undefined);
    gate.focus(first.daemonId);
    const firstRead = gate.require(first, undefined, 'background');
    await flush();
    gate.dismiss();
    should(await firstRead).be.false();

    // Act — the page's next background read hits the same refusal.
    const nextRead = gate.require(first, undefined, 'background');
    await flush();

    // Assert — it is told no at once, and nothing covers the page again.
    should(await nextRead).be.false();
    should(gate.snapshot()).be.null();
    should(gate.waitingDaemons()).eql([]);
  });

  it('should still open for a press the person makes after cancelling', async () => {
    // Arrange
    const gate = gateWith(async () => undefined);
    gate.focus(first.daemonId);
    const read = gate.require(first, undefined, 'background');
    await flush();
    gate.dismiss();
    await read;

    // Act — a person pressing something asks explicitly.
    const press = gate.require(first, 'open a terminal', 'explicit');
    await flush();

    // Assert
    should(gate.snapshot()?.acts).eql(['open a terminal']);
    gate.dismiss();
    should(await press).be.false();
  });

  it('should let the background asks of a machine back in once the person leaves it and returns', async () => {
    // Arrange
    const gate = gateWith(async () => undefined);
    gate.focus(first.daemonId);
    const read = gate.require(first, undefined, 'background');
    await flush();
    gate.dismiss();
    await read;

    // Act — the machine goes off screen and comes back.
    gate.focus(second.daemonId);
    gate.focus(first.daemonId);
    const later = gate.require(first, undefined, 'background');
    await flush();

    // Assert
    should(gate.snapshot()?.daemon.daemonId).equal(first.daemonId);
    gate.dismiss();
    should(await later).be.false();
  });

  it('should open again after a confirmation, as before', async () => {
    // Arrange
    const gate = gateWith(async () => undefined);
    gate.focus(first.daemonId);
    const read = gate.require(first, undefined, 'background');
    await flush();
    await gate.confirm();
    should(await read).be.true();

    // Act
    const later = gate.require(first, undefined, 'background');
    await flush();

    // Assert
    should(gate.snapshot()).not.be.null();
    gate.dismiss();
    await later;
  });
});

describe('A555 r7: a screen offering the first passkey in place holds its machine', () => {
  const heldGate = () => {
    const held = new Set<string>();
    const gate = new StepUpGate({
      ceremony: async () => undefined,
      describe: () => 'no',
      held: daemonId => held.has(daemonId),
    });
    return { gate, held };
  };

  it('should pop no prompt for a request nobody pressed while the card holds the machine on screen, then show it once let go', async () => {
    const { gate, held } = heldGate();
    gate.focus(first.daemonId);
    held.add(first.daemonId);
    const waiting = gate.require(first, 'read the board', 'background');
    await flush();
    should(gate.snapshot()).be.null();
    held.delete(first.daemonId);
    gate.recheck();
    should(gate.snapshot()?.daemon.daemonId).equal(first.daemonId);
    gate.dismiss();
    should(await waiting).be.false();
  });

  it('should still ask at once for a press, card or not', async () => {
    const { gate, held } = heldGate();
    gate.focus(first.daemonId);
    held.add(first.daemonId);
    const pressed = gate.require(first, 'change the settings', 'explicit');
    await flush();
    should(gate.snapshot()?.acts).deepEqual(['change the settings']);
    gate.dismiss();
    should(await pressed).be.false();
  });

  it('should take back a shown prompt nobody pressed for when a card starts holding its machine', async () => {
    const { gate, held } = heldGate();
    gate.focus(first.daemonId);
    const waiting = gate.require(first, 'read the board', 'background');
    await flush();
    should(gate.snapshot()).not.be.null();
    held.add(first.daemonId);
    gate.recheck();
    should(gate.snapshot()).be.null();
    held.delete(first.daemonId);
    gate.recheck();
    gate.dismiss();
    should(await waiting).be.false();
  });
});

describe('A555 r7 kasen (c): a device with no passkey reads "Add a passkey" even when the first read failed', () => {
  it('should try the passkeys read again while the prompt is on screen, and adopt its answer', async () => {
    let reads = 0;
    const gate = new StepUpGate({
      ceremony: async () => undefined,
      describe: () => 'no',
      retryMs: 1,
      firstPasskey: async () => {
        reads += 1;
        if (reads === 1) throw new Error('a moment out of reach');
        return true;
      },
    });
    const pressed = gate.require(first, 'change the settings', 'explicit');
    for (let i = 0; i < 20 && gate.snapshot()?.firstPasskey !== true; i += 1)
      await new Promise(resolve => setTimeout(resolve, 2));
    should(reads).equal(2);
    should(gate.snapshot()?.firstPasskey).be.true();
    gate.dismiss();
    should(await pressed).be.false();
  });
});

describe('A555 r7 kasen (c): the passkeys read is tried again only while its prompt is on screen', () => {
  it('should give up after three failed reads, leaving the ordinary words', async () => {
    let reads = 0;
    const gate = new StepUpGate({
      ceremony: async () => undefined,
      describe: () => 'no',
      retryMs: 1,
      firstPasskey: async () => {
        reads += 1;
        throw new Error('out of reach');
      },
      ownerCommand: async () => undefined,
    });
    const pressed = gate.require(first, 'change the settings', 'explicit');
    for (let i = 0; i < 30 && reads < 3; i += 1) await new Promise(resolve => setTimeout(resolve, 2));
    await new Promise(resolve => setTimeout(resolve, 5));
    should(reads).equal(3);
    should(gate.snapshot()?.firstPasskey).be.undefined();
    gate.dismiss();
    should(await pressed).be.false();
  });

  it('should stop trying once the prompt is gone', async () => {
    let reads = 0;
    const gate = new StepUpGate({
      ceremony: async () => undefined,
      describe: () => 'no',
      retryMs: 5,
      firstPasskey: async () => {
        reads += 1;
        throw new Error('out of reach');
      },
    });
    const pressed = gate.require(first, 'change the settings', 'explicit');
    await flush();
    gate.dismiss();
    should(await pressed).be.false();
    await new Promise(resolve => setTimeout(resolve, 30));
    should(reads).equal(1);
  });
});

describe('confirming from a card, with no prompt (S-11)', () => {
  it('should answer every waiting request true when the ceremony finishes, and say nothing', async () => {
    // Arrange
    const { ceremony, pending } = manualCeremony();
    const gate = gateWith(ceremony);
    const waiting = gate.require(first, undefined, 'background');

    // Act
    const unlocking = gate.confirmInline(first);
    pending[0]?.resolve();

    // Assert
    should(await unlocking).be.undefined();
    should(await waiting).be.true();
    should(gate.snapshot()).be.null();
  });

  it('should hand back the failure sentence and keep the requests waiting when the ceremony fails', async () => {
    // Arrange
    const { ceremony, pending } = manualCeremony();
    const gate = gateWith(ceremony);
    let settled: boolean | undefined;
    void gate.require(first, undefined, 'background').then(answer => {
      settled = answer;
    });

    // Act
    const unlocking = gate.confirmInline(first);
    pending[0]?.reject(new Error('nope'));

    // Assert
    should(await unlocking).equal('described: Error: nope');
    await flush();
    should(settled).be.undefined();
  });
});

/**
 * A PROMPT NOBODY WAITS FOR CLOSES. A request may carry its caller's signal: when the caller leaves (a page that goes, a step the person
 * skipped) the request leaves the prompt, and when none is left the prompt closes by itself, also while the passkey sheet runs.
 */
describe('a request whose caller left', () => {
  function sheet() {
    const signals: (AbortSignal | undefined)[] = [];
    const pending: { resolve: () => void; reject: (reason: unknown) => void }[] = [];
    const ceremony = (_daemon: DaemonConnection, _act?: StepUpAct, _subject?: unknown, signal?: AbortSignal) => {
      signals.push(signal);
      return new Promise<void>((resolve, reject) => pending.push({ resolve, reject }));
    };
    return { signals, pending, gate: new StepUpGate({ ceremony, describe: reason => `described: ${String(reason)}` }) };
  }
  const leaves = () => new AbortController();

  it('should close the prompt and tell the request false when its caller leaves and none else waits', async () => {
    // Arrange
    const { gate } = sheet();
    const caller = leaves();
    const answer = gate.require(first, 'open a terminal', 'explicit', undefined, undefined, undefined, caller.signal);
    should(gate.snapshot()).not.be.null();

    // Act
    caller.abort();

    // Assert
    should(await answer).be.false();
    should(gate.snapshot()).be.null();
    should(gate.waitingDaemons()).eql([]);
  });

  it('should ask nothing for a caller that has already left', async () => {
    // Arrange
    const { gate } = sheet();
    const caller = leaves();
    caller.abort();

    // Act
    const answer = gate.require(first, 'open a terminal', 'explicit', undefined, undefined, undefined, caller.signal);

    // Assert
    should(await answer).be.false();
    should(gate.snapshot()).be.null();
  });

  it('should keep the prompt when another request still waits, and name its acts anew', async () => {
    // Arrange
    const { gate } = sheet();
    const leaving = leaves();
    void gate.require(first, 'open the remote browser');
    const left = gate.require(first, 'open a terminal', 'explicit', undefined, undefined, undefined, leaving.signal);
    should(gate.snapshot()?.acts).eql(['open the remote browser', 'open a terminal']);

    // Act
    leaving.abort();

    // Assert
    should(await left).be.false();
    should(gate.snapshot()).eql({ daemon: first, acts: ['open the remote browser'], busy: false });
  });

  it('should read the prompt anew from what is left: one proof for one act is "once" again when the other left', async () => {
    // Arrange — two different acts share a prompt: it covers neither in particular.
    const { gate } = sheet();
    const leaving = leaves();
    void gate.require(first, 'install a catalog item', 'explicit', STEP_UP_ACTS.registryInstall);
    void gate.require(first, 'open a terminal', 'explicit', undefined, undefined, undefined, leaving.signal);
    const alone = sheet().gate;
    void alone.require(first, 'install a catalog item', 'explicit', STEP_UP_ACTS.registryInstall);

    // Act
    leaving.abort();

    // Assert — exactly what a prompt for that one act alone shows.
    should(gate.snapshot()).eql(alone.snapshot());
  });

  it('should not count a leaving caller as a cancel: the machine’s next background request still asks', async () => {
    // Arrange
    const { gate } = sheet();
    gate.focus(first.daemonId);
    const caller = leaves();
    void gate.require(first, 'open a terminal', 'background', undefined, undefined, undefined, caller.signal);
    caller.abort();
    should(gate.snapshot()).be.null();

    // Act
    const next = gate.require(first, 'open a terminal', 'background');

    // Assert — a dismissal would have answered false at once and raised nothing.
    should(gate.snapshot()).eql({ daemon: first, acts: ['open a terminal'], busy: false });
    gate.dismiss();
    should(await next).be.false();
  });

  it('should end the sheet that runs when the last request leaves, and a late yes sends nothing and brings nothing back', async () => {
    // Arrange — the person pressed; the passkey sheet is open.
    const { gate, signals, pending } = sheet();
    const caller = leaves();
    const answer = gate.require(first, 'open a terminal', 'explicit', undefined, undefined, undefined, caller.signal);
    const confirming = gate.confirm();
    await flush();
    should(gate.snapshot()?.busy).be.true();
    should(signals[0]?.aborted).be.false();

    // Act — the page goes while the sheet is open.
    caller.abort();

    // Assert — the prompt is gone and the ceremony was told to stop; the request was told false.
    should(signals[0]?.aborted).be.true();
    should(gate.snapshot()).be.null();
    should(await answer).be.false();

    // Act — the yes arrives in the very same moment.
    pending[0]?.resolve();
    await confirming;

    // Assert — nothing is shown again and no cancel is remembered: the next background ask still opens its prompt.
    should(gate.snapshot()).be.null();
    gate.focus(first.daemonId);
    void gate.require(first, 'open a terminal', 'background');
    should(gate.snapshot()?.acts).eql(['open a terminal']);
  });

  it('should not bring the prompt back when the ended sheet fails late', async () => {
    // Arrange
    const { gate, pending } = sheet();
    const caller = leaves();
    void gate.require(first, 'open a terminal', 'explicit', undefined, undefined, undefined, caller.signal);
    const confirming = gate.confirm();
    await flush();
    caller.abort();

    // Act — the browser ends the sheet it was told to end: a failure, after the prompt left.
    pending[0]?.reject(new Error('aborted'));
    await confirming;

    // Assert
    should(gate.snapshot()).be.null();
  });

  it('should let a yes answer only what the person had read, and ask anew for a request that came behind it', async () => {
    // Arrange — A and B waited when the sheet opened; A's caller leaves; C comes while the sheet runs.
    const { gate, pending } = sheet();
    const leavingA = leaves();
    const a = gate.require(first, 'open a terminal', 'explicit', undefined, undefined, undefined, leavingA.signal);
    const b = gate.require(first, 'open the remote browser');
    const confirming = gate.confirm();
    await flush();
    leavingA.abort();
    should(gate.snapshot()?.busy).be.true();
    let cAnswered: boolean | undefined;
    void gate.require(first, 'change a rule').then(stepped => {
      cAnswered = stepped;
    });

    // Act — the yes arrives.
    pending[0]?.resolve();
    await confirming;
    await flush();

    // Assert — A left (false), B was read (true), C was not part of that yes: it waits, with a prompt of its own.
    should(await a).be.false();
    should(await b).be.true();
    should(cAnswered).be.undefined();
    should(gate.snapshot()).eql({ daemon: first, acts: ['change a rule'], busy: false });
  });

  describe('a sheet that fails while who waits has changed', () => {
    it('should name an asker that joined while the sheet ran, after the failure, for the press that covers it', async () => {
      // Arrange — A is pressed and busy; C joins and the prompt names both.
      const { gate, pending } = sheet();
      void gate.require(first, 'open a terminal');
      void gate.confirm();
      await flush();
      void gate.require(first, 'change a rule');
      should(gate.snapshot()?.acts).eql(['open a terminal', 'change a rule']);

      // Act — the sheet fails.
      pending[0]?.reject(new Error('refused'));
      await flush();

      // Assert — both are named, busy ends, the failure is said.
      const shown = gate.snapshot();
      should(shown?.acts).eql(['open a terminal', 'change a rule']);
      should(shown?.busy).be.false();
      should(shown?.failure).be.a.String();
    });

    it('should drop the words of an asker that left while the sheet ran, after the failure', async () => {
      // Arrange — A and C wait; A is pressed with both named; A's caller leaves; the prompt names C alone.
      const { gate, pending } = sheet();
      const leavingA = leaves();
      void gate.require(first, 'open a terminal', 'explicit', undefined, undefined, undefined, leavingA.signal);
      void gate.require(first, 'change a rule');
      void gate.confirm();
      await flush();
      leavingA.abort();
      should(gate.snapshot()?.acts).eql(['change a rule']);

      // Act — the sheet fails.
      pending[0]?.reject(new Error('refused'));
      await flush();

      // Assert — only C is named: the yes of the next press is C's.
      const shown = gate.snapshot();
      should(shown?.acts).eql(['change a rule']);
      should(shown?.busy).be.false();
      should(shown?.failure).be.a.String();
    });
  });

  describe('a caller that leaves from a machine that is not the one on screen', () => {
    it('should leave the prompt of the machine on screen as it is when the only request of a queued machine leaves', async () => {
      // Arrange
      const { gate } = sheet();
      const leaving = leaves();
      void gate.require(first, 'open a terminal');
      const queued = gate.require(
        second,
        'open the remote browser',
        'explicit',
        undefined,
        undefined,
        undefined,
        leaving.signal,
      );
      const before = gate.snapshot();

      // Act
      leaving.abort();

      // Assert
      should(await queued).be.false();
      should(gate.snapshot()).eql(before);
      should(gate.snapshot()?.daemon).equal(first);
      // The queued machine is out of the line: once the first is answered nothing follows it.
      gate.dismiss();
      should(gate.snapshot()).be.null();
    });

    it('should leave the prompt of the machine on screen as it is when one of two requests of a queued machine leaves', async () => {
      // Arrange
      const { gate } = sheet();
      const leaving = leaves();
      void gate.require(first, 'open a terminal');
      void gate.require(second, 'open the remote browser');
      const queued = gate.require(
        second,
        'open a terminal',
        'explicit',
        undefined,
        undefined,
        undefined,
        leaving.signal,
      );
      const before = gate.snapshot();

      // Act
      leaving.abort();

      // Assert — the screen still shows the first machine; the queued machine still waits and will name its remaining act.
      should(await queued).be.false();
      should(gate.snapshot()).eql(before);
      should(gate.waitingDaemons()).eql([first.daemonId, second.daemonId]);
      gate.dismiss();
      should(gate.snapshot()).eql({ daemon: second, acts: ['open the remote browser'], busy: false });
    });

    it('should send the prompt back to waiting when what is left of its machine may not ask from here', async () => {
      // Arrange — a read is held for a machine off screen; a press opens the prompt; the press leaves.
      const { gate } = sheet();
      gate.focus(second.daemonId);
      const held = gate.require(first, 'open a terminal', 'background');
      const leaving = leaves();
      const pressed = gate.require(
        first,
        'open the remote browser',
        'explicit',
        undefined,
        undefined,
        undefined,
        leaving.signal,
      );
      should(gate.snapshot()?.daemon).equal(first);

      // Act
      leaving.abort();

      // Assert — nothing on screen, the read still waits (listed as held), and it asks again once its machine is on screen.
      should(await pressed).be.false();
      should(gate.snapshot()).be.null();
      should(gate.waitingDaemons()).eql([first.daemonId]);
      gate.focus(first.daemonId);
      should(gate.snapshot()).eql({ daemon: first, acts: ['open a terminal'], busy: false });
      gate.dismiss();
      should(await held).be.false();
    });
  });

  describe('a slow ended press, and a later press on the same machine', () => {
    /** A asked and was pressed (its options are still on the way); A's caller left; D asked and was pressed. */
    async function slowPhone() {
      const rig = sheet();
      const leavingA = leaves();
      const a = rig.gate.require(
        first,
        'open a terminal',
        'explicit',
        undefined,
        undefined,
        undefined,
        leavingA.signal,
      );
      void rig.gate.confirm();
      await flush();
      leavingA.abort();
      const d = rig.gate.require(first, 'change a rule');
      should(rig.gate.snapshot()).eql({ daemon: first, acts: ['change a rule'], busy: false });
      void rig.gate.confirm();
      await flush();
      return { ...rig, a, d };
    }

    it('should start a ceremony of its own for the later press, never join the one that is ending', async () => {
      // Arrange, Act
      const { gate, signals } = await slowPhone();

      // Assert — two ceremonies; the first was told to stop, the second was not; the prompt is D's, busy.
      should(signals.length).equal(2);
      should(signals[0]?.aborted).be.true();
      should(signals[1]?.aborted).be.false();
      should(gate.snapshot()).eql({ daemon: first, acts: ['change a rule'], busy: true });
    });

    it('should leave the later prompt as it is when the ended press fails late', async () => {
      // Arrange
      const { gate, pending } = await slowPhone();

      // Act — the options come, the ended press ends with its own failure.
      pending[0]?.reject(new DOMException('aborted', 'AbortError'));
      await flush();

      // Assert — still D's acts, still busy, no failure written over it, and nobody answered.
      should(gate.snapshot()).eql({ daemon: first, acts: ['change a rule'], busy: true });
    });

    it('should not answer the later request with the late yes of the ended press', async () => {
      // Arrange
      const { gate, pending, d } = await slowPhone();
      let answered: boolean | undefined;
      void d.then(stepped => {
        answered = stepped;
      });

      // Act — the late yes of A's press, then D's own.
      pending[0]?.resolve();
      await flush();

      // Assert — D still waits, with its own prompt busy.
      should(answered).be.undefined();
      should(gate.snapshot()).eql({ daemon: first, acts: ['change a rule'], busy: true });

      // Act — D's own press ends.
      pending[1]?.resolve();
      await flush();

      // Assert
      should(answered).be.true();
      should(gate.snapshot()).be.null();
    });
  });

  it('should drop the listener when the prompt settles, so a caller that leaves later touches nothing', async () => {
    // Arrange
    const { gate, pending } = sheet();
    const caller = leaves();
    const answer = gate.require(first, 'open a terminal', 'explicit', undefined, undefined, undefined, caller.signal);
    const confirming = gate.confirm();
    await flush();
    pending[0]?.resolve();
    await confirming;
    should(await answer).be.true();

    // Act
    caller.abort();

    // Assert
    should(gate.snapshot()).be.null();
  });
});
