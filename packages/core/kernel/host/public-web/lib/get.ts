import { milliseconds } from '@ferretry/std';
import {
  PublicWebBusyError,
  type PublicWebLimits,
  type PublicWebPort,
  type PublicWebResponse,
} from '../../../contract/ports/public-web.ts';
import type { PublicWebIO, WebReply } from './ports.ts';
import { publicAddress } from './address.ts';
import { webLimits, webUrl } from './policy.ts';
import { PublicWebAdmission, PublicWebBusy } from './admission.ts';

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const SAFE_HEADERS = new Set(['content-type', 'etag', 'last-modified', 'cache-control']);

/** One budget and one deadline for the entire read. Every error is reduced to the current hostname. */
export function publicWeb(io: PublicWebIO): PublicWebPort {
  const admission = new PublicWebAdmission();
  return {
    get: async (raw, requested) => {
      const limits = webLimits(requested);
      let url = webUrl(raw);
      const controller = new AbortController();
      const deadline = io.clock.nowMs() + limits.timeoutMs;
      const check = (): void => {
        controller.signal.throwIfAborted();
        if (io.clock.nowMs() >= deadline) throw new Error('read deadline exceeded');
      };
      let active: WebReply | undefined;
      let cancel = (): void => undefined;
      const timeout = new Promise<never>((_, reject) => {
        cancel = io.clock.after(milliseconds(limits.timeoutMs), () => {
          controller.abort();
          void Promise.resolve(active?.close()).catch(() => undefined);
          reject(new Error(`Public web ${url.hostname}: read deadline exceeded.`));
        });
      });
      const run = async (): Promise<PublicWebResponse> => {
        const release = await admission.acquire(controller.signal);
        try {
          const budget = { wire: 0, decoded: 0, headers: 0, plaintext: 0 };
          for (let redirects = 0; ; redirects++) {
            check();
            if (limits.allowedHosts !== undefined && !limits.allowedHosts.includes(url.hostname))
              throw new Error('undeclared host');
            const name = url.hostname.replace(/^\[|\]$/gu, '');
            const literal = /^[\d.]+$/u.test(name) || name.includes(':');
            const addresses = literal ? [name] : await io.resolve(name, controller.signal);
            check();
            if (addresses.length === 0 || addresses.length > 64 || !addresses.every(publicAddress))
              throw new Error('non-public destination');
            const reply = await io.exchange({
              url,
              address: addresses[0] as string,
              accept: limits.accept ?? 'application/json',
              maxHeaderBytes: limits.maxHeaderBytes - budget.headers,
              chargePlaintext: bytes => {
                budget.plaintext += bytes;
                if (budget.plaintext > limits.maxBytes + limits.maxHeaderBytes)
                  throw new Error('HTTP byte budget exceeded');
              },
              signal: controller.signal,
            });
            active = reply;
            try {
              check();
              const headers = responseHeaders(reply, budget, limits);
              if (REDIRECTS.has(reply.status)) {
                if (redirects >= 3 || headers.location === undefined) throw new Error('redirect refused');
                url = webUrl(new URL(headers.location, url).href);
                continue;
              }
              const body = await readBody(io, reply, headers['content-encoding'] ?? 'identity', budget, limits, check);
              return {
                url: url.href,
                status: reply.status,
                headers: Object.fromEntries(Object.entries(headers).filter(([key]) => SAFE_HEADERS.has(key))),
                body,
              };
            } finally {
              await reply.close();
              active = undefined;
            }
          }
        } finally {
          await active?.close();
          release();
        }
      };
      try {
        return await Promise.race([run(), timeout]);
      } catch (error) {
        if (error instanceof PublicWebBusy)
          throw new PublicWebBusyError(`Public web ${url.hostname}: too many reads; try again.`);
        throw new Error(`Public web ${url.hostname}: read refused or failed.`);
      } finally {
        cancel();
        controller.abort();
        void Promise.resolve(active?.close()).catch(() => undefined);
      }
    },
  };
}

interface Budget {
  wire: number;
  decoded: number;
  headers: number;
}

function responseHeaders(reply: WebReply, budget: Budget, limits: PublicWebLimits): Record<string, string> {
  budget.headers += reply.headerBytes;
  if (budget.headers > limits.maxHeaderBytes) throw new Error('header budget exceeded');
  const headers: Record<string, string> = Object.create(null) as Record<string, string>;
  for (let i = 0; i < reply.headers.length; i += 2) {
    const key = reply.headers[i] ?? '';
    const value = reply.headers[i + 1] ?? '';
    const name = key.toLowerCase();
    if (headers[name] !== undefined && (name === 'location' || name === 'content-encoding'))
      throw new Error('ambiguous headers');
    headers[name] = value;
  }
  return headers;
}

async function readBody(
  io: PublicWebIO,
  reply: WebReply,
  encoding: string,
  budget: Budget,
  limits: PublicWebLimits,
  check: () => void,
): Promise<Uint8Array> {
  const wire = async function* (): AsyncIterable<Uint8Array> {
    for await (const chunk of reply.body) {
      check();
      budget.wire += chunk.byteLength;
      if (budget.wire > limits.maxBytes) throw new Error('wire budget exceeded');
      yield chunk;
    }
  };
  const chunks: Uint8Array[] = [];
  const stop = (): void => {
    void Promise.resolve(reply.close()).catch(() => undefined);
  };
  for await (const chunk of io.decode(encoding.trim().toLowerCase(), wire(), stop)) {
    check();
    budget.decoded += chunk.byteLength;
    if (budget.decoded > limits.maxBytes) throw new Error('decoded budget exceeded');
    chunks.push(chunk.slice());
  }
  check();
  const body = new Uint8Array(budget.decoded);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}
