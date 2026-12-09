const record = (value: unknown): Readonly<Record<string, unknown>> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;

const approxBytes = (base64: unknown): number => (typeof base64 === 'string' ? Math.floor((base64.length * 3) / 4) : 0);

/** One content block as the line the model reads. Binary data never enters a transcript; only its kind and size do. */
function block(item: unknown): string {
  const b = record(item);
  switch (b?.type) {
    case 'text':
      return typeof b.text === 'string' ? b.text : '';
    case 'image':
    case 'audio':
      return `[${String(b.type)}: ${String(b.mimeType ?? 'unknown type')}, ${approxBytes(b.data)} bytes, not shown]`;
    case 'resource': {
      const resource = record(b.resource);
      return typeof resource?.text === 'string'
        ? resource.text
        : `[resource ${String(resource?.uri ?? '')}: ${String(resource?.mimeType ?? 'unknown type')}, not shown]`;
    }
    case 'resource_link':
      return `[resource link ${String(b.name ?? '')}: ${String(b.uri ?? '')}]`;
    default:
      return '[unsupported content block]';
  }
}

export interface RenderedResult {
  readonly text: string;
  readonly isError: boolean;
}

/**
 * A `tools/call` result as the one string the model reads: text blocks joined, other blocks as a marker, and the
 * structured content as JSON only when there was no text. It is masked BEFORE it is cut, so a secret cannot straddle the cut.
 */
export function renderResult(result: unknown, mask: (text: string) => string, maxChars: number): RenderedResult {
  const r = record(result);
  const content = Array.isArray(r?.content) ? r.content : [];
  const parts = content.map(block).filter(part => part !== '');
  if (parts.length === 0 && r?.structuredContent !== undefined) parts.push(JSON.stringify(r.structuredContent));
  const masked = mask(parts.join('\n'));
  const text =
    masked.length > maxChars
      ? `${masked.slice(0, maxChars)}\n[output cut: ${masked.length - maxChars} more characters]`
      : masked;
  return { text, isError: r?.isError === true };
}
