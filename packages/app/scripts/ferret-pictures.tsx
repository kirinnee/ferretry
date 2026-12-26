/**
 * THE LANDING PAGE'S FERRET PICTURES, as svg text: the app's own painted ferret (`src/ui/ferret/parts.tsx`, the same
 * shapes the icons are drawn from) in a pose, in a coat and with a prop, written still and without paper grain so a
 * page can show it in an `<img>`. `brand-files.tsx` lists them in `SVG_FILES`, so the one brand-files test checks the
 * committed files equal this text and `scripts/local/gen-brand.ts` writes them.
 *
 * The page uses {@link LANDING_FERRETS} only; a new picture is one more row here and one more `<img>` there.
 */
import { renderToStaticMarkup } from 'react-dom/server';
import { Arm, Defs, Head, Joint, ledgeClip, type Paint, Paw, ThinkArm, Tail, Torso } from '../src/ui/ferret/parts.tsx';
import { Mirror } from '../src/ui/ferret/mirror.tsx';
import { type Joint as JointName, type PoseName, POSES, type PoseSpec } from '../src/ui/ferret/poses.ts';
import { type CoatName, wearCoat } from './ferret-coats.ts';
import { ferretMotionCss } from './ferret-motion.ts';
import { PROPS, type PropName } from './ferret-props.tsx';

interface LandingFerret {
  readonly pose: PoseName;
  readonly prop?: PropName;
  readonly coat?: CoatName;
}

/** The picture's own box: the whole ferret and the ledge it sits behind, with room to sway. */
const BOX = '60 -30 904 1000';
/** A prop stands before the chest, so each paw steps this far aside to make room. */
const PAW_ASIDE = 52;

/** The file's name, without the folder: `f-sit-laptop-cinnamon.svg`. */
const ferretFileName = ({ pose, prop, coat }: LandingFerret): string =>
  `f-${[pose, prop, coat].filter(Boolean).join('-')}.svg`;

function Figure({ ferret }: { readonly ferret: LandingFerret }) {
  const prop = ferret.prop === undefined ? undefined : PROPS[ferret.prop];
  const base = POSES[ferret.pose];
  const aside: Partial<Record<JointName, string>> =
    prop?.where === 'front' ? { pawL: `translate(-${PAW_ASIDE}px,0)`, pawR: `translate(${PAW_ASIDE}px,0)` } : {};
  const pose: PoseSpec = { ...base, at: { ...aside, ...base.at } };
  const paint: Paint = { id: 'f', grain: false };
  const raisedLeft = pose.raised === 'both';
  const raisedRight = pose.raised !== 'none';
  const paws = (
    <>
      {raisedLeft ? null : (
        <Joint name="pawL" pose={pose}>
          <Paw paint={paint} />
        </Joint>
      )}
      {raisedRight || pose.chin ? null : (
        <Joint name="pawR" pose={pose}>
          <Mirror>
            <Paw paint={paint} />
          </Mirror>
        </Joint>
      )}
    </>
  );
  return (
    <>
      <Defs paint={paint} />
      {pose.pawsBehind ? paws : null}
      <g clipPath={ledgeClip(paint)}>
        <Joint name="all" pose={pose}>
          {pose.tail ? (
            <Joint name="tail" pose={pose}>
              <Tail />
            </Joint>
          ) : null}
          {raisedLeft ? (
            <Joint name="armL" pose={pose}>
              <Mirror>
                <Arm />
              </Mirror>
            </Joint>
          ) : null}
          {raisedRight ? (
            <Joint name="armR" pose={pose}>
              <Arm />
            </Joint>
          ) : null}
          <Joint name="body" pose={pose}>
            <Torso paint={paint} />
          </Joint>
          <Joint name="head" pose={pose}>
            <Head paint={paint} pose={pose} />
            {prop?.where === 'head' ? prop.art : null}
          </Joint>
          {pose.chin ? <ThinkArm paint={paint} /> : null}
        </Joint>
        {prop?.where === 'front' ? prop.art : null}
      </g>
      {pose.pawsBehind ? null : paws}
    </>
  );
}

/** One ferret as a whole svg file's text (no trailing newline). */
function ferretPictureSvg(ferret: LandingFerret, tap = false): string {
  const text = renderToStaticMarkup(
    // biome-ignore lint/a11y/noSvgWithoutTitle: a decorative picture; the page shows it in an <img> with its own alt.
    <svg viewBox={BOX} xmlns="http://www.w3.org/2000/svg">
      <Figure ferret={ferret} />
    </svg>,
  );
  const coated = ferret.coat === undefined ? text : wearCoat(text, ferret.coat);
  // The picture lives by itself: its own style, placed first, so the parts it names are found as they are drawn.
  return coated.replace('<defs>', `<style>${ferretMotionCss(ferretFileName(ferret), ferret.pose, tap)}</style><defs>`);
}

/** Every picture the page shows. */
const LANDING_FERRETS: readonly LandingFerret[] = [
  { pose: 'wave' },
  { pose: 'wave', coat: 'teal' },
  { pose: 'wave', coat: 'plum' },
  { pose: 'wave', coat: 'moss' },
  { pose: 'wave', coat: 'night' },
  { pose: 'wave', prop: 'headset', coat: 'teal' },
  { pose: 'cheer' },
  { pose: 'cheer', coat: 'teal' },
  { pose: 'worried' },
  { pose: 'sleep', coat: 'cinnamon' },
  { pose: 'peek', coat: 'cinnamon' },
  { pose: 'peek', coat: 'night' },
  { pose: 'peek', coat: 'plum' },
  { pose: 'peek', coat: 'silver' },
  { pose: 'think', coat: 'cinnamon' },
  { pose: 'think', coat: 'moss' },
  { pose: 'think', coat: 'silver' },
  { pose: 'sit', coat: 'moss' },
  { pose: 'sit', coat: 'plum' },
  { pose: 'sit', coat: 'silver' },
  { pose: 'sit', prop: 'browser', coat: 'cinnamon' },
  { pose: 'sit', prop: 'browser', coat: 'plum' },
  { pose: 'sit', prop: 'chart', coat: 'silver' },
  { pose: 'sit', prop: 'key', coat: 'night' },
  { pose: 'sit', prop: 'key', coat: 'silver' },
  { pose: 'sit', prop: 'laptop' },
  { pose: 'sit', prop: 'laptop', coat: 'cinnamon' },
  { pose: 'sit', prop: 'letter', coat: 'cinnamon' },
  { pose: 'sit', prop: 'letter', coat: 'plum' },
  { pose: 'sit', prop: 'mug', coat: 'silver' },
  { pose: 'sit', prop: 'plugin', coat: 'moss' },
  { pose: 'sit', prop: 'plugin', coat: 'teal' },
  { pose: 'sit', prop: 'terminal' },
  { pose: 'sit', prop: 'terminal', coat: 'teal' },
];

/** The folder the page loads them from (and where the generator writes them), from the repo root. */
export const LANDING_DIR = 'packages/app/public/landing';

/** The `SVG_FILES` rows for every landing picture. */
export const landingSvgFiles = (): Record<string, () => string> =>
  Object.fromEntries(
    LANDING_FERRETS.flatMap(ferret => [
      [`${LANDING_DIR}/${ferretFileName(ferret)}`, () => ferretPictureSvg(ferret)],
      // The same picture a touch swaps in for a moment: its ears twitch, an eye blinks, a free paw waves.
      [`${LANDING_DIR}/${ferretFileName(ferret).replace(/\.svg$/, '-tap.svg')}`, () => ferretPictureSvg(ferret, true)],
    ]),
  );
