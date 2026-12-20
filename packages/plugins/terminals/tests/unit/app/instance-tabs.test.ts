import { describe, expect, test } from 'bun:test';
import { jobInstance, terminalInstance } from '../../../app/lib/instance-tabs.ts';
import type { JobView } from '../../../contract/index.ts';
import { terminalView } from '../../support/app/terminal-deck.ts';

const job = (patch: Partial<JobView> = {}): JobView => ({
  id: 'aaaaaaaaaaa1',
  sessionId: 'agent-session',
  name: 'build',
  command: 'bun test',
  cwd: '/work',
  state: 'running',
  startedAt: '2026-11-16T00:00:00.000Z' as never,
  startedBy: { by: 'person' },
  outputBytes: 0,
  attachments: 0,
  ...patch,
});

describe('a terminal as a workspace tab', () => {
  test('carries its id and title, and says nothing about an opener nobody recorded', () => {
    expect(terminalInstance(terminalView('aaaaaaaaaaaa', { title: 'build' }))).toEqual({
      id: 'aaaaaaaaaaaa',
      label: 'build',
      state: 'running',
      inUse: false,
      status: 'idle',
      glyph: 'terminal',
    });
  });

  test.each([
    ['a ferret typing into it', {}, 'idle', { inUse: { by: 'ferret', name: 'Kit' } }, 'working'],
    ['a link being made', {}, 'connecting', {}, 'working'],
    ['a link coming back', {}, 'reconnecting', {}, 'working'],
    ['a link the daemon refused', {}, 'refused', {}, 'error'],
    ['a live link nobody is using', {}, 'live', {}, 'idle'],
  ] as const)('reads %s as %s', (_what, _x, link, patch, status) => {
    expect(terminalInstance(terminalView('aaaaaaaaaaaa', patch as never), false, link).status).toBe(status);
  });

  test.each([
    ['a device', { by: 'human', deviceId: 'dev1' }, 'You'],
    ['the machine', { by: 'local' }, 'You'],
    ['an agent we cannot name', { by: 'agent', sessionId: 's1' }, 'A ferret'],
  ] as const)('names %s as the opener', (_who, openedBy, opener) => {
    expect(terminalInstance(terminalView('aaaaaaaaaaaa', { openedBy })).opener).toBe(opener);
  });

  test('names the ferret that is typing into an agent-opened shell, and marks it in use', () => {
    const tab = terminalInstance(
      terminalView('aaaaaaaaaaaa', {
        openedBy: { by: 'agent', sessionId: 's1' },
        inUse: { by: 'ferret', name: 'Kit' },
      }),
    );
    expect(tab.opener).toBe('Kit');
    expect(tab.inUse).toBe(true);
  });

  test('a shell running a job is in use but does not rename its opener', () => {
    const tab = terminalInstance(
      terminalView('aaaaaaaaaaaa', { openedBy: { by: 'local' }, inUse: { by: 'job', name: 'vite' } }),
    );
    expect(tab).toMatchObject({ opener: 'You', inUse: true, state: 'running' });
  });
});

describe('a job as a workspace tab', () => {
  test('a job a person started and nobody waits on is running and not in use', () => {
    expect(jobInstance(job())).toEqual({
      id: 'aaaaaaaaaaa1',
      label: 'build',
      opener: 'You',
      state: 'running',
      inUse: false,
      status: 'working',
      glyph: 'job',
    });
  });

  test('a running job is in use when a ferret waits on it or started it', () => {
    expect(jobInstance(job({ attachments: 1 })).inUse).toBe(true);
    expect(jobInstance(job({ startedBy: { by: 'agent', sessionId: 's1' } }))).toMatchObject({
      opener: 'A ferret',
      inUse: true,
    });
  });

  test.each(['exited', 'lost'] as const)('an %s job is an ended tab and never in use', state => {
    expect(jobInstance(job({ state, attachments: 2, startedBy: { by: 'agent', sessionId: 's1' } }))).toMatchObject({
      state: 'ended',
      inUse: false,
    });
  });

  test('a lost job is an error, one that exited is idle, and a running one is working', () => {
    expect(jobInstance(job({ state: 'lost' })).status).toBe('error');
    expect(jobInstance(job({ state: 'exited' })).status).toBe('idle');
    expect(jobInstance(job()).status).toBe('working');
  });
});
