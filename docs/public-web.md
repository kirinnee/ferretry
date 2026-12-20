# Public HTTPS reads

`kernel.publicWeb.get(url, limits)` is available only when Registry declares `permissions.publicWeb`.
It makes credential-free GET requests to HTTPS on port 443. Each hop resolves its name once, refuses
the whole answer if any address is not public, and connects only to a checked address. TLS verifies
the original name; the peer address and response socket identity are checked before an answer is used.
It follows at most three redirects, never to HTTP, and bounds headers, wire bytes, decompressed bytes
and total elapsed time. Errors name only the host. `kernel.fetch` keeps its existing contract.

The machine's own public address is allowed on port 443; this port does not exclude public services
running on the same machine. MCP may adopt this port later; its current OAuth discovery is unchanged.
