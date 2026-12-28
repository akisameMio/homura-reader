<template>
  <section class="dav-browser" aria-labelledby="dav-browser-title" :aria-busy="busy">
    <div class="dav-heading">
      <h2 id="dav-browser-title">{{ t('远程书籍') }}</h2>
      <button type="button" class="md-tonal-button" :disabled="disabled || busy || !url" @click="browse(directory || url)"><MdStableLabel :label="t(loaded ? '刷新目录' : '浏览远程书籍')" :candidates="[t('刷新目录'), t('浏览远程书籍')]" /></button>
    </div>
    <p class="dav-note">{{ t('直接浏览服务器上的书籍。EPUB、CBZ、ZIP 和 PDF 按需读取，TXT、Markdown 分片读取并复用云端缓存，均不保存整本原文件。') }}</p>
    <p class="dav-note">{{ t('添加到书架只保存云端引用和封面，阅读时仍从服务器按需读取。') }}</p>
    <p class="dav-note">{{ t('远程阅读需要网络和服务器的 HTTP Range 支持。MOBI 暂不支持远程阅读。') }}</p>
    <div v-if="busy" class="dav-loading" role="status">
      <span>{{ openingName ? t(adding ? '正在添加到书架：{0}' : '正在打开：{0}', { 0: openingName }) : t('正在读取目录…') }}</span>
      <button type="button" class="md-text-button" :disabled="saving" @click="cancel">{{ t('取消') }}</button>
    </div>
    <p v-if="error" class="dav-error" role="alert">{{ t(error) }}</p>
    <div v-if="loaded" class="dav-content">
      <nav class="dav-path" :aria-label="t('远程目录')">
        <button type="button" class="md-text-button" :disabled="busy || disabled || atRoot" @click="browse(url)">{{ t('根目录') }}</button>
        <button type="button" class="md-text-button" :disabled="busy || disabled || atRoot" @click="up">{{ t('上一级') }}</button>
        <span>{{ pathLabel }}</span>
      </nav>
      <p v-if="!entries.length" class="dav-note dav-empty">{{ t('此目录没有支持的书籍或子文件夹。') }}</p>
      <ul v-else class="dav-list">
        <li v-for="entry in visibleEntries" :key="entry.href">
          <MdIcon :name="entry.directory ? 'folder_open' : 'auto_stories'" aria-hidden="true" />
          <div class="dav-entry-copy">
            <strong>{{ entry.name }}</strong>
            <span>{{ entry.directory ? t('文件夹') : entry.size === null ? t('大小未知') : formatBytes(entry.size) }}</span>
          </div>
          <div class="dav-entry-actions">
            <button v-if="!entry.directory && canReadRemote(entry)" type="button" class="md-text-button" :disabled="busy || disabled || isShelved(entry)" :aria-label="t(isShelved(entry) ? '已在书架：{0}' : '添加到书架：{0}', { 0: entry.name })" @click="add(entry)"><MdStableLabel :label="addingHref === entry.href ? t('添加中…') : t(isShelved(entry) ? '已在书架' : '添加到书架')" :candidates="[t('添加中…'), t('已在书架'), t('添加到书架')]" /></button>
            <button type="button" class="md-text-button" :disabled="busy || disabled || (!entry.directory && !canReadRemote(entry))" :aria-label="t(entry.directory ? '打开文件夹：{0}' : '在线阅读：{0}', { 0: entry.name })" @click="entry.directory ? browse(entry.href) : read(entry)"><MdStableLabel :label="t(entry.directory ? '打开' : '在线阅读')" :candidates="[t('打开'), t('在线阅读')]" /></button>
          </div>
        </li>
      </ul>
      <nav v-if="entries.length > PAGE_SIZE" class="dav-pagination" :aria-label="t('远程书籍分页')">
        <button type="button" class="md-text-button" :disabled="busy || disabled || page <= 1" @click="page--">{{ t('上一页') }}</button>
        <span aria-live="polite">{{ t('共 {0} 项，第 {1} / {2} 页', { 0: entries.length, 1: page, 2: pageCount }) }}</span>
        <button type="button" class="md-text-button" :disabled="busy || disabled || page >= pageCount" @click="page++">{{ t('下一页') }}</button>
      </nav>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch, type PropType } from 'vue';
import { useI18n } from '../composables/useI18n.ts';
import { sameDavPath, WebDavBooksClient, type DavEntry } from '../services/webdavBooks.ts';
import { normalizeWebDavUrl } from '../services/webdav.ts';
import { openRemoteBook, canReadRemote, prepareRemoteShelfBook } from '../services/remoteBooks.ts';
import { releaseReadingResources } from '../services/readingSession.ts';
import { makeRemoteBookSource, remoteBookId } from '../services/remoteBookSource.ts';
import { useShelfStore } from '../stores/shelf.ts';
import { useReaderStore } from '../stores/reader.ts';
import { formatBytes } from '../services/platform.ts';
import MdIcon from './MdIcon.vue';
import MdStableLabel from './MdStableLabel.vue';
import { toast } from '../services/toast.ts';

export interface WebDavBrowserPreview {
  loaded: boolean;
  busy?: boolean;
  error?: string;
  directory?: string;
  entries?: DavEntry[];
  openingName?: string;
  adding?: boolean;
  addingHref?: string;
  shelvedHrefs?: string[];
}

const props = defineProps({
  url: { type: String, required: true }, username: { type: String, default: '' },
  password: { type: String, default: '' }, disabled: { type: Boolean, default: false }, trust: Object,
  organizeFolders: { type: Boolean, default: true },
  preview: { type: Object as PropType<WebDavBrowserPreview | null>, default: null }
});
const emit = defineEmits(['busy']);
const { t } = useI18n();
const reader = useReaderStore();
const shelf = useShelfStore();
const entries = shallowRef<DavEntry[]>([]);
const directory = ref('');
const loaded = ref(false);
const busy = ref(false);
const error = ref('');
const openingName = ref('');
const PAGE_SIZE = 10;
const page = ref(1);
const pageCount = computed(() => Math.max(1, Math.ceil(entries.value.length / PAGE_SIZE)));
const visibleEntries = computed(() => entries.value.slice((page.value - 1) * PAGE_SIZE, page.value * PAGE_SIZE));
const adding = ref(false);
const addingHref = ref('');
const saving = ref(false);
const entryIds = shallowRef(new Map<string, string>());
const shelfIds = computed(() => new Set(shelf.library.map(book => book.id)));
const isShelved = (entry: DavEntry) => (
  props.preview
    ? Boolean(props.preview.shelvedHrefs?.includes(entry.href))
    : shelfIds.value.has(entryIds.value.get(entry.href) || '')
);
let client: WebDavBooksClient | null = null;
let generation = 0;
let unmounted = false;
const root = computed(() => { try { return normalizeWebDavUrl(props.url, true); } catch { return ''; } });
const atRoot = computed(() => !directory.value || sameDavPath(directory.value, root.value));
const pathLabel = computed(() => {
  try { return decodeURIComponent(new URL(directory.value).pathname); } catch { return ''; }
});
function setBusy(value: boolean) { busy.value = value; if (!unmounted) emit('busy', value); }
function cancel() {
  if (props.preview) {
    busy.value = false;
    openingName.value = '';
    adding.value = false;
    addingHref.value = '';
    toast.info(t('预览操作：已取消模拟读取'));
    return;
  }
  generation++;
  client?.close(); client = null;
  setBusy(false); openingName.value = ''; adding.value = false; addingHref.value = '';
}
function reset() { cancel(); page.value = 1; entries.value = []; directory.value = ''; loaded.value = false; error.value = ''; }
watch(
  () => props.preview,
  preview => {
    if (!preview) return;
    loaded.value = preview.loaded;
    busy.value = Boolean(preview.busy);
    error.value = preview.error ?? '';
    directory.value = preview.directory ?? props.url;
    entries.value = preview.entries ?? [];
    openingName.value = preview.openingName ?? '';
    adding.value = Boolean(preview.adding);
    addingHref.value = preview.addingHref ?? '';
    page.value = 1;
  },
  { immediate: true, deep: true }
);
watch(() => [props.url, props.username, props.password, props.trust], () => {
  if (props.preview) return;
  reset();
});
onBeforeUnmount(() => {
  unmounted = true;
  // 允许已点击的「添加到书架」在切回书架后继续落盘，避免页面切换误杀入架任务。
  if (!adding.value && !props.preview) cancel();
});
watch(visibleEntries, async visible => {
  if (props.preview) return;
  const currentEntries = entries.value;
  const currentRoot = props.url;
  const pairs = await Promise.all(visible.filter(entry => canReadRemote(entry)).map(async entry => {
    const source = makeRemoteBookSource({ url: props.url, username: props.username, password: '' }, entry);
    return [entry.href, await remoteBookId(source)] as const;
  }));
  if (visibleEntries.value === visible && entries.value === currentEntries && props.url === currentRoot) entryIds.value = new Map(pairs);
});
function createClient() {
  return new WebDavBooksClient({ url: props.url, username: props.username, password: props.password });
}
async function browse(href: string) {
  if (props.preview) {
    toast.info(t('预览操作：浏览远程目录（未发起请求）'));
    return;
  }
  if (busy.value || props.disabled) return;
  const token = ++generation;
  setBusy(true); error.value = '';
  try {
    const active = createClient(); client = active;
    const next = await active.list(href);
    if (generation !== token) return;
    entries.value = next; directory.value = new URL(href, active.root).href;
    page.value = 1; loaded.value = true;
  } catch (failure) {
    if (generation === token) error.value = failure instanceof Error ? failure.message : '无法读取远程目录';
  } finally {
    if (generation === token) { client?.close(); client = null; setBusy(false); }
  }
}
function up() {
  if (!atRoot.value) void browse(new URL('../', directory.value).href);
}
async function add(entry: DavEntry) {
  if (props.preview) {
    toast.info(t('预览操作：添加到书架（未改动书架）'));
    return;
  }
  if (busy.value || props.disabled || isShelved(entry)) return;
  const token = ++generation;
  setBusy(true); error.value = ''; openingName.value = entry.name; adding.value = true; addingHref.value = entry.href;
  let activeClient: WebDavBooksClient | null = null;
  let prepared: Awaited<ReturnType<typeof prepareRemoteShelfBook>> | null = null;
  try {
    activeClient = createClient();
    client = activeClient;
    prepared = await prepareRemoteShelfBook(activeClient, entry, props.username);
    if (generation !== token) {
      if (prepared.book.cover?.startsWith('blob:')) URL.revokeObjectURL(prepared.book.cover);
      return;
    }
    saving.value = true;
    await shelf.addRemoteBook(prepared.book, prepared.source, () => generation === token, {
      organizeByFolder: props.organizeFolders
    });
    if (!unmounted) entryIds.value = new Map(entryIds.value).set(entry.href, prepared.book.id);
  } catch (failure) {
    if (prepared?.book.cover?.startsWith('blob:')) URL.revokeObjectURL(prepared.book.cover);
    if (generation === token && !unmounted) {
      toast.error(t(failure instanceof Error ? failure.message : '添加云端书籍失败，请重试'), { id: 'webdav-remote-book-error' });
    }
  } finally {
    activeClient?.close();
    if (generation === token) {
      if (client === activeClient) client = null;
      saving.value = false;
      setBusy(false); openingName.value = ''; adding.value = false; addingHref.value = '';
    }
  }
}

async function read(entry: DavEntry) {
  if (props.preview) {
    toast.info(t('预览操作：在线阅读（未打开阅读器）'));
    return;
  }
  if (busy.value || props.disabled || reader.openingBook) return;
  const token = ++generation;
  setBusy(true); error.value = ''; openingName.value = entry.name;
  let book: Awaited<ReturnType<typeof openRemoteBook>> | null = null;
  try {
    const active = createClient(); client = active;
    book = await openRemoteBook(active, entry, props.username, message => {
      if (book && reader.currentBook === book) reader.openError = t(message);
    });
    if (generation !== token) { await releaseReadingResources(book); return; }
    // 阅读器接管网络生命周期；设置页卸载不能中止已打开的书。
    client = null;
    const opened = await reader.openRemoteBook(book);
    if (!opened) {
      throw new Error('无法打开远程书籍，请检查网络或文件格式');
    }
  } catch (failure) {
    if (generation === token) {
      toast.error(t(failure instanceof Error ? failure.message : '无法打开远程书籍，请检查网络或文件格式'), { id: 'webdav-remote-book-error' });
    }
  } finally {
    if (generation === token) { client?.close(); client = null; setBusy(false); openingName.value = ''; }
  }
}
</script>

<style scoped>
.dav-browser { min-width: 0; margin-bottom: var(--settings-detail-group-gap, 24px); padding: var(--settings-detail-card-padding-y, 16px) var(--settings-detail-card-padding-x, 18px); border-radius: var(--settings-detail-card-radius, 20px); background: var(--md-surface); color: var(--md-on-surface); }
.dav-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 12px; margin-bottom: 10px; }
.dav-heading h2 { margin: 0; font-size: 15px; font-weight: 600; }
.dav-note { margin: 6px 0; color: var(--md-on-surface-variant); font-size: var(--settings-detail-row-desc-size, 12px); line-height: 1.65; overflow-wrap: anywhere; }
.dav-path { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin: 14px 0 8px; }
.dav-path span { min-width: 0; overflow-wrap: anywhere; font-size: var(--settings-detail-row-desc-size, 12px); color: var(--md-on-surface-variant); }
.dav-pagination { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; margin-top: 14px; }
.dav-pagination span { font-size: var(--settings-detail-row-desc-size, 12px); color: var(--md-on-surface-variant); }
.dav-list { margin: 0; padding: 0; list-style: none; }
.dav-list li { display: grid; grid-template-columns: 24px minmax(0, 1fr) auto; min-width: 0; min-height: var(--settings-detail-row-min-height, 52px); align-items: center; gap: 12px; padding: var(--settings-detail-row-padding-y, 10px) 0; border-top: 1px solid color-mix(in oklab, var(--md-outline-variant) 65%, transparent); }
.dav-list li > .md3-icon { flex: none; width: 22px; height: 22px; font-size: 22px; color: var(--md-on-surface-variant); }
.dav-entry-copy { flex: 1; min-width: 0; }
.dav-entry-copy strong { display: block; font-size: var(--settings-detail-row-title-size, 14px); font-weight: 500; overflow-wrap: anywhere; }
.dav-entry-copy span { display: block; margin-top: 4px; font-size: var(--settings-detail-row-desc-size, 12px); color: var(--md-on-surface-variant); }
.dav-entry-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 4px; }
.dav-list button { flex: none; }
.dav-browser button { min-height: var(--settings-detail-action-height, 40px); }
.dav-empty { padding: 16px 0; }
.dav-loading { display: flex; align-items: center; justify-content: space-between; gap: 12px; margin-top: 12px; font-size: 13px; overflow-wrap: anywhere; }
.dav-error { padding: 12px 16px; border-radius: 12px; background: var(--md-error-container); color: var(--md-on-error-container); font-size: 13px; line-height: 1.7; overflow-wrap: anywhere; }
@container settings (max-width: 599px) {
  .dav-entry-actions { grid-column: 2 / -1; justify-content: flex-end; }
  .dav-list li { grid-template-columns: 24px minmax(0, 1fr); }
}
</style>
