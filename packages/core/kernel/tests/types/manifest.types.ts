/**
 * Type-level tests for the manifest SDK: a half must implement exactly what its manifest declares.
 * Compiled by `tsc --noEmit`, never run.
 */
import { z } from 'zod';
import { ALLOW, defineEvent, defineHook, definePort, jsonResponse, policyRef } from '../../contract/index.ts';
import { definePlugin, implementCli, implementDaemon, route, tool, verb } from '../../manifest/index.ts';

interface SampleApi {
  count(): number;
}
interface OtherApi {
  name(): string;
}
const SamplePort = definePort<SampleApi>('sample');
const OtherPort = definePort<OtherApi>('other');
const Started = defineEvent('other.started', z.strictObject({ id: z.string() }));
const StartDecide = defineHook('start.decide', { mode: 'decide', input: z.strictObject({ ferret: z.string() }) });
const Sources = defineHook('sample.sources', {
  mode: 'provide',
  key: z.string(),
  value: z.strictObject({ form: z.boolean() }),
});

const cap = policyRef('capability', 'sample');

const manifest = definePlugin({
  id: 'sample',
  title: 'Sample',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: ['command'],
  needs: { other: OtherPort },
  provides: { sample: SamplePort },
  actions: {
    routes: [
      route('GET /v1/sample', {
        minimum: 'operator',
        caller: 'any',
        capability: { capability: cap, axis: 'use' },
        audit: { skip: 'read' },
        guard: { none: 'no pane text' },
      }),
    ],
    agentTools: [
      tool('sample_count', {
        minimum: 'authenticated',
        caller: 'any',
        audit: { skip: 'read' },
        guard: { none: 'counts only' },
      }),
    ],
    cli: [verb('sample count')],
  },
  data: { subscribes: [Started] },
  hooks: {
    takes: [{ hook: StartDecide }, { hook: Sources, key: 'sample' }],
  },
});

export const daemon = implementDaemon(manifest, {
  build: ctx => {
    const other: OtherApi = ctx.needs.other;
    return {
      routes: { 'GET /v1/sample': async () => jsonResponse({ name: other.name() }) },
      tools: { sample_count: async () => ({ text: '1' }) },
      provides: { sample: { count: () => 1 } },
      hooks: {
        'start.decide': input => (input.ferret === 'x' ? ALLOW : { allow: false, reason: 'no' }),
        'sample.sources:sample': { form: true },
      },
      subscribers: { 'other.started': payload => void payload.id },
    };
  },
});

export const missingRoute = implementDaemon(manifest, {
  build: () => ({
    // @ts-expect-error a declared route with no handler does not compile
    routes: {},
    tools: { sample_count: async () => ({ text: '1' }) },
    provides: { sample: { count: () => 1 } },
    hooks: { 'start.decide': () => ALLOW, 'sample.sources:sample': { form: true } },
    subscribers: { 'other.started': () => undefined },
  }),
});

// A handler for an UNDECLARED route type-checks (TypeScript does not check excess keys in a returned object); the
// generator's `manifest-match` check refuses it (§7.9).

export const cli = implementCli(manifest, { build: () => ({ verbs: { 'sample count': async () => 0 } }) });

// A word the kernel does not read is no declaration, beside the sections or inside one.
definePlugin({
  id: 'stray',
  title: 'Stray',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],
  data: { subscribes: [Started] },
  // @ts-expect-error a state file is declared in `data.state`; here nobody reads it
  state: [],
});
definePlugin({
  id: 'stray-inside',
  title: 'Stray inside',
  version: '5.0.0',
  api: 5,
  core: false,
  kinds: [],
  // @ts-expect-error `data` has no `states`
  data: { subscribes: [Started], states: [] },
});

// A plugin that declares nothing need implement nothing.
const empty = definePlugin({ id: 'empty', title: 'Empty', version: '5.0.0', api: 5, core: false, kinds: [] });
export const emptyDaemon = implementDaemon(empty, { build: () => ({}) });
