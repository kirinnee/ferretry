/**
 * What the MCP Registry offers, asked once while the row is still off: one small page of its servers, so a person sees
 * real names before they press Add. Kept for the life of the row (a second look is the same sample), and never asked
 * again once the list is on: then Find shows the list itself.
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { useEffect, useRef, useState } from 'react';
import { McpRegistryOffersSchema, MCP_REGISTRY_OFFERS_PATH, type McpRegistryOffers } from '../../contract/index.ts';

/** `undefined` while the first look runs; after it, what was read or why it could not be. */
export function useMcpRegistryOffers(
  client: Pick<PluginClient, 'call'>,
  wanted: boolean,
): McpRegistryOffers | undefined {
  const [offers, setOffers] = useState<McpRegistryOffers | undefined>(undefined);
  const asked = useRef(false);
  useEffect(() => {
    if (!wanted || asked.current) return;
    asked.current = true;
    client
      .call(`POST ${MCP_REGISTRY_OFFERS_PATH}`, { body: {} })
      .then(answer => McpRegistryOffersSchema.parse(answer))
      .catch((): McpRegistryOffers => ({ state: 'unavailable', sentence: UNREACHABLE }))
      .then(setOffers);
  }, [client, wanted]);
  return offers;
}

const UNREACHABLE = 'This machine could not be asked.';
