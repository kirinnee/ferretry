import { RendererView, useViewPlace } from '@ferretry/app';
import type { BlockDef, HostBlock } from 'durian-hypermedia';
import type { ComponentType } from 'react';
import { MERGE_CARD_BLOCK, type MergeCardBlockData } from './with-merge-cards.ts';

/** One merge card in a message: Pull requests draws it (`reference:%merge`); on a computer without that plugin the token stays as it was written. */
function MergeCardPart({ data }: { readonly block: HostBlock; readonly data: MergeCardBlockData }) {
  const daemon = useViewPlace()?.daemon;
  const { repo, number, text } = data;
  if (daemon === undefined) return <p>{text}</p>;
  return (
    <RendererView daemon={daemon} fallback={<p>{text}</p>} rendererKey="reference:%merge" value={{ repo, number }} />
  );
}

/** Module-level, as Durian needs it (`FY_RENDER_COMPONENT_BLOCK`). */
export const MERGE_CARD_COMPONENT_BLOCK: BlockDef<
  MergeCardBlockData,
  ComponentType<{ block: HostBlock; data: MergeCardBlockData }>
> = { name: MERGE_CARD_BLOCK, Component: MergeCardPart };
