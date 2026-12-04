<template>
  <!-- 空书架引导 -->
  <section class="empty-shelf">
    <div class="empty-shelf-zone">
      <MdIcon name="auto_stories" :size="30" class="empty-shelf-icon" aria-hidden="true" />

      <h2 class="empty-shelf-title">{{ t('书架还是空的') }}</h2>

      <div class="empty-shelf-actions">
        <button type="button" class="md-filled-button empty-shelf-primary" @click="emit('pick-files')">
          <MdIcon name="upload_file" :size="18" />
          <span>{{ t('选择文件') }}</span>
        </button>
        <button
          v-if="canPickFolder"
          type="button"
          class="empty-shelf-secondary"
          @click="emit('pick-folder')"
        >
          <MdIcon name="folder_open" :size="18" />
          <span>{{ t('选择文件夹') }}</span>
        </button>
      </div>

      <p class="empty-shelf-hint">
        {{ importHint }}
      </p>

      <div class="empty-shelf-formats" role="list" :aria-label="t('支持格式')">
        <span role="listitem">EPUB</span>
        <span role="listitem">CBZ / ZIP</span>
        <span role="listitem">PDF</span>
        <span role="listitem">TXT / MD</span>
        <span role="listitem">MOBI</span>
        <span v-if="canPickFolder" role="listitem">{{ t('图片文件夹') }}</span>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { canDragImport, canPickFolder } from '../services/platform.ts';
import { useViewport } from '../composables/useViewport.ts';
import { useI18n } from '../composables/useI18n.ts';
import MdIcon from './MdIcon.vue';

const emit = defineEmits(['pick-files', 'pick-folder']);

const { t } = useI18n();
const { isPhone } = useViewport();
const importHint = computed(() => {
  if (!canPickFolder) return t('选择本地文件导入作品');
  if (isPhone.value || !canDragImport) return t('选择本地文件或文件夹导入作品');
  return t('把文件拖进窗口，或直接选择本地文件 / 文件夹');
});
</script>

<style scoped>
.empty-shelf {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  width: 100%;
  padding: 20px 28px 32px;
}

.empty-shelf-zone {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  width: 100%;
  max-width: 720px;
  min-height: 280px;
  padding: 36px 28px;
  border: 1.5px dashed color-mix(in oklab, var(--md-outline-variant) 85%, transparent);
  border-radius: 24px;
  background: color-mix(in oklab, var(--md-primary-container) 28%, var(--md-surface-low));
  text-align: center;
  transition:
    border-color var(--md-duration-short) var(--md-ease-emphasized),
    background-color var(--md-duration-short) var(--md-ease-emphasized);
}

.empty-shelf-icon {
  color: var(--md-primary);
}

.empty-shelf-title {
  margin: 12px 0 0;
  color: var(--md-on-surface);
  font-size: 19px;
  font-weight: 650;
  letter-spacing: -0.02em;
  line-height: 1.35;
}

.empty-shelf-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 10px;
  margin-top: 20px;
}

.empty-shelf-primary,
.empty-shelf-secondary {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 42px;
  padding: 0 20px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 550;
  cursor: pointer;
  transition:
    background-color var(--md-duration-short) var(--md-ease-emphasized),
    border-color var(--md-duration-short) var(--md-ease-emphasized),
    transform var(--md-duration-short) var(--md-ease-emphasized);
}

.empty-shelf-secondary {
  border: 1px solid color-mix(in oklab, var(--md-outline-variant) 55%, transparent);
  background: color-mix(in oklab, var(--md-surface) 88%, transparent);
  color: var(--md-on-surface);
}

.empty-shelf-secondary:focus-visible,
.empty-shelf-primary:focus-visible {
  outline: 2px solid var(--md-primary);
  outline-offset: 2px;
}

.empty-shelf-hint {
  margin: 18px 0 0;
  color: var(--md-on-surface-variant);
  font-size: 12px;
  line-height: 1.6;
}

.empty-shelf-formats {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 6px;
  margin-top: 10px;
}

.empty-shelf-formats span {
  padding: 3px 8px;
  border-radius: 6px;
  background: color-mix(in oklab, var(--md-surface) 72%, transparent);
  color: var(--md-on-surface-variant);
  font-family: var(--font-mono, ui-monospace), SFMono-Regular, Menlo, monospace;
  font-size: 11px;
  font-weight: 500;
  letter-spacing: 0.02em;
}

@media (hover: hover) and (pointer: fine) {
  .empty-shelf-zone:hover {
    border-color: var(--md-primary);
    background: color-mix(in oklab, var(--md-primary-container) 36%, var(--md-surface-low));
  }

  .empty-shelf-secondary:hover {
    border-color: color-mix(in oklab, var(--md-primary) 40%, var(--md-outline-variant));
    background: var(--md-surface);
  }
}

@media (max-width: 599px) {
  .empty-shelf {
    padding: 16px;
  }

  .empty-shelf-zone {
    min-height: 248px;
    padding: 28px 18px;
    border-radius: 22px;
  }

  .empty-shelf-title {
    font-size: 18px;
  }

  .empty-shelf-actions {
    width: 100%;
    gap: 10px;
  }

  .empty-shelf-primary,
  .empty-shelf-secondary {
    flex: 1 1 140px;
    padding: 0 16px;
  }
}

@media (prefers-reduced-motion: reduce) {
  .empty-shelf-zone,
  .empty-shelf-primary,
  .empty-shelf-secondary {
    transition: none;
  }
}
</style>
