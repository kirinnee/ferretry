/**
 * What a member's change reaches, from the SAME scope closure Ready CI used (`scripts/ci/scope.ts`): the plugins its
 * changed files select (themselves and everything that depends on them), and whether the run would be FULL.
 * Imported lazily because it reads a whole workspace.
 */
import type { ScopeReader } from './git.ts';

export const scopeReader: ScopeReader = {
  async reach(root, baseSha, headSha) {
    const scope = await import('../../ci/scope.ts');
    const changed = scope.changedFiles(root, baseSha, headSha);
    if (!('files' in changed)) return { full: true, plugins: new Set<string>(), changed: [] };
    const graph = await scope.readGraph(root);
    const decision = scope.selectScope({
      event: 'pull_request',
      baseRef: scope.SCOPED_BASE_REF,
      labels: [],
      changed: changed.files,
      packages: graph.packages,
      dependsOn: graph.dependsOn,
      opaque: graph.opaque,
      readers: graph.readers,
    });
    if (decision.mode === 'full') return { full: true, plugins: new Set<string>(), changed: changed.files };
    return { full: false, plugins: new Set(decision.selected.map(pkg => pkg.rel)), changed: changed.files };
  },
  async packages(root) {
    const scope = await import('../../ci/scope.ts');
    return (await scope.readGraph(root)).packages.map(pkg => pkg.rel);
  },
};
