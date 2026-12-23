/** SCRATCH (never committed): the first page's places filled with invented facts, for the design pictures. */
import { implementApp } from '@ferretry/kernel/manifest';
import { Bot, CircleHelp, CirclePause, HardDrive, KeyRound, LogIn, ShieldAlert, Bell } from 'lucide-react';
import type { SurfaceEntry } from '../../../src/surfaces/registry.ts';
import { FactRow, HomeCard, NeedLine, QuietFact, WeekBars } from '../../../src/home/home-parts.tsx';
import { LoginUsage } from '../../../src/ui/login-usage.tsx';
import { useNeeds } from '../../../src/home/needs-board.tsx';
import { Button } from '../../../src/ui/primitives.tsx';
import { RouteLink } from '../../../src/ui/route-link.tsx';
import { surface } from '../../unit/client/fixtures.ts';
import { StatusMark } from '../../../../core/ferrets/app/lib/status-mark.tsx';

const state = () => new URLSearchParams(location.search).get('state') ?? 'normal';
const act = (label: string) => <Button onClick={() => undefined}>{label}</Button>;

type Need = { tone: 'err' | 'warn' | 'accent' | 'quiet'; icon: React.ReactNode; title: string; why: string; act: string };
const S = 17;
const NEEDS: Record<string, Need[]> = {
  normal: [
    { tone: 'err', icon: <LogIn size={S} />, title: 'Claude is signed out', why: 'No ferret can start on it.', act: 'Sign in' },
    { tone: 'err', icon: <LogIn size={S} />, title: 'Codex · personal is signed out', why: 'No ferret can start on it.', act: 'Sign in' },
    { tone: 'accent', icon: <CircleHelp size={S} />, title: 'Fix the login redirect loop asks you', why: 'Which fix should I apply: patch the guard, or rewrite the reader?', act: 'Answer' },
  ],
  busy: [
    { tone: 'accent', icon: <CircleHelp size={S} />, title: 'Rebuild the ledger export asks you', why: 'The old export has 3 columns the new one drops. Keep them?', act: 'Answer' },
    { tone: 'accent', icon: <KeyRound size={S} />, title: 'Release train for the 5.0 preview wants to use a secret', why: 'NPM_TOKEN, to publish the package once.', act: 'Look' },
    { tone: 'err', icon: <LogIn size={S} />, title: 'Claude · work is signed out', why: '4 ferrets on it have stopped.', act: 'Sign in' },
    { tone: 'warn', icon: <CirclePause size={S} />, title: 'OpenRouter is paused by your limit', why: 'You set $20 a day and it is spent. It starts again at 12:00 AM.', act: 'Change' },
    { tone: 'warn', icon: <ShieldAlert size={S} />, title: 'Docs sweep: rewrite the pairing guide looks stuck', why: 'The same command failed 6 times in 20 minutes.', act: 'Look' },
    { tone: 'quiet', icon: <Bell size={S} />, title: 'Notifications are off', why: 'You only hear from your ferrets while Ferretry is open.', act: 'Turn on' },
  ],
  calm: [],
  new: [
    { tone: 'accent', icon: <KeyRound size={S} />, title: 'Add a passkey for this device', why: 'It unlocks this computer when you open it from somewhere else.', act: 'Add' },
    { tone: 'quiet', icon: <Bell size={S} />, title: 'Notifications are off', why: 'You only hear from your ferrets while Ferretry is open.', act: 'Turn on' },
  ],
};
const NeedsPanel = () => {
  const rows = NEEDS[state()] ?? [];
  useNeeds('mock', rows.length);
  return (
    <>
      {rows.map(row => (
        <NeedLine icon={row.icon} key={row.title} title={row.title} tone={row.tone} why={row.why}>
          {act(row.act)}
        </NeedLine>
      ))}
    </>
  );
};

const F: Record<string, { counts: [number, number, number, number]; rows: [string, string, string, string][] }> = {
  normal: {
    counts: [3, 1, 4, 2],
    rows: [
      ['working', 'Fix the login redirect loop on the settings page', 'Asks you a question · fixture', '2 min'],
      ['working', 'Rebuild the ledger export', 'Working · ledger', '4 min'],
      ['working', 'Weekly dependency update', 'Working · release', '11 min'],
      ['idle', 'Release train for the 5.0 preview', 'Idle · release', '25 min'],
      ['idle', 'Docs sweep: rewrite the pairing guide', 'Idle · docs', '3 h'],
    ],
  },
  busy: {
    counts: [18, 2, 7, 5],
    rows: [
      ['working', 'Rebuild the ledger export with every column the accountants asked for last spring', 'Asks you a question · ledger', 'now'],
      ['working', 'Release train for the 5.0 preview', 'Asks for a secret · release', '1 min'],
      ['working', 'Fix the login redirect loop on the settings page', 'Working · fixture', '2 min'],
      ['working', 'Reader for the pairing guide', 'Helper of Docs sweep · docs', '2 min'],
      ['working', 'Weekly dependency update', 'Working · release', '3 min'],
      ['stopped', 'Check every link on the site', 'Stopped: Claude · work is signed out', '6 min'],
    ],
  },
  calm: { counts: [2, 0, 1, 3], rows: [
      ['working', 'Rebuild the ledger export', 'Working · ledger', '4 min'],
      ['working', 'Weekly dependency update', 'Working · release', '11 min'],
      ['idle', 'Release train for the 5.0 preview', 'Idle · release', '25 min'],
      ['stopped', 'Docs sweep: rewrite the pairing guide', 'Finished · docs', '3 h'],
  ] },
  new: { counts: [0, 0, 0, 0], rows: [] },
};
const Ferrets = () => {
  const { counts, rows } = F[state()] ?? F.normal;
  if (rows.length === 0)
    return (
      <HomeCard title="Ferrets now">
        <p className="fy-hm__note" style={{ fontSize: 'var(--hm-row)' }}>
          No ferret has worked here yet. Start one and it shows here: what it does, and when it needs you.
        </p>
      </HomeCard>
    );
  return (
    <HomeCard title="Ferrets now" link={{ label: 'All ferrets', to: '/d/ws/ferrets' }}>
      <dl className="fy-hm__counts">
        {['Working', 'Need you', 'Idle', 'Stopped'].map((label, at) => (
          <div data-tone={at === 1 && counts[1] > 0 ? 'warn' : undefined} data-zero={counts[at] === 0 ? '' : undefined} key={label}>
            <dt>{label}</dt>
            <dd>{counts[at]}</dd>
          </div>
        ))}
      </dl>
      <ul className="fy-hm__rows">
        {rows.map(([mark, title, sub, when]) => (
          <li key={title}>
            <RouteLink className="fy-hm-ferret" to="/d/ws/ferrets/zoe">
              <StatusMark ferret={{ state: mark as 'working', ...(sub.startsWith('Asks') ? { waiting: { condition: 'you' } } : {}), ...(sub.startsWith('Finished') ? { finishedAt: '2026-12-22T00:00:00.000Z' as never } : {}) }} />
              <span>
                <span className="fy-hm-ferret__title">{title}</span>
                <span className="fy-hm-ferret__sub">{sub}</span>
              </span>
              <span className="fy-hm-ferret__when">{when}</span>
            </RouteLink>
          </li>
        ))}
      </ul>
    </HomeCard>
  );
};

type L = { name: string; five?: [number, string]; week?: [number, string]; money?: string };
const LOGINS: Record<string, L[]> = {
  normal: [
    { name: 'Claude · home', five: [18, 'full in 1 h 40 min'], week: [54, 'full Sat'] },
    { name: 'GLM / Z.ai', five: [85, 'full in 3 h'], week: [91, 'full Tue'] },
    { name: 'MiniMax', five: [99, 'full in 4 h'], week: [98, 'full Mon'] },
    { name: 'DeepSeek', money: '$102.82 left' },
  ],
  busy: [
    { name: 'Codex · team', five: [0, 'full in 22 min'], week: [38, 'full Sat'] },
    { name: 'Claude · spare', five: [9, 'full in 48 min'], week: [22, 'full Fri'] },
    { name: 'Claude · home', five: [31, 'full in 1 h 40 min'], week: [54, 'full Sat'] },
    { name: 'Claude · spare 2', five: [47, 'full in 2 h'], week: [71, 'full Sat'] },
    { name: 'GLM / Z.ai', five: [85, 'full in 3 h'], week: [91, 'full Tue'] },
    { name: 'DeepSeek', money: '$102.82 left' },
  ],
  calm: [
    { name: 'Claude · home', five: [64, 'full in 1 h 40 min'], week: [54, 'full Sat'] },
    { name: 'GLM / Z.ai', five: [85, 'full in 3 h'], week: [91, 'full Tue'] },
    { name: 'DeepSeek', money: '$102.82 left' },
  ],
  new: [{ name: 'Claude', five: [100, ''], week: [100, ''] }],
};
const Left = () => (
  <HomeCard title="What is left" link={{ label: 'Logins', to: '/d/ws/settings/logins/logins' }}>
    <ul className="fy-hm__rows fy-hm__logins">
      {(LOGINS[state()] ?? []).map(login => (
        <li key={login.name}>
          <LoginUsage
            name={login.name}
            {...(login.money === undefined ? {} : { money: login.money })}
            {...(login.five === undefined ? {} : { fiveHour: { left: login.five[0], ...(login.five[1] === '' ? {} : { resets: login.five[1] }) } })}
            {...(login.week === undefined ? {} : { week: { left: login.week[0], ...(login.week[1] === '' ? {} : { resets: login.week[1] }) } })}
          />
        </li>
      ))}
    </ul>
    {state() === 'new' ? null : (
      <p className="fy-hm__note" style={{ marginTop: 8 }}>
        {state() === 'busy' ? '6 more logins, all above 60%. ' : ''}No usage data: OpenRouter, ElevenLabs
      </p>
    )}
  </HomeCard>
);

const week = (values: number[]) =>
  values.map((value, at) => ({ key: String(at), letter: 'WTFSSMT'[at] ?? '', value, words: `$${value.toFixed(2)}` }));
const Today = () => {
  const empty = state() === 'new';
  return (
    <>
      <HomeCard title="Spent today" link={{ label: 'Insights', to: '/d/ws/insights' }}>
        <div className="fy-spend">
          <div>
            <div className="fy-spend__figure">{empty ? '$0' : '$4.18'}</div>
            <p className="fy-hm__note">{empty ? 'Nothing yet' : '$31.40 in 7 days'}</p>
          </div>
          <WeekBars days={week(empty ? [0, 0, 0, 0, 0, 0, 0] : [3.1, 5.6, 7.2, 1.4, 0.8, 6.02, 4.18])} />
        </div>
      </HomeCard>
      <HomeCard title="This computer" link={{ label: 'System', to: '/d/ws/insights/system' }}>
        <FactRow
          facts={[
            { label: 'Processor', value: state() === 'busy' ? '91% busy' : '38% busy', ...(state() === 'busy' ? { tone: 'warn' as const } : {}) },
            { label: 'Memory', value: '25 GB free' },
            { label: 'Disk', value: '412 GB free' },
          ]}
        />
      </HomeCard>
    </>
  );
};
const Foot = () => (
  <>
    <QuietFact to="/d/ws/settings/connections/connection">Connected through the Cloudflare tunnel</QuietFact>
    <QuietFact to="/d/ws/warden">Ferrets checked 1 min ago</QuietFact>
    <QuietFact to="/d/ws/settings/updates/updates">Ferretry 5.0.0, up to date</QuietFact>
  </>
);
void Bot;
void HardDrive;

export const designSurfaces = (all: readonly SurfaceEntry[]): readonly SurfaceEntry[] => {
  const kept = all.map(entry => ({
    ...entry,
    manifest: {
      ...entry.manifest,
      ui: { ...entry.manifest.ui, panels: (entry.manifest.ui?.panels ?? []).filter(panel => panel.slot !== 'daemon.status') },
    },
  })) as readonly SurfaceEntry[];
  const mock = surface('home-mock', { core: true });
  const manifest = {
    ...mock.manifest,
    ui: {
      panels: [
        { id: 'needs', slot: 'home.needs', order: 1 },
        { id: 'ferrets', slot: 'home.ferrets', order: 1 },
        { id: 'left', slot: 'home.left', order: 1 },
        { id: 'today', slot: 'home.today', order: 1 },
        { id: 'foot', slot: 'home.foot', order: 1 },
      ],
    },
  };
  const app = implementApp(manifest as never, {
    build: () => ({ panels: { needs: NeedsPanel, ferrets: Ferrets, left: Left, today: Today, foot: Foot } }),
  } as never);
  return [...kept, { ...mock, manifest, app } as unknown as SurfaceEntry];
};
