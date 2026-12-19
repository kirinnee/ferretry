import { describe, it } from 'bun:test';
import should from 'should';
import { switchedWebrtcSelftest, webrtcSelftest } from '../../../daemon/adapters/webrtc/selftest.ts';
import manifest from '../../../manifest.ts';
import { clock } from '../../support/io.ts';

describe('the webrtc selftest `fyd --check` runs, with the real native engine', () => {
  it('R689 should print the sentence the release smoke judges: engine ready, from two loopback peers', async () => {
    // Act
    const actual = await webrtcSelftest.run({ tempDir: '/nowhere', signal: new AbortController().signal, clock });

    // Assert
    should(actual).match(/^engine ready — libdatachannel \d+\.\d+\.\d+/u);
  });

  it('R689 should run the same real engine when switched by connections.yaml, and be skipped only when WebRTC is off', async () => {
    // Arrange
    const [file] = manifest.data.config;
    if (file === undefined) throw new Error('Connections declares no config file');
    const subject = switchedWebrtcSelftest(file as never);

    // Act
    const actual = await subject.run({ tempDir: '/nowhere', signal: new AbortController().signal, clock });

    // Assert
    should(actual).match(/^engine ready — libdatachannel \d+\.\d+\.\d+/u);
    should(subject.enabledBy?.def).equal(file);
    should(subject.enabledBy?.consequence).equal('devices reach this daemon directly or through the relay instead');
    should(subject.enabledBy?.on({})).equal(true);
    should(subject.enabledBy?.on({ webrtc: { enabled: false, iceServers: [] } })).equal(false);
  });
});
