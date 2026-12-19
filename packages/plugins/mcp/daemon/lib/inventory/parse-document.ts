/**
 * A harness document's text, as a value: `.claude.json` / `settings.json` / `.mcp.json` are JSON, Codex's
 * `config.toml` is TOML. A syntax error throws; the reader that called says only which format it was, never quotes the
 * parser's message (it can echo the document, which may hold a key).
 *
 * A TOML text with content that parses to NOTHING is unreadable too: the parser reads some text that starts with a
 * character it does not know as an empty table, and a file Ferretry reads as empty is a file it would let Codex load
 * unseen. Only a text that is blank or comments alone is an empty document.
 */
export function parseHarnessDocument(text: string, format: 'json' | 'toml'): unknown {
  if (format === 'json') return JSON.parse(text) as unknown;
  const parsed = Bun.TOML.parse(text);
  const blank = text.split('\n').every(line => /^[ \t\r]*(?:#.*)?$/u.test(line));
  if (!blank && Object.keys(parsed).length === 0) throw new SyntaxError('TOML text with content that reads as empty');
  return parsed;
}
