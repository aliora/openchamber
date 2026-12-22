import React from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Icon } from "@/components/icon/Icon";
import { cn } from '@/lib/utils';
import type { SessionFolder } from '@/stores/useSessionFoldersStore';
import { useI18n } from '@/lib/i18n';

type Props = {
  /** The phone's bar: under the list, with named thumb-sized buttons and no folders. */
  touch: boolean;
  selectedCount: number;
  scopeKey: string | null;
  scopeFolders: SessionFolder[];
  archivedBucket: boolean;
  onMoveToFolder: (folderId: string) => void;
  onCreateFolderAndMove: () => void;
  onRemoveFromFolder: () => void;
  canRemoveFromFolder: boolean;
  onRestore: () => void;
  onArchive: () => void;
  onDelete: () => void;
  onSelectAll: () => void;
  onDone: () => void;
};

export const BulkActionBar: React.FC<Props> = ({
  touch,
  selectedCount,
  scopeKey,
  scopeFolders,
  archivedBucket,
  onMoveToFolder,
  onCreateFolderAndMove,
  onRemoveFromFolder,
  canRemoveFromFolder,
  onRestore,
  onArchive,
  onDelete,
  onSelectAll,
  onDone,
}) => {
  const { t } = useI18n();
  const hasSelection = selectedCount > 0;
  const canMoveToFolder = hasSelection && Boolean(scopeKey) && !archivedBucket;
  const iconButtonClass = 'inline-flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground hover:bg-interactive-hover/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40';
  const destructiveIconButtonClass = 'inline-flex h-7 w-7 items-center justify-center rounded-md text-destructive hover:bg-destructive/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-destructive/50 disabled:pointer-events-none disabled:opacity-40';

  if (touch) {
    return (
      <div className="flex shrink-0 flex-col gap-2 border-t border-border px-3 py-2">
        <div className="flex items-center gap-1">
          <span className="min-w-0 flex-1 truncate typography-ui-label text-foreground" aria-live="polite">
            {t('sessions.sidebar.bulkActions.selectedCount', { count: selectedCount })}
          </span>
          <Button type="button" variant="ghost" className="h-11" onClick={onSelectAll}>
            {t('sessions.sidebar.bulkActions.selectAll')}
          </Button>
          <Button type="button" variant="ghost" className="h-11" onClick={onDone}>
            {t('sessions.sidebar.dialogs.cancel')}
          </Button>
        </div>
        <div className="flex gap-2">
          <Button type="button" variant="secondary" className="h-11 min-w-0 flex-1" disabled={!hasSelection} onClick={archivedBucket ? onRestore : onArchive}>
            <Icon name={archivedBucket ? 'inbox-unarchive' : 'archive'} className="size-4" />
            <span className="truncate">{t(archivedBucket ? 'sessions.sidebar.bulkActions.restore' : 'sessions.sidebar.bulkActions.archive')}</span>
          </Button>
          <Button type="button" variant="destructive" className="h-11 min-w-0 flex-1" disabled={!hasSelection} onClick={onDelete}>
            <Icon name="delete-bin" className="size-4" />
            <span className="truncate">{t('sessions.sidebar.bulkActions.delete')}</span>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex shrink-0 items-center gap-1 border-b border-border px-2.5 py-1.5">
      <span className="typography-ui-label text-muted-foreground whitespace-nowrap">
        {t('sessions.sidebar.bulkActions.selectedCount', { count: selectedCount })}
      </span>
      <Button type="button" variant="ghost" size="xs" className="min-w-0" onClick={onSelectAll}>
        <span className="truncate">{t('sessions.sidebar.bulkActions.selectAll')}</span>
      </Button>

      <div className="ms-auto flex items-center gap-0.5">
        {canMoveToFolder ? (
          <DropdownMenu>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    className={iconButtonClass}
                    aria-label={t('sessions.sidebar.bulkActions.moveToFolder')}
                  >
                    <Icon name="folder" className="h-4 w-4" />
                  </button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent side="bottom" sideOffset={4}><p>{t('sessions.sidebar.bulkActions.moveToFolder')}</p></TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end" className="min-w-[180px]">
              {scopeFolders.length === 0 ? (
                <DropdownMenuItem disabled className="text-muted-foreground">
                  {t('sessions.sidebar.folders.none')}
                </DropdownMenuItem>
              ) : (
                scopeFolders.map((folder) => (
                  <DropdownMenuItem key={folder.id} onClick={() => onMoveToFolder(folder.id)}>
                    <span className="flex-1 truncate">{folder.name}</span>
                  </DropdownMenuItem>
                ))
              )}
              <DropdownMenuSeparator />
              <DropdownMenuItem onClick={onCreateFolderAndMove}>
                <Icon name="add" className="me-1 h-4 w-4" />
                {t('sessions.sidebar.folders.newFolderEllipsis')}
              </DropdownMenuItem>
              {canRemoveFromFolder ? (
                <DropdownMenuItem
                  onClick={onRemoveFromFolder}
                  className="text-destructive focus:text-destructive"
                >
                  <Icon name="close" className="me-1 h-4 w-4" />
                  {t('sessions.sidebar.folders.removeFromFolder')}
                </DropdownMenuItem>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}

        {archivedBucket ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={onRestore}
                disabled={!hasSelection}
                className={iconButtonClass}
                aria-label={t('sessions.sidebar.bulkActions.restore')}
              >
                <Icon name="inbox-unarchive" className="h-4 w-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}><p>{t('sessions.sidebar.bulkActions.restore')}</p></TooltipContent>
          </Tooltip>
        ) : null}

        {!archivedBucket ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={onArchive}
                disabled={!hasSelection}
                className={iconButtonClass}
                aria-label={t('sessions.sidebar.bulkActions.archive')}
              >
                <Icon name="archive" className="h-4 w-4" />
              </button>
            </TooltipTrigger>
            <TooltipContent side="bottom" sideOffset={4}><p>{t('sessions.sidebar.bulkActions.archive')}</p></TooltipContent>
          </Tooltip>
        ) : null}

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onDelete}
              disabled={!hasSelection}
              className={cn(destructiveIconButtonClass)}
              aria-label={t('sessions.sidebar.bulkActions.delete')}
            >
              <Icon name="delete-bin" className="h-4 w-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}><p>{t('sessions.sidebar.bulkActions.delete')}</p></TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              onClick={onDone}
              className={iconButtonClass}
              aria-label={t('sessions.sidebar.header.actions.exitSelection')}
            >
              <Icon name="close" className="h-4 w-4" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="bottom" sideOffset={4}><p>{t('sessions.sidebar.header.actions.exitSelection')}</p></TooltipContent>
        </Tooltip>
      </div>
    </div>
  );
};
