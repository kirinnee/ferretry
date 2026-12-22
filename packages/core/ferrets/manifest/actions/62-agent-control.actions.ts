/** "What agents may control": the person's own save of one switch, `PATCH /v1/ferrets/agent-control` (docs/config-files.md, rule 3). */
import { AUDIT_KINDS } from '@ferretry/core-gate/contract';
import { route } from '@ferretry/kernel/manifest';
import { FLEET_CONFIGURE, fragment } from '../kit.ts';

export default fragment({
  routes: [
    route('PATCH /v1/ferrets/agent-control', {
      naturallyIdempotent:
        'it sets the named switches to the values given, so the same save again leaves them as they are',
      minimum: 'operator',
      // A person's: a ferret and a warden are refused `owner_only` by Gate before the body is read, and the writer holds
      // anything an agent could still loosen. The same grant `PUT /v1/config/file` asks of `limits.yaml` (`fleet.configure`).
      caller: 'person',
      capability: FLEET_CONFIGURE,
      noStore: true,
      audit: { record: AUDIT_KINDS['fleet.configured'] },
      guard: {
        none: 'the answer names switches, an etag and sentences about what waits; never a path to a secret or a value',
      },
    }),
  ],
});
