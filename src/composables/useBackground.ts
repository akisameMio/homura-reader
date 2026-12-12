import { computed, onScopeDispose, shallowRef, watch } from 'vue';
import { acquireBackground, type BackgroundConfig } from '../services/backgroundStorage.ts';

const RELEASE_DELAY_MS = 260;

export function useBackground(config: () => BackgroundConfig | undefined, dark: () => boolean) {
  const decoded = shallowRef<HTMLImageElement>();
  const failed = shallowRef(false);
  const pendingReleases = new Set<() => void>();
  let disposed = false;

  onScopeDispose(() => {
    disposed = true;
    for (const flush of Array.from(pendingReleases)) flush();
  });

  watch(() => {
    const prefs = config();
    return prefs?.enabled ? prefs.assetId : null;
  }, (id, _, cleanup) => {
    decoded.value = undefined;
    failed.value = false;
    if (!id) return;
    let active = true;
    const lease = acquireBackground(id);
    cleanup(() => {
      active = false;
      if (disposed) {
        lease.release();
        return;
      }
      let timer = 0;
      const flush = () => {
        if (!pendingReleases.delete(flush)) return;
        window.clearTimeout(timer);
        lease.release();
      };
      pendingReleases.add(flush);
      timer = window.setTimeout(flush, RELEASE_DELAY_MS);
    });
    void lease.ready.then(image => {
      if (active) decoded.value = image;
    }, error => {
      if (!active) return;
      failed.value = true;
      console.warn('[HOMURA] 背景加载失败', error);
    });
  }, { immediate: true });

  const background = computed(() => {
    const image = decoded.value;
    const prefs = config();
    if (!image || !prefs?.enabled || !prefs.assetId) return;
    const { assetId, fit, position, blur, opacity, nightDim } = prefs;
    const visibility = opacity * (nightDim && dark() ? 0.55 : 1);
    return {
      image, assetId, fit, position, blur, visibility,
      style: {
        '--background-image': 'url("' + image.src + '")',
        '--background-fit': fit,
        '--background-position': position,
        '--background-filter': blur ? 'blur(' + blur + 'px)' : 'none',
        '--background-mask': (100 - visibility) + '%'
      }
    };
  });
  return { background, failed };
}

export type DecodedBackground = NonNullable<ReturnType<typeof useBackground>['background']['value']>;
