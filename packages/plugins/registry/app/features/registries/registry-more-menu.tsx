/**
 * "More": the quiet menu for the ways of adding a registry that are not a link. Today that is one thing,
 * "Install from a file…", which stays for swapping a registry without a network.
 */

import { FileUp, MoreHorizontal } from 'lucide-react';
import { useRef, useState } from 'react';
import { ContextMenu, type MenuAnchor } from '@ferretry/app/ui';
import { Button } from '@ferretry/app/ui';

const MORE_LABEL = 'More';
const INSTALL_FROM_FILE_LABEL = 'Install from a file…';
const INSTALL_FROM_FILE_HINT = 'For a registry file you were handed. It works offline.';

interface RegistryMoreMenuProps {
  readonly onInstallFromFile: () => void;
  readonly size?: 'sm' | 'md';
}

export function RegistryMoreMenu({ onInstallFromFile, size = 'sm' }: RegistryMoreMenuProps) {
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null);

  const openMenu = (): void => {
    const rect = triggerRef.current?.getBoundingClientRect();
    setAnchor({ x: rect?.left ?? 0, y: (rect?.bottom ?? 0) + 4 });
  };

  return (
    <>
      <Button
        ref={triggerRef}
        type="button"
        size={size}
        variant="ghost"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        onClick={openMenu}
        data-registry-more=""
      >
        <MoreHorizontal size={16} aria-hidden="true" />
        {MORE_LABEL}
      </Button>
      <ContextMenu
        open={anchor !== null}
        anchor={anchor ?? { x: 0, y: 0 }}
        ariaLabel="More ways to add a registry"
        triggerRef={triggerRef}
        onClose={() => setAnchor(null)}
        items={[
          {
            key: 'install-from-file',
            label: INSTALL_FROM_FILE_LABEL,
            hint: INSTALL_FROM_FILE_HINT,
            icon: <FileUp size={16} aria-hidden="true" />,
            onSelect: onInstallFromFile,
          },
        ]}
      />
    </>
  );
}
