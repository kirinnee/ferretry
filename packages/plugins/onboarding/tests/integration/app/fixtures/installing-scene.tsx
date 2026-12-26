/**
 * THE INSTALLING PAGE over fake data, from the REAL parts (`StepPageFrame`, `InstallingView`, `installingWords`). Made-up names only.
 *   ?theme=watercolour-light|watercolour-dark
 *   ?case=three  one ready, one at 84 of 169 MB, one waiting
 *   ?case=seven  seven agents at different steps
 *   ?case=all    EVERY agent the registry's tool order offers, all picked at once, one of them failed with a long reason (everything in view)
 *   ?case=failed one failed of three, the others ready
 *   ?case=ready  all ready
 */
import { StepPageFrame } from '@ferretry/app';
import { LivingBackground } from '@ferretry/app/ui';
import { TOOL_ORDER } from '@ferretry/plugin-logins/contract';
import { createRoot } from 'react-dom/client';
import type { ReactNode } from 'react';
import '../../../../app/features/setup-flow/flow.css';
import { InstallingView } from '../../../../app/features/setup-flow/installing-view.tsx';
import { type InstallingRow, installingWords } from '../../../../app/features/setup-flow/installing-model.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'watercolour-light';
const scene = params.get('case') ?? 'three';
/** In ?case=all, the agent that failed (default: the second one). */
const failedKey = params.get('failed') ?? 'codex';
const noop = (): void => undefined;

const LABELS: Readonly<Record<string, string>> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  antigravity: 'Google Antigravity',
  kiro: 'Kiro',
  opencode: 'OpenCode',
  'ferretry-free': 'Ferretry Free',
  'ferretry-strict': 'Ferretry Strict',
  copilot: 'GitHub Copilot',
  dsh: 'DeepSeek dsh',
};
const label = (key: string): string => LABELS[key] ?? key;
const MB = 1024 * 1024;
const LONG_REASON =
  'Could not download it: studio could not reach the download address within 30 seconds, twice. The address is checked against a fixed checksum, so nothing was kept. Check that this computer is online and that a proxy or a firewall is not blocking downloads.xyz-releases.example, then press Try again.';

const row = (key: string, stage: InstallingRow['stage'], extra: Partial<InstallingRow> = {}): InstallingRow => ({
  key,
  label: label(key),
  stage,
  ...extra,
});

function rows(): readonly InstallingRow[] {
  switch (scene) {
    case 'seven':
      return [
        row('claude-code', 'done'),
        row('codex', 'installing', { bytes: { received: 84 * MB, total: 169 * MB } }),
        row('antigravity', 'installing'),
        row('kiro', 'checking'),
        row('opencode', 'waiting'),
        row('ferretry-free', 'waiting'),
        row('ferretry-strict', 'waiting'),
      ];
    case 'all':
      return TOOL_ORDER.map((key, at) =>
        key === failedKey
          ? row(key, 'failed', { sentence: LONG_REASON })
          : row(
              key,
              at === 0
                ? 'done'
                : at === 2 || at === 1
                  ? 'done'
                  : at === 3
                    ? 'checking'
                    : at === 4
                      ? 'installing'
                      : 'waiting',
              at === 4 ? { bytes: { received: 84 * MB, total: 169 * MB } } : {},
            ),
      );
    case 'failed':
      return [
        row('claude-code', 'done'),
        row('codex', 'failed', {
          sentence:
            'Could not download it: this computer could not reach the download address. Check that it is online, then press Try again.',
        }),
        row('kiro', 'done'),
      ];
    case 'ready':
      return [row('claude-code', 'done'), row('codex', 'done'), row('kiro', 'done')];
    default:
      return [
        row('claude-code', 'done'),
        row('codex', 'installing', { bytes: { received: 84 * MB, total: 169 * MB } }),
        row('kiro', 'waiting'),
      ];
  }
}

function Scene(): ReactNode {
  const list = rows();
  const words = installingWords(list, { plural: 'coding agents', byName: true });
  const running = list.some(
    item => item.stage === 'waiting' || item.stage === 'installing' || item.stage === 'checking',
  );
  const failed = list.some(item => item.stage === 'failed');
  return (
    <StepPageFrame
      title={words.title}
      line={words.line}
      page="installing"
      pose={words.pose}
      progress={{
        segments: ['This machine', 'Claude Code', 'This device'].map(id => ({ id, label: id })),
        current: 'Claude Code',
        step: 2,
        of: 3,
        pages: true,
      }}
      back={{ onClick: noop }}
      next={{ label: 'Next', disabled: running || failed, onClick: noop }}
    >
      <InstallingView
        rows={list}
        runs={list.map(item => ({
          label: item.label,
          how: `${item.label} from its pinned download, checked against its checksum.`,
        }))}
        onRetry={noop}
        onLeave={noop}
      />
    </StepPageFrame>
  );
}

const root = document.getElementById('root');
if (root !== null)
  createRoot(root).render(
    <div className="fy-sf-root" data-scene-ready="">
      <LivingBackground />
      <Scene />
    </div>,
  );
