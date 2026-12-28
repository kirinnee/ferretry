import { describe, expect, test } from 'bun:test';
import { kubectlTarget, mayLast, outcomeOf } from '../../contract/tool-acts/decision.ts';
import { type Grant, grantOf } from '../../contract/tool-acts/grants.ts';
import type { ActVerdict } from '../../contract/tool-acts/kinds.ts';
import { kubectlVerdict } from '../../contract/tool-acts/kubectl.ts';

const NOW = 1_800_000_000_000;
const who = { project: 'p1', tool: 'kubectl', install: 'work', ferret: 'f1' };
const CLUSTER = 'https://prod.example:6443';
const verdictOf = (...args: string[]): ActVerdict => kubectlVerdict(args);
const targetOf = (...args: string[]): string | undefined => {
  const v = kubectlVerdict(args);
  return 'refused' in v ? undefined : kubectlTarget(CLUSTER, 'garden', v);
};
const yes = (kind: 'look' | 'change', times: number, args: string[]): Grant => {
  const g = grantOf('g1', { ...who, kind, target: targetOf(...args) as string }, 'ferret', { times }, NOW);
  if (g === undefined) throw new Error('no grant');
  return g;
};
const outcome = (args: string[], settings?: Parameters<typeof outcomeOf>[1], grants: Grant[] = []) =>
  outcomeOf(verdictOf(...args), settings, who, targetOf(...args), grants, NOW);

describe('what a check says about a command', () => {
  test('a look runs at the start values, a change asks, a refused flag refuses', () => {
    expect(outcome(['get', 'pods'])).toEqual({ run: true, by: 'row' });
    expect(outcome(['scale', 'deploy/x', '--replicas=3'])).toMatchObject({ ask: { kind: 'change', longer: true } });
    expect(outcome(['get', 'pods', '--server=https://other'])).toHaveProperty('refuse');
  });

  test('keys, deletes, unknown words and what runs a program inside ask for once only, never longer', () => {
    for (const args of [
      ['get', 'secret', 'x'],
      ['delete', 'pod', 'x'],
      ['krew', 'list'],
      ['exec', 'db-0', '--', 'sh'],
      ['cp', 'db-0:/x', '/tmp/x'],
      ['run', 'x', '--image=y'],
    ])
      expect(outcome(args)).toMatchObject({ ask: { longer: false } });
  });

  test('a person can turn a row Off, or On', () => {
    expect(outcome(['get', 'pods'], { look: 'off' })).toHaveProperty('refuse');
    expect(outcome(['scale', 'x'], { change: 'on' })).toEqual({ run: true, by: 'row' });
  });

  test('one command is every kind it is, and a row that is Off for any of them says no', () => {
    expect(outcome(['apply', '-f', 'a.yaml', '--server-side'], { change: 'off' })).toHaveProperty('refuse');
    expect(outcome(['apply', '-f', 'a.yaml', '--force'], { change: 'off' })).toHaveProperty('refuse');
    expect(outcome(['get', 'secret', 'db', 'delete'], { keys: 'off' })).toHaveProperty('refuse');
    expect(outcome(['get', 'secret', 'db', 'delete'], { delete: 'off' })).toHaveProperty('refuse');
    // Change On does not let the unknown word through
    expect(outcome(['apply', '-f', 'a.yaml', '--brand-new'], { change: 'on' })).toHaveProperty('ask');
  });

  test('a yes that lasts runs the command and counts down; its target must be the same', () => {
    const args = ['scale', 'deploy/x'];
    const out = outcome(args, undefined, [yes('change', 2, args)]);
    expect(out).toMatchObject({ run: true, by: 'yes' });
    expect('grants' in out && out.grants?.[0]?.left).toBe(1);
    expect(outcome(['scale', 'deploy/x', '-n', 'other'], undefined, [yes('change', 2, args)])).toHaveProperty('ask');
  });

  test('a yes for a change never covers a delete, a program inside, or a command whose target is not surely read', () => {
    const args = ['scale', 'deploy/x'];
    const grants = [yes('change', 5, args)];
    expect(outcome(['delete', 'pod', 'x'], undefined, grants)).toHaveProperty('ask');
    expect(outcome(['exec', 'x', '--', 'dropdb', 'garden'], undefined, grants)).toMatchObject({
      ask: { longer: false },
    });
    expect(outcome(['apply', '-f', 'a.yaml'], undefined, grants)).toMatchObject({
      ask: { longer: false, target: undefined },
    });
    expect(outcome(['scale', 'mycustomthing/x'], undefined, grants)).toMatchObject({ ask: { longer: false } });
    expect(outcome(['label', 'node', 'n1', 'a=b'], undefined, grants)).toMatchObject({
      ask: { longer: true, target: `${CLUSTER}/(cluster-wide)` },
    });
  });

  test('the target is the cluster address and the namespace the command names, else the context’s own', () => {
    expect(targetOf('get', 'pods')).toBe(`${CLUSTER}/garden`);
    expect(targetOf('get', 'pods', '-n', 'prod')).toBe(`${CLUSTER}/prod`);
    expect(targetOf('get', 'pods', '-A')).toBe(`${CLUSTER}/*`);
    expect(targetOf('get', 'nodes')).toBe(`${CLUSTER}/(cluster-wide)`);
    expect(targetOf('get', 'crd')).toBe(`${CLUSTER}/(cluster-wide)`);
    expect(targetOf('apply', '-f', 'a.yaml')).toBeUndefined();
    expect(targetOf('get', 'widgets.example.com')).toBeUndefined();
    expect(targetOf('rollout', 'restart', 'deploy/pump')).toBe(`${CLUSTER}/garden`);
  });

  test('mayLast needs a read target, no program inside, and kinds that may all last', () => {
    const ok = kubectlVerdict(['scale', 'deploy/x']);
    if ('refused' in ok) throw new Error('refused');
    expect(mayLast(ok, `${CLUSTER}/garden`)).toBe(true);
    expect(mayLast(ok, undefined)).toBe(false);
    const exec = kubectlVerdict(['exec', 'x', '--', 'ls']);
    if ('refused' in exec) throw new Error('refused');
    expect(mayLast(exec, `${CLUSTER}/garden`)).toBe(false);
  });
});

describe('three small ones from the readers', () => {
  test('a mix of the cluster’s things and a namespace’s is not surely either, so the yes is for once', () => {
    expect(targetOf('label', 'pods,nodes', '--all', 'a=b')).toBeUndefined();
    expect(targetOf('label', 'nodes', '--all', 'a=b')).toBe(`${CLUSTER}/(cluster-wide)`);
    expect(targetOf('delete', 'pod/x', 'node/y')).toBeUndefined();
    expect(targetOf('top', 'nodes')).toBe(`${CLUSTER}/(cluster-wide)`);
    expect(targetOf('top', 'pod')).toBe(`${CLUSTER}/garden`);
  });

  test('giving rights is once only, like a program inside', () => {
    for (const args of [
      ['create', 'rolebinding', 'x', '--clusterrole=admin', '--user=bob'],
      ['create', 'clusterrolebinding', 'x', '--clusterrole=admin', '--group=g'],
      ['create', 'role', 'x', '--verb=get', '--resource=pods'],
      ['apply', 'role/x'],
      ['create', 'job', 'x', '--image=y', '--', 'any', 'command'],
      ['create', 'cronjob', 'x', '--image=y', '--schedule=* * * * *'],
      ['create', 'deployment', 'x', '--image=y'],
      ['patch', 'deploy/x', '-p', '{}'],
      ['set', 'image', 'deploy/x', 'c=other'],
    ])
      expect(outcome(args)).toMatchObject({ ask: { longer: false } });
    expect(outcome(['scale', 'deploy/x'])).toMatchObject({ ask: { longer: true } });
    expect(outcome(['rollout', 'restart', 'deploy/x'])).toMatchObject({ ask: { longer: true } });
    expect(outcome(['label', 'pods', 'x', 'a=b'])).toMatchObject({ ask: { longer: true } });
  });

  test('an Off on Look says no to "get secret" too, not only an Off on keys', () => {
    expect(outcome(['get', 'secret', 'db'], { look: 'off' })).toHaveProperty('refuse');
    expect(outcome(['get', 'secret', 'db'], { keys: 'off' })).toHaveProperty('refuse');
    expect(outcome(['get', 'secret', 'db'])).toMatchObject({ ask: { kind: 'keys', longer: false } });
  });
});
