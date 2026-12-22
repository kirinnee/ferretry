/**
 * THE EXPECTED VALUES OF EVERY STYLE KIT, one row per style (`integration/style-kits.visual.test.ts` runs them).
 *
 * Owner (turn 4247, item 12): a style is every component, "not just an adjustment to padding"; its background, markdown, spinner,
 * motion and hypermedia are its own; no gradient wash; nothing super-rounded. Each kit therefore FILLS every slot of the component
 * style contract with its own idiom, and each row below says what the real components compute under the real stylesheets, and what
 * the spinner's live animations do at fixed times (a declaration alone would pass with `animation-name: none` injected).
 *
 * A check is `[where, matcher, why?, only?]` (see `style-kits.ts`); `only` limits it to one scheme or one width.
 */
import { expect } from 'bun:test';
import {
  bezier,
  type Check,
  close,
  deep,
  ge,
  gt,
  has,
  is,
  le,
  type MarkRead,
  type Painted,
  px,
  type Read,
  re,
  sameSet,
  sw,
  ms,
  near,
  nre,
  not,
} from './style-kits.ts';

type RC = Check<Read>;
type PC = Check<Painted>;

const FOUR = ['inline', 'inline', 'inline', 'inline'];
const NONE4 = ['none', 'none', 'none', 'none'];
const NUM = (read: Read): { pick: number; alpha: number } => ({
  pick: Number(read.motion.pick),
  alpha: Number(read.hm.alpha),
});
const pick = (read: Read): number => NUM(read).pick;
const alpha = (read: Read): number => NUM(read).alpha;
const grain = (read: Read): number => read.grain.opacity;

/** No gradient on the controls each family counts. */
const noGradient = {
  panelBtnInputBadge: (r: Read): number => r.gradients.panels + r.gradients.btn + r.gradients.input + r.gradients.badge,
  withHeader: (r: Read): number =>
    r.gradients.panels + r.gradients.header + r.gradients.btn + r.gradients.input + r.gradients.badge,
  controls: (r: Read): number =>
    r.gradients.btn + r.gradients.input + r.gradients.composer + r.gradients.badge + r.gradients.choice,
};

/** The body paints no pattern; the style's own tile is the texture layer (texture ON in every contract read). */
const GROUND: RC[] = [
  ['layers0', is('none'), 'the body paints no pattern behind what is read'],
  ['patternDisplay', is('block'), 'texture on: the style pattern layer is drawn'],
];

/* ------------------------------------------------------------------------------------------------------------------------
   THE CONTRACT: what each kit computes (texture on, every cell)
   ------------------------------------------------------------------------------------------------------------------------ */

const GENZ_ANTIPOSH_COMMON: RC[] = [
  ...GROUND,
  // BACKGROUND: the body paints no pattern and no wash; the contract tile is the texture layer's one gradient; the grain is a real, inline layer.
  ['layersGradients', is(0), 'the body paints no gradient'],
  ['patternGradients', is(1), 'the texture is exactly the style contract tile'],
  ['bgRepeat0', is('repeat')],
  [grain, gt(0), 'a grain'],
  [grain, le(0.08), 'a soft grain, never a wash'],
  ['grain.image', sw('url("data:image/svg+xml'), 'the grain is an inline SVG data URI (no request)'],
  ['panel.layers', deep([]), 'a flat panel'],
  [noGradient.controls, is(0)],
  ['gradients.panels', is(0)],
  // RADIUS: a multi-line field, a code block, a menu are capped at 16px.
  ['textareaRadius', le(16)],
  ['menuRadius', le(16)],
  ['pre.radius', le(16)],
  ['panel.shadow', is(true), 'a panel casts its hard shadow'],
];

const SOFT_LIGHT = (c: { mode: string }): string => (c.mode === 'light' ? 'soft-light' : 'normal');

const GENZ: RC[] = [
  ...GENZ_ANTIPOSH_COMMON,
  ['patternImage', re(/radial-gradient\(/u), 'the texture is the style contract dot tile'],
  ['patternSize', is('22px 22px')],
  ['grain.blend', is(SOFT_LIGHT)],
  ['button.radius', ge(20), 'a button is a pill (the capped fully-round radius)'],
  ['field.radius', le(16), 'a field is NOT a pill'],
  ['motion.base', ms(260)],
  ['motion.slow', ms(460)],
  ['motion.ease', has('1.56'), 'a spring that overshoots'],
  ['motion.press', is('3px')],
  ['hm', deep({ shape: 'shaped', edge: 'curve', radius: '14px', stroke: '3px', header: 'band', alpha: '1' })],
  // MARKDOWN: a sticker sheet.
  ['h1.case', is('none')],
  ['h1.rule', is('4px dotted'), 'a dotted accent rule under the h1'],
  ['h1.weight', is('400')],
  ['pre.radius', is('14px')],
  ['pre.shadow', has('4px 4px 0px'), 'a sticker shadow on the code'],
  ['pre.border', is('2px solid')],
  ['quote.left', is('none 0px'), 'no bar: a tinted block'],
  ['quote.bg', is(true)],
  ['quote.radius', is('14px')],
  ['th.case', is('lowercase')],
  ['th.weight', is('800')],
  ['th.bg', is(true)],
  ['td.left', is('solid'), 'a ruled grid'],
  ['link.line', is('none')],
  ['link.bg', is(true), 'a link is a pill highlight'],
  ['link.radius', ge(20)],
  // SPINNER: a sparkle of four fat bars; the ring is hidden; the star turns on a spring.
  ['spinner.ring', is('none')],
  ['spinner.parts', deep(FOUR)],
  ['spinner.sizesWH', sameSet(['2.8pxx13px'])],
  ['spinner.rx', is('1.4px')],
  ['spinner.animation', is('fy-spinner-turn 1.1s cubic-bezier(0.34, 1.56, 0.64, 1)')],
];

const ANTIPOSH: RC[] = [
  ...GENZ_ANTIPOSH_COMMON,
  ['patternImage', re(/conic-gradient\(/u), 'the texture is the style contract grid tile'],
  ['patternSize', is('28px 28px')],
  ['grain.blend', is(SOFT_LIGHT)],
  ['panel.style', is('dashed'), 'a dashed coupon'],
  ['button.style', is('outset'), 'an outset slab'],
  ['field.style', is('inset'), 'a sunken box'],
  ['motion.base', ms(160)],
  ['motion.slow', ms(280)],
  ['motion.ease', is('steps(4, end)'), 'a flipbook: whole steps'],
  ['motion.press', is('3px')],
  [
    r => ({ ...r.hm, alpha: String(Number(r.hm.alpha)) }),
    deep({ shape: 'ink', edge: 'straight', radius: '3px', stroke: '2px', header: 'label', alpha: '0.12' }),
  ],
  // MARKDOWN: a typed zine.
  ['h1.case', is('uppercase')],
  ['h1.rule', is('4px double'), 'a double ink rule under the h1'],
  ['h1.weight', is('800')],
  ['h2.rule', re(/^2px dashed /u), 'a dashed rule under an h2'],
  ['pre.border', is('2px dashed')],
  ['pre.shadow', has('5px 4px 0px'), 'a mis-registered hard shadow'],
  ['quote.left', is('none 0px')],
  ['quote.bg', is(true), 'a highlighted pasted-in note'],
  ['th.case', is('uppercase')],
  ['th.bg', is(true)],
  ['td.left', is('dashed')],
  ['td.bottom', is('dashed')],
  ['link.line', is('underline')],
  ['link.weight', is('700')],
  ['link.bg', is(true), 'a highlighted underline'],
  // SPINNER: a flipbook of four strokes; the ring is hidden; the mark itself does not turn.
  ['spinner.ring', is('none')],
  ['spinner.parts', deep(FOUR)],
  ['spinner.sizesWH', sameSet(['1.8pxx12px'])],
  ['spinner.rx', is('0px')],
  ['spinner.animation', sw('none ')],
];

const LUCID_BRIEFING_COMMON: RC[] = [
  ...GROUND,
  [noGradient.withHeader, is(0), 'no gradient on a panel, header, button, field or badge'],
  ['panelTexture', is('none')],
  // The focus ring is drawn inside the control (a negative offset), so no ancestor can clip it.
  ['focusOffset', re(/^calc\(-1 \* /u)],
  ['pre.radius', re(/^(\d|1[0-6])(\.\d+)?px$/u), 'a code block is at most 16px'],
];

const LUCID: RC[] = [
  ...LUCID_BRIEFING_COMMON,
  // BACKGROUND: a fine horizontal pinstripe, one 4px tile; nothing else is a gradient layer; no grain.
  ['patternImage', re(/linear-gradient\(/u), 'the texture layer is the pinstripe tile'],
  ['patternSize', is('4px 4px')],
  ['tailGradients', deep([])],
  [grain, is(0), 'no grain'],
  // CONTROLS: lit by inset shadows (a bright line, a deeper lower half), never by a gradient.
  ['button.image', is('none')],
  ['button.insets', ge(2), 'a quiet button is lit by at least two inset shadows'],
  [r => r.button.radius - (r.button.height / 2 - 1), ge(0), 'a capsule'],
  ['primary.image', is('none')],
  ['primary.insets', ge(2)],
  ['field.image', is('none')],
  ['field.insets', ge(2), 'a recessed well'],
  // MOTION: springy.
  ['motion.base', ms(240)],
  ['motion.pop', ms(220)],
  ['motion.press', is('1px')],
  [pick, gt(1.05)],
  // HYPERMEDIA slots: shaped, glassy.
  ['hm.shape', is('shaped')],
  ['hm.edge', is('curve')],
  ['hm.header', is('band')],
  ['hm.radius', is('14px')],
  [alpha, close(0.95, 2)],
  // MARKDOWN: a window sheet. A ruled h1; a recessed code well; a tinted quote block (no bar); a striped table; tag links.
  ['h1.rule', is('1px solid')],
  ['h1.weight', is('700')],
  ['pre.radius', is('12px')],
  ['pre.shadow', re(/inset/u), 'a recessed well'],
  ['quote.left', is('none 0px'), 'no side bar'],
  ['quote.bg', is(true), 'a tinted block instead'],
  ['td.leftFull', is('none 0px'), 'rules only, no grid'],
  ['td.bottomFull', is('solid 1px')],
  ['link.bg', is(true), 'a tag behind a link'],
  ['link.line', is('none')],
  ['link.weight', is('600')],
  // SPINNER: the rail (track) stays, the arc goes; a bead and its droplet are the two parts.
  ['spinner.ring', is('inline')],
  ['spinner.arc', is('none')],
  ['spinner.track', is('inline')],
  ['spinner.parts', deep(['inline', 'inline', 'none', 'none'])],
  ['spinner.markAnimation', is('fy-spinner-turn')],
];

const BRIEFING: RC[] = [
  ...LUCID_BRIEFING_COMMON,
  // BACKGROUND: the reference's own page: the palette's soft blue glows at the top and hot-pink glows at the foot (four radial
  // layers). The STYLE adds nothing: no pattern tile, no image, no grain.
  [r => r.layersJoined.match(/radial-gradient\(/gu)?.length, is(4), 'the palette paints its four glows'],
  ['layersJoined', nre(/linear-gradient\(|url\(/u), 'no pinstripe tile, no image'],
  ['patternImage', is('none'), 'the style draws no pattern even with the texture on'],
  ['grain.image', is('none')],
  [grain, is(0), 'no grain'],
  // TYPE: Poppins headings (600) over the Poppins body, no serif.
  ['h1.family', re(/^Poppins/u)],
  ['h1.weight', is('600')],
  // MOTION: calm and eased; nothing presses, nothing pops.
  ['motion.base', ms(320)],
  ['motion.pop', ms(260)],
  ['motion.press', is('0px')],
  [pick, close(1.02, 2)],
  // HYPERMEDIA slots: ink on paper.
  ['hm.shape', is('ink')],
  ['hm.edge', is('straight')],
  ['hm.header', is('label')],
  ['hm.radius', is('2px')],
  ['hm.stroke', is('1px')],
  [alpha, is(0)],
  // MARKDOWN: a written report. No rule under h1; a navy box for code; a pull-quote block (no bar); a ledger under an uppercase header.
  ['h1.rule', is('0px none')],
  ['pre.border', is('1px solid')],
  ['pre.radius', is('4px')],
  ['quote.left', is('none 0px'), 'no side bar'],
  ['quote.bg', is(true)],
  ['td.leftFull', is('none 0px'), 'a ledger: no column rules'],
  ['td.bottomFull', is('solid 1px')],
  ['th.case', is('uppercase')],
  ['link.line', is('underline')],
  ['link.weight', is('600')],
  ['marker', is('square')],
  // SPINNER: the ring is hidden; four lines of text (parts) are written one after another.
  ['spinner.ring', is('none')],
  ['spinner.parts', deep(FOUR)],
  ['spinner.markAnimation', is('none')],
];

const NEO_RAW_COMMON: RC[] = [
  ...GROUND,
  [noGradient.panelBtnInputBadge, is(0), 'no gradient on a panel, button, field or badge'],
  ['panelTexture', is('none')],
  [grain, is(0), 'no grain'],
  // Radius: nothing rounded in either brutalism.
  ['pre.radius', is('0px')],
  ['hm.radius', is('0px')],
  ['hm.stroke', is('2px')],
  // The selected item of the settings nav: a square block in the style's own idiom, never Studio's soft accent pill.
  ['navActive.radius', is('0px'), 'a square selected item'],
  [r => r.navActive.bg !== r.accentSoft, is(true), "not Studio's soft accent fill"],
  ['h1.rule', re(/solid$/u)],
];

const NEO: RC[] = [
  ...NEO_RAW_COMMON,
  // BACKGROUND: a halftone dot field (the contract tile), no wash under it.
  ['patternImage', re(/radial-gradient\(/u), 'the texture is the dot tile'],
  ['layersGradients', is(0)],
  ['patternSize', is('20px 20px')],
  // MOTION: snappy and stepped; a hard 2px press; a big pick.
  ['motion.base', ms(130)],
  ['motion.pop', ms(90)],
  ['motion.press', is('2px')],
  [pick, gt(1.05)],
  // HYPERMEDIA slots: hard blocks.
  ['hm.shape', is('block')],
  ['hm.edge', is('straight')],
  ['hm.header', is('band')],
  [alpha, is(1)],
  // MARKDOWN: a heavy display h1 under a 3px rule; a boxed code frame with the offset shadow; a quote with no bar.
  ['h1.rule', is('3px solid')],
  ['h1.weight', is('900')],
  ['pre.border', is('2px solid')],
  ['pre.shadow', re(/\d+px \d+px 0px/u), 'the hard offset shadow'],
  ['quote.left', is('none 0px'), 'no side bar'],
  ['quote.bg', is(true), 'a tinted block instead'],
  ['td.leftFull', is('solid 2px')],
  ['th.bg', is(true), 'a highlighter header row'],
  ['th.case', is('uppercase')],
  ['link.bg', is(true), 'a marker stroke behind a link'],
  ['link.weight', is('800')],
  ['marker', is('square')],
  // SPINNER: the ring is hidden and the mark does not turn; two parts (shadow + face) hop.
  ['spinner.ring', is('none')],
  ['spinner.parts', deep(['inline', 'inline', 'none', 'none'])],
  ['spinner.markAnimation', is('none')],
  // NAV: the selected item is the family's marker block with its offset shadow.
  [r => r.navActive.bg === r.navSelBg, is(true)],
  ['navActive.shadow', re(/\d+px \d+px 0px/u), 'ruled and casting the hard offset'],
];

const RAW: RC[] = [
  ...NEO_RAW_COMMON,
  // BACKGROUND: the plain page. No pattern (even with the texture on), no wash, no grain.
  ['layersNonNone', deep([])],
  ['patternImage', is('none')],
  // MOTION: nothing eases, nothing pops, nothing travels.
  ['motion.base', ms(0)],
  ['motion.pop', ms(0)],
  ['motion.press', is('0px')],
  [pick, is(1)],
  // HYPERMEDIA slots: outlined ink, no offset (Raw casts no shadow).
  ['hm.shape', is('ink')],
  ['hm.edge', is('orthogonal')],
  ['hm.header', is('label')],
  [alpha, is(0)],
  // MARKDOWN: a ruled mono h1; a ruled box for code with no shadow; an indented quote with no bar; a 2px grid; underlined links.
  ['h1.rule', is('2px solid')],
  ['h1.weight', is('700')],
  ['pre.border', is('2px solid')],
  ['pre.shadow', is('none'), 'no shadow of any kind'],
  ['quote.left', is('none 0px'), 'no side bar'],
  ['quote.bg', is(false), 'plain paper'],
  ['quote.pad', gt(20), 'indented, as on the unstyled web'],
  ['td.leftFull', is('solid 2px')],
  ['th.bg', is(false), 'a plain header row'],
  ['th.case', is('none')],
  ['link.line', is('underline')],
  ['link.bg', is(false)],
  ['marker', is('disc')],
  // SPINNER: outlined square + a corner marker; the whole mark turns in whole quarter-turns.
  ['spinner.ring', is('none')],
  ['spinner.parts', deep(['inline', 'inline', 'none', 'none'])],
  ['spinner.markAnimation', is('fy-spinner-turn')],
  // NAV: the selected item is inverted ink on paper, ruled, with no shadow.
  [r => r.navActive.bg === r.ink.fg, is(true)],
  [r => r.navActive.color === r.ink.bg, is(true)],
  ['navActive.shadow', is('none')],
];

const RETRO_PIXEL_COMMON: RC[] = [
  ...GROUND,
  // BACKGROUND: the contract's own tile is the texture layer; no wash, no grain, no panel texture, no gradient on a control.
  ['patternImage', re(/gradient\(/u), 'the texture is the style contract tile'],
  ['tailGradients', deep([]), 'no wash under it'],
  ['patternSize', is('8px 8px')],
  ['bgRepeat0', is('repeat')],
  [grain, is(0), 'no grain'],
  ['panelTexture', is('none')],
  [noGradient.panelBtnInputBadge, is(0), 'no gradient on a panel, button, field or badge'],
  ['hm.header', is('band')],
];

const RETRO: RC[] = [
  ...RETRO_PIXEL_COMMON,
  ['motion.press', is('1px')],
  ['motion.base', ms(110)],
  ['motion.ease', is('cubic-bezier(0, 0, .2, 1)')],
  ['hm.shape', is('shaped')],
  ['hm.edge', is('straight')],
  ['hm.radius', is('3px')],
  ['hm.stroke', is('1px')],
  ['panelEdge', is('bevel')],
  ['titleBar', is(true), 'the title bar is the one gradient Retro keeps'],
  ['h1.rule', is('2px groove'), 'an etched rule'],
  ['h1.case', is('none')],
  ['pre.border', is('2px inset'), 'a sunken code frame'],
  ['pre.radius', is('2px')],
  ['quote.left', is('double 4px'), 'a double-rule note'],
  ['quote.bg', is(true)],
  ['td.left', is('solid'), 'a full grid table'],
  ['th.weight', is('700')],
  ['link.lineFull', has('underline solid')],
  // SPINNER (the declarations; the motion test reads what the engine is DOING).
  ['spinner.ring', not('none'), 'a ring, drawn in ticks'],
  ['spinner.parts', deep(NONE4)],
  ['spinner.trackDash', not('none')],
  [r => r.spinner.arcDash.split(',').length, is(6), 'three lit ticks and the gap'],
  ['spinner.animation', has('1.2s')],
  ['spinner.animation', has('steps(12')],
];

const PIXEL: RC[] = [
  ...RETRO_PIXEL_COMMON,
  ['motion.press', is('2px')],
  ['motion.base', ms(150)],
  ['motion.ease', is('steps(3, end)')],
  ['hm.shape', is('block')],
  ['hm.edge', is('orthogonal')],
  ['hm.radius', is('0px')],
  ['hm.stroke', is('2px')],
  ['panelEdge', is('offset')],
  ['titleBar', is(false), 'no gradient anywhere on a pixel panel'],
  ['h1.rule', is('4px dashed'), 'a stepped (dashed) rule'],
  ['pre.border', is('2px solid')],
  ['pre.radius', is('0px'), 'a square code frame'],
  ['pre.shadow', not('none'), 'a hard inset shadow'],
  ['quote.left', is('dashed 4px'), 'a dashed block quote'],
  ['quote.bg', is(true)],
  ['td.left', is('solid'), 'a ruled grid table'],
  ['th.weight', is('700')],
  ['link.lineFull', has('underline solid 2px')],
  ['spinner.ring', is('none')],
  ['spinner.parts', deep(FOUR)],
  ['spinner.p1Fill', not('none'), 'four solid blocks'],
  ['spinner.animation', sw('none '), 'the figure does not turn: the blocks chase'],
];

const GLASS_NEUMORPHISM_COMMON: RC[] = [
  // BACKGROUND: no wash under the tile; the grain is a real, inline, painted layer.
  [grain, le(0.08), 'a soft grain, never a wash'],
  ['grain.image', sw('url("data:image/svg+xml'), 'the grain is an inline SVG data URI (no request)'],
  ['layers0', is('none'), 'the body paints no pattern behind what is read'],
  ['layersGradients', is(0), 'the body paints no wash'],
  ['patternDisplay', is('block'), 'texture on: the style pattern layer is drawn'],
  // NO gradient on a control, a field, a badge or a choice card.
  [noGradient.controls, is(0)],
  // HYPERMEDIA slots: both are SHAPED, each its own way.
  ['hm.shape', is('shaped')],
  ['hm.edge', is('curve')],
  ['hm.header', is('band')],
  // RADIUS: a multi-line field, a code block, a menu are capped at 16px.
  ['textareaRadius', le(16)],
  ['menuRadius', le(16)],
  ['pre.radius', le(16)],
];

const GLASS: RC[] = [
  ...GLASS_NEUMORPHISM_COMMON,
  [grain, gt(0), 'a grain'],
  ['patternGradients', is(1), 'the texture is at most the style contract tile (one gradient layer), never a wash'],
  ['patternImage', re(/radial-gradient\(/u), 'the texture is the style contract dot tile'],
  ['patternSize', is('24px 24px')],
  ['bgRepeat0', is('repeat')],
  ['grain.blend', is(SOFT_LIGHT)],
  // FROST: ONE gradient on a panel (the frost highlight, the one the style may keep) and the pane blurs what is behind it.
  [r => r.panel.layers.length, is(1), 'one frost highlight on a panel'],
  [r => r.panel.layers[0], re(/linear-gradient\(/u)],
  ['groupBlur', has('blur(18px)'), 'a group pane blurs the backdrop'],
  ['button.radius', ge(20), 'a glass button is a pill (the capped fully-round radius)'],
  ['button.blur', has('blur(10px)'), 'and a small pane of its own: it blurs what is behind it'],
  ['motion.press', is('1px')],
  ['motion.base', ms(240)],
  ['motion.slow', ms(420)],
  ['hm.radius', is('14px')],
  [alpha, is(0.6)],
  // MARKDOWN: airy and light.
  ['h1.case', is('none')],
  ['h1.rule', is('0px none')],
  [r => Number(r.h1.weight), le(560)],
  ['pre.radius', is('14px'), 'a frosted code pane'],
  ['pre.shadow', not('none'), 'it floats on a soft shadow'],
  ['quote.left', is('none 0px'), 'no bar: a frosted pane'],
  ['quote.bg', is(true)],
  ['quote.radius', is('14px')],
  ['td.left', is('none'), 'soft horizontal rules only'],
  ['td.bottom', is('solid')],
  ['link.line', is('none')],
  ['link.bg', is(true), 'a link is a tinted tag'],
  ['link.weight', is('500')],
  // SPINNER: the ring is hidden; four dots of falling size (round).
  ['spinner.ring', is('none')],
  ['spinner.parts', deep(FOUR)],
  [r => r.spinner.sizesW.map(px), deep([4.2, 3.4, 1.8, 2.6]), 'a comet: each dot smaller than the one before'],
  ['spinner.rx', is('2.1px'), 'round dots'],
  ['spinner.animation', has('1.8s')],
  ['spinner.animation', has('linear')],
];

const NEUMORPHISM: RC[] = [
  ...GLASS_NEUMORPHISM_COMMON,
  [grain, is(0), 'a light clay carries no grain', 'light'],
  [grain, gt(0), 'a grain', 'dark'],
  ['patternGradients', is(0), 'the texture is at most the style contract tile (one gradient layer), never a wash'],
  ['layersNonNone', deep([]), 'no pattern, no wash, no mesh: nothing on the page'],
  ['bgColor', not('rgba(0, 0, 0, 0)'), 'the page IS the one ground the clay is moulded from'],
  ['grain.blend', is('normal')],
  [grain, is(0.04), undefined, 'dark'],
  ['panel.layers', deep([]), 'a raised panel is two shadows, not a sheen'],
  ['gradients.panels', is(0)],
  ['panel.shadow', is(true)],
  ['field.shadow', is(true), 'a field is a well'],
  ['button.radius', ge(20), 'a button is still a pill (the capped fully-round radius)'],
  ['motion.press', is('0px')],
  ['motion.base', ms(340)],
  ['motion.slow', ms(520)],
  ['hm.radius', is('16px')],
  [alpha, is(1)],
  // MARKDOWN: heavy and moulded.
  ['h1.case', is('none')],
  ['h1.rule', is('0px none')],
  ['h1.weight', is('800')],
  ['h2.rule', has('groove'), 'an engraved groove under an h2'],
  ['pre.inset', is(true), 'a code block is a well dug in'],
  ['pre.radius', is('14px')],
  ['quote.left', is('none 0px')],
  ['quote.bg', is(true)],
  ['quote.radius', is('16px')],
  ['td.left', is('none')],
  ['td.bottom', is('groove'), 'rows are engraved'],
  ['th.weight', is('800')],
  ['link.line', is('none')],
  ['link.weight', is('800')],
  ['link.bg', is(true), 'a link is a bead'],
  // SPINNER: a bead on a groove: the ring is drawn, the four parts are not; fat stroke, a short bead.
  ['spinner.ring', not('none')],
  ['spinner.parts', deep(NONE4)],
  ['spinner.stroke', ge(3.4)],
  [r => px(r.spinner.sweep.split(',')[0] as string), le(9)],
  ['spinner.animation', has('1.4s')],
  ['spinner.animation', has('cubic-bezier(0.65, 0, 0.35, 1)')],
];

const SWISS_EXAGGERATED_COMMON: RC[] = [
  ...GROUND,
  ['patternImage', re(/gradient\(/u), 'the texture is the style contract tile'],
  ['tailGradients', deep([]), 'no wash under it'],
  [grain, is(0), 'no grain'],
  ['panelTexture', is('none')],
  [noGradient.panelBtnInputBadge, is(0), 'no gradient on a panel, button, field or badge'],
  // HYPERMEDIA slots.
  ['hm.shape', is('flat')],
  ['hm.edge', is('straight')],
  ['hm.radius', is('0px')],
  ['hm.alpha', is('0')],
  // THE OWNER'S "TOO LARGE" LINE: display <= 3.25rem at both widths.
  ['displayRem', le(3.25), 'the display text is no larger than 3.25rem'],
  ['pre.radius', is('0px'), 'a square code block'],
  // SPINNER (the ring is hidden for both; the parts differ).
  ['spinner.ring', is('none')],
];

const SWISS: RC[] = [
  ...SWISS_EXAGGERATED_COMMON,
  ['patternSize', is('24px 24px')],
  ['hm.stroke', is('2px')],
  ['hm.header', is('band')],
  ['motion.base', ms(90)],
  ['motion.pop', ms(50), 'a blink'],
  ['motion.pick', is('1'), 'no pop'],
  ['h1.rule', is('3px solid'), 'a heavy ink rule under the title'],
  ['h1.weight', is('700')],
  ['h2.rule', re(/^1px solid /u), 'a hairline under a section'],
  ['pre.shadow', not('none'), 'the heavy rule across the top of a code block'],
  ['quote.left', is('none 0px'), 'no bar: a flat tinted block'],
  ['quote.bg', is(true), 'a flat block of the surface step'],
  ['quote.italic', is('normal')],
  ['quote.pad', gt(14)],
  ['th.case', is('uppercase')],
  ['th.weight', is('700')],
  ['td.left', is('none'), 'rules only'],
  ['td.bottom', is('solid')],
  ['link.lineStyle', is('underline solid')],
  ['link.weight', is('700')],
  ['spinner.parts', deep(['inline', 'inline', 'inline', 'none'])],
];

const EXAGGERATED: RC[] = [
  ...SWISS_EXAGGERATED_COMMON,
  ['patternSize', is('128px 128px')],
  ['hm.stroke', is('1px')],
  ['hm.header', is('none')],
  ['motion.base', ms(360), 'a long calm ease'],
  ['motion.pop', ms(420)],
  ['motion.pick', is('1')],
  ['prosePx', ge(16), 'prose is 1rem to 1.1rem'],
  ['prosePx', le(17.6)],
  ['h1.rule', is('0px none'), 'no rule under the title'],
  ['h1.weight', is('200'), 'a hair-thin title'],
  ['h1.size', gt(30), 'the title is the big one'],
  ['h2.rule', re(/^1px solid /u), 'one quiet hairline under a section'],
  ['pre.shadow', is('none'), 'a plain ruled frame'],
  ['quote.left', is('none 0px')],
  ['quote.italic', is('italic'), 'a light italic quote'],
  ['th.case', is('none')],
  ['td.left', is('none')],
  ['td.bottom', is('solid')],
  ['link.weight', is('400')],
  ['spinner.parts', deep(['none', 'inline', 'inline', 'none'])],
];
// Swiss paints a 24px tile and Exaggerated one 128px tile; both grow no grain. (patternSize is each row's own.)

const MISSION_HUD_COMMON: RC[] = [
  ...GROUND,
  // BACKGROUND: the contract's own tile is the texture layer; no wash, no grain, no panel texture, no gradient on a control.
  ['patternImage', re(/gradient\(/u), 'the texture is the style contract tile'],
  ['tailGradients', deep([]), 'no wash under it'],
  ['bgRepeat0', is('repeat')],
  [grain, is(0), 'no grain'],
  ['panelTexture', is('none')],
  [noGradient.panelBtnInputBadge, is(0), 'no gradient on a panel, button, field or badge'],
  ['hm.shape', is('flat')],
  // MARKDOWN.
  ['h1.case', is('uppercase')],
  ['h1.rule', is('1px solid')],
  ['th.case', is('uppercase')],
  ['link.weight', is('600')],
];

const MISSION: RC[] = [
  ...MISSION_HUD_COMMON,
  ['patternSize', is('32px 32px')],
  ['motion.press', is('0px')],
  ['motion.base', ms(120)],
  ['hm.edge', is('orthogonal')],
  ['link.lineStyle', is('underline dotted')],
  ['pre.radius', is('0px'), 'a square code frame'],
  ['pre.shadow', not('none'), 'a registered double-line frame'],
  ['quote.left', is('dashed 1px'), 'a dashed dimension line'],
  ['td.left', is('solid'), 'a full grid table'],
  // SPINNER: four turning corner brackets: the ring is hidden, all four parts shown as outlines, in whole eighth-turns.
  ['spinner.ring', is('none')],
  ['spinner.parts', deep(FOUR)],
  ['spinner.p1Fill', is('none')],
  ['spinner.p1Dash', not('none')],
  ['spinner.animation', has('2.4s')],
  ['spinner.animation', has('steps(8')],
];

const HUD: RC[] = [
  ...MISSION_HUD_COMMON,
  ['patternSize', is('3px 3px')],
  ['motion.press', is('1px')],
  ['motion.base', ms(160)],
  ['hm.edge', is('straight')],
  ['link.lineStyle', is('none solid')],
  ['pre.radius', is('2px')],
  ['pre.shadow', not('none'), 'a glowing code frame'],
  ['quote.left', is('none 0px'), 'no bar: a tinted panel'],
  ['quote.bg', is(true)],
  ['td.left', is('none'), 'lit horizontal rules only'],
  ['td.bottom', is('solid')],
  ['link.bg', is(true), 'links are tags'],
  // SPINNER: a radar: the ring (bezel of ticks + sweeping arc) and ONE part, the centre ping.
  ['spinner.ring', not('none')],
  ['spinner.parts', deep(['inline', 'none', 'none', 'none'])],
  ['spinner.animation', has('1.4s')],
  ['spinner.animation', has('linear')],
];

export const KIT_STYLES = [
  'genz',
  'antiposh',
  'lucid',
  'briefing',
  'neo',
  'raw',
  'retro',
  'pixel',
  'glass',
  'neumorphism',
  'swiss',
  'exaggerated',
  'mission',
  'hud',
] as const;
export type KitStyle = (typeof KIT_STYLES)[number];

export const CONTRACT: Readonly<Record<KitStyle, readonly RC[]>> = {
  genz: GENZ,
  antiposh: ANTIPOSH,
  lucid: LUCID,
  briefing: BRIEFING,
  neo: NEO,
  raw: RAW,
  retro: RETRO,
  pixel: PIXEL,
  glass: GLASS,
  neumorphism: NEUMORPHISM,
  swiss: SWISS,
  exaggerated: EXAGGERATED,
  mission: MISSION,
  hud: HUD,
};

/* ------------------------------------------------------------------------------------------------------------------------
   PAINT: the surface is really PAINTED, not only declared (a screenshot of the page's corner, cover and glyphs taken off)
   ------------------------------------------------------------------------------------------------------------------------ */

export interface PaintRow {
  readonly size: number;
  readonly checks: readonly PC[];
}

/** Dots or lines on a ground under fine grain: more than one level, each a quiet step from the ground, never a wash. */
const levelsPaint = (top: number, size = 96): PaintRow => ({
  size,
  checks: [
    ['distinct', ge(3), 'more than one level: a texture on a ground'],
    ['spanHL', ge(2)],
    ['spanHL', le(top), 'a quiet step, never a wash'],
  ],
});

const GROUND_AND_INK: PC[] = [
  ['distinct', ge(2), 'the corner holds more than one level: ink on a ground'],
  // Three channels summed: at least 6 (about 2 of 255 each) and at most 120 (about 40 each).
  ['spanGround', ge(6)],
  ['spanGround', le(120)],
];

export const PAINT: Readonly<Record<KitStyle, PaintRow>> = {
  genz: levelsPaint(400),
  antiposh: levelsPaint(400),
  glass: levelsPaint(180),
  // A light clay is one plain ground (its texture is its shadows): the corner is a single level.
  neumorphism: {
    size: 96,
    checks: [
      ['distinct', is(1), 'one plain ground', 'light'],
      ['distinct', ge(3), 'more than one level: a texture on a ground', 'dark'],
      ['spanHL', ge(2), undefined, 'dark'],
      ['spanHL', le(180), undefined, 'dark'],
    ],
  },
  lucid: {
    size: 100,
    checks: [
      [r => r.onLine.length, is(1), 'every 4th row paints one level'],
      [r => r.offLine.length, is(1), 'and the rows between paint another'],
      [r => r.onLine[0] !== r.offLine[0], is(true), 'a visible stripe'],
      [r => Math.abs((r.onLine[0] as number) - (r.offLine[0] as number)), le(150)],
    ],
  },
  briefing: {
    size: 100,
    checks: [
      ['distinct', le(12), 'a soft glow: a handful of smooth levels, not grain'],
      ['maxJump', le(4), 'no stripe, no grain: neighbours differ by dither only'],
    ],
  },
  neo: {
    size: 100,
    checks: [
      ['distinct', ge(2), 'dots on a ground'],
      ['step', ge(6), 'a visible but quiet dot'],
      ['step', le(150)],
      [r => new Set(r.centres).size, is(1), 'every dot centre paints the same level (period 20px)'],
    ],
  },
  raw: { size: 100, checks: [['distinct', is(1), 'a flat page: one level']] },
  retro: {
    size: 96,
    checks: [
      ...GROUND_AND_INK,
      ['emptyCell', is(false), 'every 8px cell carries a dot'],
      ['latticeCells', is(1), 'one lattice: every cell identical'],
    ],
  },
  pixel: {
    size: 96,
    checks: [
      ...GROUND_AND_INK,
      [r => r.columns.length, is(12), '12 rules across 96px (one per 8px)'],
      [
        r => r.columns.map(column => column - (r.columns[0] ?? 0)),
        deep(Array.from({ length: 12 }, (_, index) => index * 8)),
        'rules 8px apart',
      ],
    ],
  },
  swiss: {
    size: 160,
    checks: [
      ['distinct', ge(2), 'lines or dots on a ground'],
      ['spanHL', ge(6)],
      ['spanHL', le(150)],
      // A baseline every 24px, so 160px holds 6 rules (each is 2 row changes: on, off).
      ['changes', ge(10)],
    ],
  },
  exaggerated: {
    size: 160,
    checks: [
      ['distinct', ge(2), 'lines or dots on a ground'],
      ['spanHL', ge(6)],
      ['spanHL', le(150)],
      // One small dot only.
      ['changes', le(12)],
    ],
  },
  mission: {
    size: 96,
    checks: [
      ['distinctRows', ge(2), 'the corner holds more than one level: lines on a ground'],
      ['spanColumn', ge(6)],
      ['spanColumn', le(120)],
    ],
  },
  hud: {
    size: 96,
    checks: [
      ['distinctRows', ge(2), 'the corner holds more than one level: lines on a ground'],
      ['spanColumn', ge(6)],
      ['spanColumn', le(120)],
    ],
  },
};

/* ------------------------------------------------------------------------------------------------------------------------
   MOTION: the spinners are really moving (live animations and phase, not declarations)
   ------------------------------------------------------------------------------------------------------------------------ */

const running = (read: MarkRead, target: string): MarkRead['active'][number] | undefined =>
  read.active.find(animation => animation.target === target);
const parts = (read: MarkRead): MarkRead['active'] => read.active.filter(animation => animation.target !== 'mark');
const marks = (read: MarkRead): MarkRead['active'] => read.active.filter(animation => animation.target === 'mark');

// GEN Z: the star turns 360deg over 1100ms on cubic-bezier(.34, 1.56, .64, 1) (it overshoots, so the angle passes 360 and settles);
// each ray shrinks and fades 1 -> .3 over 1100ms, a quarter-beat behind the one before (negative delays: p1 0, p4 -275, p2 -550, p3 -825).
const GENZ_TIMES = [100, 275, 550, 900, 1_050] as const;
const GENZ_DELAY = { p1: 0, p4: -275, p2: -550, p3: -825 } as const;
const sparkle = (time: number, delay: number): number => 1 - 0.7 * (((time - delay) % 1_100) / 1_100);
const expectGenzSparkling = (read: MarkRead): void => {
  expect(marks(read).length, 'the star is one turning animation').toBe(1);
  expect(marks(read)[0]).toMatchObject({
    name: 'fy-spinner-turn',
    state: 'running',
    duration: 1_100,
    iterations: 'Infinity',
  });
  expect(
    parts(read)
      .map(animation => `${animation.target}:${animation.delay}`)
      .sort(),
  ).toEqual(['p1:0', 'p2:-550', 'p3:-825', 'p4:-275'].sort());
  for (const animation of parts(read))
    expect(animation).toMatchObject({
      name: 'fy-genz-sparkle',
      state: 'running',
      duration: 1_100,
      iterations: 'Infinity',
    });
  for (const [index, time] of GENZ_TIMES.entries()) {
    const sprung = bezier(0.34, 1.56, 0.64, 1, time / 1_100) * 360;
    near(read.angle[index], ((sprung % 360) + 360) % 360, 0);
  }
  // The spring overshoots: late in the turn the star is past a full turn (reads as a small positive angle), not still short of one.
  expect(read.angle[4] as number, 'overshoot: past 360 by a little').toBeLessThan(20);
  for (const [part, delay] of Object.entries(GENZ_DELAY))
    for (const [index, time] of GENZ_TIMES.entries()) near(read.opacity[part]?.[index], sparkle(time, delay), 2);
  // At one instant the four rays are at four different brightnesses, not in unison.
  for (const index of [0, 1, 2])
    expect(new Set(['p1', 'p2', 'p3', 'p4'].map(part => read.opacity[part]?.[index]?.toFixed(2))).size).toBe(4);
};

// ANTI-POSH: the mark does not turn; four bars are drawn ONE AT A TIME, a quarter of 800ms each, in whole steps
// (negative delays: p1 0, p2 -600, p3 -400, p4 -200); at each sample exactly one bar is on, in the order p1 p2 p3 p4 p1.
const POSH_TIMES = [50, 250, 450, 650, 850] as const;
const POSH_ORDER = ['p1', 'p2', 'p3', 'p4', 'p1'] as const;
const expectPoshFlipping = (read: MarkRead): void => {
  expect(marks(read), 'the mark itself does not turn').toEqual([]);
  expect(read.active.map(animation => `${animation.target}:${animation.delay}`).sort()).toEqual(
    ['p1:0', 'p2:-600', 'p3:-400', 'p4:-200'].sort(),
  );
  for (const animation of read.active)
    expect(animation).toMatchObject({
      name: 'fy-antiposh-flip',
      state: 'running',
      duration: 800,
      iterations: 'Infinity',
    });
  for (const [index, on] of POSH_ORDER.entries())
    for (const part of ['p1', 'p2', 'p3', 'p4'])
      expect(read.opacity[part]?.[index], `at ${POSH_TIMES[index]}ms only ${on} is drawn (${part})`).toBe(
        part === on ? 1 : 0,
      );
};

// LUCID: the whole mark turns once in 1200ms on `ease-in-out` (cubic-bezier(.42,0,.58,1), symmetric: half the time is half the turn),
// and the bead squashes 1 -> 1.35 -> 1 over the same 1200ms.
const LUCID_TIMES = [0, 300, 600, 900] as const;
const expectLucidRolling = (read: MarkRead): void => {
  expect(marks(read).length, 'the mark runs one turning animation').toBe(1);
  expect(marks(read)[0]).toMatchObject({
    name: 'fy-spinner-turn',
    state: 'running',
    delay: 0,
    duration: 1_200,
    iterations: 'Infinity',
  });
  const bead = read.active.filter(animation => animation.target === 'p1');
  expect(bead.length, 'the bead squashes').toBe(1);
  expect(bead[0], 'the base stagger delay is reset, so the bead starts with the mark').toMatchObject({
    name: 'fy-lucid-bead',
    state: 'running',
    delay: 0,
    duration: 1_200,
    iterations: 'Infinity',
  });
  expect(
    read.active.filter(animation => animation.target !== 'mark' && animation.target !== 'p1'),
    'the droplet rides the mark: it animates nothing of its own',
  ).toEqual([]);
  near(read.angle[0], 0, 0);
  // ease-in-out at a quarter of the time is ~0.129 of the turn (46.5deg), at half time exactly half, at three quarters ~0.871 (313.5deg).
  expect(read.angle[1] ?? Number.NaN).toBeGreaterThan(40);
  expect(read.angle[1] ?? Number.NaN).toBeLessThan(55);
  near(read.angle[2], 180, 0);
  expect(read.angle[3] ?? Number.NaN).toBeGreaterThan(305);
  expect(read.angle[3] ?? Number.NaN).toBeLessThan(320);
  for (const [index, want] of [1, 1.175, 1.35, 1.175].entries()) near(read.xf.p1?.[index]?.[0], want, 2);
};

// BRIEFING: four lines are written (scaleX 0 -> 1 over the first 45% of 1600ms, held to 85%, faded to 0 by 100%), each starting
// 20% of the turn after the one above it (320ms steps).
const BRIEF_TIMES = [160, 480, 800, 1_200, 1_500] as const;
const BRIEF_SCALE = {
  p1: [2 / 9, 6 / 9, 1, 1, 1],
  p2: [0, 2 / 9, 6 / 9, 1, 1],
  p3: [0, 0, 2 / 9, 7 / 9, 1],
  p4: [0, 0, 0, 3 / 9, 0.75],
} as const;
const BRIEF_OPACITY = {
  p1: [1, 1, 1, 1, 0.4167],
  p2: [1, 1, 1, 1, 1],
  p3: [1, 1, 1, 1, 1],
  p4: [1, 1, 1, 1, 1],
} as const;
const expectBriefingWriting = (read: MarkRead): void => {
  expect(marks(read), 'the mark itself does not turn').toEqual([]);
  expect(
    parts(read)
      .map(animation => animation.target)
      .sort(),
  ).toEqual(['p1', 'p2', 'p3', 'p4']);
  for (const [index, animation] of [...parts(read)].sort((a, b) => a.target.localeCompare(b.target)).entries()) {
    expect(animation, `${animation.target}: running, one 1600ms loop`).toMatchObject({
      name: 'fy-brief-write',
      state: 'running',
      duration: 1_600,
      iterations: 'Infinity',
    });
    // The stagger is restated (the base shorthand resets it): line N starts (N-1) x 320ms in.
    expect(animation.delay, `${animation.target}: line ${index + 1} starts ${index * 320}ms in`).toBeCloseTo(
      index * 320,
      3,
    );
  }
  for (const part of ['p1', 'p2', 'p3', 'p4'] as const)
    for (const [index, want] of BRIEF_SCALE[part].entries()) {
      near(read.xf[part]?.[index]?.[0], want, 2);
      near(read.opacity[part]?.[index], BRIEF_OPACITY[part][index] ?? 1, 2);
    }
};

// NEO: the square hops 4 units up and back over 800ms in whole steps of 1 unit. Height at t:
// t < 400 -> -floor(t / 100); t >= 400 -> -4 + floor((t - 400) / 100). The shadow and the face move as one (delay 0 each).
const NEO_TIMES = [50, 150, 350, 450, 650, 750] as const;
const NEO_LIFT = [0, -1, -3, -4, -2, -1] as const;
const expectNeoHopping = (read: MarkRead): void => {
  expect(marks(read), 'the mark itself does not turn').toEqual([]);
  expect(
    parts(read)
      .map(animation => animation.target)
      .sort(),
    'the shadow and the face animate (the other two parts are not drawn)',
  ).toEqual(['p1', 'p2']);
  for (const animation of parts(read))
    expect(
      animation,
      `${animation.target}: the base stagger delay is reset, so shadow and face move as one`,
    ).toMatchObject({
      name: 'fy-neo-hop',
      state: 'running',
      delay: 0,
      duration: 800,
      iterations: 'Infinity',
    });
  for (const [index, lift] of NEO_LIFT.entries()) {
    near(read.xf.p1?.[index]?.[3], lift, 1);
    near(read.xf.p2?.[index]?.[3], lift, 1);
  }
};

// RAW: the whole mark turns a quarter at every 300ms of its 1200ms turn (`steps(4, end)`): 0, 0, 90, 180, 270, 270 at these times.
const RAW_TIMES = [100, 290, 310, 610, 910, 1_190] as const;
const RAW_ANGLE = [0, 0, 90, 180, 270, 270] as const;
const expectRawJumping = (read: MarkRead): void => {
  expect(marks(read).length, 'the mark runs one animation').toBe(1);
  expect(marks(read)[0]).toMatchObject({
    name: 'fy-spinner-turn',
    state: 'running',
    duration: 1_200,
    iterations: 'Infinity',
  });
  expect(parts(read), 'the box and its marker run no animation of their own: the whole figure jumps').toEqual([]);
  for (const [index, degrees] of RAW_ANGLE.entries()) near(read.angle[index], degrees, 0);
};

// RETRO: the ring turns in whole twelfths (30deg every 100ms of the 1200ms turn): one tick at a time, never a smooth turn.
const RETRO_TIMES = [50, 150, 450, 1_150] as const;
const expectRetroStepping = (read: MarkRead): void => {
  expect(marks(read).length, 'the mark runs one animation').toBe(1);
  expect(marks(read)[0]).toMatchObject({
    name: 'fy-spinner-turn',
    state: 'running',
    duration: 1_200,
    iterations: 'Infinity',
  });
  expect(parts(read), 'the ticks run no animation of their own: the ring moves').toEqual([]);
  // Held at 0deg for the first 100ms, then 30deg per step. A smooth turn would read 15, 45, 135, 345.
  for (const [index, degrees] of [0, 30, 120, 330].entries()) near(read.angle[index], degrees, 0);
};

// PIXEL: four blocks light in turn, clockwise (p1, p2, p4, p3), a quarter turn of the 1000ms cycle apart. The figure itself does not turn.
const PIXEL_TIMES = [100, 350, 600, 850, 1_100] as const;
const PIXEL_LIT = ['p1', 'p2', 'p4', 'p3', 'p1'] as const;
const expectPixelChasing = (read: MarkRead): void => {
  expect(marks(read), 'the figure does not turn').toEqual([]);
  expect(
    parts(read)
      .map(animation => animation.target)
      .sort(),
    'all four blocks animate',
  ).toEqual(['p1', 'p2', 'p3', 'p4']);
  for (const animation of parts(read))
    expect(animation, `${animation.target} runs the chase`).toMatchObject({
      name: 'fy-pixel-chase',
      state: 'running',
      duration: 1_000,
      iterations: 'Infinity',
    });
  expect(
    ['p1', 'p2', 'p4', 'p3'].map(target => running(read, target)?.delay),
    'staggered a quarter turn apart, clockwise',
  ).toEqual([0, 250, 500, 750]);
  // Exactly one block is lit at each sample, and it is the one whose quarter it is; the rest are held dim, in whole frames.
  for (const [index, lit] of PIXEL_LIT.entries())
    for (const part of ['p1', 'p2', 'p3', 'p4']) near(read.opacity[part]?.[index], part === lit ? 1 : 0.25, 2);
};

// GLASS: the whole figure turns at a steady rate (360deg / 1800ms); each dot breathes 1 -> .25 over 1800ms, a quarter-turn apart.
const GLASS_TIMES = [1_400, 1_600, 2_000, 3_300] as const;
const GLASS_DELAY = { p1: 0, p2: 450, p4: 900, p3: 1_350 } as const;
const breathe = (time: number, delay: number): number =>
  time < delay ? 0.25 : 1 - 0.75 * (((time - delay) % 1_800) / 1_800);
const expectGlassOrbiting = (read: MarkRead): void => {
  expect(marks(read).length, 'the orbit is one turning animation').toBe(1);
  expect(marks(read)[0]).toMatchObject({
    name: 'fy-spinner-turn',
    state: 'running',
    duration: 1_800,
    iterations: 'Infinity',
  });
  expect(
    parts(read)
      .map(animation => `${animation.target}:${animation.delay}`)
      .sort(),
  ).toEqual(['p1:0', 'p2:450', 'p3:1350', 'p4:900'].sort());
  for (const animation of parts(read))
    expect(animation).toMatchObject({
      name: 'fy-spinner-part',
      state: 'running',
      duration: 1_800,
      iterations: 'Infinity',
    });
  for (const [index, time] of GLASS_TIMES.entries()) near(read.angle[index], ((time % 1_800) / 1_800) * 360, 0);
  // Each dot's opacity at each fixed time is a phase of the same sawtooth, a quarter-turn behind the one before.
  for (const [part, delay] of Object.entries(GLASS_DELAY))
    for (const [index, time] of GLASS_TIMES.entries()) near(read.opacity[part]?.[index], breathe(time, delay), 2);
  // ... which means at one instant the four are at four different brightnesses (a comet's tail), not in unison.
  for (const index of [0, 1, 2])
    expect(new Set(['p1', 'p2', 'p3', 'p4'].map(part => read.opacity[part]?.[index]?.toFixed(2))).size).toBe(4);
};

// NEUMORPHISM: the bead rolls round its groove on an ease-in-out (cubic-bezier(.65, 0, .35, 1)) turn of 1400ms: slow, quick, slow.
const NEUMORPHISM_TIMES = [175, 350, 700, 1_050, 1_225] as const;
const expectNeumorphismRolling = (read: MarkRead): void => {
  expect(marks(read).length, 'the bead is one turning animation').toBe(1);
  expect(marks(read)[0]).toMatchObject({
    name: 'fy-spinner-turn',
    state: 'running',
    duration: 1_400,
    iterations: 'Infinity',
  });
  expect(parts(read), 'no part of its own: the ring is the groove and the arc the bead').toEqual([]);
  // Symmetric ease-in-out: exactly half a turn at half time; a LINEAR turn would read 45, 90, 180, 270, 315.
  near(read.angle[2], 180, 0);
  expect(read.angle[0] as number, 'slow to leave').toBeLessThan(25);
  expect(read.angle[1] as number, 'still under a quarter-turn a quarter of the way in').toBeLessThan(80);
  expect(read.angle[3] as number, 'over three quarters by three quarters of the way').toBeGreaterThan(280);
  expect(read.angle[4] as number, 'slow to arrive').toBeGreaterThan(335);
  for (let index = 1; index < read.angle.length; index += 1)
    expect(read.angle[index] as number).toBeGreaterThan(read.angle[index - 1] as number);
};

// SWISS: ONE BAR SWEEPING a hairline. Part 1 is the leading bar (5 x 2 units); it slides 9 units, left to right, in 1100ms, linear.
// Part 3 is the trailing bar, the same sweep 12% of a turn (132ms) behind, held at its start until then. Part 2 is the hairline it runs on.
const SWISS_TIMES = [0, 275, 550, 825] as const;
const expectSwissSweeping = (read: MarkRead): void => {
  expect(marks(read), 'the mark itself does not turn').toEqual([]);
  expect(read.active.map(animation => `${animation.target}:${animation.name}`).sort()).toEqual([
    'p1:fy-swiss-lead',
    'p3:fy-swiss-trail',
  ]);
  for (const target of ['p1', 'p3'])
    expect(running(read, target)).toMatchObject({ state: 'running', duration: 1_100, iterations: 'Infinity' });
  // The stagger: the trailer starts 132ms after the leader (the shorthand on a part resets delay: the style restates it).
  expect(running(read, 'p1')?.delay).toBe(0);
  near(running(read, 'p3')?.delay, 132, 0);
  // Phase: tx = 9 * t / 1100 for the leader; the trailer is at its start until 132ms, then the same line shifted.
  for (const [index, time] of SWISS_TIMES.entries()) {
    near(read.xf.p1?.[index]?.[2], (9 * time) / 1_100, 1);
    near(read.xf.p3?.[index]?.[2], (9 * Math.max(0, time - 132)) / 1_100, 1);
    // A bar, not a square: 5 wide, 2 tall (the 6-unit part scaled to 0.8333 x 0.3333).
    near(read.xf.p1?.[index]?.[0], 5 / 6, 3);
    near(read.xf.p1?.[index]?.[1], 2 / 6, 3);
  }
};

// EXAGGERATED: a solid square BREATHING (scale .3 -> 1 -> .3 over 3200ms) inside a hairline that RIPPLES outward (scale .4 -> 2.3, fading,
// the same 3200ms, a half turn behind: delay 1600ms).
const EXAGGERATED_TIMES = [0, 1_600, 3_200] as const;
const expectExaggeratedBreathing = (read: MarkRead): void => {
  expect(marks(read), 'the mark itself does not turn').toEqual([]);
  expect(read.active.map(animation => `${animation.target}:${animation.name}`).sort()).toEqual([
    'p2:fy-exaggerated-breathe',
    'p3:fy-exaggerated-ripple',
  ]);
  for (const one of read.active)
    expect(one).toMatchObject({ state: 'running', duration: 3_200, iterations: 'Infinity' });
  // The stagger: the ripple starts half a turn after the breath.
  expect(running(read, 'p2')?.delay).toBe(0);
  expect(running(read, 'p3')?.delay).toBe(1_600);
  // The breath: .3 at the start, 1 at half a turn, .3 again at the end of the turn (the next turn begins).
  near(read.xf.p2?.[0]?.[0], 0.3, 2);
  near(read.xf.p2?.[1]?.[0], 1, 2);
  near(read.xf.p2?.[2]?.[0], 0.3, 2);
  // The ripple: held at its start (.4, .9 opaque) through its delay, then half way across (1.35, .45) a half turn after that.
  near(read.xf.p3?.[0]?.[0], 0.4, 2);
  near(read.xf.p3?.[1]?.[0], 0.4, 2);
  near(read.xf.p3?.[2]?.[0], 1.35, 2);
  near(read.opacity.p3?.[0], 0.9, 2);
  near(read.opacity.p3?.[1], 0.9, 2);
  near(read.opacity.p3?.[2], 0.45, 2);
};

// MISSION: the whole figure turns in whole eighth-turns (45deg every 300ms of the 2400ms turn); the brackets stay at full ink.
const MISSION_TIMES = [100, 290, 310, 760, 1_250, 2_390] as const;
const expectMissionTurning = (read: MarkRead): void => {
  expect(marks(read).length, 'the mark runs one animation').toBe(1);
  expect(marks(read)[0]).toMatchObject({
    name: 'fy-spinner-turn',
    state: 'running',
    duration: 2_400,
    iterations: 'Infinity',
  });
  expect(parts(read), 'the four brackets run no animation of their own: the figure moves, not the opacity').toEqual([]);
  // Whole eighth-turns: held at 0deg until the first 300ms step, then 45deg per step. A smooth turn would read 4, 44, 46, ...
  for (const [index, degrees] of [0, 0, 45, 90, 180, 315].entries()) near(read.angle[index], degrees, 0);
  for (const part of ['p1', 'p2', 'p3', 'p4'])
    expect(read.opacity[part], `${part} stays at full ink`).toEqual(MISSION_TIMES.map(() => 1));
};

// HUD: the bezel and its sweep turn at a steady rate (360deg / 1400ms); the centre ping steps through four opacities.
const HUD_TIMES = [100, 400, 750, 1_100] as const;
const expectHudSweeping = (read: MarkRead): void => {
  expect(marks(read).length, 'the sweep is one animation').toBe(1);
  expect(marks(read)[0]).toMatchObject({
    name: 'fy-spinner-turn',
    state: 'running',
    duration: 1_400,
    iterations: 'Infinity',
  });
  expect(
    parts(read).map(animation => animation.target),
    'only the centre ping animates (the other three parts are hidden, so their staggered delays are never drawn)',
  ).toEqual(['p1']);
  expect(parts(read)[0]).toMatchObject({
    name: 'fy-spinner-part',
    state: 'running',
    delay: 0,
    duration: 1_400,
    iterations: 'Infinity',
  });
  // Linear: the sweep covers 360deg / 1400ms.
  for (const [index, time] of HUD_TIMES.entries()) near(read.angle[index], (time / 1_400) * 360, 0);
  // The ping: opacity 1 -> .25 in four whole steps over 1400ms (steps(4, end)).
  for (const [index, opacity] of [1, 0.8125, 0.625, 0.4375].entries()) near(read.opacity.p1?.[index], opacity, 2);
};

/** What the reduced-motion mark must be: the mark pulses in place (a single pulse animation) and nothing else moves. */
export interface Pulse {
  readonly times: readonly number[];
  /** The mark's own opacity at each time (1, .72, 1: 0% -> 50% -> 100% of the 1600ms pulse). */
  readonly opacity: readonly number[];
  readonly display?: readonly string[];
  /** The parts that must stay at rest, and which of their readings. */
  readonly parts?: {
    readonly names: readonly string[];
    readonly opacity?: boolean;
    readonly scale?: boolean;
    readonly lift?: boolean;
  };
  /** The arc is a full ring (`100px, 0px`) under reduced motion. */
  readonly fullRing?: boolean;
  /** The hidden ring is not what pulses: a bracket is drawn in ink. */
  readonly bracket?: boolean;
  readonly why: string;
}

export const expectPulse = (read: MarkRead, pulse: Pulse): void => {
  if (pulse.display !== undefined) expect(read.display, 'the parts stay drawn').toEqual(pulse.display);
  expect(read.active.map(animation => `${animation.target}:${animation.name}`)).toEqual(['mark:fy-spinner-pulse']);
  expect(read.active[0]).toMatchObject({ target: 'mark', state: 'running', duration: 1_600 });
  for (const [index, want] of pulse.opacity.entries()) near(read.markOpacity[index], want, 2);
  for (const part of pulse.parts?.names ?? []) {
    if (pulse.parts?.opacity === true)
      expect(read.opacity[part], `${part} stays drawn`).toEqual(pulse.times.map(() => 1));
    if (pulse.parts?.scale === true)
      expect(
        read.xf[part]?.map(m => m[0]),
        `${part} stays at rest`,
      ).toEqual(pulse.times.map(() => 1));
    if (pulse.parts?.lift === true)
      expect(
        read.xf[part]?.map(m => m[3]),
        `${part} stays at rest`,
      ).toEqual(pulse.times.map(() => 0));
  }
};

export interface MotionRow {
  readonly times: readonly number[];
  readonly display: readonly string[];
  readonly check: (read: MarkRead) => void;
  readonly why: string;
  /** What else the live read must show (geometry of the parts). */
  readonly geometry?: (live: MarkRead) => void;
  readonly pulse?: Pulse;
}

const REDUCED = [0, 800, 1_600] as const;
const PULSE = [1, 0.72, 1] as const;

export const MOTION: Readonly<Record<KitStyle, MotionRow>> = {
  genz: {
    times: GENZ_TIMES,
    display: FOUR,
    check: expectGenzSparkling,
    why: 'a star turning on a spring, its four rays twinkling a quarter-beat apart',
    pulse: {
      times: REDUCED,
      opacity: PULSE,
      display: FOUR,
      parts: { names: ['p1', 'p2', 'p3', 'p4'], opacity: true },
      why: 'every bar is drawn and the whole mark pulses in place',
    },
  },
  antiposh: {
    times: POSH_TIMES,
    display: FOUR,
    check: expectPoshFlipping,
    why: 'a flipbook of | / - \\, one stroke at a time, in whole steps',
    pulse: {
      times: REDUCED,
      opacity: PULSE,
      display: FOUR,
      parts: { names: ['p1', 'p2', 'p3', 'p4'], opacity: true },
      why: 'every bar is drawn and the whole mark pulses in place',
    },
  },
  lucid: {
    times: LUCID_TIMES,
    display: ['inline', 'inline', 'none', 'none'],
    check: expectLucidRolling,
    why: 'a glossy bead rolls round a rail, squashing as it goes',
    geometry: live => {
      // The droplet trails the bead: smaller, and counter-clockwise of it (left of the top of the rail).
      const [bx, by, bw] = live.box.p1 as number[];
      const [dx, dy, dw] = live.box.p2 as number[];
      expect(dw as number, 'the droplet is smaller than the bead').toBeLessThan(bw as number);
      expect((dx as number) + (dw as number) / 2, 'and sits behind it').toBeLessThan(
        (bx as number) + (bw as number) / 2,
      );
      expect(dy as number, 'and lower on the rail').toBeGreaterThan(by as number);
    },
    pulse: {
      times: REDUCED,
      opacity: PULSE,
      parts: { names: ['p1', 'p2'], scale: true },
      why: 'the mark pulses in place and no part moves',
    },
  },
  briefing: {
    times: BRIEF_TIMES,
    display: FOUR,
    check: expectBriefingWriting,
    why: 'four lines of text are written one after another',
    geometry: live => {
      // Four lines, stacked: each below the one above; the last is the short one.
      const [, y1, w1] = live.box.p1 as number[];
      const [, y2, w2] = live.box.p2 as number[];
      const [, y3] = live.box.p3 as number[];
      const [, y4, w4] = live.box.p4 as number[];
      expect(y1 as number).toBeLessThan(y2 as number);
      expect(y2 as number).toBeLessThan(y3 as number);
      expect(y3 as number).toBeLessThan(y4 as number);
      expect(w1).toBe(w2);
      expect(w4 as number, 'the last line is short, like a paragraph end').toBeLessThan(w1 as number);
    },
    pulse: {
      times: REDUCED,
      opacity: PULSE,
      parts: { names: ['p1', 'p2'], opacity: true, scale: true },
      why: 'the mark pulses in place and no part moves',
    },
  },
  neo: {
    times: NEO_TIMES,
    display: ['inline', 'inline', 'none', 'none'],
    check: expectNeoHopping,
    why: 'a hard square hopping over its offset shadow, in whole steps',
    geometry: live => {
      // The shadow is the same square offset down and right (a hard offset, no blur), the face is above it.
      const [sx, sy, sw, sh] = live.box.p1 as number[];
      const [fx, fy, fw, fh] = live.box.p2 as number[];
      expect(sw).toBe(fw);
      expect(sh).toBe(fh);
      expect((sx as number) - (fx as number), 'the shadow is offset to the right').toBeGreaterThan(1);
      expect((sy as number) - (fy as number), 'and below').toBeGreaterThan(1);
    },
    pulse: {
      times: REDUCED,
      opacity: PULSE,
      parts: { names: ['p1', 'p2'], opacity: true, lift: true },
      why: 'the mark pulses in place and nothing hops or jumps',
    },
  },
  raw: {
    times: RAW_TIMES,
    display: ['inline', 'inline', 'none', 'none'],
    check: expectRawJumping,
    why: 'an outlined square whose corner marker jumps a quarter-turn at a time',
    pulse: {
      times: REDUCED,
      opacity: PULSE,
      parts: { names: ['p1', 'p2'], opacity: true, lift: true },
      why: 'the mark pulses in place and nothing hops or jumps',
    },
  },
  retro: {
    times: RETRO_TIMES,
    display: NONE4,
    check: expectRetroStepping,
    why: 'a segmented ring stepping one tick at a time',
    pulse: { times: REDUCED, opacity: PULSE, fullRing: true, why: 'the whole ring pulses and the arc is a full ring' },
  },
  pixel: {
    times: PIXEL_TIMES,
    display: FOUR,
    check: expectPixelChasing,
    why: 'four blocks lit in turn, clockwise, in whole frames',
    pulse: {
      times: REDUCED,
      opacity: [1, 0.72],
      display: FOUR,
      parts: { names: ['p1', 'p2', 'p3', 'p4'], opacity: true },
      why: 'four solid blocks, the mark pulses in place',
    },
  },
  glass: {
    times: GLASS_TIMES,
    display: FOUR,
    check: expectGlassOrbiting,
    why: 'a turning orbit of four dots breathing a quarter-turn apart',
    pulse: {
      times: REDUCED,
      opacity: PULSE,
      display: FOUR,
      parts: { names: ['p1', 'p2', 'p3', 'p4'], opacity: true },
      why: 'the VISIBLE dots pulse in place (the ring is hidden, so it cannot)',
    },
  },
  neumorphism: {
    times: NEUMORPHISM_TIMES,
    display: NONE4,
    check: expectNeumorphismRolling,
    why: 'a bead rolling on a slow ease-in-out turn',
    pulse: {
      times: [0, 800],
      opacity: [1, 0.72],
      fullRing: true,
      why: 'the whole ring pulses in place and the bead becomes a full ring',
    },
  },
  swiss: {
    times: SWISS_TIMES,
    display: ['inline', 'inline', 'inline', 'none'],
    check: expectSwissSweeping,
    why: 'a bar sweeping a hairline, a trailer 132ms behind',
    geometry: live =>
      expect(
        live.active.some(animation => animation.target === 'p2'),
        'the hairline is still: no animation on it',
      ).toBe(false),
    pulse: {
      times: REDUCED,
      opacity: PULSE,
      display: ['inline', 'inline', 'inline', 'none'],
      why: 'the visible parts pulse in place (the ring is hidden, so it cannot)',
    },
  },
  exaggerated: {
    times: EXAGGERATED_TIMES,
    display: ['none', 'inline', 'inline', 'none'],
    check: expectExaggeratedBreathing,
    why: 'a square breathing, a hairline rippling a half turn behind',
    pulse: {
      times: REDUCED,
      opacity: PULSE,
      display: ['none', 'inline', 'inline', 'none'],
      why: 'the visible parts pulse in place (the ring is hidden, so it cannot)',
    },
  },
  mission: {
    times: MISSION_TIMES,
    display: FOUR,
    check: expectMissionTurning,
    why: 'four brackets turning in whole eighth-turns',
    pulse: {
      times: REDUCED,
      opacity: PULSE,
      display: FOUR,
      bracket: true,
      parts: { names: ['p1', 'p2', 'p3', 'p4'], opacity: true },
      why: 'the VISIBLE brackets pulse in place (the ring is hidden, so it cannot)',
    },
  },
  hud: {
    times: HUD_TIMES,
    display: ['inline', 'none', 'none', 'none'],
    check: expectHudSweeping,
    why: 'a sweep at a steady rate and a stepping centre ping',
  },
};

/* ------------------------------------------------------------------------------------------------------------------------
   SWATCHES: a style's own preview keeps its own mark on a page of any style
   ------------------------------------------------------------------------------------------------------------------------ */

export interface Signature {
  readonly ring: string;
  readonly parts: readonly string[];
  readonly animations: readonly string[];
  /** The arc's dash, where a kit pins it (a Studio swatch must keep Studio's plain arc, and so on). */
  readonly arc?: string;
}

export const SIGNATURE: Readonly<Record<string, Signature>> = {
  studio: { ring: 'inline', parts: NONE4, animations: ['mark:fy-spinner-turn:900'], arc: '32px, 100px' },
  mission: { ring: 'none', parts: FOUR, animations: ['mark:fy-spinner-turn:2400'] },
  hud: {
    ring: 'inline',
    parts: ['inline', 'none', 'none', 'none'],
    animations: ['mark:fy-spinner-turn:1400', 'p1:fy-spinner-part:1400'],
    arc: '16px, 100px',
  },
  geist: {
    ring: 'none',
    parts: FOUR,
    animations: [
      'p1:fy-spinner-part:1000',
      'p2:fy-spinner-part:1000',
      'p3:fy-spinner-part:1000',
      'p4:fy-spinner-part:1000',
    ],
  },
  neo: {
    ring: 'none',
    parts: ['inline', 'inline', 'none', 'none'],
    animations: ['p1:fy-neo-hop:800', 'p2:fy-neo-hop:800'],
  },
  raw: { ring: 'none', parts: ['inline', 'inline', 'none', 'none'], animations: ['mark:fy-spinner-turn:1200'] },
  lucid: {
    ring: 'inline',
    parts: ['inline', 'inline', 'none', 'none'],
    animations: ['mark:fy-spinner-turn:1200', 'p1:fy-lucid-bead:1200'],
  },
  briefing: {
    ring: 'none',
    parts: FOUR,
    animations: [
      'p1:fy-brief-write:1600',
      'p2:fy-brief-write:1600',
      'p3:fy-brief-write:1600',
      'p4:fy-brief-write:1600',
    ],
  },
  retro: {
    ring: 'inline',
    parts: NONE4,
    animations: ['mark:fy-spinner-turn:1200'],
    arc: '5.83px, 2.5px, 5.83px, 2.5px, 5.83px, 100px',
  },
  pixel: {
    ring: 'none',
    parts: FOUR,
    animations: [
      'p1:fy-pixel-chase:1000',
      'p2:fy-pixel-chase:1000',
      'p3:fy-pixel-chase:1000',
      'p4:fy-pixel-chase:1000',
    ],
  },
  glass: {
    ring: 'none',
    parts: FOUR,
    animations: [
      'mark:fy-spinner-turn:1800',
      'p1:fy-spinner-part:1800',
      'p2:fy-spinner-part:1800',
      'p3:fy-spinner-part:1800',
      'p4:fy-spinner-part:1800',
    ],
  },
  neumorphism: { ring: 'inline', parts: NONE4, animations: ['mark:fy-spinner-turn:1400'] },
  swiss: {
    ring: 'none',
    parts: ['inline', 'inline', 'inline', 'none'],
    animations: ['p1:fy-swiss-lead:1100', 'p3:fy-swiss-trail:1100'],
  },
  exaggerated: {
    ring: 'none',
    parts: ['none', 'inline', 'inline', 'none'],
    animations: ['p2:fy-exaggerated-breathe:3200', 'p3:fy-exaggerated-ripple:3200'],
  },
};

/** Every page style x every swatch style (the files this replaces each read a slice of it). */
export const SWATCH_PAGES = ['studio', ...KIT_STYLES] as const;
export const SWATCH_STYLES = Object.keys(SIGNATURE);
