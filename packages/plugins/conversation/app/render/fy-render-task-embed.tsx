/**
 * A `task` OR `board` BLOCK: the board's own tasks, inline in a message or an agenda body.
 *
 * It is not an illustration, so it has none of an illustration's chrome (no source panel, no fullscreen, no sandbox): the
 * block is a POINTER (`fy-render-embed.ts`) and everything drawn is read from the board by the plugin that owns it.
 * Conversation draws no task itself: each task id is mounted through the `reference:&` renderer the Board declares
 * (`RendererView`), which is the one thing in the app that knows how to prove a task and link it.
 *
 *  - PROOF BEFORE LINK. The Board's renderer answers with a link only for a task it read; a task it could not read, or
 *    one with no Board to ask, stays the written `&F12` as plain text, never a link.
 *  - ONE RENDERER. A host that has no board to read (`cardEmbed` absent) never reaches this file: the fence stays an
 *    ordinary code fence, as any block this build cannot draw does.
 *
 * THE MINI BOARD IS THE BOARD'S. The whole block (one task, a list, or a `parent:` form's children grouped by lane) is mounted through the
 * `reference:&board` renderer the Board declares, handed what the block names and nothing the author typed. Only where
 * no Board answers for it (a harness, a build without it) does a block fall back to one `reference:&` row per task, and
 * the `parent:` form to a note saying whose tasks it names, with the parent's reference as the way in.
 */

import { RendererView } from '@ferretry/app';
import { useKeepDrawn } from '../features/tap-to-load/keep-drawn.ts';
import { FileWarning } from 'lucide-react';
import type { ReactNode } from 'react';
import type { FyRenderEmbedBlock } from './fy-render.ts';

/** What a host that can reach a board lends a block: the daemon whose board to ask. */
export interface FyRenderTaskEmbedHost {
  readonly daemon: string;
}

export interface FyRenderTaskEmbedProps {
  readonly block: FyRenderEmbedBlock;
  readonly host: FyRenderTaskEmbedHost;
  /** Opens a task the way a written `&F12` does; absent, the Board's own link is the way in. */
  readonly onTaskOpen?: ((id: string, opener?: HTMLElement | null) => void) | undefined;
}

const noteRow = (id: string, sentence: string): ReactNode => (
  <div className="fy-render-row" data-fy-card-embed-note={id} role="note" key={`note-${id}`}>
    <FileWarning aria-hidden="true" className="fy-render-row-icon" data-tone="warn" size={18} />
    <div className="fy-render-row-body">
      <span className="fy-render-row-name">&{id}</span>
      <span className="fy-render-row-meta">{sentence}</span>
    </div>
  </div>
);

function CardRow({ id, host }: { readonly id: string; readonly host: FyRenderTaskEmbedHost }) {
  return (
    <ul className="fy-card-embed-list" data-fy-card-embed-card={id}>
      <li>
        <RendererView daemon={host.daemon} rendererKey="reference:&" value={id} fallback={<span>&{id}</span>} />
      </li>
    </ul>
  );
}

/** What a block draws where no Board answers for the mini board: one reference row per task, a note for `parent:`. */
function FallbackRows({
  embed,
  host,
}: {
  readonly embed: FyRenderEmbedBlock['embed'];
  readonly host: FyRenderTaskEmbedHost;
}) {
  return (
    <>
      {embed.kind === 'card' ? <CardRow id={embed.id} host={host} /> : null}
      {/* The grammar already bounds a list at `embedCards`, so no row is dropped here. */}
      {embed.kind === 'cards' ? embed.ids.map(id => <CardRow key={id} id={id} host={host} />) : null}
      {embed.kind === 'children' ? (
        <>
          {noteRow(embed.parent, 'The tasks under this one are on the board.')}
          <CardRow id={embed.parent} host={host} />
        </>
      ) : null}
    </>
  );
}

export function FyRenderTaskEmbed({ block, host }: FyRenderTaskEmbedProps) {
  const { embed } = block;
  useKeepDrawn(true);
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset draws a border and legend; this is a plain labelled group of tasks.
    <div className="fy-card-embed" data-fy-card-embed={block.type} role="group" aria-label={block.alt}>
      <RendererView
        daemon={host.daemon}
        rendererKey="reference:&board"
        value={embed}
        fallback={<FallbackRows embed={embed} host={host} />}
      />
    </div>
  );
}
