/**
 * `home.left:left`: "What is left" on a computer's first page. One `LoginUsage` per signed-in login, lowest first, six at a time;
 * the words and the order are `home-logins-model.ts`'s, and the read is the store's (one `GET /v1/logins` shared with the
 * signed-out lines).
 */
import { daemonOfClient, daemonSettingsHref, HomeCard, viewerZoneName } from '@ferretry/app';
import {
  LoginUsage,
  QuotaTogether,
  RouteLink,
  TogetherRowsHeading,
  TogetherSaid,
  useTogetherCheck,
} from '@ferretry/app/ui';
import { useState } from 'react';
import { checkTogetherKind } from '../../contract/quota-check.ts';
import { PAUSED_COUNTED, quotaTogether } from '../../contract/quota-together.ts';
import { LEFT_VISIBLE, leftCard, type LeftRow, unmeasuredWords } from '../lib/home-logins-model.ts';
import { refusalSentence } from '../lib/client.ts';
import { type HomeLogins, type HomeLoginsClient, homeLoginsOf, useHomeLogins } from '../lib/home-logins-store.ts';
import { checkLogin } from '../lib/logins-api.ts';
import { Button } from '../ui.ts';

/** What stands under a login's name: its tighter five hours, and that it is the same sign-in as a row above. */
function Detail({ fiveHour, sameAs }: { readonly fiveHour?: string; readonly sameAs?: string }) {
  return (
    <>
      {fiveHour}
      {fiveHour !== undefined && sameAs !== undefined ? <br /> : null}
      {sameAs === undefined ? null : `same sign-in as ${sameAs}, counted once`}
    </>
  );
}

function Row({
  row,
  fiveHour,
  sameAs,
  pausedCounted,
}: {
  readonly row: LeftRow;
  readonly fiveHour?: string;
  readonly sameAs?: string;
  readonly pausedCounted?: boolean;
}) {
  // The five hours are said once, on the line under the name: the number above them is the same window.
  const five = row.fiveHour === undefined || fiveHour === undefined ? row.fiveHour : { left: row.fiveHour.left };
  return (
    <li>
      <LoginUsage
        name={row.name}
        tightest
        {...(fiveHour === undefined && sameAs === undefined
          ? {}
          : {
              detail: (
                <Detail
                  {...(fiveHour === undefined ? {} : { fiveHour })}
                  {...(sameAs === undefined ? {} : { sameAs })}
                />
              ),
            })}
        {...(five === undefined ? {} : { fiveHour: five })}
        {...(row.week === undefined ? {} : { week: row.week })}
        {...(row.money === undefined ? {} : { money: row.money })}
        {...(row.state === undefined
          ? {}
          : { state: <span className="fy-hm__note">{pausedCounted === true ? PAUSED_COUNTED : row.state}</span> })}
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
  // A person's press of "Check now" under a kind with no number: the logins of that kind are checked one after another, the list is
  // read once more, and what is not a number is said with a link to Logins. Nothing here runs on opening the page.
  const check = useTogetherCheck(async kindId => {
    const latest = (store ?? homeLoginsOf(client)).snapshot();
    const kind =
      latest.kind === 'ready'
        ? quotaTogether(latest.list.logins, now(), viewerZoneName()).kinds.find(each => each.id === kindId)
        : undefined;
    const said = await checkTogetherKind(
      kind?.checkIds ?? [],
      { check: loginId => checkLogin(client, loginId), said: refusalSentence, now },
      { signedOut: kind?.leftOut.some(out => out.reason === 'signed-out') === true },
    );
    await (store ?? homeLoginsOf(client)).again();
    if (said.kind === 'number') return {};
    return {
      said:
        said.kind === 'no-number' ? (
          <TogetherSaid
            link="Logins"
            linkClassName="fy-hm__link"
            words={said.words}
            {...(to === undefined || said.linked === false ? {} : { to })}
          />
        ) : (
          said.words
        ),
    };
  });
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
  const together = quotaTogether(read.list.logins, now(), viewerZoneName());
  // What a row that counts does not show of its week is said under its name: its five hours (with the week), or its week where it is held.
  const fiveHours = new Map(
    together.kinds.flatMap(kind =>
      kind.members.map(member => [member.id, member.fiveHour ?? member.weekWords] as const),
    ),
  );
  const pausedCounted = new Set(
    together.kinds.flatMap(kind => kind.members.filter(m => m.paused === true).map(m => m.id)),
  );
  // The view above names every login of a kind it draws; the last line is only for those it does not.
  const named = new Set(
    together.kinds.flatMap(kind => [
      ...kind.members.map(m => m.id as string),
      ...kind.leftOut.map(out => out.id as string),
      ...kind.sameSignIn.map(same => same.id as string),
    ]),
  );
  const unnamed = card.unmeasured.filter((_, at) => !named.has(card.unmeasuredIds[at] ?? ''));
  const sameAs = new Map(together.kinds.flatMap(kind => kind.sameSignIn.map(same => [same.id, same.as] as const)));
  const detailOf = (id: string): { readonly fiveHour?: string; readonly sameAs?: string } => {
    const five = fiveHours.get(id);
    const same = sameAs.get(id);
    return { ...(five === undefined ? {} : { fiveHour: five }), ...(same === undefined ? {} : { sameAs: same }) };
  };
  return (
    <HomeCard title="What is left" {...link}>
      <QuotaTogether check={check} kinds={together.kinds} note={together.note} onlyNext />
      {together.kinds.length === 0 || shown.length === 0 ? null : <TogetherRowsHeading />}
      {shown.length === 0 ? null : (
        <ul className="fy-hm__rows fy-hm__logins">
          {shown.map(row => (
            <Row
              key={row.id}
              row={row}
              {...detailOf(row.id)}
              {...(pausedCounted.has(row.id) ? { pausedCounted: true } : {})}
            />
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
      {card.rows.length > 0 || unnamed.length === 0 ? null : <p className="fy-hm__note">{unmeasuredWords(unnamed)}</p>}
    </HomeCard>
  );
}
