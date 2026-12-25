/** The Log tab is the Agenda's panel, and the watches' checks alone only where the machine SAYS the Agenda is off. */
import { afterEach, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { TopicPage } from '../../../app/features/topic-page.tsx';
import { TOPIC_CHECKS_SLOT, TOPIC_LOG_SLOT } from '../../../contract/index.ts';
import { mountShell } from '../../support/app/topic-mount.tsx';
import { TopicShell, type TopicShellProps } from '../../support/app/topic-shell.tsx';
import { topicWorld } from '../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const LOG = { [TOPIC_LOG_SLOT]: [{ plugin: 'agenda', id: 'topic-log', view: () => <p>the log</p> }] };
const CHECKS = { [TOPIC_CHECKS_SLOT]: [{ plugin: 'loops', id: 'topic-checks', view: () => <p>the checks</p> }] };

const said = async (off: readonly string[], panels: TopicShellProps['panels']): Promise<string> => {
  mounted = await mountShell(
    <TopicShell off={off} panels={panels}>
      <TopicPage onBack={() => undefined} runtime={topicWorld().runtime} tab="log" topic="A1" />
    </TopicShell>,
  );
  return mounted.container.querySelector('[role="tabpanel"]')?.textContent ?? '';
};

it('is the Agenda’s panel, which draws the checks itself', async () => {
  expect(await said([], { ...LOG, ...CHECKS })).toBe('the log');
});

it('is the checks alone where the Agenda is off', async () => {
  expect(await said(['agenda'], CHECKS)).toBe('the checks');
});

it('never becomes the checks while the Agenda is on and its panel is only not there yet', async () => {
  expect(await said([], CHECKS)).not.toContain('the checks');
});
