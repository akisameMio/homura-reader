import { shallowRef } from 'vue';
import type { ImportFolder } from '../services/collections.ts';

export interface ShelfMoveOption {
  value: string;
  title: string;
  subtitle?: string;
  icon?: string;
  collectionId?: string;
  bookCount?: number;
  kind?: 'collection' | 'home' | 'action';
}

export interface ShelfDialogOptions {
  kind: string;
  title: string;
  returnToImportMenu?: boolean;
  message?: string;
  intent?: 'create' | 'rename' | 'delete' | 'favorite' | 'import';
  removesFiles?: boolean;
  bookCount?: number;
  shelfBookCount?: number;
  folders?: ImportFolder[];
  initialName?: string;
  options?: ShelfMoveOption[];
  moveBookIds?: string[];
  currentCollectionTitle?: string;
  allowCreateCollection?: boolean;
  createParentId?: string;
  confirmLabel?: string;
  confirmIcon?: string;
  secondaryAction?: {
    label: string;
    hint?: string;
    icon?: string;
    value: string;
  };
  validate?: (name: string) => string | null;
}
type ShelfDialogResult = string | boolean | null;

const pendingShelfDialog = shallowRef<ShelfDialogOptions | null>(null);
let resolvePending: ((value: ShelfDialogResult) => void) | null = null;
let queue: Promise<unknown> = Promise.resolve();

export function useShelfDialogs() {
  function askShelfDialog(options: ShelfDialogOptions): Promise<ShelfDialogResult> {
    const task = queue.then(() => new Promise<ShelfDialogResult>(resolve => {
      resolvePending = resolve;
      pendingShelfDialog.value = options;
    }));
    queue = task.catch(() => {});
    return task;
  }

  function resolveShelfDialog(value: ShelfDialogResult = null) {
    const resolve = resolvePending;
    pendingShelfDialog.value = null;
    resolvePending = null;
    if (resolve) resolve(value);
  }

  return { pendingShelfDialog, askShelfDialog, resolveShelfDialog };
}
