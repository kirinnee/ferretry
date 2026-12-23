/**
 * `home.left:left`: "What is left" on a computer's first page. One `LoginUsage` per signed-in login, lowest first, six at a time;
 * the words and the order are `home-logins-model.ts`'s, and the read is the store's (one `GET /v1/logins` shared with the
 * signed-out lines).
 */
import { daemonOfClient, daemonSettingsHref, HomeCard } from '@ferretry/app';
import { LoginUsage, RouteLink } from '@ferretry/app/ui';
import { useState } from 'react';
import { LEFT_VISIBLE, leftCard, type LeftRow, unmeasuredWords } from '../lib/home-logins-model.ts';
import { type HomeLogins, type HomeLoginsClient, useHomeLogins } from '../lib/home-logins-store.ts';
import { Button } from '../ui.ts';

function Row({ row }: { readonly row: LeftRow }) {
  return (
    <li>
      <LoginUsage
        name={row.name}
        tightest
        {...(row.fiveHour === undefined ? {} : { fiveHour: row.fiveHour })}
        {...(row.week === undefined ? {} : { week: row.week })}
        {...(row.money === undefined ? {} : { money: row.money })}
        {...(row.state === undefined ? {} : { state: <span className="fy-hm__note">{row.state}</span> })}
      />
    </li>
  );
}

export function HomeLeftPanel({
  client,
  store,
  now = Date.now,
}: {
  readonly client: HomeLoginsClient;
  readonly store?: HomeLogins;
  readonly now?: () => number;
}) {
  const read = useHomeLogins(client, store);
  const [all, setAll] = useState(false);
  const daemon = daemonOfClient(client);
  const to = daemon === undefined ? undefined : daemonSettingsHref(daemon, 'logins', 'logins');
  const link = to === undefined ? {} : { link: { label: 'Logins', to } };
  if (read.kind === 'reading')
    return (
      <HomeCard title="What is left" {...link}>
        <p className="fy-hm__note" role="status">
          Reading your logins…
        </p>
      </HomeCard>
    );
  if (read.kind === 'failed')
    return (
      <HomeCard title="What is left" {...link}>
        <p className="fy-hm__note" role="status">
          Could not read your logins just now.
        </p>
      </HomeCard>
    );
  const card = leftCard(read.list.logins, now());
  if (card.kind === 'none')
    return (
      <HomeCard title="What is left" {...link}>
        <p className="fy-hm__note">
          No logins yet.{' '}
          {to === undefined ? null : (
            <RouteLink className="fy-hm__link" to={to}>
              Add one
            </RouteLink>
          )}
        </p>
      </HomeCard>
    );
  if (card.kind === 'all-signed-out')
    return (
      <HomeCard title="What is left" {...link}>
        <p className="fy-hm__note">Sign in to see what is left.</p>
      </HomeCard>
    );
  const shown = all ? card.rows : card.rows.slice(0, LEFT_VISIBLE);
  return (
    <HomeCard title="What is left" {...link}>
      {shown.length === 0 ? null : (
        <ul className="fy-hm__rows fy-hm__logins">
          {shown.map(row => (
            <Row key={row.id} row={row} />
          ))}
        </ul>
      )}
      {!all && card.rows.length > LEFT_VISIBLE ? (
        <div className="fy-hm__more">
          <Button onClick={() => setAll(true)} variant="quiet">
            {`Show all ${String(card.rows.length)}`}
          </Button>
        </div>
      ) : null}
      {/* A login nobody measures gives the person nothing to decide, so it is named only when there is nothing else to say. */}
      {card.rows.length > 0 || card.unmeasured.length === 0 ? null : (
        <p className="fy-hm__note">{unmeasuredWords(card.unmeasured)}</p>
      )}
    </HomeCard>
  );
}
