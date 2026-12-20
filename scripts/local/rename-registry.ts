/**
 * Re-runnable Catalogs -> Registry rename (RG-Ra/Rb). Run from the worktree root after each base merge.
 * --words changes copy, commands and API addresses; --code also moves the plugin and its code references.
 * Signature labels and document-format literals are protocol bytes and are deliberately preserved.
 * MCP/model catalogs belong to their existing owners and are not renamed.
 */
import { readFileSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { parseSync } from 'oxc-parser';
import { walk, type AstNode } from '../gen/lib/check.ts';

const OLD_HOME = 'packages/plugins/catalogs';
const HOME = 'packages/plugins/registry';
const SELF = 'scripts/local/rename-registry.ts';
const SYMBOLS = 'scripts/local/registry-rename-symbols.json';
const CONSUMER_FIXTURES = new Set([
  'packages/app/tests/unit/router/fragments.test.ts',
  'packages/app/tests/unit/router/routes.test.ts',
  'packages/app/tests/unit/shell/command-bar-parity.test.ts',
  'packages/app/tests/unit/shell/hand-off.test.tsx',
  'packages/app/tests/unit/shell/plugin-command-sources.test.ts',
  'packages/app/tests/unit/shell/registries-join-arrival.test.tsx',
  'packages/cli/tests/unit/group-default.test.ts',
  'packages/core/kernel/tests/unit/host-config/agent-reach-table.test.ts',
  'packages/core/kernel/tests/unit/host-session/signer.test.ts',
  'packages/core/kernel/tests/unit/host-session/layer.test.ts',
  'packages/core/vault/tests/unit/daemon/per-needer.test.ts',
  'scripts/rebuild/guarantees.ts',
  'scripts/rebuild/ports.ts',
]);
const REFERENCE_FILES = [
  'catalog-signature.ts',
  'catalog-runtime.ts',
  'catalog-runtime.test.ts',
  'catalog-project-file.ts',
  'catalog-skill-tree.ts',
  'catalog-provider.test.ts',
  'catalog-items.test.ts',
  'catalogs-join-arrival.test.tsx',
];
const INFRASTRUCTURE = new Set([
  'packages/core/kernel/contract/route.ts',
  'packages/core/kernel/contract/session.ts',
  'packages/core/kernel/contract/kernel.ts',
  'packages/core/kernel/testing/parity.ts',
  'scripts/validate/descriptor-parity.ts',
  'packages/core/kernel/host/session/wire/catalog-signature.ts',
  'packages/core/kernel/host/session/wire/member.ts',
  'packages/core/kernel/host/session/wire/link-store.ts',
  'packages/core/gate/contract/standing.ts',
  'packages/core/gate/contract/credentials.ts',
  'packages/core/gate/contract/policy.ts',
  'packages/core/gate/contract/testing/index.ts',
  'packages/core/gate/daemon/lib/api/admission.ts',
  'packages/core/gate/daemon/lib/audit/routes.ts',
  'packages/core/gate/cli/lib/render.ts',
  'packages/plugins/access/app/lib/grants.ts',
  'packages/plugins/access/app/lib/security-log.ts',
  'packages/plugins/access/tests/unit/app/security-log.test.ts',
  'packages/core/gate/tests/unit/daemon/api/admission-edges.test.ts',
  'packages/cli/tests/integration/daemon/catalog-items.test.ts',
]);

const codeWord = (text: string): string =>
  text
    .replaceAll('catalogues', 'registries')
    .replaceAll('Catalogues', 'Registry')
    .replaceAll('catalogue', 'registry')
    .replaceAll('Catalogue', 'Registry')
    .replaceAll('catalogs', 'registries')
    .replaceAll('Catalogs', 'Registry')
    .replaceAll('CATALOGS', 'REGISTRIES')
    .replaceAll('catalog', 'registry')
    .replaceAll('Catalog', 'Registry')
    .replaceAll('CATALOG', 'REGISTRY');

const phrase = (text: string): string =>
  text.replace(/\bcatalog(?:ue)?s?\b/giu, word =>
    word === word.toUpperCase()
      ? word.endsWith('S')
        ? 'REGISTRIES'
        : 'REGISTRY'
      : /^[A-Z]/u.test(word)
        ? word.endsWith('s')
          ? 'Registries'
          : 'Registry'
        : word.endsWith('s')
          ? 'registries'
          : 'registry',
  );

const apiPaths = (text: string): string =>
  text
    .replaceAll('/v1/catalogs', '/v1/registries')
    .replaceAll('/v1/catalog-', '/v1/registry-')
    .replaceAll('/v1/shared/catalogs', '/v1/shared/registries')
    .replace(/\/v1\/(?:shared\/)?(?:registries|registry-[a-z-]+)[\w:/*?.-]*/gu, path =>
      path.replaceAll('/catalogs', '/registries').replaceAll(':catalogId', ':registryId'),
    );

/** These fields belong to install provenance, not to a model catalog's local ids. */
function provenanceFields(file: string, source: string): string {
  if (
    !/\.[cm]?[jt]sx?$/u.test(file) ||
    file.startsWith('packages/plugins/logins/') ||
    file.startsWith('migration/v4-to-v5/')
  )
    return source;
  const nameOf = (node: AstNode | undefined): unknown => node?.name ?? node?.value;
  const provenance = (node: AstNode | undefined): boolean =>
    ['installedFrom', 'provenance'].includes(String(nameOf(node)));
  const parsed = parseSync(file, source, { sourceType: 'module' });
  const edits = new Map<number, { end: number; text: string }>();
  walk(parsed.program as unknown as AstNode, (node, parents) => {
    const name = nameOf(node);
    if (!['catalogId', 'catalogIds', 'catalogName'].includes(String(name))) return;
    const parent = parents.at(-1);
    const inProvenance = parents.some(
      ancestor =>
        (ancestor.type === 'VariableDeclarator' &&
          (provenance(ancestor.id as AstNode) ||
            ['CatalogProvenanceSchema', 'RegistryProvenanceSchema'].includes(
              String(nameOf(ancestor.id as AstNode)),
            ))) ||
        (ancestor.type === 'Property' && provenance(ancestor.key as AstNode)),
    );
    const object = parent?.object as AstNode | undefined;
    const provenanceAccess =
      parent?.type === 'MemberExpression' &&
      parent.property === node &&
      (provenance(object) || (object?.type === 'MemberExpression' && provenance(object.property as AstNode)));
    if (!inProvenance && !provenanceAccess) return;
    // Rename the field, preserving a shorthand's local value binding.
    if (parent?.type === 'Property' && parent.shorthand === true) {
      edits.set(node.start, { end: node.end, text: `${codeWord(String(name))}: ${String(name)}` });
    } else {
      edits.set(node.start, { end: node.end, text: codeWord(source.slice(node.start, node.end)) });
    }
  });
  for (const [start, edit] of [...edits].sort((left, right) => right[0] - left[0]))
    source = source.slice(0, start) + edit.text + source.slice(edit.end);
  return source;
}

/** Keep code identifiers/import paths stable while the human words and public route paths move. */
export function renameWords(file: string, source: string, owned: boolean): string {
  if (file.endsWith('.md'))
    return source
      .split(/(`+[^`]*`+|\[[^\]]*\]\([^)]*\))/gu)
      .map((part, index) =>
        index % 2 !== 0
          ? apiPaths(part).replace(/\bfy catalog\b/gu, 'fy registry')
          : file === 'docs/catalogs.md' || file === 'docs/registry.md' || file === 'docs/rebuild/ports/catalogs.md'
            ? phrase(apiPaths(part))
            : apiPaths(part)
                .replace(/\bCatalogs\b/gu, 'Registry')
                .replace(/\b(shared|signed) catalogs?\b/gu, match => phrase(match))
                .replace(/\bMy catalogs\b/gu, 'My registries')
                .replace(/\bcatalog (sharing|share)\b/gu, 'registry $1'),
      )
      .join('');
  if (!/\.[cm]?[jt]sx?$/u.test(file)) return apiPaths(source);
  const parsed = parseSync(file, source, { sourceType: 'module' });
  const edits: { start: number; end: number; text: string }[] = [];
  walk(parsed.program as unknown as AstNode, (node, parents) => {
    if (node.type !== 'Literal' && node.type !== 'TemplateElement' && node.type !== 'JSXText') return;
    const raw = source.slice(node.start, node.end);
    if (raw.includes('ferretry-') || raw.includes('catalog-link:')) return;
    if (
      parents.some(
        parent =>
          parent.type === 'ImportDeclaration' ||
          parent.type === 'ExportAllDeclaration' ||
          (parent.type === 'ExportNamedDeclaration' && parent.source != null),
      )
    )
      return;
    if (/^['"](?:\.{1,2}\/|@)/u.test(raw)) return;
    let next = apiPaths(raw).replace(/\bfy catalog\b/gu, 'fy registry');
    if (node.regex != null && raw.includes('v1')) next = phrase(raw);
    if (
      owned &&
      !raw.includes('ferretry-catalog-') &&
      (node.type === 'JSXText' || /\s/u.test(raw) || /^['"]Catalogs?['"]$/u.test(raw))
    ) {
      // JSON fixture keys remain code fields until the code phase.
      if (!/^['"`]\s*[\[{]/u.test(raw)) next = phrase(next);
    }
    if (next !== raw) edits.push({ start: node.start, end: node.end, text: next });
  });
  if (owned)
    for (const comment of parsed.comments) {
      const raw = source.slice(comment.start, comment.end);
      const next = phrase(apiPaths(raw));
      if (next !== raw) edits.push({ start: comment.start, end: comment.end, text: next });
    }
  for (const edit of edits.sort((left, right) => right.start - left.start))
    source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
  return source;
}

/** The converter reads the retired vocabulary and writes only the new owner's vocabulary. */
function converterOutput(file: string, source: string): string {
  if (file.startsWith('migration/v4-to-v5/tests/'))
    return source
      .replaceAll("pluginId: 'catalogs'", "pluginId: 'registry'")
      .replaceAll('config/catalogs.yaml', 'config/registries.yaml')
      .replaceAll('config/registry.yaml', 'config/registries.yaml')
      .replaceAll("'catalogs.yaml'", "'registries.yaml'")
      .replaceAll("'registry.yaml'", "'registries.yaml'");
  if (file === 'migration/v4-to-v5/src/v5/targets.ts')
    return source.replace("CATALOGS: owned('catalogs',", "CATALOGS: owned('registry',");
  if (file !== 'migration/v4-to-v5/src/steps/catalogs.ts') return source;
  source = source
    .replace("const V5_DIR = 'state/catalogs';", "const V5_DIR = 'state/registry';")
    .replace("join(V5_DIR, 'catalogs.json')", "join(V5_DIR, 'registries.json')")
    .replace(/const CatalogsFile = [\s\S]*?(?=const STATIC_NOT_CARRIED)/u, block =>
      block.replace(/\b(defaultCatalogId|catalogIds|catalogs)\b/gu, codeWord),
    )
    .replaceAll('v5.catalogs', 'v5.registries')
    .replace('catalog: install.provenance.catalogId', 'registry: install.provenance.catalogId')
    .replace(
      'schema.safeParse({ format: FORMAT, schemaVersion: SCHEMA_VERSION, ...body })',
      'schema.safeParse({ format: FORMAT, schemaVersion: SCHEMA_VERSION, ...registryBody(file, body) })',
    );
  if (source.includes('function registryBody(')) return source;
  const conversion = `/** Rename only the known output fields; source documents and frozen content stay untouched. */
function registryBody(file: string, body: Record<string, unknown>): Record<string, unknown> {
  if (file === V4_CATALOGS) {
    const { defaultCatalogId, catalogs, ...rest } = body;
    return { ...rest, registries: catalogs, ...(defaultCatalogId === undefined ? {} : { defaultRegistryId: defaultCatalogId }) };
  }
  if (file === V4_CATALOG_MEMBERS || file === V4_CATALOG_SHARES) {
    const field = file === V4_CATALOG_MEMBERS ? 'members' : 'shares';
    const entries = body[field] as readonly { catalogIds: readonly string[] }[];
    return { ...body, [field]: entries.map(({ catalogIds, ...rest }) => ({ ...rest, registryIds: catalogIds })) };
  }
  if (file === V4_CATALOG_INSTALLS) {
    const installs = body.installs as readonly { provenance: { catalogId: string; catalogName: string } }[];
    return {
      ...body,
      installs: installs.map(({ provenance: { catalogId, catalogName, ...provenance }, ...rest }) => ({
        ...rest,
        provenance: { ...provenance, registryId: catalogId, registryName: catalogName },
      })),
    };
  }
  return body;
}

`;
  return source.replace('function landed<', `${conversion}function landed<`);
}

/** Identifier-level names exported by the old owner are the only symbolic changes made in other plugins. */
export function renameCode(file: string, source: string, owned: boolean, names: ReadonlySet<string>): string {
  const saved: string[] = [];
  const save = (value: string): string => {
    saved.push(value);
    return `__REGISTRY_PROTOCOL_${saved.length - 1}__`;
  };
  source = source.replace(/ferretry-catalog-(?:[a-z0-9-]+)?/gu, save);
  source = source.replace(/catalog-link:/gu, save);
  // Both types list MODEL catalogs: their 'catalogs' key is not this package. An earlier run's slip is put back.
  source = source.replace(
    /\b(HarnessRuntimeSwitch|ModelCatalogSourcesView)\[(['"])(?:catalogs|registry)\2\]/gu,
    (_, owner: string) => save(`${owner}['catalogs']`),
  );
  if (file === 'scripts/validate/ports-pending.ts')
    source = source.replace(/base\.pending\.includes\('catalogs'\)/gu, save);
  if (file.startsWith('migration/v4-to-v5/'))
    source = source.replace(/(?:state\/)?catalog-install(?:s|-prefs|\*)\.json/gu, save);
  if (/\.[cm]?[jt]sx?$/u.test(file)) {
    const parsed = parseSync(file, source, { sourceType: 'module' });
    const foreign = new Set<string>();
    const domains: { start: number; end: number; text: string }[] = [];
    walk(parsed.program as unknown as AstNode, node => {
      const raw = source.slice(node.start, node.end);
      if (node.type === 'Literal' && node.regex != null && raw.includes('ferretry-'))
        domains.push({ start: node.start, end: node.end, text: save(raw) });
      if (node.type !== 'ImportDeclaration' || typeof (node.source as AstNode)?.value !== 'string') return;
      const from = (node.source as AstNode).value as string;
      if (/^@ferretry\/plugin-(?:catalogs|registry)(?:\/|$)/u.test(from)) return;
      const inventoryImport =
        /^@ferretry\/(?:plugin-(?:runtimes|logins)|core-ferrets)(?:\/|$)/u.test(from) ||
        (file.startsWith('packages/plugins/mcp/') && /(?:^|\/)catalog\//u.test(from));
      if (owned ? !from.startsWith('@') : !inventoryImport) return;
      for (const specifier of node.specifiers as AstNode[])
        for (const key of ['local', 'imported']) {
          const name = (specifier[key] as AstNode | undefined)?.name;
          if (typeof name === 'string' && /catalog/iu.test(name) && !/^CatalogProvenance/u.test(name))
            foreign.add(name);
        }
    });
    for (const edit of domains.sort((left, right) => right.start - left.start))
      source = source.slice(0, edit.start) + edit.text + source.slice(edit.end);
    source = source.replace(/\b[A-Za-z_$][\w$]*\b/gu, word => (foreign.has(word) ? save(word) : word));
  }
  source = source
    .replace(/packages\/plugins\/(?:catalogs|registry)(?:\/[A-Za-z0-9_.*{}@:-]+)*/gu, path => {
      const tail = path.replace(/^packages\/plugins\/(?:catalogs|registry)/u, '');
      return HOME + codeWord(tail);
    })
    .replaceAll('@ferretry/plugin-catalogs', '@ferretry/plugin-registry')
    .replaceAll('@ferretry/plugin-registries', '@ferretry/plugin-registry')
    .replaceAll('packages/plugins/registries', 'packages/plugins/registry')
    .replaceAll('plugin-catalogs', 'plugin-registry');
  source = source
    .replaceAll('catalog.items', 'registry.items')
    .replaceAll('catalog.parts', 'registry.parts')
    .replaceAll('catalogs→', 'registry→')
    .replaceAll('catalog-install', 'registry-install')
    .replaceAll('share-catalog', 'share-registry');
  for (const name of REFERENCE_FILES) source = source.replaceAll(name, codeWord(name));
  source = source
    .replaceAll('docs/catalogs.md', 'docs/registry.md')
    .replaceAll('docs/registries.md', 'docs/registry.md')
    .replaceAll('docs/rebuild/ports/catalogs.md', 'docs/rebuild/ports/registry.md');
  if (owned) {
    source = codeWord(source);
    source = source.replaceAll('state/registries', 'state/registry');
    // Plugin ids are singular; list fields, tabs and state document names remain plural.
    source = source
      .replace(/\b(id|plugin|pluginId): (['"])registries\2/gu, '$1: $2registry$2')
      .replace(/\bdefinePort(<[^\n]+?>)?\((['"])registries\2\)/gu, 'definePort$1($2registry$2)')
      .replace(/\bdestinationCommands\((['"])registries\1/gu, 'destinationCommands($1registry$1')
      .replace(/\b(href|ref|state|databaseName)\((['"])registries\2/gu, '$1($2registry$2')
      .replace(/\bhref\(([^,\n]+), (['"])registries\2/gu, 'href($1, $2registry$2')
      .replaceAll('registries.changed', 'registry.changed')
      .replaceAll('registries.share-window', 'registry.share-window');
    source = source
      .replace(/(\/d\/[^/\s'"`]+\/)registries(?=\/|['"`?])/gu, '$1registry')
      .replace(
        /\bregistries\.(join|shared|sharing|add-skills(?:-row)?|skills-row|mcp-row|mcp-install)\b/gu,
        'registry.$1',
      )
      .replaceAll('fy-registries', 'fy-registry')
      .replaceAll('member-of-registries', 'member-of-registry')
      .replace(/\b(ref|peek|take)(<[^>\n]+>)?\((['"])registries\3/gu, '$1$2($3registry$3')
      .replace(/\b(peek|take)(<[^>\n]+>)?\(([^,\n]+), (['"])registries\4/gu, '$1$2($3, $4registry$4');
    if (file.includes('/tests/'))
      source = source.replaceAll(
        ".toEqual(['GET /v1/registry-installs', 'GET /v1/registries'])",
        ".toEqual(['GET /v1/registry-installs', 'GET /v1/registries'].sort())",
      );
    source = source.replace(/(\btakers:\s*\[[^\]]*)(['"])registries\2/gu, '$1$2registry$2');
    if (file.endsWith('/manifest.ts')) source = source.replace("title: 'Registries'", "title: 'Registry'");
    if (file.endsWith('/package.json')) source = source.replace('"id": "registries"', '"id": "registry"');
  } else {
    source = source.replace(/\bCatalogs\b/gu, 'Registry');
    const inventory =
      file.startsWith('packages/plugins/runtimes/') ||
      file.startsWith('packages/plugins/logins/') ||
      /^packages\/plugins\/mcp\/(?:daemon\/lib|tests\/(?:unit|integration))\/catalog\//u.test(file);
    source = source.replace(/\b[A-Za-z_$][\w$]*\b/gu, word =>
      names.has(word) && (!inventory || /^CatalogProvenance/u.test(word)) ? codeWord(word) : word,
    );
    // Outside the owning plugin these literal ids are plugin references. A plural data key stays plural.
    // Logins and Runtimes also own unrelated model catalogs and indexed-access keys.
    // Their named provenance types move, but inventory fields and local variables do not.
    if (
      !file.startsWith('packages/plugins/logins/') &&
      !file.startsWith('packages/plugins/runtimes/') &&
      !file.startsWith('migration/v4-to-v5/')
    )
      source = source.replace(/(['"])catalogs\1/gu, '$1registry$1');
    if (file.startsWith('packages/cli/') || file.startsWith('packages/app/') || file.startsWith('scripts/rebuild/'))
      source = source.replace(/(\[\s*['"])catalog(['"]\s*[,\]])/gu, '$1registry$2');
    source = source
      .replaceAll('catalogs.changed', 'registry.changed')
      .replaceAll('catalogs.share-window', 'registry.share-window');
    source = provenanceFields(file, source);
  }
  if (file.endsWith('.tsv') && file.startsWith('docs/'))
    source = source.replace(/(^|\t|,)catalogs(?=\t|,|$)/gmu, '$1registry');
  if (file === 'scripts/gen/tests/checks.test.ts')
    source = source
      .replaceAll("catalogs: ['app']", "registry: ['app']")
      .replaceAll('pendingHalves catalogs app', 'pendingHalves registry app');
  if (file === 'packages/plugins/mcp/composition.tsv') {
    // A merge may put our row among later host rows; keep all rows and a stable order.
    source = source.replace(/^oversize\tmanifest.ts\t513\t2027-01-31\trename only\n?/gmu, '');
    if (!source.includes('oversize\tmanifest.ts\t')) source += 'oversize\tmanifest.ts\t513\t2027-01-31\trename only\n';
  }
  if (file === 'packages/cli/tests/unit/plugin-switch.test.ts')
    source = renameWords(file, source.replace(/\bcatalogs\b/gu, 'registry').replaceAll('Catalogs', 'Registry'), true);
  if (file === 'packages/cli/tests/unit/s6-small.test.ts')
    source = renameWords(
      file,
      source
        .replace(/\bcatalogs(?=\s*:)/gu, 'registries')
        .replaceAll(".property('registry')", ".property('registries')"),
      true,
    );
  // These are references to the owner's live screen ids and addresses, including test map keys.
  if (file.startsWith('packages/app/'))
    source = source
      .replace(/\b(?:catalogs|registries)\.(join|sharing)(?=[/'"`\s-]|$)/gu, 'registry.$1')
      .replace(/\/sharing\/(?:catalogs|registry)(?=[/'"`?\s]|$)/gu, '/sharing/registries');
  if (file === 'packages/app/tests/unit/router/routes.test.ts')
    source = source.replaceAll("tab: 'registry'", "tab: 'registries'");
  if (
    file === 'packages/app/tests/unit/shell/catalogs-join-arrival.test.tsx' ||
    file === 'packages/app/tests/unit/shell/registries-join-arrival.test.tsx'
  )
    source = source.replaceAll("entry.id === 'registries'", "entry.id === 'registry'");
  if (file === 'packages/cli/tests/unit/group-default.test.ts')
    source = source.replace(/\bcatalog\b/gu, 'registry').replace(/\bcatalogs\b/gu, 'registries');
  if (file === 'packages/core/kernel/tests/unit/host-config/agent-reach-table.test.ts')
    source = source.replaceAll('catalogs.yaml', 'registries.yaml');
  if (file === 'packages/core/vault/tests/unit/daemon/per-needer.test.ts')
    source = source.replace(/\bcatalogs(?=\s*:)/gu, 'registry');
  if (file === 'scripts/rebuild/guarantees.ts') source = source.replaceAll('\\bCatalogs\\b', '\\bRegistry\\b');
  if (file.startsWith('scripts/rebuild/') || file.startsWith('docs/'))
    source = source.replaceAll('worker:catalogs-link-store', 'worker:registries-link-store');
  if (
    file === 'packages/core/kernel/tests/unit/host-session/signer.test.ts' ||
    file === 'packages/core/kernel/tests/unit/host-session/layer.test.ts'
  )
    // Changing an API method's spelling changes its lexical position, never its signed label.
    source = source.replace(
      /(Object\.keys\([^\n]+\)\.sort\(\)\)\.toEqual\()(\[[^\]]*\b(?:signCatalog|signRegistry)\b[^\]]*\])(?=\);)/gu,
      '$1$2.sort()',
    );
  if (file === 'scripts/validate/ports-pending.ts')
    source = source.replace(
      'if (before.has(id)) continue;',
      "if (before.has(id) || (id === 'registry' && base.pending.includes('catalogs'))) continue;",
    );
  if (file === 'scripts/validate/unwired-seams.ts')
    source = source.replace(
      'b.seam === entry.seam',
      "b.seam.replace(/^hook:catalog\\./u, 'hook:registry.') === entry.seam",
    );
  if (
    file === 'scripts/validate/migration-isolated.sh' &&
    !source.includes(':(exclude)scripts/local/rename-registry.ts')
  )
    source = source.replace(
      '  ":(exclude)scripts/validate/migration-isolated.sh"',
      '  ":(exclude)scripts/validate/migration-isolated.sh"\n' +
        '  ":(exclude)scripts/local/rename-registry.ts" # Rewrites converter outputs; never imports it.\n' +
        '  ":(exclude)packages/plugins/registry/tests/unit/registry-rename.test.ts" # Checks that v4 inputs survive the rewrite.',
    );
  return converterOutput(
    file,
    source.replace(/__REGISTRY_PROTOCOL_(\d+)__/gu, (_, index: string) => saved[Number(index)] as string),
  );
}

function git(args: string[]): string {
  const result = Bun.spawnSync(['git', ...args]);
  if (result.exitCode !== 0 && result.exitCode !== 1) throw new Error(result.stderr.toString());
  return result.stdout.toString();
}

/** A longer replacement name may wrap a line; retain the existing declared size by trimming only blank code separators. */
function retainSizeBudgets(files: readonly string[]): readonly string[] {
  const caps = new Map<string, number>();
  const roots = new Set(['', ...files.map(file => /^packages\/(?:core|plugins)\/[^/]+/u.exec(file)?.[0] ?? '')]);
  for (const root of roots) {
    const declaration = root === '' ? 'composition.tsv' : `${root}/composition.tsv`;
    if (!existsSync(declaration)) continue;
    for (const row of readFileSync(declaration, 'utf8').split('\n')) {
      const [kind, path, limit] = row.split('\t');
      if (kind === 'oversize' && path && Number(limit) > 0)
        caps.set(root === '' ? path : `${root}/${path}`, Number(limit));
    }
  }
  const linesOf = (text: string): number => text.split('\n').length - Number(text.endsWith('\n'));
  const trimmed: string[] = [];
  for (const file of files) {
    const cap = caps.get(file);
    if (cap === undefined || !/\.[cm]?[jt]sx?$/u.test(file)) continue;
    const source = readFileSync(file, 'utf8');
    const excess = linesOf(source) - cap;
    if (excess <= 0) continue;
    const parsed = parseSync(file, source, { sourceType: 'module' });
    const held = parsed.comments.map(comment => ({ start: comment.start, end: comment.end }));
    walk(parsed.program as unknown as AstNode, node => {
      if (node.type === 'TemplateLiteral' || node.type === 'Literal') held.push({ start: node.start, end: node.end });
    });
    const remove = new Set<number>();
    let offset = 0;
    const lines = source.split('\n');
    for (let index = 0; index < lines.length && remove.size < excess; index++) {
      const line = lines[index] as string;
      if (
        /^\s*$/u.test(line) &&
        offset < source.length &&
        !held.some(span => offset < span.end && offset + line.length + 1 > span.start)
      )
        remove.add(index);
      offset += line.length + 1;
    }
    if (remove.size !== excess) throw new Error(`Rename exceeds the existing ${cap}-line limit in ${file}`);
    writeFileSync(file, lines.filter((_, index) => !remove.has(index)).join('\n'));
    trimmed.push(file);
  }
  if (trimmed.length > 0) {
    const result = Bun.spawnSync(['nix', 'fmt', '--', ...trimmed], { stdout: 'pipe', stderr: 'pipe' });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString() + result.stdout.toString());
    for (const file of trimmed)
      if (linesOf(readFileSync(file, 'utf8')) > (caps.get(file) as number))
        throw new Error(`Formatting grew ${file} beyond its existing declared size`);
  }
  return trimmed;
}

if (import.meta.main) {
  const mode = process.argv[2];
  if (mode !== '--words' && mode !== '--code') throw new Error('Use --words or --code from the worktree root.');
  const listed = new Set(
    [
      'scripts/validate/migration-isolated.sh',
      'scripts/validate/unwired-seams.ts',
      'scripts/gen/tests/checks.test.ts',
      'packages/plugins/mcp/composition.tsv',
      'packages/cli/tests/unit/plugin-switch.test.ts',
      'packages/cli/tests/unit/s6-small.test.ts',
      'packages/core/ferrets/daemon/lib/session/runtime-control/ferret-control.ts',
      ...CONSUMER_FIXTURES,
      ...git(['grep', '-Il', '-e', 'catalog', '-e', 'Catalog', '-e', 'CATALOG', '--', '.']).trim().split('\n'),
      ...git(['ls-files', '--', OLD_HOME, HOME]).trim().split('\n'),
      ...git(['ls-files', '--others', '--exclude-standard', '--', OLD_HOME, HOME]).trim().split('\n'),
    ].filter(Boolean),
  );
  const names = new Set<string>();
  for (const file of listed)
    if (
      existsSync(file) &&
      (file.startsWith(`${OLD_HOME}/`) ||
        file.startsWith(`${HOME}/`) ||
        INFRASTRUCTURE.has(file) ||
        REFERENCE_FILES.some(name => file.endsWith(`/${name}`))) &&
      file.endsWith('.ts')
    ) {
      const parsed = parseSync(file, readFileSync(file, 'utf8'), { sourceType: 'module' });
      walk(parsed.program as unknown as AstNode, node => {
        if (node.type !== 'ExportNamedDeclaration') return;
        const declaration = node.declaration as AstNode | undefined;
        const ids = [
          declaration?.id,
          ...((declaration?.declarations as AstNode[] | undefined) ?? []).map(entry => entry.id),
          ...((node.specifiers as AstNode[] | undefined) ?? []).map(entry => entry.exported),
        ] as (AstNode | undefined)[];
        for (const id of ids) if (typeof id?.name === 'string' && /catalog/iu.test(id.name)) names.add(id.name);
      });
    }
  for (const name of ['signCatalog', 'catalogInstall', 'shareCatalog']) names.add(name);
  if (existsSync(SYMBOLS)) for (const name of JSON.parse(readFileSync(SYMBOLS, 'utf8')) as string[]) names.add(name);
  for (const plain of [
    'catalog',
    'catalogs',
    'catalogId',
    'catalogIds',
    'catalogName',
    'Catalog',
    'Catalogs',
    'CATALOG',
    'CATALOGS',
    'RuntimeCatalogSchema',
  ])
    names.delete(plain);
  if (mode === '--code') writeFileSync(SYMBOLS, `${JSON.stringify([...names].sort(), null, 2)}\n`);
  const symbolic = (source: string): boolean =>
    [...source.matchAll(/\b[A-Za-z_$][\w$]*\b/gu)].some(
      match => names.has(match[0]) && !/^catalog(?:Id|Ids|Name|s)?$/u.test(match[0]),
    );
  let changed = 0;
  const formatted: string[] = [];
  for (const file of listed) {
    if (
      file === SELF ||
      file === SYMBOLS ||
      /\/(?:v4|v4-home|v4-fixture)\//u.test(file) ||
      !existsSync(file) ||
      !/\.(?:[cm]?[jt]sx?|md|jsonc?|yaml|yml|tsv|txt|sh|toml|nix|lock)$/u.test(file)
    )
      continue;
    const owned = file.startsWith(`${OLD_HOME}/`) || file.startsWith(`${HOME}/`);
    const before = readFileSync(file, 'utf8');
    const reference =
      owned ||
      before.includes(OLD_HOME) ||
      before.includes('@ferretry/plugin-catalogs') ||
      /['"]catalogs['"]|\/v1\/(?:shared\/)?catalog/gu.test(before) ||
      /\[\s*(['"])catalog\1\s*[,\]]/gu.test(before) ||
      REFERENCE_FILES.some(name => before.includes(name)) ||
      before.includes('catalog.items') ||
      before.includes('catalog.parts') ||
      before.includes('catalogs→') ||
      (file.startsWith('packages/app/') &&
        /\bcatalogs\.(?:join|sharing)\b|\/sharing\/(?:catalogs|registry)\b/gu.test(before)) ||
      file === 'scripts/validate/migration-isolated.sh' ||
      file === 'scripts/validate/unwired-seams.ts' ||
      file === 'scripts/gen/tests/checks.test.ts' ||
      file === 'packages/plugins/mcp/composition.tsv' ||
      file === 'packages/cli/tests/unit/plugin-switch.test.ts' ||
      file === 'packages/cli/tests/unit/s6-small.test.ts' ||
      file === 'packages/core/ferrets/daemon/lib/session/runtime-control/ferret-control.ts' ||
      CONSUMER_FIXTURES.has(file) ||
      INFRASTRUCTURE.has(file) ||
      symbolic(before);
    if (!reference && !file.startsWith('docs/') && !file.startsWith('migration/v4-to-v5/')) continue;
    const words = renameWords(file, before, owned);
    const dedicated = REFERENCE_FILES.some(name => file.endsWith(`/${name}`));
    const after =
      mode === '--code' ? renameCode(file, words, owned || INFRASTRUCTURE.has(file) || dedicated, names) : words;
    const next =
      mode === '--code' && owned
        ? `${HOME}/${codeWord(file.slice((file.startsWith(OLD_HOME) ? OLD_HOME : HOME).length + 1))}`
        : mode === '--code' && file === 'docs/catalogs.md'
          ? 'docs/registry.md'
          : mode === '--code' && file === 'docs/rebuild/ports/catalogs.md'
            ? 'docs/rebuild/ports/registry.md'
            : mode === '--code' && dedicated
              ? file.slice(0, file.lastIndexOf('/') + 1) + codeWord(file.slice(file.lastIndexOf('/') + 1))
              : file;
    if (after !== before || next !== file) {
      mkdirSync(dirname(next), { recursive: true });
      if (next !== file) renameSync(file, next);
      writeFileSync(next, after);
      formatted.push(next);
      changed += 1;
    }
  }
  if (mode === '--code' && existsSync(`${OLD_HOME}/node_modules`) && !existsSync(`${HOME}/node_modules`))
    renameSync(`${OLD_HOME}/node_modules`, `${HOME}/node_modules`);
  if (formatted.length > 0) {
    const result = Bun.spawnSync(['nix', 'fmt', '--', ...formatted], { stdout: 'pipe', stderr: 'pipe' });
    if (result.exitCode !== 0) throw new Error(result.stderr.toString() + result.stdout.toString());
  }
  // A base merge can restore whitespace in an already-renamed composition root.
  const budgeted = [
    ...new Set([...formatted, 'packages/plugins/mcp/daemon/index.ts', 'packages/plugins/mcp/manifest.ts']),
  ].filter(existsSync);
  changed += retainSizeBudgets(budgeted).filter(file => !formatted.includes(file)).length;
  console.log(`${mode}: ${changed} files changed`);
}
