/* ============================================================================
   HOMURA · 页面滚动位置记忆
   ----------------------------------------------------------------------------
   记录主视图、书库目录与设置子页面的会话期滚动位置，并在切回时静默恢复。
   ========================================================================== */

export interface PageScrollState {
  top: number;
  renderLimit?: number;
}

export function clampScrollTop(top: number, scrollHeight: number, clientHeight: number): number {
  if (!Number.isFinite(top) || top <= 0) return 0;
  const maxScroll = Math.max(0, scrollHeight - clientHeight);
  return Math.min(top, maxScroll);
}

export function resolveMainPageScrollKey(nav: string, collectionId?: string | null): string {
  if (nav === 'settings') return 'settings';
  if (nav === 'recent') return 'recent';
  if (nav === 'favorite') return 'favorite';
  return collectionId ? `collection:${collectionId}` : 'shelf';
}

export function createPageScrollMemory() {
  const states = new Map<string, PageScrollState>();

  function save(key: string, top: number, renderLimit?: number): void {
    if (!key) return;
    const normalizedTop = Number.isFinite(top) ? Math.max(0, Math.round(top)) : 0;
    const next: PageScrollState = { top: normalizedTop };
    if (typeof renderLimit === 'number' && Number.isFinite(renderLimit) && renderLimit > 0) {
      next.renderLimit = Math.round(renderLimit);
    }
    states.set(key, next);
  }

  function get(key: string): PageScrollState | null {
    return states.get(key) ?? null;
  }

  function getTop(key: string): number {
    return states.get(key)?.top ?? 0;
  }

  function clear(key: string): void {
    states.delete(key);
  }

  function clearAll(): void {
    states.clear();
  }

  return { save, get, getTop, clear, clearAll };
}

export const pageScrollMemory = createPageScrollMemory();

export function restoreElementScrollTop(scroller: HTMLElement | null, top: number): void {
  if (!scroller) return;
  const nextTop = clampScrollTop(top, scroller.scrollHeight, scroller.clientHeight);
  scroller.setAttribute('data-desktop-scrollbar-silent', '');
  scroller.scrollTop = nextTop;
  const clearSilent = () => scroller.removeAttribute('data-desktop-scrollbar-silent');
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(clearSilent);
  } else {
    clearSilent();
  }
}
