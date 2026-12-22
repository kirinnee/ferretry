import { describe, it } from 'bun:test';
import should from 'should';
import { fleetAccountHealth } from '../../daemon/lib/fleet-account-health.ts';
import { credential, facts, runtime } from '../support/pack.ts';

const NOW = '2026-12-22T18:00:00.000Z';

describe('the account health the sweep reads from the fleet facts', () => {
  it('should say no limit for a login with room, and a limit for one with none', () => {
    // Arrange
    const world = facts({
      now: NOW,
      runtimes: [runtime('a'), runtime('b')],
      credentials: [
        credential('a-login', { usage: { fiveHour: { usedPercent: 10 }, weekly: {} } }),
        credential('b-login', { usage: { fiveHour: { usedPercent: 100 }, weekly: {} } }),
      ],
    });

    // Act
    const health = fleetAccountHealth(world);

    // Assert
    should(health).eql([
      { agent: 'a', atLimit: false },
      { agent: 'b', atLimit: true },
    ]);
  });

  it('should say nothing of the limit when nothing fresh was measured, and nothing of a login it does not know', () => {
    // Arrange
    const world = facts({
      now: NOW,
      runtimes: [runtime('unread'), runtime('orphan', { credential: { id: 'nobody' } })],
      credentials: [credential('unread-login')],
    });

    // Act
    const health = fleetAccountHealth(world);

    // Assert
    should(health).eql([{ agent: 'unread' }]);
  });

  it('should count a limit its pane proved, whatever the windows last measured', () => {
    // Arrange
    const world = facts({
      now: NOW,
      runtimes: [runtime('a')],
      credentials: [credential('a-login', { usage: { fiveHour: { usedPercent: 5 }, weekly: {} } })],
      paneLimits: new Map([['a-login', { notice: 'monthly spend limit', spend: true }]]),
    });

    // Act
    const health = fleetAccountHealth(world);

    // Assert
    should(health).eql([{ agent: 'a', atLimit: true }]);
  });

  it('should not authenticate a login that needs signing in or has ended, nor one its runtime says needs signing in', () => {
    // Arrange
    const world = facts({
      now: NOW,
      runtimes: [
        runtime('out'),
        runtime('ended'),
        runtime('told', { credential: { id: 'told-login', status: 'needs_sign_in' } }),
      ],
      credentials: [
        credential('out-login', { status: { word: 'needs_sign_in' } }),
        credential('ended-login', { ended: { signIn: 1, reason: 'revoked', since: NOW } }),
        credential('told-login', { status: {} }),
      ],
    });

    // Act
    const health = fleetAccountHealth(world);

    // Assert
    should(health).eql([
      { agent: 'out', authOk: false },
      { agent: 'ended', authOk: false },
      { agent: 'told', authOk: false },
    ]);
  });
});
