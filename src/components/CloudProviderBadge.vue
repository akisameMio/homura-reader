<template>
  <span
    class="cloud-provider-badge"
    :class="[`is-${size}`, `is-type-${type}`]"
    aria-hidden="true"
  >
    <!-- Google Drive：官方 2020 三色三角标（Wikimedia Commons 标注 CC0；品牌规范见 Google Drive API Branding） -->
    <svg v-if="type === 'gdrive'" class="cloud-badge-svg cloud-badge-wide" viewBox="0 0 87.3 78" xmlns="http://www.w3.org/2000/svg">
      <path d="m6.6 66.85 3.85 6.65c.8 1.4 1.95 2.5 3.3 3.3l13.75-23.8h-27.5c0 1.55.4 3.1 1.2 4.5z" fill="#0066da" />
      <path d="m43.65 25-13.75-23.8c-1.35.8-2.5 1.9-3.3 3.3l-25.4 44a9.06 9.06 0 0 0-1.2 4.5h27.5z" fill="#00ac47" />
      <path d="m73.55 76.8c1.35-.8 2.5-1.9 3.3-3.3l1.6-2.75 7.65-13.25c.8-1.4 1.2-2.95 1.2-4.5h-27.502l5.852 11.5z" fill="#ea4335" />
      <path d="m43.65 25 13.75-23.8c-1.35-.8-2.9-1.2-4.5-1.2h-18.5c-1.6 0-3.15.45-4.5 1.2z" fill="#00832d" />
      <path d="m59.8 53h-32.3l-13.75 23.8c1.35.8 2.9 1.2 4.5 1.2h50.8c1.6 0 3.15-.45 4.5-1.2z" fill="#2684fc" />
      <path d="m73.4 26.5-12.7-22c-.8-1.4-1.95-2.5-3.3-3.3l-13.75 23.8 16.15 28h27.45c0-1.55-.4-3.1-1.2-4.5z" fill="#ffba00" />
    </svg>

    <!-- OneDrive：官方 2019–2025 蓝色云标（Wikimedia Commons 标注 CC0；商标归 Microsoft） -->
    <svg v-else-if="type === 'onedrive'" class="cloud-badge-svg cloud-badge-wide" viewBox="0 5.5 32 20.5" xmlns="http://www.w3.org/2000/svg">
      <path d="M12.20245,11.19292l.00031-.0011,6.71765,4.02379,4.00293-1.68451.00018.00068A6.4768,6.4768,0,0,1,25.5,13c.14764,0,.29358.0067.43878.01639a10.00075,10.00075,0,0,0-18.041-3.01381C7.932,10.00215,7.9657,10,8,10A7.96073,7.96073,0,0,1,12.20245,11.19292Z" fill="#0364b8" />
      <path d="M12.20276,11.19182l-.00031.0011A7.96073,7.96073,0,0,0,8,10c-.0343,0-.06805.00215-.10223.00258A7.99676,7.99676,0,0,0,1.43732,22.57277l5.924-2.49292,2.63342-1.10819,5.86353-2.46746,3.06213-1.28859Z" fill="#0078d4" />
      <path d="M25.93878,13.01639C25.79358,13.0067,25.64764,13,25.5,13a6.4768,6.4768,0,0,0-2.57648.53178l-.00018-.00068-4.00293,1.68451,1.16077.69528L23.88611,18.19l1.66009.99438,5.67633,3.40007a6.5002,6.5002,0,0,0-5.28375-9.56805Z" fill="#1490df" />
      <path d="M25.5462,19.18437,23.88611,18.19l-3.80493-2.2791-1.16077-.69528L15.85828,16.5042,9.99475,18.97166,7.36133,20.07985l-5.924,2.49292A7.98889,7.98889,0,0,0,8,26H25.5a6.49837,6.49837,0,0,0,5.72253-3.41556Z" fill="#28a8ea" />
    </svg>

    <!-- WebDAV：协议而非厂商，使用本地 Material Symbols Rounded 的 cloud 配主题容器色（cloud_sync 不在本地 woff2 子集内） -->
    <MdIcon v-else class="cloud-badge-icon" name="cloud" :size="size === 'sm' ? 13 : 19" />
  </span>
</template>

<script setup lang="ts">
import MdIcon from './MdIcon.vue';

withDefaults(defineProps<{
  type: 'webdav' | 'gdrive' | 'onedrive';
  size?: 'sm' | 'md';
}>(), {
  size: 'md'
});
</script>

<style scoped>
.cloud-provider-badge {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  border-radius: 999px;
  background: var(--md-surface-high);
  color: var(--md-on-surface);
  box-sizing: border-box;
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 26%, transparent);
}

.cloud-provider-badge.is-sm {
  width: 24px;
  height: 24px;
}

.cloud-provider-badge.is-md {
  width: 36px;
  height: 36px;
}

/* 品牌浅色柔和衬底（浅色模式），规则与 TtsProviderBadge 对齐 */
.cloud-provider-badge.is-type-gdrive {
  background: #F4F7FC;
  border-color: color-mix(in oklab, #4285F4 14%, transparent);
}

.cloud-provider-badge.is-type-onedrive {
  background: #EDF6FF;
  border-color: color-mix(in oklab, #0078D4 14%, transparent);
}

/* WebDAV 非商业项：跟随当前主题色的柔和容器色，避开选中态的 primary/secondary 容器 */
.cloud-provider-badge.is-type-webdav {
  background: var(--md-tertiary-container, var(--md-secondary-container));
  color: var(--md-on-tertiary-container, var(--md-on-secondary-container));
  border-color: color-mix(in oklab, var(--md-tertiary, var(--md-primary)) 16%, transparent);
}

/* 深色与纯黑模式：低饱和暗调衬底，主题容器项保持原样 */
html[data-mode="dark"] .cloud-provider-badge:not(.is-type-webdav) {
  background: color-mix(in oklab, var(--md-surface-high) 86%, var(--md-surface));
  border-color: color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
}

/* 磨砂玻璃模式 */
html[data-surface-material="frosted"] .cloud-provider-badge:not(.is-type-webdav) {
  border-color: color-mix(in oklab, var(--md-glass-border) 72%, transparent);
}

.cloud-badge-svg {
  width: 66%;
  height: 66%;
}

.cloud-badge-svg.cloud-badge-wide {
  width: 72%;
  height: 72%;
}

.cloud-provider-badge.is-sm .cloud-badge-svg {
  width: 70%;
  height: 70%;
}

.cloud-provider-badge.is-sm .cloud-badge-svg.cloud-badge-wide {
  width: 76%;
  height: 76%;
}
</style>
