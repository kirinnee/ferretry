/**
 * `fy terminal …` and `fy job …` typed in a terminal (docs/agent-tools.md): in a ferret's they are that ferret's calls, in a person's they are
 * the person's. Each call comes with the owner's own credential, as from any shell without a ferret in it, and the name of the terminal.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { terminalNameOf } from '@ferretry/core-ferrets/contract';
import type { FerretId } from '@ferretry/kernel/contract';
import { FERRET, ferretSummary, type Half, terminalsHalf } from '../../support/daemon/half.ts';

const OTHER = 'f-wren' as FerretId;
const AT = `/v1/ferrets/${FERRET}/surfaces/terminals`;

describe('a call about terminals or jobs typed in a terminal', () => {
  let half: Half | undefined;
  afterEach(async () => {
    await half?.host.stop();
    half = undefined;
  });

  /** The ferret's own terminal `shed`, a person's `porch` in the same place, and a call from the one or the other. */
  const world = async () => {
    const made = await terminalsHalf({}, [ferretSummary(), ferretSummary(OTHER)]);
    half = made;
    made.as('ferret');
    await made.host.tool('terminal_open', { name: 'shed' });
    made.as('owner');
    await made.host.request('POST', `${AT}/tools`, { body: { tool: 'terminal.open', name: 'porch' } });
    const nameOf = (terminal: string) =>
      terminalNameOf({
        daemon: made.host.identity.daemonId,
        owner: FERRET,
        id: made.runtime.records.find(record => record.name === terminal)?.id ?? terminal,
        job: false,
      });
    const from = (terminal: string) => async (method: string, path: string, body?: unknown) =>
      await made.host.request(method, path, {
        query: { terminal: nameOf(terminal) },
        ...(body === undefined ? {} : { body }),
      });
    return { made, from };
  };
  const tool = (name: string, terminal: string, more: object = {}) => ({
    tool: `terminal.${name}`,
    name: terminal,
    ...more,
  });
  const KEYS = { text: 'ls', keys: ['enter'] };

  it('a ferret’s reaches its own terminals, and a person’s only once it is handed over', async () => {
    const { from } = await world();
    const shed = from('shed');
    expect((await shed('POST', `${AT}/tools`, tool('send', 'shed', KEYS))).status).toBe(200);
    for (const [name, more] of [
      ['send', KEYS],
      ['read', {}],
      ['close', {}],
    ] as const) {
      const refused = await shed('POST', `${AT}/tools`, tool(name, 'porch', more));
      expect({ name, status: refused.status }).toEqual({ name, status: 403 });
      expect(refused.json<{ error: string }>().error).toContain("is a person's, not yours");
    }
    expect((await shed('POST', `${AT}/control`, { action: 'handover', key: 'porch' })).status).toBe(403);
    expect((await from('porch')('POST', `${AT}/control`, { action: 'handover', key: 'porch' })).status).toBe(200);
    expect((await shed('POST', `${AT}/tools`, tool('send', 'porch', KEYS))).status).toBe(200);
  });

  it('a person’s does all it could, in the ferret’s terminals too', async () => {
    const { from } = await world();
    const porch = from('porch');
    expect((await porch('POST', `${AT}/tools`, tool('send', 'shed', KEYS))).status).toBe(200);
    expect((await porch('POST', `${AT}/tools`, tool('read', 'porch'))).status).toBe(200);
    expect((await porch('POST', `${AT}/control`, { action: 'takeover', key: 'shed' })).status).toBe(200);
    expect((await porch('GET', `/v1/ferrets/${OTHER}/jobs`)).status).toBe(200);
    expect((await porch('POST', '/v1/terminals/close-finished')).status).toBe(200);
  });

  it('a ferret’s reaches nothing of another ferret, and does nothing that is a person’s alone', async () => {
    const { from } = await world();
    const shed = from('shed');
    const others = `/v1/ferrets/${OTHER}`;
    expect((await shed('POST', `${others}/surfaces/terminals/tools`, { tool: 'terminal.list' })).status).toBe(403);
    expect((await shed('POST', `${others}/surfaces/terminals/tools`, tool('open', 'attic'))).status).toBe(403);
    expect((await shed('POST', `${others}/jobs`, { command: 'rake' })).status).toBe(403);
    expect((await shed('GET', `${others}/surfaces/terminals/control`)).status).toBe(403);
    expect((await shed('GET', `${others}/jobs`)).status).toBe(403);
    expect((await shed('GET', `${others}/attach`)).status).toBe(403);
    expect((await shed('POST', '/v1/terminals/close-finished')).status).toBe(403);
    expect((await shed('GET', `/v1/ferrets/${FERRET}/jobs`)).status).toBe(200);
  });

  it('the word counts from this computer’s own token alone: a phone’s terminal is the phone’s, and a warden opens none', async () => {
    const { made, from } = await world();
    const shed = from('shed');
    made.as('phone');
    expect((await shed('POST', `${AT}/tools`, tool('open', 'arbor'))).status).toBe(200);
    expect(made.runtime.records.find(record => record.name === 'arbor')?.openedBy).toEqual({
      by: 'human',
      deviceId: 'dev_a',
    });
    made.as('warden');
    expect((await shed('POST', `${AT}/tools`, tool('open', 'folly'))).status).toBe(403);
    expect(made.runtime.records.some(record => record.name === 'folly')).toBe(false);
    made.as('ferret');
    expect((await made.host.tool('terminal_read', { name: 'arbor' })).isError).toBe(true);
  });

  it('a terminal nobody knows does nothing for anybody, and says so', async () => {
    const { from } = await world();
    const answer = await from('0123456789ab')('POST', `${AT}/tools`, tool('read', 'porch'));
    expect(answer.status).toBe(409);
    expect(answer.json<{ error: string }>().error).toContain('Ferretry does not know the terminal this was typed in');
  });
});
