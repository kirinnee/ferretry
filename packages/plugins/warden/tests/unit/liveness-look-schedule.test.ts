import { describe, it } from 'bun:test';
import should from 'should';
import type { LivenessSample } from '@ferretry/plugin-terminals/contract';
import { wholeLookDue } from '../../daemon/lib/liveness.ts';
import { livenessHost } from './parity/liveness-host.ts';

// The cost of a look: every 15 s only the SCREEN is taken; the whole look (process tree, transcript, model) comes every
// 30 s, every 60 s for a ferret at rest (its turn is over and no program ran at its last full look).
const screen = (look: number): LivenessSample => ({
  pane: `✢ Working… (${look}s)`,
  paneHash: `screen-${look}`,
  subprocessAlive: false,
});
const still: LivenessSample = { pane: '❯ ', paneHash: 'same', subprocessAlive: false };
const running: LivenessSample = { pane: '❯ ', paneHash: 'same', subprocessAlive: true, subprocessKey: 'pid:600' };

describe('how much each look of the Warden reads', () => {
  it('should take the screen alone between whole looks, and a whole look every 30 s, for a working ferret', async () => {
    // Arrange: a screen that moves (a ferret quiet for ninety seconds is looked at whole every look, tested below).
    const host = livenessHost({ sample: screen });
    const disarm = host.arm();

    // Act: four units of 30 s = eight looks of 15 s.
    await host.ticks(4);
    disarm();

    // Assert: the first look is whole, then whole every second look.
    should(host.lookKinds()).eql(['full', 'screen', 'full', 'screen', 'full', 'screen', 'full', 'screen']);
  });

  it('should look at a ferret at rest with a whole look only every 60 s', async () => {
    // Arrange: its turn is over and no program ran at the last whole look.
    const host = livenessHost({ state: 'idle', sample: () => still });
    const disarm = host.arm();

    // Act: three minutes at 15 s a look, the idle ferret being looked at every second look (and in the very first look, as it
    // is not seen yet).
    await host.ticks(6);
    disarm();

    // Assert: the whole looks stand 60 s apart (the 30 s looks between are the screen alone).
    const kinds = host.lookKinds();
    should(kinds.filter(kind => kind === 'full').length).equal(3);
    should(kinds.length).equal(7);
    should(kinds.slice(0, 2)).eql(['full', 'screen']);
  });

  it('should keep the 30 s whole look for a ferret at rest whose last whole look saw a program running', async () => {
    // Arrange
    const host = livenessHost({ state: 'idle', sample: () => running });
    const disarm = host.arm();

    // Act
    await host.ticks(6);
    disarm();

    // Assert: 30 s apart, as for a working ferret (a program may be what the ferret waits on).
    should(host.lookKinds().filter(kind => kind === 'full').length).equal(6 / 1);
  });

  it('should still nudge a silent ferret on the screen-only looks between whole ones', async () => {
    // Arrange
    const host = livenessHost({ sample: () => still, ferret: { nudgeAfterSeconds: 60, killAfterSeconds: 120 } });
    const disarm = host.arm();

    // Act: three minutes.
    await host.ticks(6);
    const kinds = await host.sweep();
    disarm();

    // Assert
    should(kinds).containEql('agent_frozen');
    should(host.lookKinds().includes('screen')).equal(true);
  });

  it('should see a moving screen as life on the screen-only looks', async () => {
    // Arrange: the screen moves at every look.
    const host = livenessHost({ sample: screen });
    const disarm = host.arm();

    // Act
    await host.ticks(12);
    const kinds = await host.sweep();
    disarm();

    // Assert
    should(kinds).not.containEql('agent_frozen');
  });

  it('should read the transcript again only when its stamp moved, and nothing while it stands still', async () => {
    // Arrange: a ferret at work whose file is not written to.
    let stamp: string | undefined = 'file-1:100:t1';
    const host = livenessHost({ sample: screen, stamp: () => stamp });
    const disarm = host.arm();

    // Act: four whole looks with the stamp standing still, then the file grows, then one more.
    await host.ticks(4);
    const before = host.tailReads();
    stamp = 'file-1:160:t2';
    await host.ticks(2);
    const after = host.tailReads();
    disarm();

    // Assert: one read for the first look, none while it stood still, one for the move.
    should(before).equal(1);
    should(after).equal(2);
  });

  it('should read again when the file was REPLACED (a new token) or has the same size and a newer time', async () => {
    // Arrange
    let stamp: string | undefined = 'file-1:100:t1';
    const host = livenessHost({ sample: screen, stamp: () => stamp });
    const disarm = host.arm();

    // Act
    await host.ticks(2);
    stamp = 'file-2:100:t1';
    await host.ticks(2);
    stamp = 'file-2:100:t2';
    await host.ticks(2);
    disarm();

    // Assert: first read, the replaced file, the newer time.
    should(host.tailReads()).equal(3);
  });

  it('should read at every whole look when the stamp cannot be taken', async () => {
    // Arrange: no stamp (it cannot be statted), and a moving screen.
    const host = livenessHost({ sample: screen, stamp: () => undefined });
    const disarm = host.arm();

    // Act: four whole looks.
    await host.ticks(4);
    disarm();

    // Assert: as today, every whole look reads.
    should(host.tailReads()).equal(4);
  });

  it('should count a round that came a few milliseconds early as on time, and not before half a look', () => {
    // Arrange / Act / Assert: a whole look every 30 s at a look every 15 s.
    should(wholeLookDue(undefined, 0, 30_000, 15_000)).equal(true);
    should(wholeLookDue(0, 29_990, 30_000, 15_000)).equal(true);
    should(wholeLookDue(0, 22_500, 30_000, 15_000)).equal(true);
    should(wholeLookDue(0, 22_499, 30_000, 15_000)).equal(false);
    should(wholeLookDue(0, 15_000, 30_000, 15_000)).equal(false);
    // At rest, 60 s.
    should(wholeLookDue(0, 59_990, 60_000, 15_000)).equal(true);
    should(wholeLookDue(0, 45_000, 60_000, 15_000)).equal(false);
  });
});
