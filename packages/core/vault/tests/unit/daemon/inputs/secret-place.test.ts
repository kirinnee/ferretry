import { describe, it } from 'bun:test';
import should from 'should';
import { NO_PROJECT_SENTENCE, placeSecret } from '../../../../daemon/lib/inputs/secret-place.ts';

describe("where a secure copy's secret lands", () => {
  it("should default to the ferret's project, else the machine", () => {
    should(placeSecret('f1', undefined, 'shop')).eql({ ok: true, target: { scope: 'project', id: 'shop' } });
    should(placeSecret('f1', undefined, undefined)).eql({ ok: true, target: { scope: 'machine' } });
    should(placeSecret('f1', undefined, 'unfiled')).eql({ ok: true, target: { scope: 'machine' } });
  });

  it("should honour an explicit scope, and name only the caller's own project and id", () => {
    should(placeSecret('f1', 'machine', 'shop')).eql({ ok: true, target: { scope: 'machine' } });
    should(placeSecret('f1', 'project', 'shop')).eql({ ok: true, target: { scope: 'project', id: 'shop' } });
    should(placeSecret('f1', 'ferret', 'shop')).eql({ ok: true, target: { scope: 'ferret', id: 'f1' } });
  });

  it('should refuse project outside a project, and never take a malformed id for a key part', () => {
    should(placeSecret('f1', 'project', undefined)).eql({ ok: false, sentence: NO_PROJECT_SENTENCE });
    should(placeSecret('f1', 'project', 'unfiled')).eql({ ok: false, sentence: NO_PROJECT_SENTENCE });
    // A colon would let a project id add a key part: it is not an id, so it is no project.
    should(placeSecret('f1', 'project', 'a:b')).eql({ ok: false, sentence: NO_PROJECT_SENTENCE });
    should(placeSecret('f1', undefined, 'a:b')).eql({ ok: true, target: { scope: 'machine' } });
    should(placeSecret('bad:id', 'ferret', undefined).ok).be.false();
  });
});
