import { describe, it } from 'bun:test';
import should from 'should';
import * as target from '../../../../contract/wire/target.ts';
import {
  assertCoversEverySchema,
  assertRejects,
  assertRoundTrips,
  type SchemaCase,
} from '../../../support/schema-cases.ts';

const cases: SchemaCase[] = [
  { name: 'ref', schema: target.BrowserRefSchema, value: 'e12' },
  { name: 'coordinate', schema: target.BrowserCoordinateSchema, value: 120.5 },
  { name: 'button', schema: target.BrowserMouseButtonSchema, value: 'middle' },
  { name: 'modifier', schema: target.BrowserModifierSchema, value: 'ControlOrMeta' },
  { name: 'read mode', schema: target.BrowserReadModeSchema, value: 'snapshot' },
  { name: 'screenshot format', schema: target.BrowserScreenshotFormatSchema, value: 'jpeg' },
  { name: 'challenge provider', schema: target.BrowserChallengeProviderSchema, value: 'cloudflare' },
  { name: 'scale', schema: target.BrowserScaleSchema, value: 2.5 },
];

describe('browser targets', () => {
  it('should keep a scale to 1..3 in quarters, and lower it to the pixel cap in the one place that decides', () => {
    // Arrange
    const cap = target.BROWSER_MAX_RENDERED_PIXELS;
    const pixelsAt = (width: number, height: number, scale: number): number => width * height * scale * scale;

    // Act & Assert: absent, in range and out of range
    should(target.cappedBrowserScale(390, 700, undefined)).equal(1);
    should(target.cappedBrowserScale(390, 700, 2)).equal(2);
    should(target.cappedBrowserScale(390, 700, 0.1)).equal(1);
    should(target.cappedBrowserScale(390, 700, 99)).be.belowOrEqual(3);
    // Over the cap the scale comes DOWN, in quarters, and the picture then fits; it is never refused and never below 1.
    for (const [width, height, asked] of [
      [1280, 800, 3],
      [1920, 1200, 3],
      [800, 600, 3],
      [390, 844, 3],
    ] as const) {
      const scale = target.cappedBrowserScale(width, height, asked);
      should(scale).be.within(1, asked);
      should(scale % target.BROWSER_SCALE_STEP).equal(0);
      if (scale > 1) should(pixelsAt(width, height, scale)).be.belowOrEqual(cap);
    }
    should(target.cappedBrowserScale(1920, 1200, 3)).equal(1);
    // A scale that would make a fraction of a device pixel is lowered to one that makes whole ones, so a sharp picture fills exactly the box
    // the page was given: 391 wide at 1.5 is 586.5 pixels, at 1.25 488.75, at 1 whole; 392 wide takes 1.5 (588), 390x701 takes 2.
    should(target.cappedBrowserScale(391, 701, 1.5)).equal(1);
    should(target.cappedBrowserScale(392, 700, 1.5)).equal(1.5);
    should(target.cappedBrowserScale(391, 701, 2)).equal(2);
    should(target.cappedBrowserScale(390, 700, 1.25)).equal(1);
    should(target.cappedBrowserScale(392, 700, 1.25)).equal(1.25);
    should(target.BrowserScaleSchema.safeParse(2.3).success).be.false();
    should(target.BrowserScaleSchema.safeParse(3.25).success).be.false();
    should(target.BrowserScaleSchema.safeParse(0.75).success).be.false();
  });

  it('should round-trip every public browser-target schema', () => {
    assertRoundTrips(cases);
    assertCoversEverySchema(target, cases);
  });

  it('should take a ref in either of the shapes a snapshot writes, and nothing else', () => {
    // Arrange
    const good = ['e1', 'e1234567', 'f1e3', ' e12 '];
    const bad = ['', 'e', 'E12', 'ref=e12', 'f1', 'fe3', 'e12345678', 'button', 'e1; drop'];

    // Act
    const accepted = good.map(value => target.BrowserRefSchema.safeParse(value).success);

    // Assert
    should(accepted.every(Boolean)).be.true();
    assertRejects(bad.map(value => ({ name: value, schema: target.BrowserRefSchema, value })));
    should(target.BrowserRefSchema.parse(' e12 ')).equal('e12');
  });

  it('should name exactly one target, and say which rule a call broke', () => {
    // Arrange
    const point = { point: true, required: true } as const;
    const element = { point: false, required: true } as const;
    const optional = { point: false, required: false } as const;

    // Act + Assert
    should(target.browserTargetProblem({ ref: 'e1' }, point)).be.undefined();
    should(target.browserTargetProblem({ x: 0, y: 0 }, point)).be.undefined();
    should(target.browserTargetProblem({}, optional)).be.undefined();
    should(target.browserTargetProblem({}, point)).equal('name a target: a ref, a selector, or x and y');
    should(target.browserTargetProblem({}, element)).equal('name a target: a ref or a selector');
    should(target.browserTargetProblem({ x: 1, y: 2 }, element)).equal(
      'this act takes a ref or a selector, not a point',
    );
    should(target.browserTargetProblem({ y: 2 }, point)).equal('a point needs both x and y');
    should(target.browserTargetProblem({ ref: 'e1', selector: 'a' }, optional)).equal(
      'name one target: a ref, a selector or a point, not several',
    );
  });

  it('should resolve the fields a call named into one target', () => {
    should(target.browserTargetOf({ ref: 'e1' })).deepEqual({ kind: 'ref', ref: 'e1' });
    should(target.browserTargetOf({ selector: '#a' })).deepEqual({ kind: 'selector', selector: '#a' });
    should(target.browserTargetOf({ x: 0, y: 4 })).deepEqual({ kind: 'point', x: 0, y: 4 });
    should(target.browserTargetOf({ x: 3 })).be.undefined();
    should(target.browserTargetOf({})).be.undefined();
  });

  it('should read as a snapshot whenever a call asked for something only a snapshot has', () => {
    should(target.browserReadModeOf({})).equal('text');
    should(target.browserReadModeOf({ mode: 'a11y' })).equal('a11y');
    should(target.browserReadModeOf({ find: 'Sign in' })).equal('snapshot');
    should(target.browserReadModeOf({ depth: 2 })).equal('snapshot');
    should(target.browserReadModeOf({ boxes: true })).equal('snapshot');
  });
});
