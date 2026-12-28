import { describe, expect, test } from 'bun:test';
import { shownArgs } from '../../contract/tool-acts/secret-args.ts';
import { shownFile } from '../../contract/tool-acts/secret-files.ts';

const MADE_UP = 'abcxyz';
const text = (text: string): string => {
  const result = shownFile(text);
  if ('hidden' in result) throw new Error('hidden');
  return result.text;
};

describe('a file shown on the agenda', () => {
  test('a file without a Secret is shown as it is; a ConfigMap with a password in it too (a declared limit)', () => {
    const plain = 'apiVersion: v1\nkind: ConfigMap\ndata:\n  colour: green\n';
    expect(shownFile(plain)).toEqual({ text: plain, changed: false });
    const pod = 'kind: Pod\nmetadata:\n  name: secretive\n';
    expect(shownFile(pod)).toEqual({ text: pod, changed: false });
    const map = 'kind: ConfigMap\ndata:\n  password: hunter2\n';
    expect(shownFile(map)).toEqual({ text: map, changed: false });
  });

  test('a Secret shows only what is known to be harmless: its names with their sizes, and says how much is hidden', () => {
    const shown = text(
      `apiVersion: v1\nkind: Secret\ntype: Opaque\nmetadata:\n  name: pump\n  namespace: garden\n  annotations:\n    kubectl.kubernetes.io/last-applied-configuration: '{"data":{"token":"${MADE_UP}"}}'\n# was ${MADE_UP}\ndata:\n  token: c2VjcmV0\nstringData:\n  plain: ${MADE_UP}\n`,
    );
    expect(shown).not.toContain(MADE_UP);
    expect(shown).not.toContain('last-applied');
    expect(shown).toContain('kind: Secret');
    expect(shown).toContain('name: pump');
    expect(shown).toContain('token: (hidden, 8 characters)');
    expect(shown).toContain('plain: (hidden, 6 characters)');
    expect(shown).toContain('The rest is hidden');
  });

  test('a quoted key, a comment under data, the kind on the next line and a block scalar leak nothing', () => {
    for (const source of [
      `kind: Secret\n"data":\n  token: ${MADE_UP}\n`,
      `kind: Secret\n'stringData':\n  token: ${MADE_UP}\n`,
      `kind: Secret\ndata:\n  # was ${MADE_UP}\n  token: aaa\n`,
      `kind: >-\n  Secret\ndata:\n  token: ${MADE_UP}\n`,
      `kind: Secret\nstringData:\n  key: |\n    ${MADE_UP}\n    ${MADE_UP}\n`,
    ]) {
      const result = shownFile(source);
      expect(JSON.stringify(result)).not.toContain(MADE_UP);
    }
  });

  test('several documents: the Secret is cut down, the rest stays as written', () => {
    const shown = text(
      `kind: ConfigMap\ndata:\n  a: b\n---\nkind: Secret\ndata:\n  token: ${MADE_UP}\n---\nkind: Pod\n`,
    );
    expect(shown).toContain('kind: ConfigMap\ndata:\n  a: b\n');
    expect(shown).toContain('kind: Pod');
    expect(shown).not.toContain(MADE_UP);
  });

  test('a List with a Secret, a SecretList, a tag, another spelling of the kind and a text that does not read are not shown at all', () => {
    for (const source of [
      `kind: List\nitems:\n  - kind: Secret\n    data:\n      a: ${MADE_UP}\n`,
      'kind: SecretList\nitems: []\n',
      `kind: !!str Secret\ndata:\n  a: ${MADE_UP}\n`,
      `{"kind":"List","items":[{"kind":"SecretList"}]}`,
      `{not json, kind: Secret ${MADE_UP}`,
      `kind: secret\ndata:\n  a: ${MADE_UP}\n`,
    ])
      expect(shownFile(source)).toEqual({ hidden: true });
  });

  test('JSON: a Secret at the top and inside a List', () => {
    const top = text(`{"kind":"Secret","metadata":{"name":"p"},"data":{"a":"${MADE_UP}"}}`);
    expect(top).not.toContain(MADE_UP);
    expect(top).toContain('a: (hidden, 6 characters)');
    expect(shownFile(`{"kind":"List","items":[{"kind":"Secret","stringData":{"a":"${MADE_UP}"}}]}`)).toEqual({
      hidden: true,
    });
  });
});

describe('a command shown on the agenda', () => {
  const shown = (...args: string[]) => shownArgs(args);

  test('the value of a literal, a password, a token and an env pair is hidden, the names stay', () => {
    expect(shown('create', 'secret', 'generic', 'x', `--from-literal=password=${MADE_UP}`)).toEqual({
      args: ['create', 'secret', 'generic', 'x', '--from-literal=password=(hidden, 6 characters)'],
      changed: true,
    });
    expect(
      shown('create', 'secret', 'docker-registry', 'x', `--docker-password=${MADE_UP}`).args.join(' '),
    ).not.toContain(MADE_UP);
    expect(shown('x', '--token', MADE_UP).args).toEqual(['x', '--token', '(hidden, 6 characters)']);
    expect(shown('run', 'p', `--env=PASSWORD=${MADE_UP}`).args.join(' ')).not.toContain(MADE_UP);
    expect(shown('run', 'p', '--env', `PASSWORD=${MADE_UP}`).args.join(' ')).not.toContain(MADE_UP);
    expect(shown('set', 'env', 'deploy/x', `PASSWORD=${MADE_UP}`).args.join(' ')).not.toContain(MADE_UP);
  });

  test('a patch is hidden when the command names a secret, and left alone when it does not', () => {
    const secret = shown('patch', 'secret', 'a', '-p', `{"stringData":{"k":"${MADE_UP}"}}`);
    expect(secret.args.join(' ')).not.toContain(MADE_UP);
    expect(shown('patch', 'secret', 'a', `--patch={"stringData":{"k":"${MADE_UP}"}}`).args.join(' ')).not.toContain(
      MADE_UP,
    );
    expect(shown('patch', 'secret', 'a', `-p{"x":"${MADE_UP}"}`).args.join(' ')).not.toContain(MADE_UP);
    expect(shown('patch', 'secrets/a', '-p', `{"x":"${MADE_UP}"}`).args.join(' ')).not.toContain(MADE_UP);
    // A namespace called secret-garden does not make a deployment's patch a secret: the person must see what they say yes to.
    expect(shown('patch', 'deployment', 'a', '-n', 'secret-garden', '-p', '{"spec":{"replicas":2}}').changed).toBe(
      false,
    );
    expect(shown('patch', 'deploy', 'a', '-p', '{"spec":{"replicas":2}}')).toEqual({
      args: ['patch', 'deploy', 'a', '-p', '{"spec":{"replicas":2}}'],
      changed: false,
    });
  });

  test('a NAME=VALUE behind -- is hidden when the name says what it holds; a switch -p of logs is not a patch', () => {
    expect(shown('exec', 'pod', '--', 'env', `DB_PASSWORD=${MADE_UP}`, 'mysql').args.join(' ')).not.toContain(MADE_UP);
    expect(shown('exec', 'pod', '--', 'env', 'COLOUR=green', 'mysql').changed).toBe(false);
    expect(shown('logs', '-p', 'my-secret-pod')).toEqual({ args: ['logs', '-p', 'my-secret-pod'], changed: false });
  });

  test('a command with nothing of the kind is as it was', () => {
    expect(shown('scale', 'deploy/pump', '--replicas=2')).toEqual({
      args: ['scale', 'deploy/pump', '--replicas=2'],
      changed: false,
    });
  });
});

describe('a command shown on the agenda, as kubectl reads it', () => {
  const shown = (...args: string[]) => shownArgs(args);
  const MADE = 'abcxyz';

  test('a flag in front that takes a value does not change the verb', () => {
    expect(
      shown('-n', 'garden', 'patch', 'secret', 'a', '-p', `{"stringData":{"password":"${MADE}"}}`).args.join(' '),
    ).not.toContain(MADE);
    expect(shown('--context', 'prod', 'set', 'env', 'deploy/a', `PASSWORD=${MADE}`).args.join(' ')).not.toContain(MADE);
  });

  test('the name of a flag is read as pflag reads it: an underscore is a dash', () => {
    expect(shown('create', 'secret', 'generic', 'x', `--from_literal=password=${MADE}`).args.join(' ')).not.toContain(
      MADE,
    );
    expect(shown('create', 'secret', 'docker-registry', 'x', `--docker_password=${MADE}`).args.join(' ')).not.toContain(
      MADE,
    );
  });

  test('where the reading is not sure, or the patch comes from a file, the patch is hidden', () => {
    expect(shown('--no-such-flag', 'patch', 'x', '-p', `{"a":"${MADE}"}`).args.join(' ')).not.toContain(MADE);
    expect(shown('patch', '-f', 'key.yaml', '-p', `{"a":"${MADE}"}`).args.join(' ')).not.toContain(MADE);
    expect(shown('patch', '-fkey.yaml', '-p', `{"a":"${MADE}"}`).args.join(' ')).not.toContain(MADE);
    expect(shown('patch', '--filename=key.yaml', '-p', `{"a":"${MADE}"}`).args.join(' ')).not.toContain(MADE);
  });

  test('a patch of a deployment in a namespace called secret-garden is shown whole', () => {
    expect(shown('patch', 'deployment', 'a', '-n', 'secret-garden', '-p', '{"spec":{"replicas":2}}').changed).toBe(
      false,
    );
  });
});
