import { describe, expect, test } from 'bun:test';
import { ProjectRuleFill } from '../../../app/features/accounts/project-rule-fill.tsx';
import { projectRuleKind } from '../../../app/features/sign-in-approval/project-rule-kind.tsx';
import type { RuleClient } from '../../../app/lib/sign-in-rules.ts';
import { pageRule, stagedRule } from '../../support/app/sign-in-rule-fixtures.ts';
import { click } from '../../support/app/dom-form.ts';
import { mount, must } from '../../support/app/dom.ts';

const rule = () =>
  pageRule({
    projectFill: { project: 'Maple', declined: true },
    scope: { kind: 'project', project: '3f6f2a8e-0000-4000-8000-000000000001' },
  });

describe('an older project rule in Accounts and Requests', () => {
  test('a durable No says it asks each time, with one Allow it proof step', async () => {
    const calls: string[] = [];
    const client = {
      call: async (route: string) => {
        calls.push(route);
        throw new Error('The rule could not be staged.');
      },
    } as RuleClient;
    const mounted = await mount(
      <ProjectRuleFill rule={rule()} client={client} askPasskey={async () => true} onDone={() => undefined} />,
    );
    try {
      expect(mounted.container.textContent).toContain('Asks each time for new ferrets of Maple');
      const button = must(mounted.container.querySelector<HTMLButtonElement>('button'), 'Allow it');
      expect(button.textContent).toBe('Allow it');
      await click(button);
      expect(calls).toEqual(['POST /v1/sign-in-rules/stages']);
      expect(mounted.container.textContent).toContain('The rule could not be staged.');
    } finally {
      await mounted.unmount();
    }
  });

  test('a limited device sees no project request, and reads quietly with the configure check', async () => {
    const calls: unknown[] = [];
    const client = {
      call: async (route: string, init: unknown) => {
        calls.push([route, init]);
        throw { status: 403 };
      },
    } as unknown as RuleClient;
    expect(await projectRuleKind(client, undefined).list()).toEqual([]);
    expect(calls).toEqual([['GET /v1/sign-in-rules', { query: { projectFillRequests: 'true' }, quiet: true }]]);
  });

  test('a dismissed passkey leaves the Request open and a second press can commit it', async () => {
    const calls: string[] = [];
    let confirmations = 0;
    let done = 0;
    const withRequest = pageRule({
      ...rule(),
      projectFill: {
        project: 'Maple',
        declined: false,
        request: { ask: 'A1', version: 1, etag: 'A1.v1', raisedAt: rule().createdAt, expiresAt: rule().expiresAt },
      },
    });
    const client = {
      call: async (route: string) => {
        calls.push(route);
        if (route === 'POST /v1/sign-in-rules/stages') return stagedRule();
        if (route === 'DELETE /v1/sign-in-rules/stages/:stage') return { stage: stagedRule().stage, dropped: true };
        if (route === 'POST /v1/sign-in-rules/stages/:stage/commit') return pageRule();
        throw new Error(`Unexpected route ${route}`);
      },
    } as RuleClient;
    const mounted = await mount(
      <ProjectRuleFill
        rule={withRequest}
        client={client}
        askPasskey={async () => ++confirmations > 1}
        onDone={() => done++}
        request
      />,
    );
    try {
      const allow = () =>
        must(
          [...mounted.container.querySelectorAll<HTMLButtonElement>('button')].find(
            button => button.textContent === 'Allow it',
          ),
          'Allow it',
        );
      await click(allow());
      expect(done).toBe(0);
      expect(calls).not.toContain('POST /v1/agendas/:id/answer');
      expect(mounted.container.textContent).toContain('passkey was dismissed');
      await click(allow());
      expect(done).toBe(1);
      expect(calls).toContain('POST /v1/sign-in-rules/stages/:stage/commit');
    } finally {
      await mounted.unmount();
    }
  });
});
