import { describe, it } from 'bun:test';
import should from 'should';
import { type FrameOriginCdp, trustedFrameOrigin } from '../../../daemon/worker/frame-origin.ts';

interface Frame {
  readonly url: string;
  readonly securityOrigin: string;
  readonly urlFragment?: string;
  readonly children?: readonly Frame[];
}

const cdpOf = (root: Frame | 'fails'): FrameOriginCdp => {
  const node = (frame: Frame): unknown => ({
    frame: { url: frame.url, securityOrigin: frame.securityOrigin, urlFragment: frame.urlFragment },
    childFrames: frame.children?.map(node),
  });
  return {
    send: async method => {
      if (method !== 'Page.getFrameTree' || root === 'fails') throw new Error('no tree');
      return { frameTree: node(root) };
    },
  };
};

const GITHUB = { url: 'https://github.com/settings', securityOrigin: 'https://github.com' };

describe("the browser's own security origin of a frame", () => {
  it('should answer the main document origin when the browser agrees with its address', async () => {
    should(await trustedFrameOrigin(cdpOf(GITHUB))).eql('https://github.com');
  });

  it("should answer a child frame's origin by its address, fragment included", async () => {
    const root = {
      ...GITHUB,
      children: [{ url: 'https://auth.example/frame', urlFragment: '#a', securityOrigin: 'https://auth.example' }],
    };
    should(await trustedFrameOrigin(cdpOf(root), 'https://auth.example/frame#a')).eql('https://auth.example');
  });

  it('should refuse a sandboxed document: its address names an origin the browser says it does not have', async () => {
    const root = { ...GITHUB, children: [{ url: 'https://evil.example/x', securityOrigin: '://' }] };
    should(await trustedFrameOrigin(cdpOf(root), 'https://evil.example/x')).eql('null');
    should(await trustedFrameOrigin(cdpOf({ url: 'https://evil.example/', securityOrigin: 'null' }))).eql('null');
  });

  it('should refuse an origin that differs from the address, a frame it cannot find and a tree it cannot read', async () => {
    should(await trustedFrameOrigin(cdpOf({ url: 'https://evil.example/', securityOrigin: 'https://github.com' }))).eql(
      'null',
    );
    should(await trustedFrameOrigin(cdpOf(GITHUB), 'https://other.example/')).eql('null');
    should(await trustedFrameOrigin(cdpOf('fails'))).eql('null');
  });

  it('should refuse two frames of one address that the browser gives different origins', async () => {
    const same = { url: 'https://a.example/f', securityOrigin: 'https://a.example' };
    const sandboxed = { url: 'https://a.example/f', securityOrigin: '://' };
    should(await trustedFrameOrigin(cdpOf({ ...GITHUB, children: [same, sandboxed] }), same.url)).eql('null');
    should(await trustedFrameOrigin(cdpOf({ ...GITHUB, children: [same, same] }), same.url)).eql('https://a.example');
  });
});
