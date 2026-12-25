/**
 * `no-compat` (§7.9, owner decision A452): `legacy`, `deprecated`, `compat`, `migrat*` or `retired` in a product
 * identifier or string. Product = every workspace package's source except its tests; comments are not read (a
 * comment may say why something is gone). `compatible` is an ordinary word and is not refused; `compat` as a word or
 * an identifier part is.
 */
import { relative, sep } from 'node:path';
import { type Check, type Finding, parseFile, runMain, walk } from '../gen/lib/check.ts';
import { areaOf } from '../gen/lib/imports.ts';
import { loadWorkspace, sourceFiles } from '../gen/lib/workspace.ts';

export const BANNED_WORDS = /legacy|deprecat|migrat|retired|compat(?!ib)/i;

/**
 * Constants whose TEXT may name these words, by `file#name`, or a single literal by `file#name#literal`,
 * each with the lead's reason. Identifiers and every other string are still read.
 */
export const ALLOWED: ReadonlyMap<string, string> = new Map([
  [
    'packages/cli/src/adapters/daemon/foreign-home.ts#FOUR_TO_FIVE_PAGE',
    'The address of the 4-to-5 page, docs/migration/v4-to-v5-prompt.md: a path every Ferretry 4 from 4.291.10 on already links, so it cannot be renamed; lead decision 2026-12-24 (lizzette)',
  ],
  [
    'packages/plugins/codex/daemon/lib/fixed-layer.ts#CODEX_HIDDEN_NOTICES#hide_gpt5_1_migration_prompt',
    "Codex's own config notice key, written verbatim into the harness config",
  ],
  [
    'packages/plugins/codex/daemon/lib/fixed-layer.ts#CODEX_HIDDEN_NOTICES#hide_gpt-5.1-codex-max_migration_prompt',
    "Codex's own config notice key, written verbatim into the harness config",
  ],
  [
    'packages/plugins/accounts/contract/routes/two-factor.ts#AUTHENTICATOR_EXPORT_SCHEME',
    "Google Authenticator's own export-link scheme (`otpauth-migration://`), an external format name the key reader " +
      'refuses by name; lead decision 2026-11-07 (DECISIONS-1 item 6)',
  ],
  [
    'packages/plugins/logins/daemon/lib/catalog/suggestions.ts#MODELS_DEV_RETIRING_STATUS',
    "models.dev's own `status` word for a model on its way out, read by name when the build trims the database; " +
      "published as the catalog's own word `retiring`",
  ],
  [
    'packages/plugins/logins/daemon/lib/catalog/suggestions.ts#LITELLM_RETIRES_FIELD',
    "LiteLLM's own field name for the day a model goes away, read by name when the build adds dates; published as `retires`",
  ],
  [
    'packages/cli/src/lib/renamed-verbs.ts#RENAMED#migrate',
    'the v4 verb word a person types, named only to point at its 5.0 replacement (fy ferret move); it runs nothing',
  ],
  [
    'packages/plugins/connections/worker/src/adapters/hosted-tunnel-control.ts#FOUR_X_DELETING_PREFIX#tunnel:retired:',
    'the stored key name the 4.x hosted Worker wrote for a tunnel waiting for deletion; the one live Worker is shared with version 4, so 5.0 reads it (never writes it) and forgets no tunnel; lead decision 2026-12-23 (lizzette); it goes when no tunnel:retired: name is left in the store',
  ],
  [
    'packages/plugins/codex/daemon/lib/runtimes-kit/fixed-layer.ts#CODEX_HIDDEN_NOTICES#hide_gpt5_1_migration_prompt',
    "Codex's own [notice] config key, which spells 'migration'; the harness defines it, not Ferretry",
  ],
  [
    'packages/plugins/codex/daemon/lib/runtimes-kit/fixed-layer.ts#CODEX_HIDDEN_NOTICES#hide_gpt-5.1-codex-max_migration_prompt',
    "Codex's own [notice] config key, which spells 'migration'; the harness defines it, not Ferretry",
  ],
  [
    'packages/plugins/board/daemon/lib/work/tiny-limits.ts#NEVER_TINY#migration',
    'a word looked for in the paths and lines of the project a ferret works on, where such a folder is stored data; ' +
      'Ferretry itself moves nothing; lead decision 2026-12-24 (maleigha)',
  ],
  [
    'packages/plugins/board/daemon/lib/work/tiny-limits.ts#NEVER_TINY#migrations',
    'a word looked for in the paths and lines of the project a ferret works on, where such a folder is stored data; ' +
      'Ferretry itself moves nothing; lead decision 2026-12-24 (maleigha)',
  ],
  [
    'packages/plugins/board/daemon/lib/work/tiny-limits.ts#NEVER_TINY#migrate',
    'a word looked for in the paths and lines of the project a ferret works on, where such a folder is stored data; ' +
      'Ferretry itself moves nothing; lead decision 2026-12-24 (maleigha)',
  ],
]);

/** Real product words, scoped to their owning package (lead decision DECISIONS-1 #15). */
export const PRODUCT_WORDS: ReadonlyMap<string, { readonly word: RegExp; readonly reason: string }> = new Map([
  [
    'packages/plugins/registry/',
    {
      word: /retired/gi,
      reason: "Catalog version retirement is today's product state and signed wire wording; keep it unchanged.",
    },
  ],
]);

export function compatIn(file: string, where = file): Finding[] {
  const findings: Finding[] = [];
  const parsed = parseFile(file);
  const seen = new Set<string>();
  const add = (start: number, text: string): void => {
    let checked = text;
    for (const [prefix, allowed] of PRODUCT_WORDS) {
      if (where.startsWith(prefix)) checked = checked.replace(allowed.word, '');
    }
    const match = BANNED_WORDS.exec(checked);
    if (match === null) return;
    const at = `${where}:${parsed.line(start)}:${text}`;
    if (seen.has(at)) return;
    seen.add(at);
    findings.push({
      check: 'no-compat',
      where: `${where}:${parsed.line(start)}`,
      message: `"${text.length > 60 ? `${text.slice(0, 57)}…` : text}" carries "${match[0]}"`,
    });
  };
  walk(parsed.program, (node, parents) => {
    const allowed = parents.some(
      p =>
        p.type === 'VariableDeclarator' &&
        ALLOWED.has(`${where}#${(p.id as { name?: string } | undefined)?.name ?? ''}`),
    );
    if (allowed && node.type !== 'Identifier') return;
    if (node.type === 'Identifier' || node.type === 'PrivateIdentifier') add(node.start, node.name as string);
    else if (node.type === 'Literal' && typeof node.value === 'string') {
      const exact = parents.some(
        p =>
          p.type === 'VariableDeclarator' &&
          ALLOWED.has(`${where}#${(p.id as { name?: string } | undefined)?.name ?? ''}#${node.value}`),
      );
      if (!exact) add(node.start, node.value);
    } else if (node.type === 'TemplateElement') add(node.start, (node.value as { raw: string }).raw);
  });
  return findings;
}

export const check: Check = {
  name: 'no-compat',
  summary: 'no compatibility words in product identifiers or strings',
  async run(ctx) {
    const ws = loadWorkspace(ctx.root);
    const findings: Finding[] = [];
    for (const pkg of ws.packages) {
      if (ctx.packageId !== undefined && pkg.id !== ctx.packageId) continue;
      for (const file of sourceFiles(pkg, { tests: false })) {
        if (areaOf(pkg, file) === 'generated') continue;
        const where = relative(ws.root, file).split(sep).join('/');
        findings.push(...ctx.cache.get('no-compat', file, where, () => compatIn(file, where)));
      }
    }
    ctx.cache.flush();
    return findings;
  },
};

if (import.meta.main) await runMain(check, process.argv.slice(2));
