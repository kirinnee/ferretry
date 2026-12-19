/**
 * The host tools as `fyd --check` / doctor rows: the same rows the setup card shows, so a sentence is written once. tmux is
 * Terminals' own required row, so it is not repeated here; every other tool is one row. A missing required tool is a failure; a
 * missing optional tool is a warning that names what is lost; a tool that does not apply on this system is its `n/a` row.
 */
import type { DoctorFinding } from '@ferretry/kernel/contract';
import type { DoctorRun } from '@ferretry/kernel/manifest';
import type { HostToolId, HostToolRow } from '../../contract/index.ts';
import { readHostTools, type HostProbe } from './host-tools.ts';

/** The doctor row ids this plugin declares: every card row except tmux (Terminals owns that one). */
export const HOST_DOCTOR_IDS = ['git', 'chrome', 'x11', 'cloudflared'] as const satisfies readonly HostToolId[];
export type HostDoctorId = (typeof HOST_DOCTOR_IDS)[number];

export function findingOf(row: HostToolRow): DoctorFinding {
  const name = row.id === 'x11' ? 'xvfb and x11vnc' : row.id;
  if (row.state === 'present') return { state: 'ok', detail: row.found ?? row.line, name };
  return {
    state: row.needed === 'required' && row.state === 'missing' ? 'fail' : 'warn',
    detail: row.line,
    ...(row.fix === undefined ? {} : { fix: row.fix }),
    name,
    requirement: row.needed === 'required' ? 'required' : 'optional',
  };
}

export function hostDoctor(probe: HostProbe, id: HostDoctorId): DoctorRun {
  return async () => {
    const view = await readHostTools(probe);
    const row = view.tools.find(entry => entry.id === id);
    if (row === undefined)
      return {
        state: 'ok',
        detail: 'not used on this system',
        name: id === 'x11' ? 'xvfb and x11vnc' : id,
        notApplicable: true,
      };
    return findingOf(row);
  };
}
