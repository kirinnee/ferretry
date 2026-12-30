# Public HTTPS reads

`kernel.publicWeb.get(url, limits)` is available only to Registry and Loops, which declare `permissions.publicWeb`
(Loops: a page a ferret watches with nobody's yes, while it may not run commands unasked).
It makes credential-free GET requests to HTTPS on port 443, with the fixed `PublicWeb/1` user agent.
Only Accept is caller-controlled. Each hop resolves its name once, refuses
the whole answer if any address is not public, and connects only to a checked address. TLS verifies
the original name; the peer address and response socket identity are checked before an answer is used.
It follows at most three redirects, never to HTTP, and bounds headers, wire bytes, decompressed bytes
and total elapsed time. Errors name only the host. `kernel.fetch` keeps its existing contract.

One socket meter counts every plaintext HTTP byte across all hops, including redirect bodies, transfer
framing and trailers, against `maxBytes + maxHeaderBytes`. Trailers are refused; chunk size lines and
extensions are limited to 128 bytes. Decompressed content retains its separate `maxBytes` limit.
At most four physical reads run and sixteen wait per machine. Waiting uses the caller's deadline;
excess work is refused. A permit stays held until DNS, sockets and decoders actually finish, including
after a caller timeout. DNS makes two native attempts of two seconds inside a five-second bound;
after IPv4 answers, IPv6 gets 300 ms more. Every address that answered is checked, and one failed or
cancelled family does not discard usable answers from the other. No addresses means refusal.

The machine's own public address is allowed on port 443; this port does not exclude public services
running on the same machine. MCP may adopt this port later; its current OAuth discovery is unchanged.
