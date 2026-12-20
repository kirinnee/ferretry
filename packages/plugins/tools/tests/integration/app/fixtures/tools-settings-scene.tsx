/**
 * The browser entry for Settings › Project tools, over fake data: the REAL tab under a stand-in page head, with a client that
 * answers from a script and no daemon behind it.
 *
 *   ?theme=<family>-<mode>   ?ferrets=none   no ferret is running in the project   ?send=fail   a message does not go
 *   ?view=ask   the words of a ferret's request for a newer version, drawn by the prose the ask's page draws them with
 */
import { WorkProse } from '@ferretry/app';
import { createRoot } from 'react-dom/client';
import { ToolsTab } from '../../../../app/features/tools-tab.tsx';
import type { ToolsClient } from '../../../../app/lib/tools-api.ts';
import { installLines, type ToolPackage, updateLines } from '../../../../contract/index.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';

const PROJECT = '11111111-2222-4333-8444-555555555555';
const AT = '2026-12-20T10:00:00.000Z';

// Made-up hashes of the real shape and length, so the wrapping is the real one.
const REV = '3f0b6a1c9d2e4875b0a1c6f9e2d4837a5b1c9e0f';
const APPROVAL = {
  install: `${PROJECT}/jq/${AT}`,
  from: { ref: 'nixpkgs#jq', lock: 'sha256-Qm9ndXNIYXNoT2ZUaGVPbGRQcm9ncmFtMDEyMzQ1Njc=', version: '1.7.1' },
  to: {
    ref: `github:NixOS/nixpkgs/${REV}#jq`,
    lock: 'sha256-TmV3UHJvZ3JhbU1hZGVVcEhhc2hGb3JBUGljdHVyZTA=',
    version: '1.8.1',
  },
};

const tool = (name: string, extra: object = {}) => ({
  name,
  flake: { ref: `nixpkgs#${name}`, lock: `sha256-${'a'.repeat(43)}=` },
  setup: { kind: 'none' },
  secrets: [],
  expiry: 'never',
  selfMaintaining: false,
  skillFiles: 1,
  installs: 0,
  pending: false,
  ...extra,
});

const install = (name: string, installName: string, signIn: 'ok' | 'needed', isDefault: boolean) => ({
  project: { id: PROJECT, name: 'ferretry' },
  tool: name,
  install: installName,
  label: `${name} · ${installName}`,
  default: isDefault,
  signIn,
  addedAt: AT,
  setup: 'none',
  expiry: 'never',
  selfMaintaining: false,
  secrets: [],
});

const answers: Record<string, unknown> = {
  'GET /v1/projects': [
    { id: PROJECT, name: 'ferretry', path: '/work/ferretry', source: 'existing-folder', createdAt: AT },
  ],
  'GET /v1/tools': {
    packages: [
      tool('aws', {
        title: 'AWS CLI',
        describe: 'Look at AWS accounts and resources.',
        setup: { kind: 'oauth' },
        secrets: [{ name: 'AWS_PROFILE', describe: 'the profile', required: true }],
        expiry: { every: '12h' },
      }),
      tool('jq', { describe: 'Read and reshape JSON.' }),
      tool('gh', { title: 'GitHub CLI', describe: 'Issues, pull requests and checks from the terminal.' }),
    ],
    installs: [
      install('aws', 'work', 'needed', true),
      install('aws', 'personal', 'ok', false),
      install('jq', 'main', 'ok', true),
    ],
  },
  'GET /v1/tools/needs': {
    needs: [{ ask: 'A7', tool: 'gh', project: { id: PROJECT, name: 'ferretry' }, ferret: 'mira', at: AT }],
  },
  'GET /v1/tools/update-offer': APPROVAL,
  'GET /v1/tools/updates': {
    rows: [
      {
        project: { id: PROJECT, name: 'ferretry' },
        tool: 'jq',
        install: APPROVAL.install,
        current: APPROVAL.from,
        version: '1.7.1',
        next: { version: '1.8.1', rev: REV },
      },
      {
        project: { id: PROJECT, name: 'ferretry' },
        tool: 'aws',
        install: `${PROJECT}/aws/${AT}`,
        current: { ref: `github:NixOS/nixpkgs/${'b'.repeat(40)}#awscli2`, lock: `sha256-${'c'.repeat(43)}=` },
        version: '2.19.0',
        runs: { version: '2.17.4' },
        undo: { version: '2.17.4' },
        build: {
          state: 'failed',
          sentence:
            'its flake did not build (nix said: error: builder for /nix/store/0000000000000000000000000000000-aws.drv failed)',
        },
      },
    ],
  },
  'GET /v1/ferrets':
    params.get('ferrets') === 'none'
      ? []
      : [{ id: 'mira', name: 'mira', folder: '/work/ferretry', state: 'working', stateAt: AT }],
  'GET /v1/tools/search': {
    pin: 'abc',
    total: 37,
    from: 'stored',
    results: [
      {
        attr: 'ripgrep',
        version: '14.1.1',
        description: 'Search files fast, respecting your ignore rules',
        license: 'MIT, Unlicense',
        homepage: 'https://example.invalid',
      },
      { attr: 'jq', version: '1.7.1', description: 'Command-line JSON processor', license: 'MIT' },
      {
        attr: 'python3Packages.ripgrepy-with-a-very-long-attribute-name',
        version: '2.0.0',
        description: 'A wrapper around ripgrep for Python programs that want its results as objects',
      },
    ],
  },
  'POST /v1/ferrets/:ferretId/send': {},
};

// An update never answers here, so its row stays as it looks the moment it is pressed.
const client = {
  call: async (route: string) => {
    if (route === 'POST /v1/tools/update') return await new Promise(() => undefined);
    if (route === 'POST /v1/ferrets/:ferretId/send' && params.get('send') === 'fail')
      throw new Error('The ferret did not answer.');
    return answers[route];
  },
} as unknown as ToolsClient;

const root = document.getElementById('root');
if (root !== null && params.get('view') === 'install-ask') {
  const pkg: ToolPackage = {
    name: 'aws',
    title: 'AWS CLI',
    flake: { ref: 'github:example/aws-login/3f0b6a1c9d2e4875b0a1c6f9e2d4837a5b1c9e0f#awscli2', lock: APPROVAL.to.lock },
    skill: 'skills/aws',
    bin: 'aws',
    setup: { kind: 'oauth' },
    expiry: 'never',
    selfMaintaining: false,
    secrets: [{ name: 'AWS_PROFILE', describe: 'Profile name', required: true }],
  };
  createRoot(root).render(
    <main style={{ maxWidth: 720, padding: 16, margin: '0 auto' }} data-tools-install-ask="">
      <h1 className="mt-0 text-title font-semibold">mira wants the tool aws in ferretry</h1>
      <WorkProse
        text={[
          ...installLines(pkg),
          '',
          'mira says:',
          '> - address `path:pretend-safe`',
          '> - secrets it can use: none',
        ].join('\n')}
      />
      <div className="flex flex-wrap gap-2">
        <button className="kt-btn" type="button">
          Allow
        </button>
        <button className="kt-btn" type="button">
          Not now
        </button>
      </div>
    </main>,
  );
} else if (root !== null && params.get('view') === 'ask')
  createRoot(root).render(
    <main style={{ maxWidth: 720, padding: 16, margin: '0 auto' }} data-tools-ask="">
      <h1 className="mt-0 text-title font-semibold">mira wants to update jq to 1.8.1 in ferretry</h1>
      <WorkProse
        text={[...updateLines('jq', APPROVAL), '', 'mira says: the new version fixes a bug I hit'].join('\n')}
      />
    </main>,
  );
else if (root !== null)
  createRoot(root).render(
    <main style={{ maxWidth: 1_100, padding: 16, margin: '0 auto' }}>
      <h1 className="mt-0 text-title font-semibold">Project tools</h1>
      <ToolsTab client={client} daemon="here" />
    </main>,
  );
