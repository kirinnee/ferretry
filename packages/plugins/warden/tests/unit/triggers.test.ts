import { describe, it } from 'bun:test';
import should from 'should';
import { FERRET_SIGNAL_KINDS } from '@ferretry/core-ferrets/contract';
import { wardenEventTrigger, wardenSignalTrigger, wardenTriggerEnabled } from '../../daemon/lib/index.ts';

describe('the events that bring a sweep forward', () => {
  it.each([
    ['session.exited', {}, 'paneDied'],
    ['session.failed', null, 'paneDied'],
    ['turn.state', { from: 'working', to: 'your-turn' }, 'turnEnd'],
    ['turn.state', { from: 'working', to: 'needs-input' }, 'question'],
  ] as const)('should read %s %j as %s', (type, data, expected) => {
    // Act / Assert
    should(wardenEventTrigger(type, data)).equal(expected);
  });

  it.each([
    ['turn.state', { from: 'your-turn', to: 'working' }],
    ['turn.state', { to: null }],
    ['turn.state', 'your-turn'],
    ['turn.state', ['your-turn']],
    ['turn.state', null],
    ['control.send', { to: 'your-turn' }],
  ] as const)('should ignore %s %j', (type, data) => {
    // Act / Assert
    should(wardenEventTrigger(type, data)).be.undefined();
  });

  it('should react only to the triggers the owner left on', () => {
    // Arrange
    const events = { turnEnd: false, question: true, paneDied: true };

    // Act / Assert
    should(wardenTriggerEnabled('turnEnd', events)).be.false();
    should(wardenTriggerEnabled('question', events)).be.true();
  });
});

describe('the harness hook reports that bring a sweep forward', () => {
  it.each([
    ['turn-done', 'turnEnd'],
    ['compaction-start', 'turnEnd'],
    ['compaction-done', 'turnEnd'],
    ['waiting-permission', 'question'],
    ['waiting-idle', 'question'],
  ] as const)('should read a %s report as %s', (kind, expected) => {
    // Act / Assert
    should(wardenSignalTrigger(kind)).equal(expected);
  });

  it('should place every kind a harness can report, so the owner’s event settings govern each', () => {
    // Act / Assert
    for (const kind of FERRET_SIGNAL_KINDS) should(['turnEnd', 'question']).containEql(wardenSignalTrigger(kind));
  });
});
