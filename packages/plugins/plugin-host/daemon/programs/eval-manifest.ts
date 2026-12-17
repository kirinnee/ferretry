/**
 * The program the daemon runs in a CHILD process to read a plugin's manifest (`bun run eval-manifest.mjs`). Its stdin is
 * the manifest's `definePlugin( … )` expression, ALREADY PROVEN to hold only literals and the SDK's builders
 * (`lib/manifest-source.ts`); its stdout is one JSON line, `{ ok: true, manifest }` or `{ ok: false, error }`. The
 * expression runs in a fresh context that holds only the builders (no process, no files, no network), under a time limit,
 * so even a check that missed something has nothing to reach. The text is a string because a compiled daemon has no source
 * to run: it writes this file into its own state folder and starts Bun on it. It uses no backtick and no `${`.
 */
export const EVAL_PROGRAM = String.raw`
import vm from 'node:vm';
const SDK = [
  '(function () {',
  '  var METHODS = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) (\\/\\S*)$/;',
  '  function parse(key) {',
  '    var m = METHODS.exec(key);',
  '    if (!m) throw new TypeError("route key " + JSON.stringify(key) + " is not METHOD /path");',
  '    return { method: m[1], path: m[2] };',
  '  }',
  '  function keyed(key, d) { var p = parse(key); return Object.assign({}, d, p, { key: key }); }',
  '  return {',
  '    definePlugin: function (m) { return m; },',
  '    route: keyed,',
  '    verb: function (line, o) { return Object.assign({}, o || {}, { verb: line }); },',
  '    tool: function (name, d) { return Object.assign({}, d, { name: name }); },',
  '    screen: function (id, o) { return Object.assign({}, o, { id: id }); },',
  '    panel: function (slot, o) { return { slot: slot, id: o.id, order: o.order }; },',
  '    settingsTab: function (id, o) { return Object.assign({}, o, { id: id }); },',
  '    renderer: function (kind, o) { return kind === "ask" ? { kind: kind, source: o.source, key: "ask:" + o.source } : { kind: kind, prefix: o.prefix, key: "reference:" + o.prefix }; },',
  '    appAction: function (id, o) { return Object.assign({}, o, { id: id }); },',
  '    cap: function (capability, axis, o) { return Object.assign({ capability: capability, axis: axis }, o || {}); },',
  '    audit: function (kind) { return { record: kind }; }',
  '  };',
  '})()',
].join('\n');
function say(value) { process.stdout.write(JSON.stringify(value) + '\n'); }
const chunks = [];
for await (const chunk of Bun.stdin.stream()) chunks.push(chunk);
const expression = Buffer.concat(chunks).toString('utf8');
try {
  const context = vm.createContext();
  vm.runInContext('delete globalThis.console;', context);
  vm.runInContext('var __sdk = ' + SDK + '; var definePlugin = __sdk.definePlugin, route = __sdk.route, verb = __sdk.verb, tool = __sdk.tool, screen = __sdk.screen, panel = __sdk.panel, settingsTab = __sdk.settingsTab, renderer = __sdk.renderer, appAction = __sdk.appAction, cap = __sdk.cap, audit = __sdk.audit;', context, { timeout: 1000 });
  const text = vm.runInContext('JSON.stringify(' + expression + ')', context, { timeout: 2000 });
  if (typeof text !== 'string' || text.length > 1048576) say({ ok: false, error: 'the manifest is empty or larger than 1 MiB' });
  else say({ ok: true, manifest: JSON.parse(text) });
} catch (error) {
  say({ ok: false, error: String(error && error.message ? error.message : error).slice(0, 500) });
}
`;
