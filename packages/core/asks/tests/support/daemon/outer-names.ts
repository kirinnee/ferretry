/**
 * The names of a query AROUND an inner one that the inner one's ORDER BY uses. SQLite up to and with 3.51.2, which is what macOS brings, does not find
 * them there ('no such column'); the one bun brings on Linux, where most tests run, does. Names are read where they stand before a dot.
 */
export function outerNamesInOrderBy(sql: string): readonly string[] {
  const text = sql.replace(/'(?:[^']|'')*'/gu, "''");
  return [...text.matchAll(/\bORDER\s+BY\b/giu)].flatMap(({ index }) => {
    const from = opens(text, index);
    // The outermost query has nothing around it.
    if (from === 0) return [];
    const order = text.slice(index, closes(text, index));
    // `json_each(…) t` too: what stands after a closing bracket is a name, or a word that no name is.
    const after = [...order.matchAll(/\)\s+(?:AS\s+)?(\w+)/giu)].map(([, name]) => name as string);
    const own = new Set([...namesOf(flat(text.slice(from, index))), ...namesOf(order), ...after]);
    return [...new Set([...order.matchAll(/\b([a-z_]\w*)\./giu)].map(([, name]) => name as string))].filter(
      name => !own.has(name),
    );
  });
}

/** Every table or sub-query a text reads from, by the name it is called there. */
const namesOf = (text: string): readonly string[] =>
  [
    ...text.matchAll(
      /(?:\bFROM|\bJOIN|,)\s*(?:(\w+)(?:\(\))?|\(\))(?:\s+AS)?(?:\s+(?!WHERE\b|ON\b|JOIN\b|LEFT\b|CROSS\b|ORDER\b|LIMIT\b)(\w+))?/giu,
    ),
  ].flatMap(([, table, alias]) => [alias ?? table ?? []].flat());

/** The text with all that stands in brackets taken out. */
function flat(text: string): string {
  let now = text;
  for (let before = ''; before !== now; ) {
    before = now;
    now = now.replace(/\([^()]+\)/gu, '()');
  }
  return now;
}

/** Where the bracket around `at` begins (after it), or 0. */
function opens(text: string, at: number): number {
  let depth = 0;
  for (let i = at - 1; i >= 0; i -= 1) {
    if (text[i] === ')') depth += 1;
    else if (text[i] === '(' && depth-- === 0) return i + 1;
  }
  return 0;
}

/** Where the bracket around `at` ends, or the text. */
function closes(text: string, at: number): number {
  let depth = 0;
  for (let i = at; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')' && depth-- === 0) return i;
  }
  return text.length;
}
