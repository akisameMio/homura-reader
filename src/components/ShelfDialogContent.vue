<template>
  <form v-if="request" ref="formRef" class="shelf-dialog-content" @submit.prevent="onFormSubmit">
    <template v-if="request.kind === 'name'">
      <div class="md-mobile-sheet-card is-padded">
        <div class="md-mobile-sheet-field-head">
          <label for="mobile-collection-name" class="md-mobile-sheet-field-label">{{ t('书库名称') }}</label>
          <span class="md-mobile-sheet-field-count md-mobile-sheet-hint">{{ name.length }} / 80</span>
        </div>
        <input id="mobile-collection-name" ref="nameInput" v-model="name" class="md-mobile-sheet-field"
          maxlength="80" autocomplete="off" :placeholder="t('请输入书库名称')"
          :aria-invalid="!!displayError" :aria-describedby="displayError ? 'mobile-collection-name-error' : undefined" />
        <p v-if="displayError" id="mobile-collection-name-error" role="alert" class="md-mobile-sheet-field-error">{{ t(displayError) }}</p>
      </div>
      <div v-if="request.message" class="md-mobile-sheet-card md-mobile-sheet-notice">
        <MdIcon name="folder" /><span class="md-mobile-sheet-copy"><small>{{ request.message }}</small></span>
      </div>
      <button type="submit" hidden tabindex="-1" aria-hidden="true"></button>
    </template>
    <template v-else-if="request.kind === 'folder'">
      <p class="md-mobile-sheet-label">{{ t('扫描结果') }}</p>
      <div class="md-mobile-sheet-card">
        <div class="md-mobile-sheet-row">
          <span class="md-mobile-sheet-icon is-accent"><MdIcon name="folder_open" /></span>
          <span class="md-mobile-sheet-copy">
            <b>{{ t('{0} 本作品等待导入', { 0: requestCountLabel }) }}</b>
            <small v-if="folderScanHint">{{ folderScanHint }}</small>
            <small v-if="request.shelfBookCount">{{ t('{0} 本作品放在书架首页', { 0: request.shelfBookCount }) }}</small>
          </span>
        </div>
      </div>
      <ul v-if="request.folders?.length" class="md-mobile-sheet-card folder-preview" :aria-label="t('预览导入目录')">
        <li v-for="folder in previewFolders" :key="folder.path" class="folder-preview-row"
          :style="{ paddingInlineStart: Math.min(folder.depth, 6) * 12 + 12 + 'px' }">
          <MdIcon name="folder" :size="18" />
          <span class="folder-preview-name" :title="folder.path">{{ folder.depth > 6 ? folder.path : folder.title }}</span>
          <small v-if="folder.bookCount">{{ t('{0} 册', { 0: folder.bookCount }) }}</small>
        </li>
        <li v-if="previewLimit < request.folders.length" class="px-3">
          <button type="button" class="md-text-button" @click="previewLimit += 100">{{ t('查看更多目录') }}</button>
        </li>
      </ul>
    </template>
    <template v-else-if="request.kind === 'move'">
      <!-- 顶部上下文摘要条：展示待移动书本封面与当前位置 -->
      <div v-if="moveBooks.length" class="md-mobile-sheet-card move-context-card">
        <div class="move-context-covers" :class="{ 'is-stack': moveBooks.length > 1 }" aria-hidden="true">
          <span
            v-for="(item, index) in movePreviewBooks"
            :key="item.id"
            class="move-context-cover"
            :style="{ '--stack-index': index }"
          >
            <img v-if="shelf.coverFor(item)" :src="shelf.coverFor(item)!" alt="" draggable="false" />
            <MdIcon v-else name="auto_stories" :size="16" />
          </span>
        </div>
        <div class="move-context-copy">
          <b class="move-context-title" :title="moveContextTitle">{{ moveContextTitle }}</b>
          <small class="move-context-sub">{{ moveContextSubtitle }}</small>
        </div>
      </div>
      <p v-else class="md-mobile-sheet-label shelf-dialog-move-label" :title="request.message || undefined">{{ request.message || t('选择目标书库') }}</p>

      <!-- 目标书库富信息列表 -->
      <div v-if="request.options?.length" class="md-mobile-sheet-card move-target-list">
        <button
          v-for="option in request.options"
          :key="option.value"
          type="button"
          class="md-mobile-sheet-row"
          :class="{ 'move-option-row': isRichMoveOption(option) }"
          :disabled="creatingBusy"
          @click="$emit('resolve', option.value)"
        >
          <span v-if="option.kind === 'collection' || option.collectionId" class="move-option-thumb" aria-hidden="true">
            <img
              v-if="collectionCoverFor(option.collectionId)"
              :src="collectionCoverFor(option.collectionId)!"
              alt=""
              draggable="false"
            />
            <MdIcon v-else name="collections_bookmark" :size="18" />
          </span>
          <span v-else-if="option.kind === 'home'" class="move-option-badge is-home" aria-hidden="true">
            <MdIcon :name="option.icon || 'local_library'" :size="20" />
          </span>
          <span v-else class="md-mobile-sheet-icon" aria-hidden="true">
            <MdIcon :name="option.icon || 'folder_open'" :size="20" />
          </span>
          <span class="md-mobile-sheet-copy">
            <b>{{ option.title }}</b>
            <small v-if="moveOptionMeta(option)">{{ moveOptionMeta(option) }}</small>
          </span>
          <MdIcon name="chevron_right" :size="20" class="move-option-arrow" />
        </button>
      </div>
      <div v-else-if="!request.allowCreateCollection" class="md-mobile-sheet-card">
        <p class="md-mobile-sheet-notice md-mobile-sheet-hint">{{ t('暂无其他书库，请先新建书库。') }}</p>
      </div>
      <p v-else-if="!creatingCollection" class="move-empty-hint">{{ t('暂无其他书库，可直接新建一个并移入。') }}</p>

      <!-- 原地新建书库并移入 -->
      <div v-if="request.allowCreateCollection" class="md-mobile-sheet-card move-create-card">
        <button
          v-if="!creatingCollection"
          type="button"
          class="md-mobile-sheet-row move-create-trigger"
          @click="startInlineCreate"
        >
          <span class="move-option-badge is-create" aria-hidden="true">
            <MdIcon name="create_new_folder" :size="20" />
          </span>
          <span class="md-mobile-sheet-copy">
            <b>{{ t('新建书库并移入') }}</b>
            <small>{{ t('创建新书库并立即放入所选作品') }}</small>
          </span>
          <MdIcon name="add" :size="20" class="move-create-plus" />
        </button>

        <div v-else class="move-create-panel">
          <div class="md-mobile-sheet-field-head">
            <label for="move-inline-collection-name" class="md-mobile-sheet-field-label">{{ t('新建书库并移入') }}</label>
            <span class="md-mobile-sheet-field-count md-mobile-sheet-hint">{{ inlineName.length }} / 80</span>
          </div>
          <input
            id="move-inline-collection-name"
            ref="inlineNameInput"
            v-model="inlineName"
            class="md-mobile-sheet-field"
            maxlength="80"
            autocomplete="off"
            :disabled="creatingBusy"
            :placeholder="t('请输入书库名称')"
            :aria-invalid="!!inlineDisplayError"
            :aria-describedby="inlineDisplayError ? 'move-inline-collection-error' : undefined"
            @keydown.enter.prevent="submitInlineCreate"
            @keydown.esc.stop.prevent="cancelInlineCreate"
          />
          <p v-if="inlineDisplayError" id="move-inline-collection-error" role="alert" class="md-mobile-sheet-field-error">
            {{ t(inlineDisplayError) }}
          </p>
          <div class="move-create-actions">
            <button type="button" class="md-surface-text-button move-create-cancel" :disabled="creatingBusy" @click="cancelInlineCreate">
              {{ t('取消') }}
            </button>
            <button
              type="button"
              class="md-filled-button move-create-submit"
              :disabled="creatingBusy || !inlineName.trim() || !!liveInlineError"
              @click="submitInlineCreate"
            >
              <MdIcon name="check" :size="18" />{{ creatingBusy ? t('正在创建…') : t('创建并移入') }}
            </button>
          </div>
        </div>
      </div>
    </template>
    <template v-else>
      <div v-if="confirmationMessage" class="md-mobile-sheet-card md-mobile-sheet-notice" :class="{ 'is-danger': isDestructive }">
        <MdIcon :name="request.confirmIcon || (isDestructive ? 'warning' : 'info')" />
        <p class="md-mobile-sheet-copy">{{ confirmationMessage }}</p>
      </div>
      <div v-if="request.secondaryAction" class="md-mobile-sheet-card shelf-dialog-secondary-card">
        <button
          type="button"
          class="md-mobile-sheet-row"
          @click="$emit('resolve', request.secondaryAction.value)"
        >
          <span class="md-mobile-sheet-icon is-accent">
            <MdIcon :name="request.secondaryAction.icon || 'folder_open'" />
          </span>
          <span class="md-mobile-sheet-copy">
            <b>{{ request.secondaryAction.label }}</b>
            <small v-if="request.secondaryAction.hint">{{ request.secondaryAction.hint }}</small>
          </span>
          <MdIcon name="chevron_right" />
        </button>
      </div>
    </template>
  </form>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, shallowRef, watch } from 'vue';
import type { PropType } from 'vue';
import MdIcon from './MdIcon.vue';
import { useShelfStore } from '../stores/shelf.ts';
import { hasStoredBookCover, requestBookCover } from '../services/bookCover.ts';
import { availableCollectionName, collectionNameError } from '../services/collections.ts';
import { useShelfDialogs, type ShelfDialogOptions, type ShelfMoveOption } from '../composables/useShelfDialogs.ts';
import type { Book } from '../types.ts';
import { useI18n } from '../composables/useI18n.ts';

const { t } = useI18n();
const shelf = useShelfStore();
const { pendingShelfDialog } = useShelfDialogs();

const props = defineProps({
  request: { type: Object as PropType<ShelfDialogOptions | null>, default: null },
  desktop: { type: Boolean, default: false }
});
const emit = defineEmits(['resolve']);

const formRef = shallowRef<HTMLElement | null>(null);
const nameInput = shallowRef<HTMLInputElement | null>(null);
const inlineNameInput = shallowRef<HTMLInputElement | null>(null);
const name = ref('');
const error = ref('');
const creatingCollection = ref(false);
const creatingBusy = ref(false);
const inlineName = ref('');
const inlineError = ref('');

const isDestructive = computed(() => (
  props.request?.kind === 'confirm' && props.request.intent === 'delete'
));
const confirmationMessage = computed(() => {
  const request = props.request;
  if (request?.message) return request.message;
  if (!isDestructive.value) return '';
  return request?.removesFiles ? t('本地内容与阅读记录会一起移除') : t('删除后无法恢复');
});
const requestCountLabel = computed(() => props.request?.bookCount ?? 0);
const previewLimit = ref(100);
const previewFolders = computed(() => props.request?.folders?.slice(0, previewLimit.value) ?? []);
const folderScanHint = computed(() => {
  const { folders } = props.request ?? {};
  if (!folders) return t('可整理为一个书库');
  return folders.length ? t('预计 {0} 个书库', { 0: folders.length }) : '';
});
const nameActionLabel = computed(() => (
  props.request?.intent === 'rename' ? t('保存名称') : t('创建书库')
));
const liveNameError = computed(() => {
  const request = props.request;
  if (request?.kind !== 'name' || !name.value.trim()) return '';
  return request.validate?.(name.value) || '';
});
const displayError = computed(() => error.value || liveNameError.value);

const liveInlineError = computed(() => {
  if (!creatingCollection.value || !inlineName.value.trim()) return '';
  return collectionNameError(inlineName.value, shelf.collections, null, props.request?.createParentId) || '';
});
const inlineDisplayError = computed(() => inlineError.value || liveInlineError.value);

const moveBooks = computed<Book[]>(() => {
  const ids = props.request?.moveBookIds;
  if (!ids?.length) return [];
  const byId = new Map(shelf.library.map(item => [item.id, item]));
  return ids.map(id => byId.get(id)).filter((item): item is Book => !!item);
});
const movePreviewBooks = computed(() => moveBooks.value.slice(0, 3));
const moveContextTitle = computed(() => {
  if (moveBooks.value.length === 1) return moveBooks.value[0].title;
  return t('已选 {0} 本书', { 0: moveBooks.value.length });
});
const moveContextSubtitle = computed(() => {
  if (moveBooks.value.length === 1) {
    return props.request?.currentCollectionTitle
      ? t('当前位于：{0}', { 0: props.request.currentCollectionTitle })
      : t('选择目标书库');
  }
  const first = moveBooks.value[0]?.title;
  return first ? `${first}…` : t('选择目标书库');
});

function leadBookForCollection(collectionId?: string) {
  if (!collectionId) return null;
  const books = shelf.branchBooks.get(collectionId) ?? [];
  if (!books.length) return null;
  return books.find(book => book.cover || hasStoredBookCover(book)) ?? books[0];
}

function collectionCoverFor(collectionId?: string) {
  const lead = leadBookForCollection(collectionId);
  return lead ? shelf.coverFor(lead) : null;
}

function isRichMoveOption(option: ShelfMoveOption) {
  return option.kind === 'collection' || option.kind === 'home' || !!option.collectionId;
}

function moveOptionMeta(option: ShelfMoveOption) {
  if (option.kind === 'collection' || option.collectionId) {
    const countLabel = option.bookCount ? t('{0} 册', { 0: option.bookCount }) : t('空书库');
    return option.subtitle ? `${option.subtitle} · ${countLabel}` : countLabel;
  }
  return option.subtitle || '';
}

const primaryAction = computed(() => {
  const request = props.request;
  if (!request) return null;
  if (request.kind === 'folder') {
    const shelfOnly = request.folders?.length === 0;
    return {
      label: shelfOnly ? t('导入到书架') : request.folders ? t('保留层级导入') : t('创建书库'),
      icon: shelfOnly ? 'upload_file' : 'create_new_folder',
      variant: 'primary',
      disabled: false
    };
  }
  if (request.kind === 'name') {
    return {
      label: nameActionLabel.value,
      icon: 'create_new_folder',
      variant: 'primary',
      disabled: !name.value.trim() || !!liveNameError.value
    };
  }
  if (request.kind === 'confirm') {
    return {
      label: request.confirmLabel || t('确认'),
      icon: request.confirmIcon || (isDestructive.value ? 'delete' : 'star'),
      variant: isDestructive.value ? 'danger' : 'primary',
      disabled: false
    };
  }
  return {
    label: t('取消'),
    icon: 'close',
    variant: 'tonal',
    disabled: false
  };
});

watch(
  () => props.request,
  request => {
    previewLimit.value = 100;
    name.value = request?.initialName || '';
    error.value = '';
    creatingCollection.value = false;
    creatingBusy.value = false;
    inlineName.value = '';
    inlineError.value = '';
    if (request?.kind === 'move') {
      for (const item of movePreviewBooks.value) requestBookCover(item);
      for (const option of request.options ?? []) {
        const lead = leadBookForCollection(option.collectionId);
        if (lead) requestBookCover(lead);
      }
    }
  },
  { immediate: true }
);
watch(name, () => {
  if (error.value) error.value = '';
});
watch(inlineName, () => {
  if (inlineError.value) inlineError.value = '';
});

function startInlineCreate() {
  creatingCollection.value = true;
  inlineError.value = '';
  inlineName.value = availableCollectionName(t('新建书库'), shelf.collections, props.request?.createParentId);
  void nextTick(() => {
    inlineNameInput.value?.focus({ preventScroll: true });
    inlineNameInput.value?.select();
  });
}

function cancelInlineCreate() {
  if (creatingBusy.value) return;
  creatingCollection.value = false;
  inlineError.value = '';
  inlineName.value = '';
}

async function submitInlineCreate() {
  const request = props.request;
  if (!request?.allowCreateCollection || creatingBusy.value || !creatingCollection.value) return;
  const trimmed = inlineName.value.trim();
  const validation = collectionNameError(trimmed, shelf.collections, null, request.createParentId);
  if (!trimmed) {
    inlineError.value = t('请输入书库名称');
    return;
  }
  if (validation) {
    inlineError.value = validation;
    return;
  }
  creatingBusy.value = true;
  inlineError.value = '';
  try {
    await shelf.createCollection(trimmed, request.createParentId, request.moveBookIds);
    if (pendingShelfDialog.value === request) emit('resolve', true);
  } catch (err) {
    console.warn('[HOMURA] 原地新建书库失败', err);
    if (pendingShelfDialog.value === request) {
      inlineError.value = (err as Error)?.message || t('新建书库失败，请重试');
    }
  } finally {
    if (props.request === request) creatingBusy.value = false;
  }
}

async function focusInitial(cancelButton?: HTMLElement | null) {
  await nextTick();
  if (!formRef.value?.isConnected) return false;
  if (cancelButton?.isConnected) {
    cancelButton.focus({ preventScroll: true });
    return true;
  }
  if (nameInput.value) {
    nameInput.value.focus({ preventScroll: true });
    nameInput.value.select();
    return true;
  }
  const target = formRef.value.querySelector<HTMLElement>('button:not([hidden])');
  target?.focus();
  return !!target;
}

function submitName() {
  const request = props.request;
  if (!request || request.kind !== 'name') return;
  error.value = request.validate?.(name.value) || '';
  if (!name.value.trim()) error.value = t('请输入书库名称');
  if (!error.value) emit('resolve', name.value.trim());
}

function onFormSubmit() {
  if (props.request?.kind === 'name') {
    submitName();
  } else if (props.request?.kind === 'move' && creatingCollection.value) {
    void submitInlineCreate();
  }
}

function runPrimaryAction() {
  const request = props.request;
  if (!request) return;
  if (request.kind === 'name') {
    submitName();
    return;
  }
  if (request.kind === 'move') {
    emit('resolve', null);
    return;
  }
  emit('resolve', true);
}

defineExpose({ focusInitial, primaryAction, runPrimaryAction });
</script>

<style scoped>
.shelf-dialog-content { font-variant-numeric: tabular-nums; }
.shelf-dialog-content .md-mobile-sheet-field-meta { justify-content: flex-end; }
.shelf-dialog-content .md-mobile-sheet-notice p { margin: 0; font-size: 13px; line-height: 1.55; overflow-wrap: anywhere; }
.shelf-dialog-secondary-card { margin-top: 10px; }
.shelf-dialog-move-label {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
}

/* 顶部待移动书本上下文摘要 */
.move-context-card {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 10px 14px;
  margin-bottom: 10px;
}
.move-context-covers {
  position: relative;
  display: flex;
  flex: none;
  align-items: center;
}
.move-context-cover {
  display: grid;
  place-items: center;
  width: 30px;
  height: 42px;
  overflow: hidden;
  border-radius: 7px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  box-shadow: 0 2px 6px -2px color-mix(in oklab, var(--md-shadow-color-soft) 28%, transparent);
}
.move-context-covers.is-stack .move-context-cover {
  width: 26px;
  height: 36px;
  border: 1.5px solid var(--md-surface);
}
.move-context-covers.is-stack .move-context-cover + .move-context-cover {
  margin-inline-start: -10px;
}
.move-context-cover img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.move-context-copy {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}
.move-context-title {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 1;
  font-size: 13.5px;
  font-weight: 620;
  line-height: 1.35;
  color: var(--md-on-surface);
}
.move-context-sub {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12px;
  line-height: 1.35;
  color: var(--md-on-surface-variant);
}

/* 富信息目标书库列表 */
.move-target-list {
  max-height: min(300px, 42dvh);
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
}
.move-option-row {
  min-height: 62px;
}
.move-option-row + .move-option-row::before {
  inset-inline: 64px 16px;
}
.move-option-thumb {
  display: grid;
  flex: none;
  place-items: center;
  width: 34px;
  height: 44px;
  overflow: hidden;
  border-radius: 8px;
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
  box-shadow: inset 0 0 0 0.5px color-mix(in oklab, var(--md-outline-variant) 42%, transparent);
}
.move-option-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.move-option-badge {
  display: grid;
  flex: none;
  place-items: center;
  width: 36px;
  height: 36px;
  border-radius: 12px;
}
.move-option-badge.is-home {
  background: var(--md-secondary-container);
  color: var(--md-on-secondary-container);
}
.move-option-badge.is-create {
  background: var(--md-primary-container);
  color: var(--md-on-primary-container);
}
.move-option-arrow {
  color: var(--md-on-surface-variant);
  opacity: 0.72;
}
.move-empty-hint {
  margin: 4px 14px 10px;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--md-on-surface-variant);
}

/* 原地新建书库卡片 */
.move-create-card {
  margin-top: 10px;
}
.move-create-plus {
  color: var(--md-primary);
}
.move-create-panel {
  padding: 14px 16px 12px;
}
.move-create-actions {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 10px;
}
.move-create-cancel {
  min-height: 36px;
  padding-inline: 12px;
  font-size: 13px;
}
.move-create-submit {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 36px;
  padding: 0 16px;
  border-radius: 999px;
  font-size: 13px;
  font-weight: 600;
}

.folder-preview {
  list-style: none;
  margin-inline: 0;
  padding-block: 6px;
}
.folder-preview-row {
  display: flex;
  align-items: start;
  gap: 8px;
  padding-block: 8px;
  padding-inline-end: 12px;
  font-size: 13px;
}
.folder-preview-name {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.folder-preview-row small {
  flex-shrink: 0;
  color: var(--md-on-surface-variant);
}
</style>
