/**
 * THE OUTER-ROOM CHECK, GEOMETRIC, IN A REAL BROWSER (owner, 22 Dec 2026: "each theme needs to describe its own space"). For every painted
 * control and panel under a root, the DRAWN extent (its border box plus what its shadows and outline paint beyond it) must lie inside
 * every ancestor that cuts it (`overflow` other than visible, `contain: paint`, `clip-path`), unless the element is simply scrolled out:
 * on an axis where its own border box is not wholly inside the cutter, the cutter is doing its job and that axis is not judged.
 * A shadow counts by offset + spread + half its blur (`tests/support/outer-room.ts`); an outline by its width plus its offset (a ring drawn inside, offset = -width, reaches nothing).
 *
 * `measureOuterRooms` runs INSIDE the page (`page.evaluate(measureOuterRooms, { rooms })`): it takes nothing from this module, so
 * it is one self-contained function. It returns, for each room asked, the misses, whether the page scrolls sideways, and the border boxes
 * of the probes, so a test can compare them with the numbers a page had before the room existed: nothing the room gives back inside a box
 * may move a probe.
 *
 * ONE CALL DOES WHAT USED TO TAKE SEVERAL (each call into the page is a round trip, and a style judged at rest, under the pointer and with
 * the ring is a dozen of them): it can first let go of the focus, set the style and the mode, wait the frames asked for, and then measure every
 * room. The read is right because it FORCES the style calculation and the layout (`getComputedStyle` and `getBoundingClientRect` below), with
 * a page whose transitions are off; a frame waited before it comes BEFORE the new style is painted, so it is a pause, not the proof.
 */

export interface OuterRoomMiss {
  /** The element that paints beyond its box. */
  readonly what: string;
  /** The ancestor that cuts it. */
  readonly cutter: string;
  readonly side: 'top' | 'right' | 'bottom' | 'left';
  /** How many px of its drawing are cut. */
  readonly by: number;
}

export interface OuterRoomRead {
  readonly misses: readonly OuterRoomMiss[];
  /** How many painted boxes were judged: a page that judged none proved nothing. */
  readonly judged: number;
  readonly sidewaysScroll: boolean;
  /** Top and bottom padding of the element named by the room's `padding` selector (`null` when none was asked). */
  readonly padding: readonly string[] | null;
  /** Whether the room's `holds` pseudo-class holds on its control (`null` when none was asked; `false` when the control is not there). */
  readonly held: boolean | null;
  readonly probes: Readonly<
    Record<string, { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | null>
  >;
}

export async function measureOuterRooms(input: {
  /** Take the focus off whatever holds it before anything else (the last read's keyboard ring). */
  readonly blur?: boolean;
  /** Set the style and the mode (and the theme that goes with them) before reading. */
  readonly set?: { readonly style: string; readonly mode: 'light' | 'dark' };
  /** Animation frames to wait after the above and before reading (before the new style is painted: a pause; the read itself forces the layout). */
  readonly frames?: number;
  readonly rooms: readonly {
    readonly root: string;
    readonly probes: Readonly<Record<string, string>>;
    /** A selector whose top and bottom padding are read too. */
    readonly padding?: string;
    /** A control and a pseudo-class that must hold on it (the pointer is over it, the keyboard ring is on it): the read says whether it does. */
    readonly holds?: { readonly selector: string; readonly pseudo: ':hover' | ':focus-visible' };
  }[];
}): Promise<readonly OuterRoomRead[]> {
  const px = (text: string): number[] => (text.match(/-?\d*\.?\d+(?=px)/g) ?? []).map(Number);
  const layers = (value: string): string[] => {
    const out: string[] = [];
    let depth = 0;
    let from = 0;
    for (let at = 0; at < value.length; at += 1) {
      const char = value[at];
      if (char === '(') depth += 1;
      else if (char === ')') depth -= 1;
      else if (char === ',' && depth === 0) {
        out.push(value.slice(from, at));
        from = at + 1;
      }
    }
    out.push(value.slice(from));
    return out;
  };
  const label = (node: Element): string => {
    const own = [...node.classList].slice(0, 2).join('.');
    const data = [...node.attributes].find(attribute => attribute.name.startsWith('data-'));
    return `${node.tagName.toLowerCase()}${own === '' ? '' : `.${own}`}${data === undefined ? '' : `[${data.name}]`}`;
  };
  const SIDES = ['top', 'right', 'bottom', 'left'] as const;
  const tolerance = 0.6;
  const read = (room: {
    readonly root: string;
    readonly probes: Readonly<Record<string, string>>;
    readonly padding?: string;
    readonly holds?: { readonly selector: string; readonly pseudo: ':hover' | ':focus-visible' };
  }): OuterRoomRead => {
    const misses: OuterRoomMiss[] = [];
    let judged = 0;
    const root = document.querySelector(room.root) ?? document.body;
    for (const node of [root, ...root.querySelectorAll('*')]) {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const reach = { top: 0, right: 0, bottom: 0, left: 0 };
      for (const layer of style.boxShadow === 'none' ? [] : layers(style.boxShadow)) {
        if (/\binset\b/.test(layer)) continue;
        const [x = 0, y = 0, blur = 0, spread = 0] = px(layer);
        const far = spread + blur / 2;
        reach.top = Math.max(reach.top, far - y);
        reach.right = Math.max(reach.right, far + x);
        reach.bottom = Math.max(reach.bottom, far + y);
        reach.left = Math.max(reach.left, far - x);
      }
      if (style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) > 0) {
        const ring = Math.max(0, Number.parseFloat(style.outlineWidth) + (Number.parseFloat(style.outlineOffset) || 0));
        for (const side of SIDES) reach[side] = Math.max(reach[side], ring);
      }
      if (SIDES.every(side => reach[side] <= 0)) continue;
      const box = node.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      judged += 1;
      const drawn = {
        top: box.top - Math.max(0, reach.top),
        right: box.right + Math.max(0, reach.right),
        bottom: box.bottom + Math.max(0, reach.bottom),
        left: box.left - Math.max(0, reach.left),
      };
      for (let up = node.parentElement; up !== null && up !== document.documentElement; up = up.parentElement) {
        const cut = getComputedStyle(up);
        const clipsX = cut.overflowX !== 'visible';
        const clipsY = cut.overflowY !== 'visible';
        const paints = /paint|strict|content/.test(cut.contain) || cut.clipPath !== 'none';
        if (!clipsX && !clipsY && !paints) continue;
        const outer = up.getBoundingClientRect();
        const inner = {
          top: outer.top + up.clientTop,
          left: outer.left + up.clientLeft,
          bottom: outer.top + up.clientTop + up.clientHeight,
          right: outer.left + up.clientLeft + up.clientWidth,
        };
        const insideX = box.left >= inner.left - tolerance && box.right <= inner.right + tolerance;
        const insideY = box.top >= inner.top - tolerance && box.bottom <= inner.bottom + tolerance;
        const cutX = clipsX || paints;
        const cutY = clipsY || paints;
        if (cutX && insideX) {
          if (drawn.left < inner.left - tolerance)
            misses.push({ what: label(node), cutter: label(up), side: 'left', by: inner.left - drawn.left });
          if (drawn.right > inner.right + tolerance)
            misses.push({ what: label(node), cutter: label(up), side: 'right', by: drawn.right - inner.right });
        }
        if (cutY && insideY) {
          if (drawn.top < inner.top - tolerance)
            misses.push({ what: label(node), cutter: label(up), side: 'top', by: inner.top - drawn.top });
          if (drawn.bottom > inner.bottom + tolerance)
            misses.push({ what: label(node), cutter: label(up), side: 'bottom', by: drawn.bottom - inner.bottom });
        }
      }
    }
    const probes: Record<string, { x: number; y: number; width: number; height: number } | null> = {};
    for (const [name, selector] of Object.entries(room.probes)) {
      const found = document.querySelector(selector)?.getBoundingClientRect();
      probes[name] = found === undefined ? null : { x: found.x, y: found.y, width: found.width, height: found.height };
    }
    return {
      misses: misses.map(miss => ({ ...miss, by: Math.round(miss.by * 10) / 10 })),
      judged,
      sidewaysScroll: document.documentElement.scrollWidth > document.documentElement.clientWidth,
      held:
        room.holds === undefined
          ? null
          : (document.querySelector(room.holds.selector)?.matches(room.holds.pseudo) ?? false),
      padding: (() => {
        const found = room.padding === undefined ? null : document.querySelector(room.padding);
        if (found === null) return null;
        const style = getComputedStyle(found);
        return [style.paddingTop, style.paddingBottom];
      })(),
      probes,
    };
  };
  if (input.blur === true) (document.activeElement as HTMLElement | null)?.blur();
  if (input.set !== undefined) {
    const dataset = document.documentElement.dataset;
    dataset.style = input.set.style;
    dataset.mode = input.set.mode;
    dataset.theme = `${dataset.palette}-${input.set.mode}`;
  }
  for (let frame = 0; frame < (input.frames ?? 0); frame += 1)
    await new Promise<void>(done => requestAnimationFrame(() => done()));
  return input.rooms.map(read);
}
