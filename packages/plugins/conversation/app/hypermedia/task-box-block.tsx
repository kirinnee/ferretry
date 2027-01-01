import { RendererView, useViewPlace } from '@ferretry/app';
import type { BlockDef, HostBlock } from 'durian-markdown';
import type { ComponentType } from 'react';
import { TASK_BOX_BLOCK, type TaskBoxBlockData } from './with-live-boxes.ts';

/** A task, or the tasks under one, live in a text: the Board draws it (`reference:&board`); on a computer without it the words stay as they were written. */
function TaskBoxPart({ data }: { readonly block: HostBlock; readonly data: TaskBoxBlockData }) {
  const daemon = useViewPlace()?.daemon;
  const { shows, text } = data;
  if (daemon === undefined) return <p>{text}</p>;
  return <RendererView daemon={daemon} fallback={<p>{text}</p>} rendererKey="reference:&board" value={shows} />;
}

/** Module-level, as Durian needs it (`INTERACTIVE_COMPONENT_BLOCK`). */
export const TASK_BOX_COMPONENT_BLOCK: BlockDef<
  TaskBoxBlockData,
  ComponentType<{ block: HostBlock; data: TaskBoxBlockData }>
> = { name: TASK_BOX_BLOCK, Component: TaskBoxPart };
