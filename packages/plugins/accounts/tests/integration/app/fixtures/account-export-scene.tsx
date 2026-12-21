import { createRoot } from 'react-dom/client';
import { AccountExportSheet } from '../../../../app/features/accounts/account-export.tsx';
import { list } from '../../../support/app/accounts-fixtures.ts';
import { fakeClient } from '../../../support/app/fake-client.ts';
const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
document.documentElement.dataset.style = params.get('style') ?? 'studio';
const root = document.getElementById('root');
const { client } = fakeClient(() => 'name,password\r\nGitHub,synthetic-password\r\n');
if (root !== null)
  createRoot(root).render(
    <div className="mx-auto max-w-3xl p-4" data-scene-ready="">
      <AccountExportSheet accounts={list().accounts} client={client} />
    </div>,
  );
