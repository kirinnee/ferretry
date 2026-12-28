import { describe, expect, test } from 'bun:test';
import { NEVER_ON_KINDS, strictest } from '../../contract/tool-acts/kinds.ts';
import { kubectlVerdict, namesSecrets } from '../../contract/tool-acts/kubectl.ts';

const kind = (...args: string[]): string => {
  const v = kubectlVerdict(args);
  return 'refused' in v ? 'refused' : v.kind;
};

describe('kubectl table: what a command does', () => {
  test('known looks are looks, with the namespace they name', () => {
    expect(kind('get', 'pods')).toBe('look');
    expect(kind('get', 'pods', '-n', 'garden', '-o', 'yaml')).toBe('look');
    expect(kind('-n', 'garden', 'get', 'pods')).toBe('look');
    expect(kind('describe', 'deploy/pump')).toBe('look');
    expect(kind('logs', 'pump-1', '-f', '--tail=20')).toBe('look');
    expect(kind('top', 'nodes')).toBe('look');
    expect(kind('rollout', 'status', 'deploy/pump')).toBe('look');
    expect(kubectlVerdict(['get', 'pods', '-A'])).toMatchObject({ kind: 'look', namespace: '*' });
    expect(kubectlVerdict(['get', 'pods', '-ngarden'])).toMatchObject({ kind: 'look', namespace: 'garden' });
    expect(kubectlVerdict(['get', 'pods', '--namespace=garden'])).toMatchObject({ kind: 'look', namespace: 'garden' });
  });

  test('changes: the verbs that act, including exec, cp and port-forward', () => {
    for (const verb of ['apply', 'create', 'edit', 'patch', 'scale', 'exec', 'cp', 'port-forward', 'run', 'label'])
      expect(kind(verb, 'x')).toBe('change');
    expect(kind('rollout', 'restart', 'deploy/pump')).toBe('change');
    expect(kind('rollout', 'undo', 'deploy/pump')).toBe('change');
  });

  test('deletes: delete and drain, whatever else the command carries', () => {
    expect(kind('delete', 'pod', 'x')).toBe('delete');
    expect(kind('drain', 'node-1')).toBe('delete');
    expect(kind('delete', 'secret', 'x')).toBe('delete');
    expect(kind('delete', 'pod', 'x', '--weird-new-flag')).toBe('delete');
  });

  test('a flag value is never read as the next word, and nothing hides a delete or a secret', () => {
    expect(kind('logs', 'pump-1', '-f', '--tail=20')).toBe('look');
    expect(kind('logs', '-p', 'pump-1')).toBe('look');
    expect(kind('create', '--dry-run', 'secret', 'generic', 'x')).toBe('keys');
    expect(kind('apply', '-f', 'a.yaml', '--prune')).toBe('delete');
    expect(kind('replace', '-f', 'a.yaml', '--force')).toBe('delete');
    expect(kind('--brand-new', 'delete', 'pod', 'x')).toBe('delete');
    expect(kind('-n', 'secrets', 'get', 'pods')).toBe('keys');
  });

  test('keys in every spelling, wherever the word stands', () => {
    expect(kind('get', 'secret')).toBe('keys');
    expect(kind('get', 'secrets', '-o', 'yaml')).toBe('keys');
    expect(kind('get', 'secret/x')).toBe('keys');
    expect(kind('get', 'pods,secrets')).toBe('keys');
    expect(kind('get', 'secrets.v1.')).toBe('keys');
    expect(kind('-n', 'garden', 'get', 'secret', 'db')).toBe('keys');
    expect(kind('describe', 'secret', 'db')).toBe('keys');
    expect(kind('config', 'view', '--raw')).toBe('keys');
    expect(kind('create', 'token', 'sa')).toBe('keys');
    expect(namesSecrets('pods')).toBe(false);
    expect(namesSecrets('secretary')).toBe(false);
  });

  test('a flag that names another server, config or identity is refused, never a look', () => {
    for (const flag of [
      ['--server=https://other'],
      ['-s', 'https://other'],
      ['--kubeconfig', '/x'],
      ['--context', 'prod'],
      ['--cluster', 'c'],
      ['--user', 'u'],
      ['--as', 'root'],
      ['--token', 't'],
      ['--insecure-skip-tls-verify'],
    ]) {
      const v = kubectlVerdict(['get', 'pods', ...flag]);
      expect('refused' in v).toBe(true);
    }
    expect(kubectlVerdict(['--context', 'production', 'get', 'pods'])).toMatchObject({
      refused: expect.stringContaining('--context'),
    });
  });

  test('a flag the table does not know makes a look an unknown, which asks', () => {
    expect(kind('get', 'pods', '--brand-new-flag')).toBe('unknown');
    expect(kind('get', 'pods', '--rubbish=1')).toBe('unknown');
    expect(kind('--brand-new', 'get', 'pods')).toBe('unknown');
    expect(kind('get', '--raw', '/api/v1/secrets')).toBe('keys');
    expect(kind('get', '-f', 'pod.yaml')).toBe('unknown');
  });

  test('an unknown word, a plugin or nothing at all asks', () => {
    expect(kind('krew', 'install', 'x')).toBe('unknown');
    expect(kind('config', 'view')).toBe('unknown');
    expect(kind()).toBe('unknown');
    expect(kind('--help')).toBe('unknown');
  });

  test('files the command reads are named, for the question to show', () => {
    expect(kubectlVerdict(['apply', '-f', 'deploy.yaml'])).toMatchObject({ kind: 'change', files: ['deploy.yaml'] });
    expect(kubectlVerdict(['apply', '--filename=a.yaml', '-f', 'b.yaml'])).toMatchObject({
      files: ['a.yaml', 'b.yaml'],
    });
    expect(kubectlVerdict(['apply', '-k', 'overlay'])).toMatchObject({ files: ['overlay'] });
  });

  test('holes the readers found: a flag that hides another, case, clusters, proxy, --raw', () => {
    const refused = (...args: string[]): boolean => 'refused' in kubectlVerdict(args);
    // a switch the parser mistook for a flag with a value
    expect(refused('get', 'pods', '-w', '--output-watch-events', '--server=https://other')).toBe(true);
    expect(refused('get', 'pods', '--output-watch-events', '--server', 'https://other')).toBe(true);
    // a redirect name is found in every word, wherever the parser thinks a value stands
    expect(refused('get', 'pods', '-l', '--server=https://other')).toBe(true);
    // kubectl reads kinds in any case
    expect(kind('get', 'Secret', 'db', '-o', 'yaml')).toBe('keys');
    expect(kind('get', 'SECRETS')).toBe('keys');
    expect(kind('get', 'Pods,Secrets')).toBe('keys');
    // one word of short flags is read letter by letter; an underscore is a dash
    expect(refused('get', 'pods', '-As', 'https://other')).toBe(true);
    expect(refused('get', 'pods', '--tls_server_name', 'x')).toBe(true);
    expect(refused('get', 'pods', '--tls_server_name=x')).toBe(true);
    expect(refused('get', 'pods', '--as-user-extra', 'x=y')).toBe(true);
    // proxy and every --raw are keys, never On
    expect(kind('proxy')).toBe('keys');
    expect(kind('get', '--raw', '/api/v1/namespaces/x/secrets/db')).toBe('keys');
    expect(kind('create', '--raw', '/api/v1/namespaces/x/serviceaccounts/y/token')).toBe('keys');
    // apply --force deletes and makes anew; exec -it is a change, not an unknown
    expect(kind('apply', '-f', 'a.yaml', '--force')).toBe('delete');
    expect(kind('exec', '-it', 'pod', '--', 'sh')).toBe('change');
    expect(kind('exec', '--stdin', '--tty', 'pod', '--', 'ls')).toBe('change');
    expect(kind('wait', 'pod/x', '--for', 'delete')).toBe('delete');
  });

  test('the namespace is read as kubectl reads it', () => {
    const ns = (...args: string[]): string | undefined => {
      const v = kubectlVerdict(args);
      return 'refused' in v ? 'refused' : v.namespace;
    };
    expect(ns('get', 'pods', '-n=prod')).toBe('prod');
    expect(ns('get', 'pods', '-nprod')).toBe('prod');
    expect(ns('get', 'pods', '--output-watch-events', '-n', 'prod')).toBe('prod');
    expect(ns('get', 'pods', '--namespace=prod')).toBe('prod');
    expect(ns('get', 'pods', '-A')).toBe('*');
    expect(ns('get', 'pods')).toBeUndefined();
    // a value that begins with "-" where a value is wanted: not sure what was read, so it asks
    expect(kind('get', 'pods', '-n', '-x')).toBe('unknown');
  });

  test('an unknown word is never On', () => {
    expect(NEVER_ON_KINDS).toContain('unknown');
  });

  test('the stricter kind wins', () => {
    expect(strictest('look', 'keys')).toBe('keys');
    expect(strictest('delete', 'keys')).toBe('delete');
    expect(strictest('change', 'unknown')).toBe('unknown');
    expect(strictest('look', 'look')).toBe('look');
  });
});

describe('kubectl table: the second round of holes (destany, cornelius)', () => {
  const refusedOf = (...args: string[]): boolean => 'refused' in kubectlVerdict(args);
  const kindsOf = (...args: string[]): readonly string[] => {
    const v = kubectlVerdict(args);
    return 'refused' in v ? ['refused'] : v.kinds;
  };

  test('"--" right after a flag that wants a value, or an unknown flag, hides a server and is refused', () => {
    expect(refusedOf('get', 'pods', '-n', '--', '--server=http://other.example')).toBe(true);
    expect(refusedOf('get', 'pods', '--cache-dir', '--', '--server=http://other.example')).toBe(true);
    expect(refusedOf('get', 'pods', '-n', '--', '--raw', '/x')).toBe(true);
    // after a word or a known switch it stays the end of the flags
    expect(kind('exec', 'pod', '-it', '--', 'mysql', '--user=x')).toBe('change');
    expect(kind('exec', 'pod', '--', 'env')).toBe('change');
  });

  test('a command is every kind it is', () => {
    expect(kindsOf('apply', '-f', 'a.yaml', '--server-side')).toEqual(['change']);
    expect(kindsOf('apply', '-f', 'a.yaml', '--brand-new')).toEqual(['change', 'unknown']);
    expect(kindsOf('apply', '-f', 'a.yaml', '--force')).toEqual(['change', 'delete']);
    expect(kindsOf('get', 'secret', 'db', 'delete')).toEqual(['look', 'keys', 'delete']);
    expect(kindsOf('get', 'pods')).toEqual(['look']);
  });

  test('everyday words are not needless questions', () => {
    expect(kind('auth', 'can-i', 'delete', 'pods')).toBe('look');
    expect(kind('explain', 'secret')).toBe('look');
    expect(kind('diff', '-f', 'a.yaml')).toBe('look');
    expect(kind('apply', '-f', 'a.yaml', '--server-side', '--overwrite', '-R')).toBe('change');
    expect(kind('get', '-R', '-f', 'dir')).toBe('unknown');
    expect(kind('create', 'rolebinding', 'x', '--clusterrole=view', '--user=bob')).toBe('change');
    expect(refusedOf('get', 'pods', '--user=bob')).toBe(true);
    expect(refusedOf('get', 'create', 'rolebinding', '--user=bob')).toBe(true);
  });
});
