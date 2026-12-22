/**
 * THE PACK AS ONE PAGE: the ferrets above this one as one or two small cards, this ferret ("You are here"), and in one band the
 * ferrets IT started. In the Graph a line runs from each starter down to the next, and from "You are here" to each card of the
 * band — or, when the cards do not sit in one row (a narrow column) or there are more than a few, to the band's frame, never
 * twenty arrows and never a line through words. In the List there are no lines: the same cards, one under the other, the ferrets
 * a card started indented beneath it. The page flows and scrolls; it does not pan or zoom.
 */
import { type RefObject, useEffect, useRef, useState } from 'react';
import type { PackRow, PackSelfRow } from '../../../contract/index.ts';
import { factsOf } from '../../lib/card-facts.ts';
import { EACH_LINE_MAX, type Branch } from '../../lib/pack-fold.ts';
import { shortModel } from '../../lib/pack-model.ts';
import { HelperCard, MemberName, StateLabel } from './helper-card.tsx';

type Member = PackRow | PackSelfRow;

export type GraphView = 'graph' | 'list';

interface Box {
  readonly l: number;
  readonly t: number;
  readonly b: number;
  readonly cx: number;
}
const ARROW = 5;

/** The lines of the Graph, measured from the cards themselves, so they follow any width and any open branch. */
function Lines({ root, ids }: { readonly root: RefObject<HTMLDivElement | null>; readonly ids: string }) {
  const [drawn, setDrawn] = useState<{
    readonly size: readonly [number, number];
    readonly lines: string;
    readonly tips: string;
  }>({
    size: [0, 0],
    lines: '',
    tips: '',
  });
  useEffect(() => {
    const element = root.current;
    if (element === null) return undefined;
    const measure = (): void => {
      const base = element.getBoundingClientRect();
      const box = (id: string): Box | undefined => {
        const node = element.querySelector(`[data-node="${id}"]`);
        if (node === null) return undefined;
        const r = node.getBoundingClientRect();
        return {
          l: r.left - base.left,
          t: r.top - base.top,
          b: r.bottom - base.top,
          cx: (r.left + r.right) / 2 - base.left,
        };
      };
      const paths: string[] = [];
      const tips: string[] = [];
      const down = (from: Box, to: Box, bar: number): void => {
        paths.push(`M${from.cx} ${from.b}V${bar}H${to.cx}V${to.t - ARROW}`);
        tips.push(`M${to.cx - 4} ${to.t - ARROW - 1}L${to.cx} ${to.t}L${to.cx + 4} ${to.t - ARROW - 1}Z`);
      };
      const chain = (ids.split('|')[0] ?? '').split(',').filter(Boolean);
      for (let index = 0; index + 1 < chain.length; index += 1) {
        const from = box(chain[index] as string);
        const to = box(chain[index + 1] as string);
        if (from !== undefined && to !== undefined) down(from, to, (from.b + to.t) / 2);
      }
      const me = box('here');
      const band = box('band');
      const cards = [...element.querySelectorAll('[data-first-card]')]
        .map(card => box(card.getAttribute('data-node') ?? ''))
        .filter((card): card is Box => card !== undefined);
      if (me !== undefined && band !== undefined && cards.length > 0) {
        const oneRow = cards.every(card => Math.abs(card.t - (cards[0] as Box).t) < 2);
        if (oneRow && cards.length <= EACH_LINE_MAX) {
          // The bar sits in the gap between the band's title and its cards, so no line passes through a word.
          const bar = (cards[0] as Box).t - 12;
          for (const card of cards) down(me, card, bar);
        } else down(me, band, (me.b + band.t) / 2);
      }
      setDrawn({ size: [base.width, base.height], lines: paths.join(''), tips: tips.join('') });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [root, ids]);
  return (
    <svg aria-hidden="true" className="fy-pg-lines" viewBox={`0 0 ${drawn.size[0]} ${drawn.size[1]}`}>
      <path d={drawn.lines} />
      <path className="fy-pg-tip" d={drawn.tips} />
    </svg>
  );
}

function Above({ member, next }: { readonly member: Member; readonly next: string }) {
  return (
    <span className="fy-pg-above" data-node={member.id}>
      <MemberName member={member} />
      <span className="fy-pg-model">started {next}</span>
    </span>
  );
}

export function PackGraph({
  view,
  above,
  here,
  first,
  empty,
}: {
  readonly view: GraphView;
  /** The ferrets above this one, oldest first. */
  readonly above: readonly Member[];
  readonly here: Member;
  readonly first: readonly Branch[];
  readonly empty: React.ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  // The two ferrets nearest above are drawn; the line over them says how many more there are.
  const near = above.slice(-2);
  // What the lines depend on besides the width: who is in the chain and how many cards sit in the band.
  const chainIds = `${[...near.map(member => member.id), 'here'].join(',')}|${first.length}`;
  const facts = factsOf(here).facts;
  return (
    <div className="fy-pg" data-pack-graph={view} data-view={view}>
      <div className="fy-pg-flow" ref={root}>
        {view === 'graph' ? <Lines ids={chainIds} root={root} /> : null}
        {near.length === 0 ? null : (
          <section aria-label="Started by" className="fy-pg-ancestors">
            {above.length > near.length ? (
              <span className="fy-pg-more-above" data-pack-more-above="">
                {above.length - near.length} more above
              </span>
            ) : null}
            {near.map((member, index) => (
              <Above key={member.id} member={member} next={near[index + 1]?.name ?? 'this ferret'} />
            ))}
          </section>
        )}
        <section aria-label="This ferret" className="fy-pg-me" data-node="here" data-tone="here">
          <div className="fy-pg-me-top">
            <span className="fy-pg-tag" data-pack-here="">
              You are here
            </span>
            <MemberName className="fy-pg-name fy-pg-name-here" member={here} />
            <span className="fy-pg-model">{shortModel(here.model)}</span>
            <StateLabel member={here} />
          </div>
          <p className="fy-pg-facts" data-pack-figures="">
            {facts.map((fact, index) => (
              <span key={fact.label}>
                {index === 0 ? '' : ' · '}
                {fact.label === 'cost' ? '' : `${fact.label} `}
                <b data-missing={fact.missing ? '' : undefined}>{fact.value}</b>
              </span>
            ))}
          </p>
        </section>
        <section aria-label="Started by this ferret" className="fy-pg-band" data-node="band">
          <h2 className="fy-pg-band-title">
            Started by this ferret {first.length === 0 ? null : <span>{first.length}</span>}
          </h2>
          {first.length === 0 ? (
            empty
          ) : (
            <ul className="fy-pg-cards">
              {first.map(branch => (
                <HelperCard branch={branch} key={branch.member.id} />
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
