/**
 * What a `bun test` run leaves behind and how to read it: the JUnit report, the two numbers of the console summary, and the merge of two
 * coverage ledgers. Shared by `quarantine.ts` (a known flake that passes on a rerun) and `rerun-alone.ts` (the preflight's red files, run
 * once more alone). Pure: nothing here reads a file or exits; the callers decide what a missing report means.
 */

export interface TestResult {
  readonly file: string;
  /** `describe > … > it`, exactly as Bun prints it after `(fail)`. */
  readonly name: string;
  readonly failed: boolean;
  /** A skipped or todo test (a `<skipped/>` child): it did NOT run, and is never counted as passed. */
  readonly skipped: boolean;
}

export const decode = (text: string): string =>
  text
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&amp;', '&');

export const attribute = (tag: string, name: string): string | undefined => {
  const match = new RegExp(`\\s${name}="([^"]*)"`, 'u').exec(tag);
  return match?.[1] === undefined ? undefined : decode(match[1]);
};

/**
 * Bun's JUnit report: one `<testsuite>` per file, a nested `<testsuite>` per `describe`, and a
 * `<testcase>` per `it` with a `<failure>` child when it failed. The full name is rebuilt from the
 * describe nesting, NOT from `classname` — Bun writes that one double-escaped and in reverse order.
 */
export function parseJunit(xml: string): TestResult[] {
  const results: TestResult[] = [];
  const suites: string[] = [];
  let open: { file: string; name: string; failed: boolean; skipped: boolean } | null = null;
  for (const match of xml.matchAll(/<(\/?)(testsuite|testcase|failure|error|skipped)\b([^>]*?)(\/?)>/gu)) {
    const [, closing, tag, body = '', selfClosing] = match;
    if (tag === 'testsuite') {
      if (closing) suites.pop();
      else if (!selfClosing) suites.push(attribute(body, 'name') ?? '');
    } else if (tag === 'testcase') {
      if (closing) {
        if (open) results.push(open);
        open = null;
        continue;
      }
      const name = [...suites.slice(1), attribute(body, 'name') ?? ''].join(' > ');
      const file = attribute(body, 'file') ?? '';
      if (selfClosing) results.push({ file, name, failed: false, skipped: false });
      else open = { file, name, failed: false, skipped: false };
    } else if (!closing && open) {
      if (tag === 'skipped') open.skipped = true;
      else open.failed = true;
    }
  }
  return results;
}

export function summaryOf(log: string): { fail: number; errors: number } {
  const count = (pattern: RegExp): number => {
    const all = [...log.matchAll(pattern)];
    return all.length === 0 ? 0 : Number(all.at(-1)?.[1]);
  };
  return { fail: count(/^\s*(\d+) fail$/gmu), errors: count(/^\s*(\d+) errors?$/gmu) };
}

/**
 * Merge the rerun's ledger into the first run's. The FIRST run owns the line set; the rerun can only
 * turn lines to hit, and adds a line only when it hit it.
 *
 * Not a plain union, and the reason was measured: Bun 1.3.13 reports a function that a run loaded but
 * never called COARSELY — every line of its range as `DA:n,0`, comments and blanks included. A rerun of
 * one or two files loads many modules it never exercises, so a union would add those coarse zeros to
 * files the full run measured finely, and a rescue would turn red at the ledger for lines that are not
 * code. A rerun line that is 0 and absent from the first run is such an artefact and is dropped.
 *
 * The residual, said out loud: a function ONLY the quarantined test reaches appears coarsely in the
 * first run (its test died), and the coarse report can omit that function's last line. The rerun hits
 * it but the first run never listed it, so it is added as hit — the ledger may then count one line the
 * fine report would not have. It can never hide a line the first run listed as missed and nothing hit.
 */
export function mergeLcov(first: string, second: string): string {
  type Record = { lines: Map<number, number>; fnf: number; fnh: number };
  const parse = (text: string): Map<string, Record> => {
    const records = new Map<string, Record>();
    let current: Record | null = null;
    for (const line of text.split('\n')) {
      if (line.startsWith('SF:')) {
        current = { lines: new Map(), fnf: 0, fnh: 0 };
        records.set(line.slice(3), current);
      } else if (current && line.startsWith('DA:')) {
        const [number, hits] = line.slice(3).split(',').map(Number);
        if (number !== undefined && hits !== undefined) current.lines.set(number, hits);
      } else if (current && line.startsWith('FNF:')) {
        current.fnf = Number(line.slice(4));
      } else if (current && line.startsWith('FNH:')) {
        current.fnh = Number(line.slice(4));
      } else if (line === 'end_of_record') {
        current = null;
      }
    }
    return records;
  };
  const merged = parse(first);
  for (const [file, rerun] of parse(second)) {
    const record = merged.get(file);
    if (record === undefined) {
      // A file the full run never loaded cannot be in its ledger; keep only what the rerun hit.
      merged.set(file, { ...rerun, lines: new Map([...rerun.lines].filter(([, hits]) => hits > 0)) });
      continue;
    }
    for (const [number, hits] of rerun.lines)
      if (hits > 0) record.lines.set(number, Math.max(record.lines.get(number) ?? 0, hits));
    record.fnh = Math.min(record.fnf, Math.max(record.fnh, rerun.fnh));
  }
  const out: string[] = [];
  for (const [file, record] of merged) {
    const lines = [...record.lines].sort(([a], [b]) => a - b);
    out.push('TN:', `SF:${file}`, `FNF:${record.fnf}`, `FNH:${record.fnh}`);
    for (const [number, hits] of lines) out.push(`DA:${number},${hits}`);
    out.push(`LF:${lines.length}`, `LH:${lines.filter(([, hits]) => hits > 0).length}`, 'end_of_record');
  }
  return `${out.join('\n')}\n`;
}
