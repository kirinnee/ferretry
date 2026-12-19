// Ported from anomalyco/opencode@f4e363c8295fa90a03dddc451882fffe8fbce357:packages/opencode/src/tool/webfetch.ts — MIT,
// Copyright (c) 2025 opencode. Changes: Effect HTTP client → global `fetch` (or `StrictToolContext.fetch`); `htmlparser2` and
// `turndown` replaced by ./html; the 5 MB cap is enforced while streaming; an image is reported in words, not attached.
import { z } from 'zod';
import { type Tool, defineTool } from './define';
import DESCRIPTION from './descriptions/webfetch.txt' with { type: 'text' };
import { ToolError } from './errors';
import { convertHtmlToMarkdown, extractTextFromHtml } from './html';
import type { Spill } from './truncate';
import type { StrictToolContext } from './types';

const MAX_RESPONSE_SIZE = 5 * 1024 * 1024; // 5MB
const DEFAULT_TIMEOUT = 30 * 1000;
const MAX_TIMEOUT = 120 * 1000;
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

const schema = z.object({
  url: z.string().describe('The URL to fetch content from'),
  format: z
    .enum(['text', 'markdown', 'html'])
    .default('markdown')
    .describe('The format to return the content in (text, markdown, or html). Defaults to markdown.'),
  timeout: z.number().optional().describe('Optional timeout in seconds (max 120)'),
});

const ACCEPT = {
  markdown: 'text/markdown;q=1.0, text/x-markdown;q=0.9, text/plain;q=0.8, text/html;q=0.7, */*;q=0.1',
  text: 'text/plain;q=1.0, text/markdown;q=0.9, text/html;q=0.8, */*;q=0.1',
  html: 'text/html;q=1.0, application/xhtml+xml;q=0.9, text/plain;q=0.8, text/markdown;q=0.7, */*;q=0.1',
} as const;

async function readCapped(response: Response): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array(await response.arrayBuffer());
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_SIZE) {
      await reader.cancel();
      throw new ToolError('Response too large (exceeds 5MB limit)');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

export function webFetchTool(ctx: Pick<StrictToolContext, 'fetch'>, spill: Spill): Tool {
  return defineTool(
    {
      name: 'webfetch',
      kind: 'fetch',
      description: DESCRIPTION,
      schema,
      async run(params, signal) {
        if (!params.url.startsWith('http://') && !params.url.startsWith('https://')) {
          throw new ToolError('URL must start with http:// or https://');
        }
        const doFetch = ctx.fetch ?? fetch;
        const timeout = Math.min((params.timeout ?? DEFAULT_TIMEOUT / 1000) * 1000, MAX_TIMEOUT);
        const headers = {
          'User-Agent': BROWSER_UA,
          Accept: ACCEPT[params.format],
          'Accept-Language': 'en-US,en;q=0.9',
        };
        const guard = AbortSignal.any([signal, AbortSignal.timeout(timeout)]);

        const get = async (extra: Record<string, string>): Promise<Response> => {
          try {
            return await doFetch(params.url, { headers: { ...headers, ...extra }, signal: guard });
          } catch (cause) {
            if (guard.aborted && !signal.aborted) throw new ToolError('Request timed out');
            throw cause;
          }
        };

        let response = await get({});
        // retry with an honest UA if blocked by Cloudflare bot detection (TLS fingerprint mismatch)
        if (response.status === 403 && response.headers.get('cf-mitigated') === 'challenge') {
          await response.body?.cancel();
          response = await get({ 'User-Agent': 'ferretry' });
        }
        if (!response.ok) {
          await response.body?.cancel();
          throw new ToolError(`Request failed with status code: ${response.status}`);
        }

        const contentLength = response.headers.get('content-length');
        if (contentLength && Number.parseInt(contentLength, 10) > MAX_RESPONSE_SIZE) {
          await response.body?.cancel();
          throw new ToolError('Response too large (exceeds 5MB limit)');
        }
        const bytes = await readCapped(response);
        const contentType = response.headers.get('content-type') ?? '';
        const mime = contentType.split(';')[0]?.trim().toLowerCase() ?? '';
        if (mime.startsWith('image/') && mime !== 'image/svg+xml') {
          return `Image fetched (${mime}, ${bytes.byteLength} bytes). This harness returns text only, so the image is not shown.`;
        }

        const content = new TextDecoder().decode(bytes);
        const isHtml = contentType.includes('text/html');
        switch (params.format) {
          case 'markdown':
            return isHtml ? convertHtmlToMarkdown(content) : content;
          case 'text':
            return isHtml ? extractTextFromHtml(content) : content;
          default:
            return content;
        }
      },
    },
    spill,
  );
}
