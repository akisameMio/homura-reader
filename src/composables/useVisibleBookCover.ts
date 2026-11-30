import { computed, watch, type Ref } from 'vue';
import { hasStoredBookCover, requestVisibleBookCover } from '../services/bookCover.ts';
import { useShelfStore } from '../stores/shelf.ts';
import type { Book } from '../types.ts';

const coverTargets = new Map<Element, (visible: boolean) => void>();
let observer: IntersectionObserver | undefined;

export function useVisibleBookCover(element: Readonly<Ref<Element | null>>, getBook: () => Book | null | undefined) {
  const shelf = useShelfStore();
  const needsRead = () => {
    const book = getBook();
    return !!book && !book.cover && hasStoredBookCover(book) && !shelf.coverResolved(book.id);
  };
  watch([element, () => getBook()?.id, needsRead], ([target, , needsCover], _, onCleanup) => {
    if (!target || !needsCover) return;
    let visible = false;
    let release: (() => void) | undefined;
    const onVisibility = (next: boolean) => {
      if (visible === next) return;
      visible = next;
      const book = getBook();
      if (next && book) release = requestVisibleBookCover(book);
      else {
        release?.();
        release = undefined;
      }
    };
    if (typeof IntersectionObserver === 'function') {
      observer ??= new IntersectionObserver(entries => {
        for (const entry of entries) {
          coverTargets.get(entry.target)?.(entry.isIntersecting && entry.intersectionRatio > 0);
        }
      });
      coverTargets.set(target, onVisibility);
      observer.observe(target);
    } else onVisibility(true);
    onCleanup(() => {
      observer?.unobserve(target);
      coverTargets.delete(target);
      release?.();
    });
  }, { flush: 'post' });

  return computed(() => shelf.coverFor(getBook()));
}
