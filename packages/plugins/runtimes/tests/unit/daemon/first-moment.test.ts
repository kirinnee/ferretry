/** What ends the first moment after a start (`first-moment.ts`); its effect is `boot-publish-models.test.ts`. */
import { describe, it } from 'bun:test';
import should from 'should';
import { FirstMoment, publishedCatalogRead } from '../../../daemon/lib/service/first-moment.ts';
import { builtInModelCatalogs } from '../lib/fixtures/built-ins.ts';

describe('FirstMoment', () => {
  it('should last until it is ended, and never begin again', () => {
    const moment = new FirstMoment();
    should(moment.lasts).be.true();

    moment.end();
    moment.end();

    should(moment.lasts).be.false();
  });
});

describe('publishedCatalogRead', () => {
  const { zai } = builtInModelCatalogs();
  if (zai === undefined) throw new Error('the fixture has no zai catalog');

  it('should say so only when a catalog is the published one', () => {
    should(publishedCatalogRead({ catalogs: {} })).be.false();
    should(publishedCatalogRead({ catalogs: { zai } })).be.false();
    should(publishedCatalogRead({ catalogs: { own: zai, zai: { ...zai, origin: 'published' } } })).be.true();
  });
});
