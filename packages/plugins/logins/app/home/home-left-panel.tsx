/**
 * `home.left:left`: the Status card on a computer's first page: one line for each maker (its week left, its bar and what refills next), no sum.
 * It leads to Status, which has the bars by type of plan and the row for each login. The words and the arithmetic are Logins'
 * `quotaTogether` and `creditsOf`, the same answers Status draws (where the sizes are known the credits ARE the number); the read is the store's (one `GET /v1/logins` shared with the signed-out lines).
 */
import { daemonOfClient, daemonSettingsHref, HomeCard, useListOfNow, viewerZoneName } from '@ferretry/app';
import { RouteLink, StatusMakersGlance } from '@ferretry/app/ui';
import { creditsOf, creditViews } from '../../contract/quota-credits.ts';
import { quotaTogether } from '../../contract/quota-together.ts';
import { type HomeLogins, type HomeLoginsClient, homeLoginsOf, useHomeLogins } from '../lib/home-logins-store.ts';

/** Status is Usage's screen (`status` in its manifest), addressed under the daemon. */
const statusHref = (daemon: string): string => `/d/${encodeURIComponent(daemon)}/status`;

export function HomeLeftPanel({
  client,
  store = homeLoginsOf(client),
  now = Date.now,
}: {
  readonly client: HomeLoginsClient;
  readonly store?: HomeLogins;
  readonly now?: () => number;
}) {
  const read = useHomeLogins(client, store);
  // Left open, the card keeps its numbers of now by the same rule as Status and the pages of Logins.
  useListOfNow(store.times, () => store.fresh(), store.clock);
  const daemon = daemonOfClient(client);
  const to = daemon === undefined ? undefined : statusHref(daemon);
  const link = to === undefined ? {} : { link: { label: 'Open', to } };
  if (read.kind === 'reading')
    return (
      <HomeCard title="Status" {...link}>
        <p className="fy-hm__note" role="status">
          Reading your logins…
        </p>
      </HomeCard>
    );
  if (read.kind === 'failed')
    return (
      <HomeCard title="Status" {...link}>
        <p className="fy-hm__note" role="status">
          Could not read your logins just now.
        </p>
      </HomeCard>
    );
  if (read.list.logins.length === 0) {
    const add = daemon === undefined ? undefined : daemonSettingsHref(daemon, 'logins', 'logins');
    return (
      <HomeCard title="Status" {...link}>
        <p className="fy-hm__note">
          No logins yet.{' '}
          {add === undefined ? null : (
            <RouteLink className="fy-hm__link" to={add}>
              Add one
            </RouteLink>
          )}
        </p>
      </HomeCard>
    );
  }
  const zone = viewerZoneName();
  const { kinds } = quotaTogether(read.list.logins, now(), zone);
  // The same credits Status draws: Home and Status never say two numbers for one thing.
  const credits = creditViews(creditsOf(read.list.logins, now(), zone));
  return (
    <HomeCard title="Status" {...link}>
      <StatusMakersGlance credits={credits} kinds={kinds} {...(to === undefined ? {} : { to })} />
    </HomeCard>
  );
}
