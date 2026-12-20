import { describe, it } from 'bun:test';
import should from 'should';
import { secondLook, type WardenAnomaly } from '../../daemon/lib/index.ts';

const flag = (sessionId: string, kind: WardenAnomaly['kind'], subject?: string): WardenAnomaly => ({
  kind,
  sessionId,
  status: 'running',
  detail: 'x',
  ...(subject === undefined ? {} : { subject }),
});

describe('the second look at a stuck flag', () => {
  it('should hold back a stuck flag the sweep before did not see, and remember it', () => {
    // Act
    const looked = secondLook([flag('s1', 'sus_subprocess'), flag('s2', 'sus_thinking')], []);

    // Assert
    should(looked.confirmed).eql([]);
    should(looked.seen).eql(['s1|sus_subprocess|', 's2|sus_thinking|']);
  });

  it('should let a stuck flag through once the sweep before saw it too', () => {
    // Act
    const looked = secondLook([flag('s1', 'sus_subprocess')], ['s1|sus_subprocess|']);

    // Assert
    should(looked.confirmed.map(anomaly => anomaly.sessionId)).eql(['s1']);
    should(looked.seen).eql(['s1|sus_subprocess|']);
  });

  it('should hold back everything it cannot compare when the last sweep is unknown', () => {
    // Act / Assert
    should(secondLook([flag('s1', 'sus_subprocess')], undefined).confirmed).eql([]);
  });

  it('should not take a flag of another ferret or another kind as the second sighting', () => {
    // Act
    const looked = secondLook([flag('s1', 'sus_thinking'), flag('s2', 'sus_subprocess')], ['s1|sus_subprocess|']);

    // Assert
    should(looked.confirmed).eql([]);
  });

  it('should count a different command or a new stall of the same ferret and kind as a new episode', () => {
    // Act
    const other = secondLook([flag('s1', 'sus_subprocess', 'cmd:pid:2')], ['s1|sus_subprocess|cmd:pid:1']);
    const same = secondLook([flag('s1', 'sus_subprocess', 'cmd:pid:1')], ['s1|sus_subprocess|cmd:pid:1']);

    // Assert
    should(other.confirmed).eql([]);
    should(other.seen).eql(['s1|sus_subprocess|cmd:pid:2']);
    should(same.confirmed).have.length(1);
  });

  it('should forget a flag that did not stand on this sweep, so it must stand on two again', () => {
    // Act
    const looked = secondLook([], ['s1|sus_subprocess|']);

    // Assert
    should(looked.seen).eql([]);
    should(secondLook([flag('s1', 'sus_subprocess')], looked.seen).confirmed).eql([]);
  });

  it('should never hold back any other kind of flag, and count a repeated flag once', () => {
    // Act
    const looked = secondLook(
      [
        flag('s1', 'unattended_question'),
        flag('s1', 'agent_frozen'),
        flag('s1', 'sus_thinking'),
        flag('s1', 'sus_thinking'),
      ],
      [],
    );

    // Assert
    should(looked.confirmed.map(anomaly => anomaly.kind)).eql(['unattended_question', 'agent_frozen']);
    should(looked.seen).eql(['s1|sus_thinking|']);
  });
});
