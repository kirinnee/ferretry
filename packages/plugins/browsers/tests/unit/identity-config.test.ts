import { describe, it } from 'bun:test';
import should from 'should';
import { browsersLoosens } from '../../contract/config-loosens.ts';
import { BrowsersConfigSchema } from '../../contract/index.ts';
import { chromiumEngine, engineFor } from '../../daemon/worker/engine.ts';

const proxy = (url: string) => ({ url, bypass: [] as string[] });

describe('identity settings in browsers.yaml', () => {
  it('should accept an engine, a proxy and maxRunning, and refuse the ones that mean nothing', () => {
    // Act
    const parsed = BrowsersConfigSchema.parse({
      engine: 'chromium',
      maxRunning: 2,
      identities: { work: { engine: 'chromium', proxy: proxy('http://proxy.example:8080') } },
    });

    // Assert
    should(parsed.maxRunning).equal(2);
    should(parsed.identities?.work?.proxy?.url).equal('http://proxy.example:8080');
    should(BrowsersConfigSchema.safeParse({ engine: 'cloak' }).success).be.false();
    should(BrowsersConfigSchema.safeParse({ identities: { work: { engine: 'firefox' } } }).success).be.false();
    should(BrowsersConfigSchema.safeParse({ maxRunning: 0 }).success).be.false();
    should(BrowsersConfigSchema.safeParse({ maxRunning: 17 }).success).be.false();
    should(BrowsersConfigSchema.safeParse({ identities: { 'Work/..': {} } }).success).be.false();
  });

  it('should hold a newly set or changed identity proxy for the owner, and nothing else about it', () => {
    // Arrange
    const base = BrowsersConfigSchema.parse({ identities: { work: {} } });
    const withProxy = BrowsersConfigSchema.parse({ identities: { work: { proxy: proxy('http://a.example:1') } } });
    const moved = BrowsersConfigSchema.parse({ identities: { work: { proxy: proxy('http://b.example:1') } } });

    // Act / Assert — a proxy the identity did not have, or now points elsewhere, loosens; dropping it or editing nothing does not.
    should(browsersLoosens(base, withProxy)).have.length(1);
    should(browsersLoosens(base, withProxy)[0]).match(/work browser identity.*http:\/\/a\.example:1/u);
    should(browsersLoosens(withProxy, moved)).have.length(1);
    should(browsersLoosens(withProxy, withProxy)).deepEqual([]);
    should(browsersLoosens(withProxy, base)).deepEqual([]);
    should(browsersLoosens(base, BrowsersConfigSchema.parse({ maxRunning: 8, engine: 'chromium' }))).deepEqual([]);
  });
});

describe('the engine seam', () => {
  it('should resolve chromium, the only engine, by default and by name', () => {
    should(engineFor()).equal(chromiumEngine);
    should(engineFor('chromium').id).equal('chromium');
  });
});

describe('the proxy pool in browsers.yaml', () => {
  const parse = (identities: Record<string, unknown>) => BrowsersConfigSchema.safeParse({ identities });

  it('should accept sticky and rotate, and refuse the combinations that mean nothing', () => {
    should(parse({ work: { proxyMode: 'sticky', pool: 'us1' } }).success).be.true();
    should(parse({ work: { proxyMode: 'rotate' } }).success).be.true();
    should(parse({ work: { proxyMode: 'rotate', pool: 'us1' } }).success).be.false();
    should(parse({ work: { proxyMode: 'sometimes' } }).success).be.false();
    should(parse({ work: { pool: 'Not A Name' } }).success).be.false();
    should(parse({ work: { pool: 'us1', proxy: proxy('http://a.example:1') } }).success).be.false();
  });

  it('should hold rotating and re-aiming for the owner, and nothing that narrows', () => {
    const at = (identity: Record<string, unknown> | undefined) =>
      BrowsersConfigSchema.parse({ identities: { work: identity ?? {} } });
    const none = at(undefined);
    const rotate = at({ proxyMode: 'rotate' });
    const stickyUs1 = at({ proxyMode: 'sticky', pool: 'us1' });
    const stickyUs2 = at({ proxyMode: 'sticky', pool: 'us2' });

    should(browsersLoosens(none, rotate)).have.length(1);
    should(browsersLoosens(none, rotate)[0]).match(/work browser identity now rotates through the proxy pool/u);
    should(browsersLoosens(rotate, rotate)).deepEqual([]);
    should(browsersLoosens(none, stickyUs1)[0]).match(/keeps to the proxy "us1"/u);
    should(browsersLoosens(stickyUs1, stickyUs2)).have.length(1);
    should(browsersLoosens(stickyUs1, stickyUs1)).deepEqual([]);
    should(browsersLoosens(rotate, stickyUs1)).have.length(1); // newly named entry is still a re-aim
    should(browsersLoosens(stickyUs1, none)).deepEqual([]);
    should(browsersLoosens(stickyUs1, at({ proxyMode: 'sticky' }))).deepEqual([]);
  });
});
