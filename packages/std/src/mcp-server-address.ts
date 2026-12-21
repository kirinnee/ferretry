/**
 * THE one spelling of an MCP server's address, and so the one answer to "are these the same server?": sign-ins and the
 * secret names their tokens are filed under, a catalog's rows and an added server are all compared by it.
 *
 * The scheme and host are lower-cased and a default port dropped (the URL parser), the fragment is dropped, and the path
 * and query are kept EXACTLY. `…/mcp` and `…/mcp/` are two servers: a server may route them apart, and a token issued
 * for one is never sent to the other.
 *
 * Throws on text that is not an address.
 */
export function mcpServerAddress(address: string): string {
  const url = new URL(address);
  url.hash = '';
  return url.href;
}
