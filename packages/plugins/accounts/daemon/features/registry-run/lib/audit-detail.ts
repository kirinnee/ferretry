/** The `agent.tool` audit record's detail for one registry run: names, ids, counts and reason codes, never a value. */
export function agentToolDetail(entry: {
  readonly ferret: string;
  readonly account: string;
  readonly tool: string;
  readonly registry: string;
  readonly deliveries?: number;
  readonly helperRefusals?: string;
}): Readonly<Record<string, string | number>> {
  return {
    session: entry.ferret.slice(0, 64),
    account: entry.account,
    tool: entry.tool,
    registry: entry.registry,
    ...(entry.deliveries === undefined ? {} : { deliveries: entry.deliveries }),
    ...(entry.helperRefusals === undefined ? {} : { helperRefusals: entry.helperRefusals }),
  };
}
