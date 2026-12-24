/**
 * The Profiles tab (R5, docs/design/account-model.md §4.2, P6, E21): every profile with its size and
 * who uses it, and one profile's page — its contents in the drag-and-drop editor, Where it is used,
 * and **Delete profile…**. "+ New profile" opens the same editor with a name to fill in.
 *
 * Below the list is **Built from** (docs/design/account-model.md §4.2): the six kinds of component a profile is made
 * of, each with its count. MCP servers, skills and model sets are drawn by the tab that owns them, so their rows link
 * there; instructions, settings and hooks have no tab of their own, so their rows open the kind's pages in place.
 *

 * Every write is one change the daemon previews and applies; while this machine refuses changes the
 * panel says why in one sentence and the pages still read.
 */

import { Loading } from '@ferretry/app/ui';
import { daemonSettingsHref } from '@ferretry/app';
import {
  type AccountChange,
  type AccountChangeView,
  type ComponentKind,
  type LayeredProfileView,
  profileDisplayName,
} from '../../../../contract/index.ts';
import { notChosen } from '../../../lib/chosen-runtimes.ts';
import { runtimeWords } from '../../../lib/runtime-words.ts';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button, SelectBox } from '../../../ui.ts';
import { type AccountCatalog, allComponents, useAccountCatalog } from '../components/account-catalog.ts';
import {
  CatalogNote,
  ComponentBadges,
  Hint,
  LinkRow,
  OpenRow,
  PageHead,
  PlainRow,
  ReadFailed,
  RowList,
  Section,
} from '../components/catalog-ui.tsx';
import { ComponentKindPages } from '../components/component-kind-pages.tsx';
import { counted, listed, profileScopeBadge, profileScopeWord } from '../components/component-model.ts';
import { isComponentReference, itemHref, useHashItem } from '../components/machine-links.ts';
import { currentDaemon, tabHref } from '../shell/machine-route.ts';
import { ChangeApplyPanel, useAccountChanges } from '../shell/apply-change-panel.tsx';
import type { MachineTabProps } from '../shell/machine-tab.ts';
import { InstructionTexts } from './instruction-text.tsx';
import { ProfileEditor } from './profile-editor.tsx';
import { includedBy, profileUseLine, runtimesReaching } from './profile-model.ts';

type Page =
  | { readonly kind: 'list' }
  | { readonly kind: 'detail'; readonly name: string }
  | { readonly kind: 'new' }
  /** The pages of one kind of component that has no tab of its own (Built from). */
  | { readonly kind: 'components'; readonly of: ComponentKind };

/**
 * Where a kind is managed when it is not on this tab: the plugin tab that owns it. `undefined` means it opens here;
 * `null` means another tab owns it but this page is not under a `/d/<daemon>` route, so there is no address to name
 * (the row is shown without a link rather than as a dead one).
 */
const kindHref = (kind: ComponentKind, machineName: string): string | null | undefined => {
  if (kind !== 'modelSets' && kind !== 'mcp' && kind !== 'skills') return undefined;
  const daemon = currentDaemon();
  if (daemon === null) return null;
  if (kind === 'modelSets') return tabHref(daemon, machineName, 'model-sets');
  return daemonSettingsHref(daemon, kind, kind);
};

export function ProfilesTab(props: MachineTabProps & { readonly onAtList?: (atList: boolean) => void }) {
  const { client, machineName, onAtList } = props;
  const { read, reload, press } = useAccountCatalog(client);
  const [page, setPage] = useState<Page>({ kind: 'list' });
  const [saved, setSaved] = useState<string | undefined>(undefined);
  const open = (next: Page) => {
    setSaved(undefined);
    setPage(next);
  };
  // A component's address on the shared Profiles tab sends this section back to its list.
  useHashItem('profiles', name => open(isComponentReference(name) ? { kind: 'list' } : { kind: 'detail', name }));
  const known = read.kind === 'loading' || read.kind === 'failed' ? undefined : read.catalog.profiles.profiles;
  const showingList =
    page.kind === 'list' ||
    (page.kind === 'detail' && known?.some(candidate => candidate.name === page.name) === false);
  useEffect(() => onAtList?.(showingList), [onAtList, showingList]);

  if (read.kind === 'loading') return <Loading kind="page" label={`Reading ${machineName}’s profiles…`} />;
  if (read.kind === 'failed') return <ReadFailed reason={read.reason} onRetry={() => void press()} />;
  const catalog = read.catalog;
  const profile =
    page.kind === 'detail' ? catalog.profiles.profiles.find(candidate => candidate.name === page.name) : undefined;
  const shown =
    page.kind === 'new' ? 'new' : page.kind === 'components' ? 'components' : profile === undefined ? 'list' : 'detail';
  const afterSave = (name: string, message: string) =>
    void reload().then(() => {
      setPage({ kind: 'detail', name });
      setSaved(message);
    });

  return (
    <div className="flex min-w-0 flex-col gap-4" data-profiles-page={shown}>
      {saved === undefined ? null : (
        <p className="m-0 text-cell text-ok" role="status" data-profiles-saved="">
          {saved}
        </p>
      )}
      {page.kind === 'components' ? (
        <ComponentKindPages
          {...props}
          kind={page.of}
          onExit={() => {
            void reload();
            open({ kind: 'list' });
          }}
        />
      ) : page.kind === 'new' ? (
        <>
          <PageHead title="New profile" sub="Profile" onBack={() => open({ kind: 'list' })} />
          <ProfileEditor {...props} catalog={catalog} onSaved={name => afterSave(name, `Profile ${name} saved.`)}>
            <Button type="button" variant="ghost" data-profile-cancel="" onClick={() => open({ kind: 'list' })}>
              Cancel
            </Button>
          </ProfileEditor>
        </>
      ) : profile === undefined ? (
        <ListPage catalog={catalog} machineName={machineName} open={open} />
      ) : (
        <DetailPage
          key={profile.name}
          {...props}
          catalog={catalog}
          profile={profile}
          onBack={() => open({ kind: 'list' })}
          onOpenProfile={name => open({ kind: 'detail', name })}
          onSaved={name => afterSave(name, 'Saved. New sessions use the new contents.')}
          onFileChanged={() => void reload()}
          onDeleted={message =>
            void reload().then(() => {
              setPage({ kind: 'list' });
              setSaved(message);
            })
          }
        />
      )}
    </div>
  );
}

/** Built from: each kind of component with what it is and how many are saved. */
function BuiltFrom({
  catalog,
  machineName,
  open,
}: {
  catalog: AccountCatalog;
  machineName: string;
  open: (page: Page) => void;
}) {
  return (
    <Section title="Built from" spot="built-from">
      <Hint>The parts a profile is made of. Open a kind to see what is saved, or add one.</Hint>
      <RowList label="Built from">
        {catalog.components.kinds.map(group => {
          const href = kindHref(group.kind, machineName);
          const sub = `${group.description} · ${counted(group.components.length, 'item')}`;
          if (href === null) return <PlainRow key={group.kind} title={group.label} sub={sub} />;
          return href === undefined ? (
            <OpenRow
              key={group.kind}
              title={group.label}
              sub={sub}
              onOpen={() => open({ kind: 'components', of: group.kind })}
              data={{ 'data-built-from': group.kind }}
            />
          ) : (
            <LinkRow key={group.kind} title={group.label} sub={sub} href={href} />
          );
        })}
      </RowList>
    </Section>
  );
}

function ListPage({
  catalog,
  machineName,
  open,
}: {
  catalog: AccountCatalog;
  machineName: string;
  open: (page: Page) => void;
}) {
  const profiles = catalog.profiles.profiles;
  const create = (
    <Button type="button" variant="primary" data-profile-new="" onClick={() => open({ kind: 'new' })}>
      + New profile
    </Button>
  );
  if (profiles.length === 0)
    return (
      <>
        <section className="kt-panel flex min-w-0 flex-col items-start gap-2 p-panel" data-profiles-empty="">
          <h3 className="m-0 text-row font-semibold text-fg">No profiles yet</h3>
          <Hint>
            A profile is a bag of components — MCP servers, skills, instructions, settings, hooks — and other profiles.
            Where two set the same thing, the later one wins.
          </Hint>
          {create}
        </section>
        <BuiltFrom catalog={catalog} machineName={machineName} open={open} />
      </>
    );
  return (
    <>
      <PageHead root title="Profiles" sub={counted(profiles.length, 'profile')} />
      <div>{create}</div>
      <RowList label="Profiles">
        {profiles.map(profile => {
          const runtimes = runtimesReaching(profile, catalog.runtimes.runtimes).length;
          return (
            <OpenRow
              key={profile.name}
              title={profile.name}
              badges={<ComponentBadges badges={[profileScopeBadge(profile.scope)]} />}
              sub={profileUseLine(profile, runtimes)}
              onOpen={() => open({ kind: 'detail', name: profile.name })}
              data={{ 'data-profile-row': profile.name }}
            />
          );
        })}
      </RowList>
      <BuiltFrom catalog={catalog} machineName={machineName} open={open} />
    </>
  );
}

interface DetailProps extends MachineTabProps {
  readonly catalog: AccountCatalog;
  readonly profile: LayeredProfileView;
  readonly onBack: () => void;
  readonly onOpenProfile: (name: string) => void;
  readonly onSaved: (name: string) => void;
  readonly onFileChanged: () => void;
  readonly onDeleted: (message: string) => void;
}

/** "GLM work (OpenCode)": a runtime is never named by its stored id. */
const spokenIn = (catalog: AccountCatalog): ((name: string) => string) => {
  const { runtimes } = catalog.runtimes;
  const logins = catalog.logins ?? [];
  const unasked = notChosen(runtimes, logins);
  const words = runtimeWords(
    runtimes.filter(runtime => !unasked.has(runtime.name)),
    logins,
    runtimes,
  );
  return name => {
    const said = words.get(name);
    return said === undefined ? name : `${said.name} (${said.harness})`;
  };
};

function DetailPage(props: DetailProps) {
  const { catalog, profile, machineName, onBack, onOpenProfile } = props;
  const [deleting, setDeleting] = useState(false);
  const includers = includedBy(profile);
  // The same runtimes Settings › Runtimes lists: one nobody chose is not offered here either.
  const unasked = notChosen(catalog.runtimes.runtimes, catalog.logins ?? []);
  const runtimes = runtimesReaching(profile, catalog.runtimes.runtimes).filter(use => !unasked.has(use.runtime));
  const spoken = spokenIn(catalog);
  return (
    <>
      <PageHead title={profileDisplayName(profile.name)} sub="How its ferrets work" onBack={onBack} />
      {profile.scope.kind === 'mixed' ? (
        <CatalogNote tone="warn" spot="mixed" title={profile.scope.sentence}>
          <span>
            It still runs, skipping the other tool’s items. Take out the Claude-only or the Codex-only items so it is
            one tool’s.
          </span>
        </CatalogNote>
      ) : null}
      <ProfileEditor
        catalog={catalog}
        profile={profile}
        machineName={machineName}
        online={props.online}
        client={props.client}
        {...(props.renderFileEditor === undefined ? {} : { renderFileEditor: props.renderFileEditor })}
        onSaved={props.onSaved}
        onFileChanged={props.onFileChanged}
      />
      <InstructionTexts profile={profile} profiles={catalog.profiles.profiles} components={allComponents(catalog)} />
      <Section title="Where it is used">
        {includers.length === 0 && runtimes.length === 0 ? (
          <Hint>Nothing uses this profile yet.</Hint>
        ) : (
          <RowList label="Where it is used">
            {includers.map(name => (
              <OpenRow
                key={name}
                title={`Profile · ${name}`}
                sub={`Contains ${profile.name}`}
                onOpen={() => onOpenProfile(name)}
                data={{ 'data-profile-includer': name }}
              />
            ))}
            {runtimes.map(use => (
              <LinkRow
                key={use.runtime}
                title={spoken(use.runtime)}
                href={itemHref(machineName, 'runtimes', use.runtime)}
                sub={use.through === undefined ? '' : `Through ${use.through}`}
              />
            ))}
          </RowList>
        )}
      </Section>
      {deleting ? (
        <DeletePanel {...props} onKeep={() => setDeleting(false)} />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="ghost"
            className="kt-btn--flush-start"
            data-profile-delete=""
            onClick={() => setDeleting(true)}
          >
            Delete profile…
          </Button>
        </div>
      )}
    </>
  );
}

/** The profile offered first: one the runtimes that move can use, so the panel does not open on a refusal. */
const firstTarget = (others: readonly LayeredProfileView[], moving: ReadonlySet<string>): string | undefined =>
  (
    others.find(
      ({ scope }) =>
        scope.kind === 'scoped' && (scope.scope === 'generic' || [...moving].every(harness => harness === scope.scope)),
    ) ?? others[0]
  )?.name;

/**
 * P6, E21: blocked while another profile contains it; runtimes on it pick a replacement; its components stay saved.
 * A move is tried on the daemon first (it writes nothing), so the panel says the model and the profile the runtimes end on in
 * the daemon's own words, and the button applies exactly that dry run.
 */
function DeletePanel(props: DetailProps & { onKeep: () => void }) {
  const { catalog, profile, machineName, online, client, onKeep, onDeleted } = props;
  const id = useId();
  const [detached, setDetached] = useState(false);
  const loops = new Set(profile.wouldIncludeItself);
  const others = catalog.profiles.profiles.filter(candidate => !loops.has(candidate.name));
  const harnesses = new Set(
    catalog.runtimes.runtimes.filter(each => profile.usedBy.includes(each.name)).map(each => each.harness),
  );
  const [target, setTarget] = useState<string | undefined>(() => firstTarget(others, harnesses));
  const changes = useAccountChanges({ client });
  const [tried, setTried] = useState<{ readonly asked: string; readonly view: AccountChangeView } | null>(null);
  const [deleting, setDeleting] = useState(false);
  // The change state's functions are made afresh on every render; the dry run reads them through a ref.
  const latest = useRef(changes);
  latest.current = changes;
  const newest = useRef(0);
  const moving = profile.usedBy.length > 0;
  const blocked = profile.baseFor.length > 0 && !detached;
  const change: AccountChange = {
    kind: 'profile.remove',
    name: profile.name,
    ...(detached ? { removeFromProfiles: true } : {}),
    ...(moving && target !== undefined ? { switchRuntimesTo: target } : {}),
  };
  const asked = JSON.stringify(change);
  // A dry run counts only for exactly what is picked now: the button never applies one the picker has moved on from.
  const staged = tried?.asked === asked ? tried.view : null;
  const check = useCallback(async (wanted: string): Promise<void> => {
    newest.current += 1;
    const mine = newest.current;
    setTried(null);
    const result = await latest.current.stage(JSON.parse(wanted) as AccountChange);
    if (mine === newest.current && result.kind === 'staged') setTried({ asked: wanted, view: result.staged });
  }, []);
  const mayChange = changes.authority !== null && changes.authority.kind !== 'refused';
  // Taken out of other profiles, it can change the model of the runtimes behind them, so that is tried first too.
  const tries = moving || detached;
  const checks = tries && !blocked && (!moving || target !== undefined) && online && mayChange;
  useEffect(() => {
    if (checks) void check(asked);
  }, [checks, asked, check]);
  const keep = (
    <Button type="button" size="sm" data-profile-keep="" onClick={onKeep}>
      Keep it
    </Button>
  );

  if (blocked)
    return (
      <CatalogNote
        tone="danger"
        spot="delete"
        role="alert"
        title={`${profile.name} is in use, so it can’t be deleted`}
        actions={
          <>
            <Button type="button" size="sm" data-profile-detach="" onClick={() => setDetached(true)}>
              Remove from those first
            </Button>
            {keep}
          </>
        }
      >
        <span>
          It is inside {listed(profile.baseFor)}
          {profile.usedBy.length === 0 ? (
            ''
          ) : (
            <>, and these runtimes use it: {profile.usedBy.map(spokenIn(catalog)).join(', ')}</>
          )}
          .
        </span>
      </CatalogNote>
    );

  // The dry run was refused, or an apply did not go through and used it up: ask again before anything is pressed.
  const again = tries && staged === null && changes.refusal !== null;
  const remove = async (): Promise<void> => {
    setDeleting(true);
    const result = await (staged === null ? changes.apply(change) : changes.applyStaged(staged));
    setDeleting(false);
    setTried(null);
    if (result.kind === 'applied') onDeleted(`Deleted profile ${profile.name}.`);
  };
  const removedFrom = detached ? `It is taken out of ${listed(profile.baseFor)} first. ` : '';
  return (
    <CatalogNote
      tone="danger"
      spot="delete"
      role="alert"
      title={
        moving
          ? `Pick another profile for ${profile.usedBy.length === 1 ? 'this runtime' : 'these runtimes'} first`
          : `Delete ${profile.name}?`
      }
    >
      {moving ? (
        <>
          <span>
            A runtime always needs a profile. {removedFrom}
            {profile.usedBy.map(spokenIn(catalog)).join(', ')} {profile.usedBy.length === 1 ? 'moves' : 'move'} to:
          </span>
          {others.length === 0 ? (
            <span>There is no other profile to move to yet. Make one first.</span>
          ) : (
            <span className="contents" data-profile-switch="">
              <SelectBox
                id={id}
                label="Move to profile"
                value={target ?? ''}
                onChange={setTarget}
                options={others.map(other => ({
                  value: other.name,
                  label: `${other.name} · ${profileScopeWord(other.scope)}`,
                }))}
              />
            </span>
          )}
        </>
      ) : (
        <span>
          {removedFrom}
          {detached ? 'No runtime uses it directly.' : 'Nothing uses it now. Its components stay saved.'} This can’t be
          undone.
        </span>
      )}
      {staged === null ? (
        tries && changes.busy && !deleting ? (
          <span role="status">Checking what this changes…</span>
        ) : null
      ) : (
        <ul
          className="m-0 flex list-none flex-col gap-1 p-0 text-cell leading-base text-fg"
          data-profile-delete-consequences=""
        >
          {staged.consequences.map(sentence => (
            <li key={sentence}>{sentence}</li>
          ))}
        </ul>
      )}
      <ChangeApplyPanel
        machineName={machineName}
        authority={changes.authority}
        busy={changes.busy}
        refusal={changes.refusal}
        submitLabel={
          again
            ? 'Check again'
            : moving
              ? `Switch ${counted(profile.usedBy.length, 'runtime')} and delete ${profile.name}`
              : `Delete ${profile.name}`
        }
        busyLabel={deleting || !tries ? 'Deleting…' : 'Checking…'}
        variant="danger"
        disabled={!online || (moving && target === undefined) || (tries && staged === null && !again)}
        onSubmit={() => void (again ? check(asked) : remove())}
      >
        {keep}
      </ChangeApplyPanel>
    </CatalogNote>
  );
}
