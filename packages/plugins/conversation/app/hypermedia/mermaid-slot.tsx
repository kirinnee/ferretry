import { type MarkdownAstFenceNode, useReferenceSurface } from '@ferretry/app';
import type { BlockDef, HostBlock } from 'durian-markdown';
import { type ComponentType, type CSSProperties, type KeyboardEvent, type ReactNode, useMemo, useState } from 'react';
import { FY_RENDER_FENCE_ATTRIBUTE } from '../render/fy-render-attribute.ts';
import { authorTextBeside, LlmOnlyText } from './llm-text.tsx';
import { MERMAID_BLOCK_NAME, type MermaidData } from './mermaid-parse.ts';

/**
 * A ```mermaid FENCE, DRAWN BY OUR RENDERER: a host block of ours (its parser half is `mermaid-parse.ts`), because Durian has had no
 * mermaid part since 0.7.0. A stepped diagram wears the same classes Durian's stepped parts wear, so one stylesheet dresses both.
 *
 * It hands each step to the SAME door a ` ```fy-render ` mermaid block goes through (the surface's `fences.draw`), as the
 * block `type: mermaid` would have made: the source is data in an opaque-origin sandbox frame, and what comes back is
 * admitted as text and shown as an `<img src="data:image/svg+xml…">`, the one measured sink. So there is ONE mermaid path
 * in the app, with its size cap, its watchdog, its palette and its fallback, and nothing here parses or draws a diagram.
 *
 * A surface that lent no fences (a reader outside a ferret), a step the door refuses (over the 20,000 character cap) or a
 * source that is not one line of title: the step's SOURCE is shown as code.
 */

/** A header value is one line: no newline may let a title add a header or end the headers. */
const oneLine = (text: string): string => text.replace(/\s+/gu, ' ').trim();

/** The fence node the existing reader makes for a body (the one shape the surface's fences accept). */
function synthesizedFence(body: string): MarkdownAstFenceNode {
  return {
    children: [
      {
        type: 'element',
        tagName: 'code',
        properties: { [FY_RENDER_FENCE_ATTRIBUTE]: 'true' },
        // mdast-to-hast ends a fence body with a newline the author did not type; the reader strips it again.
        children: [{ type: 'text', value: `${body}\n` }],
      },
    ],
  };
}

interface StepProps {
  readonly src: string;
  readonly title: string;
  /** True while this step is the one shown (every step is mounted at once). */
  readonly active: boolean;
}

function MermaidStep({ src, title, active }: StepProps): ReactNode {
  const { fences, onTaskOpen } = useReferenceSurface();
  // EVERY step of a stepped diagram is mounted at once (so the stage keeps the tallest step's height). A step is a
  // sandbox frame and a library fetch, so one is started when its step is first shown, and kept after (no redraw on return).
  const [shown, setShown] = useState(active);
  if (active && !shown) setShown(true);
  const drawn = useMemo(() => {
    if (!shown) return null;
    const alt = oneLine(title) === '' ? 'Mermaid diagram' : oneLine(title);
    // A source line that is exactly the boundary would end the headers early: the existing reader splits on the first one,
    // and the headers here are ours, so the boundary is the one we write.
    const body = ['type: mermaid', `alt: ${alt}`, '---', src].join('\n');
    return fences?.draw({ node: synthesizedFence(body), onTaskOpen }) ?? null;
  }, [fences, onTaskOpen, shown, src, title]);
  if (!shown) return <span className="fy-hm-mermaid-later" />;
  return (
    drawn ?? (
      <pre className="fy-hm-mermaid-source">
        <code>{src}</code>
      </pre>
    )
  );
}

/** The diagram as each step shows it: every step is drawn over the ones before it, and a plain diagram is one frame. */
function framesOf({ head, steps }: MermaidData): readonly { readonly title: string; readonly src: string }[] {
  if (steps.length === 0) return [{ title: '', src: head }];
  let src = head;
  return steps.map(step => {
    src = `${src}\n${step.added}`;
    return { title: step.title, src: src.replace(/(?<!\n)\n+$/u, '') };
  });
}

export function MermaidDiagram({ data }: { readonly data: MermaidData }): ReactNode {
  const frames = useMemo(() => framesOf(data), [data]);
  const [chosen, setChosen] = useState(0);
  const last = frames.length - 1;
  const at = Math.min(chosen, last);
  const stepped = last > 0;
  const go = (to: number): void => setChosen(Math.max(0, Math.min(last, to)));
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.target instanceof HTMLInputElement || (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft')) return;
    event.preventDefault();
    go(at + (event.key === 'ArrowRight' ? 1 : -1));
  };
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the arrow keys are a shortcut for the two buttons and the slider below
    // biome-ignore lint/a11y/noNoninteractiveTabindex: a stepped figure takes focus so the arrow keys can step it, as Durian's own do
    <div className="dg" onKeyDown={stepped ? onKeyDown : undefined} tabIndex={stepped ? 0 : undefined}>
      <div className="dg-stack">
        {frames.map((frame, index) => (
          <div
            aria-hidden={index !== at}
            className={index === at ? 'diagram is-active' : 'diagram'}
            // biome-ignore lint/suspicious/noArrayIndexKey: a step is its place in the diagram
            key={index}
          >
            <MermaidStep active={index === at} src={frame.src} title={frame.title} />
          </div>
        ))}
      </div>
      {stepped ? (
        <>
          <div aria-live="polite" className="anim-cap">
            <span className="cw-num">{at + 1}</span>
            <span>{frames[at]?.title}</span>
          </div>
          {/* biome-ignore lint/a11y/useSemanticElements: a fieldset would bring its own box into the bar */}
          <div aria-label="Step" className="ctl" role="group">
            <button className="btn" disabled={at === 0} onClick={() => go(at - 1)} type="button">
              ← Back
            </button>
            <div className="ctl-mid">
              <input
                aria-label="Step"
                aria-valuetext={`Step ${String(at + 1)} / ${String(frames.length)}`}
                className="ctl-range"
                max={last}
                min={0}
                onChange={event => go(Number(event.target.value))}
                step={1}
                // Durian's slider paints its track filled up to this share.
                style={{ '--pct': `${String((at / last) * 100)}%` } as CSSProperties}
                type="range"
                value={at}
              />
              <span className="ctl-count">
                {at + 1} / {frames.length}
              </span>
            </div>
            <button className="btn btn-go" disabled={at === last} onClick={() => go(at + 1)} type="button">
              Next →
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

function MermaidPart({ block, data }: { readonly block: HostBlock; readonly data: MermaidData }): ReactNode {
  const text = authorTextBeside(block, data.generated);
  return (
    <>
      <div className="dh-mermaid" data-dh-mermaid="host">
        <MermaidDiagram data={data} />
      </div>
      {text === null ? null : <LlmOnlyText text={text} />}
    </>
  );
}

/** The renderer half, module-level and never rebuilt (Durian keys its settings on the identity of the `blocks` array). */
export const MERMAID_COMPONENT_BLOCK: BlockDef<MermaidData, ComponentType<{ block: HostBlock; data: MermaidData }>> = {
  name: MERMAID_BLOCK_NAME,
  Component: MermaidPart,
};
