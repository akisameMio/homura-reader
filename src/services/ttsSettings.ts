/* ============================================================================
   HOMURA · TTS 本地配置、凭据隔离与断点仓储（深模块 + Ports & Adapters）
   ----------------------------------------------------------------------------
   负责 homura_tts_settings / homura_tts_http_presets / homura_tts_providers /
   homura_tts_breakpoints 的归一化、白名单落盘、旧版迁移、提供商↔预设双向
   镜像、原生凭据水合与防竞态状态机、以及句级断点淘汰。
   - 两个真实接缝（Seam）：
     1. TtsKeyValueStorage：browser localStorage | 内存单测；
     2. TtsCredentialVault：Tauri 原生私密凭据库 | Web 会话内存 | 内存单测。
   - 零模块级可变全局状态，严禁导入 vue / pinia / @tauri-apps/api。
   ========================================================================== */

import { canUseNativeBridge, invokeNativeCommand } from './nativeRuntime.ts';
import {
  DEFAULT_TTS_SETTINGS,
  TTS_BREAKPOINT_LIMIT,
  TTS_PITCH_MAX,
  TTS_PITCH_MIN,
  TTS_RATE_MAX,
  TTS_RATE_MIN,
  TTS_TIMEOUT_DEFAULT_MS,
  TTS_TIMEOUT_MAX_MS,
  TTS_TIMEOUT_MIN_MS,
  TTS_VOLUME_MAX,
  TTS_VOLUME_MIN,
  clampNumber,
  roundTo
} from './ttsConstraints.ts';
import {
  normalizeHttpPresets,
  normalizeStoredHttpPreset,
  toStoredHttpPreset,
  type StoredTtsHttpPreset
} from './ttsHttpTemplate.ts';
import {
  legacyPresetToProvider,
  migrateLegacyToProviders,
  normalizeProvider,
  normalizeProviders,
  providerToLegacyPreset
} from './ttsProviders.ts';
import type {
  TtsBreakpoint,
  TtsHttpMethod,
  TtsHttpPreset,
  TtsProvider,
  TtsProviderType,
  TtsSettings
} from './ttsTypes.ts';

export const TTS_SETTINGS_STORAGE_KEY = 'homura_tts_settings';
export const TTS_PRESETS_STORAGE_KEY = 'homura_tts_http_presets';
export const TTS_PROVIDERS_STORAGE_KEY = 'homura_tts_providers';
export const TTS_BREAKPOINTS_STORAGE_KEY = 'homura_tts_breakpoints';

export type StoredTtsProvider = Omit<TtsProvider, 'apiKey'>;
type StoredTtsProviderRecord = Partial<StoredTtsProvider> & { id: string };

const PROVIDER_WHITELIST_KEYS: ReadonlySet<string> = new Set([
  'id',
  'type',
  'name',
  'rate',
  'pitch',
  'voiceId',
  'baseUrl',
  'model',
  'voice',
  'responseFormat',
  'groupId',
  'appId',
  'cluster',
  'region',
  'refAudioPath',
  'promptText',
  'promptLang',
  'stylePrompt',
  'consistentProsody',
  'method',
  'headersJson',
  'bodyTemplate',
  'timeoutMs'
]);

/** Seam 1：非敏感 KV 存储端口。 */
export interface TtsKeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Seam 2：敏感 apiKey 凭据保管库端口。 */
export interface TtsCredentialVault {
  /** true = 持久原生凭据库；false = Web 仅会话内存（读取旧明文后立即剥离） */
  readonly persistent: boolean;
  load(): Promise<Record<string, string>>;
  save(apiKeys: Record<string, string>): Promise<void>;
  clear(): Promise<void>;
}

export interface TtsConfigSnapshot {
  readonly settings: TtsSettings;
  readonly providers: readonly TtsProvider[];
  readonly presets: readonly TtsHttpPreset[];
}

export interface TtsSaveProviderOptions {
  /** 是否同步更新旧版 presets 镜像，默认 true */
  syncPresets?: boolean;
  /** 是否将当前 provider.apiKey 视为显式凭据修改（标脏并同步至 vault），默认 true */
  touchCredentials?: boolean;
}

export interface TtsSettingsRepositoryOptions {
  storage?: TtsKeyValueStorage;
  vault?: TtsCredentialVault;
}

export interface TtsSettingsRepository {
  getSnapshot(): TtsConfigSnapshot;
  subscribe(listener: (snapshot: TtsConfigSnapshot) => void): () => void;
  whenCredentialsReady(): Promise<void>;

  saveSettings(next: TtsSettings): TtsSettings;
  patchSettings(patch: Partial<TtsSettings>): TtsSettings;

  saveProvider(provider: TtsProvider, options?: TtsSaveProviderOptions): TtsProvider;
  deleteProvider(id: string): boolean;

  savePreset(preset: TtsHttpPreset): TtsHttpPreset;
  deletePreset(id: string): boolean;

  handlesStorageKey(key: string | null): boolean;
  reloadFromStorage(changedKey?: string | null): TtsConfigSnapshot;

  listBreakpoints(): TtsBreakpoint[];
  getBreakpoint(bookId: string): TtsBreakpoint | null;
  saveBreakpoint(entry: TtsBreakpoint): TtsBreakpoint[];
  deleteBreakpoint(bookId: string): TtsBreakpoint[];
  clearBreakpoints(): void;

  dispose(): void;
}

/* ----------------------------------------------------------------------------
   纯归一化与白名单投影（严禁 rest 展开落盘敏感字段）
   -------------------------------------------------------------------------- */

export function normalizeTtsSettings(value: unknown): TtsSettings {
  const source = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return {
    engine: source.engine === 'http' ? 'http' : 'system',
    voiceId: typeof source.voiceId === 'string' ? source.voiceId.trim() : '',
    rate: roundTo(clampNumber(source.rate, TTS_RATE_MIN, TTS_RATE_MAX, DEFAULT_TTS_SETTINGS.rate)),
    pitch: roundTo(clampNumber(source.pitch, TTS_PITCH_MIN, TTS_PITCH_MAX, DEFAULT_TTS_SETTINGS.pitch)),
    volume: roundTo(clampNumber(source.volume, TTS_VOLUME_MIN, TTS_VOLUME_MAX, DEFAULT_TTS_SETTINGS.volume)),
    preferRubyText: source.preferRubyText === true,
    activePresetId: typeof source.activePresetId === 'string' && source.activePresetId.trim()
      ? source.activePresetId.trim()
      : null,
    ...(typeof source.activeProviderId === 'string' && source.activeProviderId.trim()
      ? { activeProviderId: source.activeProviderId.trim() }
      : {})
  };
}

export function normalizeTtsBreakpoint(value: unknown): TtsBreakpoint | null {
  if (!value || typeof value !== 'object') return null;
  const source = value as Record<string, unknown>;
  const bookId = typeof source.bookId === 'string' ? source.bookId.trim() : '';
  if (!bookId) return null;
  const chapterIndex = Number.isInteger(source.chapterIndex) ? Number(source.chapterIndex) : -1;
  const segmentIndex = Number.isInteger(source.segmentIndex) ? Number(source.segmentIndex) : -1;
  if (chapterIndex < 0 || segmentIndex < 0) return null;
  const updatedAt = Number(source.updatedAt);
  return {
    bookId,
    chapterIndex,
    segmentIndex,
    textPrefix: typeof source.textPrefix === 'string' ? source.textPrefix : '',
    updatedAt: Number.isFinite(updatedAt) && updatedAt >= 0 ? updatedAt : 0
  };
}

export function normalizeBreakpoints(value: unknown, limit = TTS_BREAKPOINT_LIMIT): TtsBreakpoint[] {
  if (!Array.isArray(value)) return [];
  const byBook = new Map<string, TtsBreakpoint>();
  for (const raw of value) {
    const item = normalizeTtsBreakpoint(raw);
    if (!item) continue;
    const prev = byBook.get(item.bookId);
    if (!prev || item.updatedAt >= prev.updatedAt) {
      byBook.set(item.bookId, item);
    }
  }
  return Array.from(byBook.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, Math.max(0, limit));
}

function toStoredTtsProvider(provider: TtsProvider): StoredTtsProvider {
  return {
    id: provider.id,
    type: provider.type,
    name: provider.name,
    rate: provider.rate,
    pitch: provider.pitch,
    voiceId: provider.voiceId,
    baseUrl: provider.baseUrl,
    model: provider.model,
    voice: provider.voice,
    responseFormat: provider.responseFormat,
    groupId: provider.groupId,
    appId: provider.appId,
    cluster: provider.cluster,
    region: provider.region,
    refAudioPath: provider.refAudioPath,
    promptText: provider.promptText,
    promptLang: provider.promptLang,
    stylePrompt: provider.stylePrompt,
    consistentProsody: provider.consistentProsody,
    method: provider.method,
    headersJson: provider.headersJson,
    bodyTemplate: provider.bodyTemplate,
    timeoutMs: provider.timeoutMs
  };
}

function pickStoredTtsProviderRecord(
  record: Record<string, unknown>,
  id: string
): StoredTtsProviderRecord {
  const stored: StoredTtsProviderRecord = { id };
  if (typeof record.type === 'string') stored.type = record.type as TtsProviderType;
  if (typeof record.name === 'string') stored.name = record.name;
  if (record.rate !== undefined) {
    stored.rate = roundTo(clampNumber(record.rate, TTS_RATE_MIN, TTS_RATE_MAX, 1.0));
  }
  if (record.pitch !== undefined) {
    stored.pitch = roundTo(clampNumber(record.pitch, TTS_PITCH_MIN, TTS_PITCH_MAX, 1.0));
  }
  if (typeof record.voiceId === 'string') stored.voiceId = record.voiceId;
  if (typeof record.baseUrl === 'string') stored.baseUrl = record.baseUrl;
  if (typeof record.model === 'string') stored.model = record.model;
  if (typeof record.voice === 'string') stored.voice = record.voice;
  if (typeof record.responseFormat === 'string') stored.responseFormat = record.responseFormat;
  if (typeof record.groupId === 'string') stored.groupId = record.groupId;
  if (typeof record.appId === 'string') stored.appId = record.appId;
  if (typeof record.cluster === 'string') stored.cluster = record.cluster;
  if (typeof record.region === 'string') stored.region = record.region;
  if (typeof record.refAudioPath === 'string') stored.refAudioPath = record.refAudioPath;
  if (typeof record.promptText === 'string') stored.promptText = record.promptText;
  if (typeof record.promptLang === 'string') stored.promptLang = record.promptLang;
  if (typeof record.stylePrompt === 'string') stored.stylePrompt = record.stylePrompt;
  if (typeof record.consistentProsody === 'boolean') stored.consistentProsody = record.consistentProsody;
  if (typeof record.method === 'string') stored.method = record.method as TtsHttpMethod;
  if (typeof record.headersJson === 'string') stored.headersJson = record.headersJson;
  if (typeof record.bodyTemplate === 'string') stored.bodyTemplate = record.bodyTemplate;
  if (record.timeoutMs !== undefined) {
    stored.timeoutMs = Math.round(
      clampNumber(record.timeoutMs, TTS_TIMEOUT_MIN_MS, TTS_TIMEOUT_MAX_MS, TTS_TIMEOUT_DEFAULT_MS)
    );
  }
  return stored;
}

function hasUnknownProviderField(record: Record<string, unknown>): boolean {
  return Object.keys(record).some(key => !PROVIDER_WHITELIST_KEYS.has(key));
}

function cleanApiKey(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function cloneSnapshot(
  settings: TtsSettings,
  providers: readonly TtsProvider[],
  presets: readonly TtsHttpPreset[]
): TtsConfigSnapshot {
  return {
    settings: { ...settings },
    providers: providers.map(item => ({ ...item })),
    presets: presets.map(item => ({ ...item }))
  };
}

/* ----------------------------------------------------------------------------
   内置 Adapters（浏览器 localStorage / 内存测试 / Tauri 原生 / Web 会话）
   -------------------------------------------------------------------------- */

export function createBrowserStorageAdapter(storage?: Storage | null): TtsKeyValueStorage {
  const resolveStorage = (): Storage | null => {
    if (storage !== undefined) return storage;
    try {
      return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
      return null;
    }
  };
  return {
    getItem(key) {
      return resolveStorage()?.getItem(key) ?? null;
    },
    setItem(key, value) {
      resolveStorage()?.setItem(key, value);
    }
  };
}

export function createMemoryStorageAdapter(initial: Record<string, string> = {}): TtsKeyValueStorage {
  const data = new Map<string, string>(Object.entries(initial));
  return {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => { data.set(key, value); }
  };
}

export function createTauriCredentialVaultAdapter(): TtsCredentialVault {
  return {
    persistent: true,
    async load() {
      const raw = await invokeNativeCommand(null, 'tts_http_load_credentials') as Record<string, unknown> | null;
      const result: Record<string, string> = {};
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        for (const [id, val] of Object.entries(raw)) {
          const clean = cleanApiKey(val);
          if (id.trim() && clean) result[id.trim()] = clean;
        }
      }
      return result;
    },
    async save(apiKeys) {
      await invokeNativeCommand(null, 'tts_http_save_credentials', { apiKeys });
    },
    async clear() {
      await invokeNativeCommand(null, 'tts_http_clear_credentials');
    }
  };
}

export function createSessionOnlyCredentialVaultAdapter(): TtsCredentialVault {
  return {
    persistent: false,
    async load() {
      return {};
    },
    async save() {},
    async clear() {}
  };
}

export interface MemoryCredentialVaultOptions {
  persistent?: boolean;
  initial?: Record<string, string>;
  loadDelayMs?: number;
  failLoad?: boolean;
  failSave?: boolean;
  failClear?: boolean;
  loadGate?: () => Promise<void>;
}

export function createMemoryCredentialVaultAdapter(
  options: MemoryCredentialVaultOptions = {}
): TtsCredentialVault {
  const store = new Map<string, string>();
  if (options.initial) {
    for (const [id, val] of Object.entries(options.initial)) {
      const clean = cleanApiKey(val);
      if (id && clean) store.set(id, clean);
    }
  }
  return {
    persistent: options.persistent ?? true,
    async load() {
      if (options.loadGate) await options.loadGate();
      else if (options.loadDelayMs && options.loadDelayMs > 0) {
        await new Promise(resolve => setTimeout(resolve, options.loadDelayMs));
      }
      if (options.failLoad) throw new Error('credential load failed');
      return Object.fromEntries(store.entries());
    },
    async save(apiKeys) {
      if (options.failSave) throw new Error('credential save failed');
      store.clear();
      for (const [id, val] of Object.entries(apiKeys)) {
        const clean = cleanApiKey(val);
        if (id && clean) store.set(id, clean);
      }
    },
    async clear() {
      if (options.failClear) throw new Error('credential clear failed');
      store.clear();
    }
  };
}

/* ----------------------------------------------------------------------------
   核心仓储工厂（零全局可变状态）
   -------------------------------------------------------------------------- */

export function createTtsSettingsRepository(
  options: TtsSettingsRepositoryOptions = {}
): TtsSettingsRepository {
  const storage = options.storage ?? createBrowserStorageAdapter();
  // 在工厂调用时惰性探测原生桥接，兼容单测在模块导入后挂载 window.__TAURI__
  const vault = options.vault ?? (
    canUseNativeBridge()
      ? createTauriCredentialVaultAdapter()
      : createSessionOnlyCredentialVaultAdapter()
  );

  let settingsState: TtsSettings = { ...DEFAULT_TTS_SETTINGS };
  let providersState: TtsProvider[] = [];
  let presetsState: TtsHttpPreset[] = [];
  let breakpointsState: TtsBreakpoint[] = [];
  const secretMemory = new Map<string, string>();
  const dirtyCredentialIds = new Set<string>();
  const listeners = new Set<(snapshot: TtsConfigSnapshot) => void>();

  let generation = 0;
  let disposed = false;
  let hydrating = false;
  let pendingVaultFlush = false;
  let credentialsPromise: Promise<void> = Promise.resolve();
  let vaultWriteChain: Promise<void> = Promise.resolve();

  function safeWriteStorage(key: string, value: string): void {
    try {
      storage.setItem(key, value);
    } catch {
      // 配额满或隐私模式异常时保留实例内存权威态
    }
  }

  function safeReadJson(key: string): unknown {
    try {
      const raw = storage.getItem(key);
      if (!raw) return undefined;
      return JSON.parse(raw);
    } catch {
      return undefined;
    }
  }

  function notify(): void {
    if (disposed || listeners.size === 0) return;
    const snap = cloneSnapshot(settingsState, providersState, presetsState);
    for (const listener of listeners) {
      listener(snap);
    }
  }

  function validCredentialIds(): Set<string> {
    const ids = new Set<string>();
    for (const item of providersState) ids.add(item.id);
    for (const item of presetsState) ids.add(item.id);
    return ids;
  }

  function materializeSecrets(): void {
    providersState = providersState.map(item => ({
      ...toStoredTtsProvider(item),
      apiKey: secretMemory.get(item.id) ?? ''
    }));
    presetsState = presetsState.map(item => ({
      ...toStoredHttpPreset(item),
      apiKey: secretMemory.get(item.id) ?? ''
    }));
  }

  function buildCurrentSecretRecord(): Record<string, string> {
    const validIds = validCredentialIds();
    const record: Record<string, string> = {};
    for (const id of validIds) {
      const key = secretMemory.get(id);
      if (key) record[id] = key;
    }
    return record;
  }

  function persistProvidersToStorage(list: readonly TtsProvider[]): void {
    const stored = list.map(toStoredTtsProvider);
    safeWriteStorage(TTS_PROVIDERS_STORAGE_KEY, JSON.stringify(stored));
  }

  function persistPresetsToStorage(list: readonly TtsHttpPreset[]): void {
    const stored = list.map(toStoredHttpPreset);
    safeWriteStorage(TTS_PRESETS_STORAGE_KEY, JSON.stringify(stored));
  }

  function enqueueVaultWrite(apiKeys: Record<string, string>, targetGen: number): Promise<void> {
    if (!vault.persistent) return Promise.resolve();
    const snapshotCopy = { ...apiKeys };
    const run = async () => {
      if (disposed || targetGen !== generation) return;
      if (Object.keys(snapshotCopy).length > 0) {
        await vault.save(snapshotCopy);
      } else {
        await vault.clear();
      }
    };
    const task = vaultWriteChain.then(run, run);
    vaultWriteChain = task.then(() => undefined, () => undefined);
    return task;
  }

  function scheduleVaultPersist(): void {
    if (!vault.persistent || disposed) return;
    if (hydrating) {
      // 首屏水合在途时绝不抢先写 vault，以免覆盖尚未加载的其他提供商密钥
      pendingVaultFlush = true;
      return;
    }
    void enqueueVaultWrite(buildCurrentSecretRecord(), generation).catch(() => {
      // 原生写盘失败时保留会话内存态，不阻断朗读
    });
  }

  function stripPresetsSecretsInStorage(): void {
    const parsed = safeReadJson(TTS_PRESETS_STORAGE_KEY);
    if (!Array.isArray(parsed)) return;
    const seen = new Set<string>();
    const cleaned: StoredTtsHttpPreset[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const stored = normalizeStoredHttpPreset(item);
      if (seen.has(stored.id)) continue;
      seen.add(stored.id);
      cleaned.push(stored);
    }
    safeWriteStorage(TTS_PRESETS_STORAGE_KEY, JSON.stringify(cleaned));
  }

  function stripProvidersSecretsInStorage(): void {
    const parsed = safeReadJson(TTS_PROVIDERS_STORAGE_KEY);
    if (!Array.isArray(parsed)) return;
    const seen = new Set<string>();
    const cleaned: StoredTtsProviderRecord[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      const id = typeof record.id === 'string' ? record.id.trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      cleaned.push(pickStoredTtsProviderRecord(record, id));
    }
    safeWriteStorage(TTS_PROVIDERS_STORAGE_KEY, JSON.stringify(cleaned));
  }

  function stripLegacySecrets(stripPresets: boolean, stripProviders: boolean): void {
    if (stripPresets) stripPresetsSecretsInStorage();
    if (stripProviders) stripProvidersSecretsInStorage();
  }

  function readStoredPresets(): {
    presets: TtsHttpPreset[];
    legacyApiKeys: Record<string, string>;
    hasLegacy: boolean;
  } {
    const parsed = safeReadJson(TTS_PRESETS_STORAGE_KEY);
    if (!Array.isArray(parsed)) {
      return { presets: [], legacyApiKeys: {}, hasLegacy: false };
    }
    const seen = new Set<string>();
    const storedList: StoredTtsHttpPreset[] = [];
    const legacyApiKeys: Record<string, string> = {};
    let hasLegacy = false;

    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const stored = normalizeStoredHttpPreset(item);
      if (seen.has(stored.id)) continue;
      seen.add(stored.id);
      storedList.push(stored);

      const record = item as Record<string, unknown>;
      if (Object.prototype.hasOwnProperty.call(record, 'apiKey')) {
        hasLegacy = true;
        const cleanKey = cleanApiKey(record.apiKey);
        if (cleanKey) {
          legacyApiKeys[stored.id] = cleanKey;
          secretMemory.set(stored.id, cleanKey);
        }
      }
    }

    if (hasLegacy && !vault.persistent) {
      safeWriteStorage(TTS_PRESETS_STORAGE_KEY, JSON.stringify(storedList));
    }
    return {
      presets: storedList.map(item => ({
        ...item,
        apiKey: secretMemory.get(item.id) ?? ''
      })),
      legacyApiKeys,
      hasLegacy
    };
  }

  function readStoredProviders(): {
    providers: unknown[] | null;
    legacyApiKeys: Record<string, string>;
    hasLegacy: boolean;
  } {
    const parsed = safeReadJson(TTS_PROVIDERS_STORAGE_KEY);
    if (!Array.isArray(parsed)) {
      return { providers: null, legacyApiKeys: {}, hasLegacy: false };
    }
    const seen = new Set<string>();
    const storedList: StoredTtsProviderRecord[] = [];
    const legacyApiKeys: Record<string, string> = {};
    let hasLegacy = false;

    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const record = item as Record<string, unknown>;
      const id = typeof record.id === 'string' ? record.id.trim() : '';
      if (!id || seen.has(id)) continue;
      seen.add(id);
      storedList.push(pickStoredTtsProviderRecord(record, id));

      if (hasUnknownProviderField(record)) {
        hasLegacy = true;
        const cleanKey = cleanApiKey(record.apiKey);
        if (cleanKey) {
          legacyApiKeys[id] = cleanKey;
          secretMemory.set(id, cleanKey);
        }
      }
    }

    if (hasLegacy && !vault.persistent) {
      safeWriteStorage(TTS_PROVIDERS_STORAGE_KEY, JSON.stringify(storedList));
    }
    return {
      providers: storedList.map(item => ({
        ...item,
        apiKey: secretMemory.get(item.id) ?? ''
      })),
      legacyApiKeys,
      hasLegacy
    };
  }

  function startHydration(
    legacyApiKeys: Record<string, string>,
    hasLegacyPresets: boolean,
    hasLegacyProviders: boolean
  ): Promise<void> {
    if (!vault.persistent) {
      hydrating = false;
      pendingVaultFlush = false;
      return Promise.resolve();
    }

    const currentGen = generation;
    const hasLegacy = hasLegacyPresets || hasLegacyProviders;
    hydrating = true;
    pendingVaultFlush = false;

    return (async () => {
      try {
        const loadedRaw = await vault.load();
        if (disposed || currentGen !== generation) return;

        // 合并优先级：原生仓 < 历史明文残留 < 水合在途的用户显式编辑/清空/删除
        const merged: Record<string, string> = {};
        if (loadedRaw && typeof loadedRaw === 'object' && !Array.isArray(loadedRaw)) {
          for (const [id, val] of Object.entries(loadedRaw)) {
            const cleanId = id.trim();
            const cleanVal = cleanApiKey(val);
            if (cleanId && cleanVal) merged[cleanId] = cleanVal;
          }
        }
        for (const [id, val] of Object.entries(legacyApiKeys)) {
          const cleanVal = cleanApiKey(val);
          if (cleanVal) merged[id] = cleanVal;
        }
        for (const dirtyId of dirtyCredentialIds) {
          const userVal = secretMemory.get(dirtyId);
          if (userVal) merged[dirtyId] = userVal;
          else delete merged[dirtyId];
        }

        const validIds = validCredentialIds();
        for (const id of Object.keys(merged)) {
          if (!validIds.has(id)) delete merged[id];
        }

        secretMemory.clear();
        for (const [id, val] of Object.entries(merged)) {
          secretMemory.set(id, val);
        }
        materializeSecrets();
        const shouldFlush = hasLegacy || pendingVaultFlush;
        hydrating = false;
        pendingVaultFlush = false;
        notify();

        if (shouldFlush) {
          await enqueueVaultWrite(merged, currentGen);
          if (disposed || currentGen !== generation) return;
          if (hasLegacy) stripLegacySecrets(hasLegacyPresets, hasLegacyProviders);
        }
      } catch {
        if (disposed || currentGen !== generation) return;
        hydrating = false;
        const shouldFlushAfterError = pendingVaultFlush;
        pendingVaultFlush = false;
        // 即使原生仓加载或写入失败，也强制剥离 localStorage 明文残留
        if (hasLegacy) stripLegacySecrets(hasLegacyPresets, hasLegacyProviders);
        if (shouldFlushAfterError) {
          await enqueueVaultWrite(buildCurrentSecretRecord(), currentGen).catch(() => {});
        }
      }
    })();
  }

  function loadSettings(): TtsSettings {
    const parsed = safeReadJson(TTS_SETTINGS_STORAGE_KEY);
    return parsed ? normalizeTtsSettings(parsed) : { ...DEFAULT_TTS_SETTINGS };
  }

  function loadBreakpoints(): TtsBreakpoint[] {
    const parsed = safeReadJson(TTS_BREAKPOINTS_STORAGE_KEY);
    return parsed ? normalizeBreakpoints(parsed) : [];
  }

  function loadProvidersAndPresets(resetSecrets: boolean): void {
    generation += 1;
    if (resetSecrets) {
      secretMemory.clear();
      dirtyCredentialIds.clear();
      pendingVaultFlush = false;
    }

    const loadedPresets = readStoredPresets();
    const loadedProviders = readStoredProviders();
    presetsState = loadedPresets.presets;

    if (loadedProviders.providers) {
      providersState = normalizeProviders(loadedProviders.providers);
    } else {
      const migrated = migrateLegacyToProviders(settingsState, loadedPresets.presets);
      providersState = migrated.map(item => ({
        ...toStoredTtsProvider(item),
        apiKey: cleanApiKey(item.apiKey)
      }));
      for (const item of providersState) {
        if (item.apiKey) secretMemory.set(item.id, item.apiKey);
      }
      persistProvidersToStorage(providersState);
    }

    materializeSecrets();
    const mergedLegacy: Record<string, string> = {
      ...loadedPresets.legacyApiKeys,
      ...loadedProviders.legacyApiKeys
    };
    credentialsPromise = startHydration(mergedLegacy, loadedPresets.hasLegacy, loadedProviders.hasLegacy);
  }

  // 构造时同步完成冷启动读取、旧版迁移与（Web 端）即时明文剥离
  settingsState = loadSettings();
  breakpointsState = loadBreakpoints();
  loadProvidersAndPresets(true);

  function saveSettings(next: TtsSettings): TtsSettings {
    const normalized = normalizeTtsSettings(next);
    settingsState = normalized;
    safeWriteStorage(TTS_SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
    notify();
    return { ...normalized };
  }

  function syncLegacyPresetsFromProviders(): void {
    const nextPresets = providersState
      .filter(item => item.type !== 'system')
      .map(providerToLegacyPreset);
    presetsState = nextPresets.map(item => ({
      ...toStoredHttpPreset(item),
      apiKey: secretMemory.get(item.id) ?? ''
    }));
    persistPresetsToStorage(presetsState);
  }

  function applySecretChange(id: string, rawApiKey: unknown): void {
    const clean = cleanApiKey(rawApiKey);
    if (clean) secretMemory.set(id, clean);
    else secretMemory.delete(id);
    dirtyCredentialIds.add(id);
  }

  return {
    getSnapshot() {
      return cloneSnapshot(settingsState, providersState, presetsState);
    },

    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },

    whenCredentialsReady() {
      return credentialsPromise;
    },

    saveSettings,

    patchSettings(patch) {
      return saveSettings({ ...settingsState, ...patch });
    },

    saveProvider(provider, opts = {}) {
      const normalized = normalizeProvider(provider);
      const touchCredentials = opts.touchCredentials !== false;
      const syncPresets = opts.syncPresets !== false;
      const idx = providersState.findIndex(item => item.id === normalized.id);

      let effectiveKey = secretMemory.get(normalized.id) ?? '';
      if (touchCredentials) {
        applySecretChange(normalized.id, normalized.apiKey);
        effectiveKey = secretMemory.get(normalized.id) ?? '';
      }

      const nextItem: TtsProvider = { ...toStoredTtsProvider(normalized), apiKey: effectiveKey };
      const nextList = providersState.slice();
      if (idx < 0) nextList.push(nextItem);
      else nextList[idx] = nextItem;
      providersState = nextList;
      persistProvidersToStorage(providersState);

      if (syncPresets) {
        syncLegacyPresetsFromProviders();
      }
      if (touchCredentials) {
        scheduleVaultPersist();
      }
      notify();
      return { ...nextItem };
    },

    deleteProvider(id) {
      if (providersState.length <= 1) return false;
      const exists = providersState.some(item => item.id === id);
      if (!exists) return false;
      providersState = providersState.filter(item => item.id !== id);
      persistProvidersToStorage(providersState);
      syncLegacyPresetsFromProviders();
      secretMemory.delete(id);
      dirtyCredentialIds.add(id);
      scheduleVaultPersist();
      notify();
      return true;
    },

    savePreset(preset) {
      const normalized = normalizeHttpPresets([preset])[0];
      if (!normalized) return preset;
      applySecretChange(normalized.id, normalized.apiKey);

      const idx = presetsState.findIndex(item => item.id === normalized.id);
      const nextPresets = presetsState.slice();
      const storedPreset: TtsHttpPreset = {
        ...toStoredHttpPreset(normalized),
        apiKey: secretMemory.get(normalized.id) ?? ''
      };
      if (idx < 0) nextPresets.push(storedPreset);
      else nextPresets[idx] = storedPreset;
      presetsState = nextPresets;
      persistPresetsToStorage(presetsState);

      const existing = providersState.find(item => item.id === normalized.id);
      const synced = legacyPresetToProvider(storedPreset, existing?.rate ?? 1.0);
      const mergedProvider = normalizeProvider(
        existing ? { ...existing, ...synced, type: existing.type } : synced
      );
      const providerItem: TtsProvider = {
        ...toStoredTtsProvider(mergedProvider),
        apiKey: secretMemory.get(normalized.id) ?? ''
      };
      const provIdx = providersState.findIndex(item => item.id === providerItem.id);
      const nextProviders = providersState.slice();
      if (provIdx < 0) nextProviders.push(providerItem);
      else nextProviders[provIdx] = providerItem;
      providersState = nextProviders;
      persistProvidersToStorage(providersState);

      if (!settingsState.activePresetId) {
        settingsState = normalizeTtsSettings({ ...settingsState, activePresetId: storedPreset.id });
        safeWriteStorage(TTS_SETTINGS_STORAGE_KEY, JSON.stringify(settingsState));
      }

      scheduleVaultPersist();
      notify();
      return { ...storedPreset };
    },

    deletePreset(id) {
      const prevLen = presetsState.length;
      presetsState = presetsState.filter(item => item.id !== id);
      const removedPreset = presetsState.length !== prevLen;
      persistPresetsToStorage(presetsState);

      let removedProvider = false;
      if (providersState.length > 1 && providersState.some(item => item.id === id)) {
        providersState = providersState.filter(item => item.id !== id);
        persistProvidersToStorage(providersState);
        removedProvider = true;
      }

      if (settingsState.activePresetId === id) {
        settingsState = normalizeTtsSettings({
          ...settingsState,
          activePresetId: presetsState[0]?.id ?? null
        });
        safeWriteStorage(TTS_SETTINGS_STORAGE_KEY, JSON.stringify(settingsState));
      }

      secretMemory.delete(id);
      dirtyCredentialIds.add(id);
      scheduleVaultPersist();
      notify();
      return removedPreset || removedProvider;
    },

    handlesStorageKey(key) {
      return key === null
        || key === TTS_SETTINGS_STORAGE_KEY
        || key === TTS_PRESETS_STORAGE_KEY
        || key === TTS_PROVIDERS_STORAGE_KEY;
    },

    reloadFromStorage(changedKey = null) {
      if (changedKey === TTS_SETTINGS_STORAGE_KEY) {
        settingsState = loadSettings();
        notify();
        return cloneSnapshot(settingsState, providersState, presetsState);
      }
      if (changedKey === null) {
        settingsState = loadSettings();
        breakpointsState = loadBreakpoints();
      }
      loadProvidersAndPresets(true);
      notify();
      return cloneSnapshot(settingsState, providersState, presetsState);
    },

    listBreakpoints() {
      return breakpointsState.map(item => ({ ...item }));
    },

    getBreakpoint(bookId) {
      if (!bookId) return null;
      const found = breakpointsState.find(item => item.bookId === bookId);
      return found ? { ...found } : null;
    },

    saveBreakpoint(entry) {
      const normalized = normalizeTtsBreakpoint(entry);
      if (!normalized) return breakpointsState.map(item => ({ ...item }));
      breakpointsState = normalizeBreakpoints(
        [normalized, ...breakpointsState.filter(item => item.bookId !== normalized.bookId)],
        TTS_BREAKPOINT_LIMIT
      );
      safeWriteStorage(TTS_BREAKPOINTS_STORAGE_KEY, JSON.stringify(breakpointsState));
      return breakpointsState.map(item => ({ ...item }));
    },

    deleteBreakpoint(bookId) {
      if (!bookId) return breakpointsState.map(item => ({ ...item }));
      breakpointsState = breakpointsState.filter(item => item.bookId !== bookId);
      safeWriteStorage(TTS_BREAKPOINTS_STORAGE_KEY, JSON.stringify(breakpointsState));
      return breakpointsState.map(item => ({ ...item }));
    },

    clearBreakpoints() {
      breakpointsState = [];
      safeWriteStorage(TTS_BREAKPOINTS_STORAGE_KEY, '[]');
    },

    dispose() {
      disposed = true;
      generation += 1;
      hydrating = false;
      pendingVaultFlush = false;
      listeners.clear();
    }
  };
}
