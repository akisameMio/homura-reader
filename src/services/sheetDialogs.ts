interface SheetDialog {
  element: HTMLDialogElement;
  openers: HTMLElement[];
}

const dialogs: SheetDialog[] = [];
const activeDialog = () => dialogs[dialogs.length - 1];

export const hasActiveSheetDialog = () => !!activeDialog();

export function registerSheetDialog(element: HTMLDialogElement, opener: HTMLElement | null) {
  const parent = activeDialog();
  const parentOpeners = parent?.openers ?? [];
  const openers = opener && opener !== document.body ? [opener, ...parentOpeners] : parentOpeners;
  const entry = { element, openers };
  dialogs.push(entry);
  return () => {
    const wasTop = activeDialog() === entry;
    const index = dialogs.indexOf(entry);
    if (index !== -1) dialogs.splice(index, 1);
    if (!wasTop) return;
    const active = activeDialog()?.element;
    openers.find(target => target.isConnected && !target.closest(':disabled, [inert]')
      && (!active || active.contains(target)))?.focus({ preventScroll: true });
  };
}

export function dismissActiveSheetDialog() {
  const dialog = activeDialog();
  if (!dialog) return false;
  dialog.element.dispatchEvent(new window.Event('cancel', { cancelable: true }));
  return true;
}
