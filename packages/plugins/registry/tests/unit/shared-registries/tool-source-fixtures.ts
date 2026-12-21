import { RegistryItemSourceSchema } from '../../../contract/wire/index.ts';

/** Valid portable files, shared by the source tests and the real storage-adapter integration. */
export function toolSourceWithFiles(files: { path: string; content: string }[], revision = '1') {
  const source = RegistryItemSourceSchema.parse({
    kind: 'tool',
    name: 'cloud-tools',
    package: {
      source: {
        type: 'public',
        url: 'https://example.invalid/tools',
        namespace: 'example/tools',
        revision,
        signedByPerson: false,
      },
      pin: { digest: `sha256:${'a'.repeat(64)}`, size: 10, publishedAt: '2026-10-31T09:00:00.000Z' },
      license: 'MIT',
      parts: [
        {
          id: 'tools',
          kind: 'tool',
          name: 'Cloud tools',
          payload: {
            tools: [
              {
                manifest: {
                  name: 'cloud',
                  flake: { ref: `github:example/tools/${'a'.repeat(40)}`, lock: `sha256-${'A'.repeat(43)}=` },
                  skill: 'skill',
                  setup: { kind: 'none' },
                  secrets: [],
                  expiry: 'never',
                  selfMaintaining: false,
                },
                skill: files,
                as: 'work',
              },
            ],
          },
        },
      ],
    },
  });
  if (source.kind !== 'tool') throw new Error('the fixture must be a tool source');
  return source;
}
