import { describe, it } from 'bun:test';
import should from 'should';
import {
  REGISTRY_PREVIEW_MAX_KEPT,
  RegistryPreviews,
  type HeldPreview,
} from '../../../daemon/lib/registry-installs/previews.ts';
import { skillItem } from '../../support/registry-fixtures.ts';

/** Previews waiting for a yes: bounded by age and by count, spent by one apply. Time is a number the case moves. */

const TTL = 600_000;
const DAEMON = `fy_daemon_${'A'.repeat(43)}`;

const idOf = (n: number) => `cip_${String(n).padStart(22, '0')}` as HeldPreview['previewId'];

const CALLER = 'device:dev_a';
const OTHER = 'device:dev_b';

function held(n: number, createdAt = 1_000, caller = CALLER): HeldPreview {
  const item = skillItem(DAEMON);
  return {
    previewId: idOf(n),
    caller,
    createdAt,
    expiresAt: createdAt + TTL,
    item,
    provenance: {
      source: 'registry',
      publisher: DAEMON,
      publisherName: 'kirin-box',
      registryId: item.registryId,
      registryName: "Kirin's registry",
      itemId: item.itemId,
      kind: 'skill',
      name: item.name,
      version: 1,
      digest: `sha256:${'a'.repeat(64)}`,
    },
    revision: 1,
    target: { scope: 'project', projectRoot: '/srv/app', harness: 'claude' },
    allowOlder: false,
    predecessorInstallId: null,
    placeholders: [],
  };
}

describe('previews waiting for a yes', () => {
  it('keeps eight per caller by default', () => {
    should(REGISTRY_PREVIEW_MAX_KEPT).equal(8);
  });

  it('finds a preview it holds, with the item that was reviewed', () => {
    const previews = new RegistryPreviews(TTL);
    previews.put(held(1), 1_000);

    const lookup = previews.get(idOf(1), CALLER, 2_000);

    should(lookup.kind).equal('found');
    if (lookup.kind === 'found') should(lookup.preview.item.name).equal('pdf-tools');
    should(previews.size).equal(1);
  });

  it('does not know an id it never held', () => {
    should(new RegistryPreviews(TTL).get(idOf(9), CALLER, 0)).deepEqual({ kind: 'unknown' });
  });

  it('is found one tick before the expiry and expired at the expiry', () => {
    const previews = new RegistryPreviews(TTL);
    previews.put(held(1), 1_000);

    should(previews.get(idOf(1), CALLER, 1_000 + TTL - 1).kind).equal('found');
    should(previews.get(idOf(1), CALLER, 1_000 + TTL)).deepEqual({ kind: 'expired' });
  });

  it('is spent by one consume, so the same yes cannot apply twice', () => {
    const previews = new RegistryPreviews(TTL);
    previews.put(held(1), 1_000);

    previews.consume(idOf(1));

    should(previews.get(idOf(1), CALLER, 1_001)).deepEqual({ kind: 'unknown' });
    should(previews.size).equal(0);
    should(() => previews.consume(idOf(1))).not.throw();
  });

  it('drops the oldest when a new one goes over the bound', () => {
    const previews = new RegistryPreviews(TTL, 2);
    previews.put(held(1), 1_000);
    previews.put(held(2), 1_000);
    previews.put(held(3), 1_000);

    should(previews.size).equal(2);
    should(previews.get(idOf(1), CALLER, 1_001).kind).equal('unknown');
    should(previews.get(idOf(2), CALLER, 1_001).kind).equal('found');
    should(previews.get(idOf(3), CALLER, 1_001).kind).equal('found');
  });

  it('answers unknown to a caller that did not review it, as if it did not exist', () => {
    const previews = new RegistryPreviews(TTL);
    previews.put(held(1), 1_000);

    should(previews.get(idOf(1), OTHER, 1_001)).deepEqual({ kind: 'unknown' });
    should(previews.get(idOf(1), CALLER, 1_001).kind).equal('found');
  });

  it("keeps a bound per caller, so one caller cannot evict another one's preview", () => {
    const previews = new RegistryPreviews(TTL, 2);
    previews.put(held(1, 1_000, OTHER), 1_000);
    for (const n of [2, 3, 4, 5]) previews.put(held(n), 1_000);

    should(previews.get(idOf(1), OTHER, 1_001).kind).equal('found');
    should(previews.get(idOf(2), CALLER, 1_001).kind).equal('unknown');
    should(previews.get(idOf(3), CALLER, 1_001).kind).equal('unknown');
    should(previews.get(idOf(4), CALLER, 1_001).kind).equal('found');
    should(previews.get(idOf(5), CALLER, 1_001).kind).equal('found');
    should(previews.size).equal(3);
  });

  it('forgets one only after it has been expired for a whole lifetime, so a late apply still reads "expired"', () => {
    const previews = new RegistryPreviews(TTL);
    previews.put(held(1), 1_000);

    previews.put(held(2, 2_000), 1_000 + TTL + TTL);
    should(previews.get(idOf(1), CALLER, 1_000 + TTL + TTL).kind).equal('expired');

    previews.put(held(3, 3_000), 1_000 + TTL + TTL + TTL + 1);
    should(previews.get(idOf(1), CALLER, 1_000 + TTL + TTL + TTL + 1).kind).equal('unknown');
  });
});
