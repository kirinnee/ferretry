/** Rules are shown on exactly the item their ferret chose, never inferred from the item's words. */
import type { PanelProps, PluginClient } from '@ferretry/kernel/manifest';
import { RulesBoxes } from './rules-boxes.tsx';

export const createItemRulesPanel = (client: PluginClient) =>
  function ItemRules(props: PanelProps) {
    const ferret = (props as { readonly ferret?: unknown }).ferret;
    return props.subject === undefined || typeof ferret !== 'string' ? null : (
      <RulesBoxes client={client} ferret={ferret} item={props.subject} key={ferret} />
    );
  };
