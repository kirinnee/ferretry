import { describe, it } from 'bun:test';
import should from 'should';
import {
  chromePlatformToken,
  chromeProxyArguments,
  honestChromeUserAgent,
} from '../../../../daemon/worker/control/policy.ts';

const VERSION = 'Google Chrome 154.0.7558.52 ';

describe('honest user agent', () => {
  it("should be the browser's own major version in the platform token of the OS it runs on", () => {
    // Act + Assert
    should(honestChromeUserAgent(VERSION, 'linux', 'x64')).equal(
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/154.0.0.0 Safari/537.36',
    );
    should(honestChromeUserAgent('Chromium 150.1.2.3', 'linux', 'arm64')).equal(
      'Mozilla/5.0 (X11; Linux aarch64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36',
    );
    should(honestChromeUserAgent(VERSION, 'darwin', 'arm64')).containEql('Macintosh; Intel Mac OS X 10_15_7');
    should(honestChromeUserAgent(VERSION, 'win32', 'x64')).containEql('Windows NT 10.0; Win64; x64');
  });

  it('should never contain the headless token and never name another browser', () => {
    // Act
    const agent = honestChromeUserAgent(VERSION, 'linux', 'x64') as string;

    // Assert
    should(agent).not.match(/Headless/iu);
    should(agent).not.match(/Firefox|Edg\/|Safari\/\d+\.\d+\.\d+|Android|iPhone/u);
  });

  it('should say nothing rather than guess for a version or an OS it does not recognise', () => {
    // Act + Assert
    should(honestChromeUserAgent('Google Chrome', 'linux', 'x64')).be.undefined();
    should(honestChromeUserAgent(VERSION, 'freebsd', 'x64')).be.undefined();
    should(honestChromeUserAgent(VERSION, 'linux', 'riscv64')).be.undefined();
    should(honestChromeUserAgent(VERSION, 'win32', 'arm64')).be.undefined();
    should(chromePlatformToken('aix', 'x64')).be.undefined();
  });
});

describe('browser proxy switches', () => {
  it('should send traffic to the server and keep WebRTC from reaching around it', () => {
    // Act + Assert
    should(chromeProxyArguments('socks5://p.example:1080', [])).eql([
      '--proxy-server=socks5://p.example:1080',
      '--webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ]);
  });
});
