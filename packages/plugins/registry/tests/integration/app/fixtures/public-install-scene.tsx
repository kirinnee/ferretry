/** Real public-review sheet and shipped styles; only the daemon answers are scripted. */
import { createRoot } from 'react-dom/client';
import { Suspense, type ComponentType } from 'react';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { DaemonCallError } from '@ferretry/app';
import {
  PublicInstallSheet,
  type PublicInstallStart,
} from '../../../../app/features/registries/public-install-sheet.tsx';
import { daemonConnection } from '../../../../app/lib/machine.ts';
import { RegistryInstallPreviewSchema, RegistryInstalledSchema } from '../../../../contract/wire/index.ts';
import { fakeClient } from '../../../unit/app/support/registry-client.ts';
import { installPreview, installRecord, INSTALL_ID } from '../../../unit/app/support/registry-views.ts';
import { registeredSettings } from '@ferretry/app/testing/settings-shell';

const params = new URLSearchParams(location.search);
const mode = params.get('mode') === 'dark' ? 'dark' : 'light';
const kind = params.get('case') ?? 'mcp';
Object.assign(document.documentElement.dataset, { style: 'studio', palette: 'studio', mode, theme: `studio-${mode}` });
const full = 'b'.repeat(40);
const skill = kind === 'skill';
const locator = skill
  ? { type: 'github' as const, owner: 'example', repo: 'tools', ref: full, path: 'skills/notes' }
  : { type: 'list' as const, list: 'mcp-registry', key: 'io.example/weather', version: '2.3.4' };
const publicOrigin = {
  source: 'public',
  url: skill
    ? `https://github.com/example/tools/tree/${full}/skills/notes`
    : 'https://registry.modelcontextprotocol.io/v0.1/servers/io.example%2Fweather/versions/2.3.4',
  namespace: skill ? 'example/tools' : 'io.example/weather',
  revision: skill ? full : '2.3.4',
  signedByPerson: false,
  sourceKey: 'public-example',
  kind: skill ? 'skill' : 'mcp',
  name: skill ? 'notes' : 'weather',
  digest: `sha256:${'a'.repeat(64)}`,
};
const { publisher: _publisher, ...base } = installPreview();
const preview = RegistryInstallPreviewSchema.parse({
  ...base,
  provenance: publicOrigin,
  target: skill ? { scope: 'project', projectRoot: '/work/notes', harness: 'claude' } : { scope: 'machine' },
  destination: skill ? 'Notes › .claude/skills/notes' : 'the MCP setup weather on this machine',
  review: skill
    ? [
        {
          label: 'Skill file SKILL.md',
          text: '# Notes\nRead every note before writing.\n\nKeep the person’s words intact and name every source.',
          document: true,
        },
        {
          label: 'Skill file scripts/notes.sh (executable in source)',
          text: '#!/usr/bin/env sh\nprintf "%s\\n" "Notes stay on this machine."',
          document: true,
        },
      ]
    : [
        { label: 'Starts', text: 'npx -y @example/weather@2.3.4 --mode=read-only', document: false },
        { label: 'Network host', text: 'weather.example.org', document: false },
        { label: 'REGION suggestion · Shown only. Never filled in for you.', text: 'west', document: false },
      ],
  secrets: [],
  warnings: [],
  ...(kind === 'update' ? { replaces: { installId: INSTALL_ID, version: '2.0.0' } } : {}),
});
const signed = installPreview({
  target: { scope: 'machine' },
  destination: 'the MCP setup acme-mcp on this machine',
  secrets: [],
  review: [
    { label: 'Starts', text: 'npx -y @example/signed-server@1.2.3', document: false },
    { label: 'Fetched from', text: 'https://downloads.example.org/servers.registry.json', document: false },
  ],
});
const answer = kind === 'signed' ? signed : preview;
const fake = fakeClient({
  'POST /v1/registry/public/open': () => ({
    locator,
    source: 'public',
    fetchedFrom: publicOrigin.url,
    items: [
      {
        kind: skill ? 'skill' : 'mcp',
        name: publicOrigin.name,
        summary: 'Read and keep notes without losing their sources.',
      },
    ],
  }),
  'POST /v1/registry-installs/machine/public-preview': () => {
    if (kind === 'error')
      throw new DaemonCallError(
        409,
        'registry_not_installable',
        'This version was removed, so it cannot be installed.',
      );
    return answer;
  },
  'POST /v1/registry-installs/project/public-preview': () => preview,
  'POST /v1/registry-installs/machine': () => {
    const installed = RegistryInstalledSchema.parse({
      install: {
        ...installRecord('mcp', publicOrigin.name),
        provenance: answer.provenance,
        target: { scope: 'machine' },
        destination: answer.destination,
      },
      notes: [
        kind === 'update'
          ? 'Updated. Your runtime choices for this server are unchanged.'
          : 'Installed, switched off. Turn it on for a runtime in Settings › MCP.',
      ],
    });
    sessionStorage.setItem('public-installed-server', installed.install.provenance.name);
    return installed;
  },
});
const initial: PublicInstallStart = {
  locator: locator.type === 'github' ? { ...locator, ref: 'main' } : locator,
  name: skill ? 'Notes' : 'Weather',
  kind: skill ? 'skill' : 'mcp',
};
const root = document.getElementById('root');
if (root === null) throw new Error('The public review scene has no root.');
const storedName = sessionStorage.getItem('public-installed-server');
const mcpAnswers: Readonly<Record<string, unknown>> = {
  'GET /v1/mcp': { servers: [], problems: [] },
  'GET /v1/runtimes': { format: 'none', runtimes: [] },
  'GET /v1/logins': { logins: [] },
  'GET /v1/mcp/auth': { connections: [] },
  'GET /v1/mcp/trust': { items: [] },
  'GET /v1/grants': { capabilities: [{ capability: 'fleet', configure: true, configureRefusal: 'granted' }] },
  'GET /v1/mcp/stored': {
    servers: [
      {
        name: 'another-server',
        command: 'node',
        args: ['other.js'],
        etag: 'b'.repeat(64),
        env: [],
        headers: [],
        everywhere: false,
        profiles: [],
        pinned: false,
      },
      ...(storedName === null
        ? []
        : [
            {
              name: storedName,
              command: 'npx',
              args: ['-y', '@example/weather@2.3.4'],
              etag: 'a'.repeat(64),
              env: [],
              headers: [],
              everywhere: false,
              profiles: [],
              pinned: false,
              origin: 'From registry.modelcontextprotocol.io, not signed by a person',
            },
          ]),
    ],
    profiles: ['work'],
    runtimes: true,
  },
  'POST /v1/mcp/stored/:name/use': () => {
    sessionStorage.setItem('public-auto-activation', 'attempted');
    return { name: storedName, everywhere: true, profiles: [], held: [] };
  },
};
const mcpClient: PluginClient = {
  call: async <Answer,>(route: string): Promise<Answer> => {
    if (!(route in mcpAnswers)) throw new Error(`Unexpected MCP scene route ${route}`);
    const answer = mcpAnswers[route];
    const value = typeof answer === 'function' ? (answer as () => unknown)() : answer;
    return (await value) as Answer;
  },
  subscribe: () => () => {},
};
// Use the actual registered surface, including its ?stored= reader, after following the real link.
const StoredSettings = registeredSettings('mcp', 'mcp', mcpClient) as ComponentType;
createRoot(root).render(
  location.pathname === '/d/alpha/settings/mcp' ? (
    <Suspense fallback={<p>Reading stored servers…</p>}>
      <StoredSettings />
    </Suspense>
  ) : (
    <PublicInstallSheet
      connection={daemonConnection({ daemonId: 'alpha', daemonName: 'Studio' })}
      {...(kind === 'address' ? {} : { initial })}
      host={{ createClient: fake.factory, projects: [{ name: 'Notes', path: '/work/notes' }], runtimes: [] }}
      onClose={() => {}}
    />
  ),
);
