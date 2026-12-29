/** The archive: how many ferrets are in it, which of them are due to be deleted, and the owner's Keep. */
import { route } from '@ferretry/kernel/manifest';
import { AUDIT_KINDS } from '@ferretry/core-gate/contract';
import { FLEET_CONFIGURE, FLEET_USE, ferretRead, fragment } from '../kit.ts';

export default fragment({
  routes: [
    // R-0047 (today's mounts/session-archive.ts, path unchanged): how many are archived and the newest, read-only.
    ferretRead('GET /v1/archived-sessions', {
      audit: { skip: 'an archive read records nothing' },
      guard: { none: 'archived ferret identity records' },
    }),
    ferretRead('GET /v1/archived-ferrets', {
      audit: { skip: 'a read of the archive records nothing' },
      guard: { none: 'name, title, folder and end of archived ferrets' },
    }),
    // `use`, like the pin: it only ever saves something.
    route('POST /v1/archived-ferrets/keep', {
      naturallyIdempotent: 'keeping a kept ferret writes nothing',
      minimum: 'operator',
      caller: 'person',
      capability: FLEET_USE,
      noStore: true,
      audit: { skip: 'keeping deletes nothing and changes no setting' },
      guard: { none: 'the same list as the read' },
    }),
    // The yes that lets the setting begin, and the no that switches it off: the right the purge asks for, and a line in the security log.
    route('POST /v1/archived-ferrets/deleting', {
      naturallyIdempotent: 'a yes names the item it was given on, so a repeat begins nothing twice; off again is off',
      minimum: 'operator',
      caller: 'person',
      capability: FLEET_CONFIGURE,
      noStore: true,
      audit: { record: AUDIT_KINDS['fleet.configured'] },
      guard: { none: 'the same list as the read' },
    }),
    // `configure`, like `POST /v1/retention/purge`: what is let go can be deleted, and that cannot be taken back.
    route('POST /v1/archived-ferrets/let-go', {
      naturallyIdempotent: 'letting go of a ferret that is not kept writes nothing',
      minimum: 'operator',
      caller: 'person',
      capability: FLEET_CONFIGURE,
      noStore: true,
      audit: { skip: 'it puts a ferret back under the setting; what is deleted is recorded where it is deleted' },
      guard: { none: 'the same list as the read' },
    }),
  ],
});
