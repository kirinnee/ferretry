import { click } from '../components/view-support.tsx';

/** The fold that holds the library and the sortable list: closed on the first view, so a test opens it first. */
export const openOrder = async (root: ParentNode): Promise<void> =>
  click(root, '[data-fold="profile-order"] [data-fold-toggle]');
