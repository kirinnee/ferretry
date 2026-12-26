/**
 * THE LANDING FERRETS' LITTLE LIFE, as a `<style>` inside each picture. The pictures are shown in an `<img>`, so the page
 * cannot reach a part of one; the picture moves itself. The parts are the app's own (`src/ui/ferret/ferret.css`: the same
 * `data-m` wrappers, the same blink, breathe, bob and ear twitch), here with a calmer pace and a different pace per file,
 * so two ferrets never move in step. Only `transform` and `opacity` ever animate. Whoever asks the system for less motion
 * gets the still picture: the media query below lives in the picture and is read by the browser for it.
 */
import type { PoseName } from '../src/ui/ferret/poses.ts';

/** A small stable number in [0, 1) from a file name (FNV-1a), the same on every machine. */
const unit = (text: string, salt: string): number => {
  let hash = 0x811c9dc5;
  for (const char of `${text}:${salt}`) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193) >>> 0;
  }
  return hash / 0x100000000;
};

/** A number between `low` and `high`, to one decimal. */
const between = (name: string, salt: string, low: number, high: number): number =>
  Math.round((low + unit(name, salt) * (high - low)) * 10) / 10;

const KEYFRAMES = `@keyframes twitch{0%,84%,100%{transform:none}86%{transform:rotate(-9deg)}88%{transform:rotate(4deg)}90%{transform:rotate(-6deg)}93%{transform:none}}
@keyframes blink{0%,92%,97%,100%{opacity:0}93.5%,95.5%{opacity:1}}
@keyframes breathe{50%{transform:scale(1.008,1.014)}}
@keyframes bob{50%{transform:translateY(-22px)}}
@keyframes wave{0%,100%{transform:rotate(-12deg)}50%{transform:rotate(16deg)}}
@keyframes tilt{50%{transform:rotate(-3deg)}}
@keyframes hop{0%,40%,100%{transform:none}8%{transform:scale(1.03,.96)}22%{transform:translateY(-90px) scale(.985,1.02)}34%{transform:scale(1.02,.975)}}
@keyframes armR{0%,40%,100%{transform:none}22%{transform:rotate(14deg)}}
@keyframes armL{0%,40%,100%{transform:none}22%{transform:rotate(-14deg)}}
@keyframes tail{50%{transform:rotate(7deg)}}
@keyframes sleep{50%{transform:translateY(-16px) scale(1.006,1.012)}}
@keyframes think{50%{transform:rotate(-3deg) translateY(-3px)}}
@keyframes ponder{0%,30%,90%,100%{transform:none}45%,75%{transform:translate(-13px,1px)}}
@keyframes worry{0%,35%,95%,100%{transform:none}45%,85%{transform:translateX(13px)}}
@keyframes tapEar{0%,100%{transform:none}14%{transform:rotate(-17deg)}28%{transform:rotate(10deg)}42%{transform:rotate(-13deg)}58%{transform:rotate(7deg)}76%{transform:rotate(-3deg)}}
@keyframes tapBlink{0%,100%{opacity:0}22%,38%{opacity:1}}
@keyframes tapWave{0%{transform:rotate(-12deg)}18%{transform:rotate(36deg)}36%{transform:rotate(-8deg)}54%{transform:rotate(34deg)}72%{transform:rotate(-6deg)}100%{transform:rotate(-12deg)}}
@keyframes tapCheerR{0%,100%{transform:none}25%{transform:rotate(22deg)}50%{transform:rotate(-6deg)}75%{transform:rotate(20deg)}}
@keyframes tapCheerL{0%,100%{transform:none}25%{transform:rotate(-22deg)}50%{transform:rotate(6deg)}75%{transform:rotate(-20deg)}}
@keyframes peek{0%,100%{transform:translateY(330px)}12%,20%{transform:translateY(-12px)}26%,82%{transform:none}94%{transform:translateY(330px)}}`;

/**
 * The css text for one picture: every ferret breathes, bobs, blinks and twitches an ear now and then; the pose adds its own
 * move (a wave, a thinking tilt, a glance, a peek). `name` seeds the pace, so each file keeps its own rhythm.
 *
 * With `tap` it is the picture a touch swaps in: the same drawing and the same slow life, and on top of it ONE move of the
 * ferret's own parts, played once: both ears twitch, an eye blinks, a free paw waves. Never the whole body: a touch does not
 * make a ferret jump, turn or step.
 */
export function ferretMotionCss(name: string, pose: PoseName, tap = false): string {
  const pace = (salt: string, low: number, high: number): string => `${between(name, salt, low, high)}s`;
  // A negative delay starts a loop part-way, so no two files begin on the same beat.
  const phase = (salt: string, period: number): string => `${-between(name, `${salt}-at`, 0, period)}s`;
  // One target can carry several animations; the LAST in the list wins while it runs, so the touch comes after the slow life.
  const byTarget = new Map<string, string[]>();
  const add = (target: string, animation: string): void =>
    void byTarget.set(target, [...(byTarget.get(target) ?? []), animation]);
  const targetOf = (part: string): string => (part === 'lid' ? '[data-lid]' : `[data-m="${part}"]`);
  const rule = (part: string, animation: string, period: string, salt: string, ease = 'ease-in-out'): void =>
    add(targetOf(part), `${animation} ${period} ${phase(salt, Number.parseFloat(period))} ${ease} infinite`);
  rule('body', 'breathe', pace('breathe', 3.4, 4.8), 'breathe');
  rule('earL', 'twitch', pace('earL', 6.5, 10.5), 'earL', 'linear');
  rule('earR', 'twitch', pace('earR', 7.5, 11.5), 'earR', 'linear');
  // A shut eye (sleep, cheer) has no lid to blink; every other pose does.
  const lidded = pose !== 'sleep' && pose !== 'cheer';
  if (lidded) rule('lid', 'blink', pace('blink', 4.6, 7.4), 'blink', 'linear');
  switch (pose) {
    case 'wave':
      rule('armR', 'wave', pace('arm', 1.5, 1.9), 'arm');
      rule('head', 'tilt', pace('head', 3, 4), 'head');
      rule('all', 'bob', pace('all', 3.6, 4.8), 'all');
      break;
    case 'cheer':
      // Arms and tail only: a cheering ferret does not jump any more.
      rule('armR', 'armR', pace('hop', 2.6, 3.6), 'hop');
      rule('armL', 'armL', pace('hop', 2.6, 3.6), 'hop');
      rule('tail', 'tail', pace('tail', 1.8, 2.6), 'tail');
      break;
    case 'sleep':
      rule('head', 'sleep', pace('head', 4.4, 5.6), 'head');
      break;
    case 'think':
      rule('head', 'think', pace('head', 4, 5), 'head');
      rule('look', 'ponder', pace('look', 4.4, 5.6), 'look');
      break;
    case 'worried':
      rule('head', 'bob', pace('head', 3.2, 4.4), 'head');
      rule('look', 'worry', pace('look', 3.4, 4.6), 'look');
      break;
    case 'peek':
      rule('all', 'peek', pace('peek', 6.5, 9), 'peek');
      break;
    default:
      rule('head', 'bob', pace('head', 3.2, 4.6), 'head');
  }
  if (tap) {
    add(targetOf('earL'), 'tapEar 0.9s ease-in-out 1');
    add(targetOf('earR'), 'tapEar 0.9s 0.07s ease-in-out 1');
    if (lidded) add(targetOf('lid'), 'tapBlink 1.1s linear 1');
    if (pose === 'wave') add(targetOf('armR'), 'tapWave 1.6s ease-in-out 1');
    if (pose === 'cheer') {
      add(targetOf('armR'), 'tapCheerR 1.2s ease-in-out 1');
      add(targetOf('armL'), 'tapCheerL 1.2s ease-in-out 1');
    }
  }
  const rules = [...byTarget].map(([target, list]) => `${target}{animation:${list.join(',')}}`);
  return `${rules.join('\n')}\n${KEYFRAMES}\n@media (prefers-reduced-motion:reduce){*{animation:none!important}}`;
}
