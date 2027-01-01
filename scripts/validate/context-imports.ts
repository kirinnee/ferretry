/** Cross-package code meets only through contracts (type edges too), except the registries and named seams below. */
import { type Check, type Finding, runMain } from '../gen/lib/check.ts';
import type { Area, ImportEdge } from '../gen/lib/imports.ts';
import { isRemotesWorkerImport } from './remotes-worker-imports.ts';
import { tailHostExemption } from './tail-host-exemption.ts';
import { exemptTestImport } from './test-import-exemptions.ts';
/** The @ferretry/app subpaths a test may import beside the root: one list, so the check and its message agree. */
const TEST_SUBPATHS = '/ui /worker /testing /testing/browser /testing/router /testing/shell /testing/settings-shell';
const TEST_APP_SUBPATHS = ['', ...TEST_SUBPATHS.split(' ')];
const TESTS_MAY_IMPORT = `@ferretry/app, ${TEST_SUBPATHS.replaceAll(' ', ', ').replace(/, (?=[^,]*$)/, ' and ')}`;
const ZOD_ONLY = new Set(['zod']);

/** Why an edge is refused, or undefined when it is allowed. Pure; the planted-violation tests drive it. */
export function refusal(edge: ImportEdge): string | undefined {
  const from = edge.fromArea;
  if (from === 'generated') return undefined;
  if (edge.external !== undefined) {
    if ((from === 'contract' || from === 'kernel-contract') && !ZOD_ONLY.has(edge.external))
      return `a contract imports only zod, @ferretry/std, @ferretry/kernel/contract and contracts, not ${edge.external}`;
    if (from === 'manifest' && !ZOD_ONLY.has(edge.external))
      return `a manifest imports only the kernel SDK, the kernel contract and contracts, not ${edge.external}`;
    return undefined;
  }
  const to = edge.toArea as Area | undefined;
  const toPkg = edge.toPkg;
  if (to === undefined || toPkg === undefined) return undefined;
  const same = toPkg === edge.fromPkg;
  const toStd = toPkg.kind === 'shared';
  const name = `${toPkg.name}${to === 'root' ? '' : ` (${to})`}`;

  // Rule 2: a contract's imports.
  if (from === 'contract' || from === 'kernel-contract') {
    // Its own folders' barrels (`contract/generated/<folder>.ts`, written by the generator from `contract/<folder>/`).
    if (from === 'contract' && to === 'generated' && same && /^\.\/generated\/[a-z-]+\.ts$/.test(edge.specifier))
      return undefined;
    if (toStd || to === 'kernel-contract' || to === 'contract') return undefined;
    return `a contract imports only zod, @ferretry/std, @ferretry/kernel/contract and contracts, not ${name}`;
  }
  // Rule 4: a manifest's imports.
  if (from === 'manifest' || from === 'kernel-plugin') {
    // Its own fragments' list (`manifest/generated/actions.ts`, written by the generator from `manifest/actions/`).
    if (from === 'manifest' && to === 'generated' && same && edge.specifier === './manifest/generated/actions.ts')
      return undefined;
    // Its own fragments and kit (`manifest/actions/*.ts`, `manifest/kit.ts`): the same manifest, split across files.
    if (from === 'manifest' && to === 'manifest' && same) return undefined;
    if (to === 'kernel-manifest' || to === 'kernel-contract' || to === 'contract' || toStd) return undefined;
    return `a manifest imports only @ferretry/kernel/manifest, @ferretry/kernel/contract and contracts, not ${name}`;
  }
  if (toStd) return undefined;
  if (isRemotesWorkerImport(edge)) return undefined; // The worker program's two named seams and its proof's fixtures

  // The app shell's public browser facilities are the common seam for app halves.
  // Tests may also use its shared harness; daemon/CLI halves and private src paths may not.
  if (toPkg.name === '@ferretry/app') {
    if ((from === 'app' || from === 'tests') && ['@ferretry/app', '@ferretry/app/ui'].includes(edge.specifier))
      return undefined;
    if (from === 'tests' && edge.specifier === '@ferretry/app/testing') return undefined;
  }

  if (same) {
    if (from === 'tests' || from === 'other' || from === 'root') return undefined;
    if (from.startsWith('kernel-')) {
      if (from === 'kernel-manifest' && (to === 'kernel-host' || to === 'kernel-testing'))
        return `the manifest SDK imports only the kernel contract, not ${to}`;
      return undefined;
    }
    if (from === 'contract-testing') {
      if (to === 'contract' || to === 'contract-testing') return undefined;
      return `contract/testing imports only its contract and other contracts' testing, not ${to}`;
    }
    // A half: its own area, its manifest and its contract. The Kernel's app half has the kernel's own: its manifest
    // (`plugin.ts`), the manifest SDK and the contract, the three every other half reaches by package name.
    if (to === from || to === 'manifest' || to === 'contract') return undefined;
    // The half's own feature list (`daemon/generated/features.ts`, written by the generator from `daemon/features/`).
    if (from === 'daemon' && to === 'generated' && /^\.\/generated\/features\.ts$/.test(edge.specifier))
      return undefined;
    // The half's own verb list (`cli/generated/verbs.ts`, written by the generator from `cli/verbs/`).
    if (from === 'cli' && to === 'generated' && /^\.\/generated\/verbs\.ts$/.test(edge.specifier)) return undefined;
    if (tailHostExemption(edge)) return undefined; // the Ferrets daemon's end of the Tail link
    if (from === 'app' && (to === 'kernel-plugin' || to === 'kernel-manifest' || to === 'kernel-contract'))
      return undefined;
    return `the ${from} half imports its own ${to} files; halves share only the manifest and the contract`;
  }

  // App halves use public shell APIs; their tests additionally use testing, browser, router and Settings-shell support.
  if (toPkg.kind === 'shell' && toPkg.name === '@ferretry/app' && edge.specifier.startsWith('@ferretry/app')) {
    const subpath = edge.specifier.slice('@ferretry/app'.length);
    if (from === 'tests' && TEST_APP_SUBPATHS.includes(subpath)) return undefined;
    if (from === 'app' && ['', '/ui', '/worker'].includes(subpath)) return undefined;
    // THE PURE SUBPATHS A WORKER CAN IMPORT (r12 H11): the numbers of the frames code runs in, and the reference grammar. The root
    // entry starts the whole shell, which a Web Worker must not carry (`tests/integration/app/durian-worker-bundle.test.ts`
    // holds the Durian worker to it), so these two files of plain data and pure functions have entries of their own.
    if (from === 'app' && ['/fy-render', '/references/grammar'].includes(subpath)) return undefined;
    // THE PICTURE VIEWER'S OWN ENTRY: a chat fetches the viewer only when a picture is on screen (`conversation/app/image-viewer-piece.ts`).
    // A dynamic import of the whole `/ui` barrel would make the viewer's chunk share, and so split, half of the shell's first load
    // (measured: +6 KB gzip), so the one file that is the viewer has an entry of its own.
    if (from === 'app' && subpath === '/ui/image-viewer') return undefined;
    if (from === 'tests')
      return `${edge.specifier} is not the app shell's public API: tests import ${TESTS_MAY_IMPORT} only`;
    return `${edge.specifier} is imported only by app halves (and @ferretry/app/testing only by tests)`;
  }

  // ONE PUBLIC APP EXPORT: Runtimes' import kit (`@ferretry/plugin-runtimes/import-kit`, r10 O8) is what Claude Code's and Codex's
  // onboarding pages are built on. An app half may import exactly that specifier; no other path of Runtimes' app half, no wildcard.
  if (from === 'app' && edge.specifier === '@ferretry/plugin-runtimes/import-kit') return undefined;

  // The build seam: a plugin's build needs (workers, aliases, a build-time transform) live in its `app/vite-<name>.ts`, and
  // the shell's single `vite.config.ts` takes them from there. There is no per-plugin `build.ts` yet, and a config
  // that cannot import them cannot apply them; nothing else of a plugin's half is reachable this way.
  if (
    edge.fromPkg.kind === 'shell' &&
    edge.from.endsWith('/vite.config.ts') &&
    to === 'app' &&
    /\/app\/vite-[a-z][a-z-]*\.ts$/u.test(edge.specifier)
  )
    return undefined;

  // The narrow test-import exemptions are a table of named rows (a new lane adds one row there, never a line here).
  if (exemptTestImport(edge, to, toPkg)) return undefined;
  // Another package.
  switch (to) {
    case 'kernel-contract':
    case 'contract':
      return undefined;
    case 'kernel-manifest':
      return from === 'contract-testing' || ['daemon', 'app', 'cli', 'tests', 'root', 'other'].includes(from)
        ? undefined
        : `${from} may not import the manifest SDK`;
    case 'kernel-testing':
    case 'contract-testing':
      return from === 'tests' || from === 'contract-testing' || from === 'kernel-testing'
        ? undefined
        : `${to === 'kernel-testing' ? '@ferretry/kernel/testing' : `${toPkg.name}/contract/testing`} is for tests only`;
    case 'kernel-worker':
      return from === 'daemon' || from === 'tests' || from === 'kernel-testing'
        ? undefined
        : "@ferretry/kernel/worker is imported only by a daemon half's worker module";
    case 'kernel-host':
      return edge.fromPkg.kind === 'shell' || from === 'tests' || from === 'kernel-testing'
        ? undefined
        : '@ferretry/kernel/host is imported only by the shells and the test host';
    default:
      return `imports ${name}; another package is reached only through its contract (the generated registries load halves)`;
  }
}

export const check: Check = {
  name: 'context-imports',
  summary: 'packages meet only through contracts',
  async run(ctx) {
    const model = await ctx.model();
    const findings: Finding[] = [];
    for (const edge of model.edges) {
      if (ctx.packageId !== undefined && edge.fromPkg.id !== ctx.packageId) continue;
      const why = refusal(edge);
      if (why !== undefined)
        findings.push({
          check: 'context-imports',
          where: `${edge.from.slice(model.ws.root.length + 1)}:${edge.line}`,
          message: `${edge.specifier}: ${why}`,
        });
    }
    return findings;
  },
};

if (import.meta.main) await runMain(check, process.argv.slice(2));
