/* ============================================================================
   HOMURA · 运行日志
   ----------------------------------------------------------------------------
   只在本机保留最近 300 条运行日志。默认关闭捕获，用户可在设置中手动开启
   并调整等级。日志写入走防抖缓存，避免 console 高频输出拖慢界面。
   ========================================================================== */

export type RuntimeLogLevel = 'info' | 'warning' | 'error';
export type RuntimeLogFilter = 'all' | RuntimeLogLevel;

export interface RuntimeLogEntry {
  id: string;
  at: number;
  level: RuntimeLogLevel;
  message: string;
  source: string;
  detail?: string;
}

export const RUNTIME_LOG_LIMIT = 300;
export const RUNTIME_LOG_STORAGE_KEY = 'homura_runtime_logs';
export const RUNTIME_LOG_LEVELS: readonly RuntimeLogLevel[] = ['error', 'warning', 'info'];

const LEVEL_PRIORITY: Record<RuntimeLogLevel, number> = { info: 0, warning: 1, error: 2 };
const MAX_MESSAGE_LENGTH = 2000;
const MAX_DETAIL_LENGTH = 6000;
const PERSIST_DELAY = 240;

let entrySequence = 0;
let entries: RuntimeLogEntry[] = readPersistedLogs();
let captureEnabled = false;
let minimumLevel: RuntimeLogLevel = 'error';
let captureInstalled = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;
const listeners = new Set<(entries: RuntimeLogEntry[]) => void>();

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function normalizeLevel(value: unknown): RuntimeLogLevel | null {
  return value === 'info' || value === 'warning' || value === 'error' ? value : null;
}

function truncate(value: string, limit: number) {
  return value.length > limit ? `${value.slice(0, limit - 1)}…` : value;
}

// 运行日志会落盘到 localStorage 且可导出；统一脱敏认证头、API Key、URL 凭据与常见密码字段。
export function redactSensitiveText(value: string): string {
  return value
    .replace(/\b(Authorization\s*:\s*)(?:(?:Basic|Bearer)(?:\s+|;))?[^\s,'"]+/gi, '$1[REDACTED]')
    .replace(/\b((?:x-api-key|xi-api-key|x-goog-api-key|api-key)\s*:\s*)[^\s,'";]+/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)([^/\s:@]+:[^/\s@]+)@/gi, '$1[REDACTED]@')
    .replace(/("(?:password|passwd|secret|token|authorization|apiKey|api_key|accessToken|access_token|refreshToken|refresh_token|x-api-key|xi-api-key|x-goog-api-key)"\s*:\s*)"[^"]*"/gi, '$1"[REDACTED]"')
    .replace(/([?&;,\s]|^)((?:password|passwd|secret|access_token|refresh_token|api_key|apikey|token|key)=)[^\s&;,'"]+/gi, '$1$2[REDACTED]');
}

function normalizeEntry(value: unknown): RuntimeLogEntry | null {
  if (!value || typeof value !== 'object') return null;
  const source = value as Record<string, unknown>;
  const level = normalizeLevel(source.level);
  const message = typeof source.message === 'string' ? redactSensitiveText(source.message.trim()) : '';
  const at = Number(source.at);
  if (!level || !message || !Number.isFinite(at) || at <= 0) return null;
  return {
    id: typeof source.id === 'string' && source.id ? source.id : `restored-${at}-${++entrySequence}`,
    at,
    level,
    message: truncate(message, MAX_MESSAGE_LENGTH),
    source: typeof source.source === 'string' && source.source ? truncate(source.source, 80) : 'APP',
    detail: typeof source.detail === 'string' && source.detail ? truncate(redactSensitiveText(source.detail), MAX_DETAIL_LENGTH) : undefined
  };
}

function readPersistedLogs(): RuntimeLogEntry[] {
  const store = storage();
  if (!store) return [];
  try {
    const raw = store.getItem(RUNTIME_LOG_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map(normalizeEntry).filter((entry): entry is RuntimeLogEntry => !!entry).slice(-RUNTIME_LOG_LIMIT);
  } catch {
    return [];
  }
}

function persistNow() {
  const store = storage();
  if (!store) return;
  try {
    store.setItem(RUNTIME_LOG_STORAGE_KEY, JSON.stringify(entries));
  } catch {
    // 配额紧张时优先保留最近的记录，避免日志反过来阻塞业务。
    try {
      store.setItem(RUNTIME_LOG_STORAGE_KEY, JSON.stringify(entries.slice(-80)));
    } catch {}
  }
}

function schedulePersist() {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    persistNow();
  }, PERSIST_DELAY);
}

function publish() {
  const snapshot = entries.slice();
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {}
  }
}

export function configureRuntimeLogs(options: { capture?: boolean; level?: RuntimeLogLevel } = {}) {
  if (typeof options.capture === 'boolean') captureEnabled = options.capture;
  const nextLevel = normalizeLevel(options.level);
  if (nextLevel) minimumLevel = nextLevel;
}

export function getRuntimeLogSettings() {
  return { capture: captureEnabled, level: minimumLevel };
}

export function getRuntimeLogs(): RuntimeLogEntry[] {
  return entries.slice();
}

export function formatRuntimeLogTimestamp(at: number) {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return '';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function formatRuntimeLogSource(source: string) {
  return source === 'APP' ? 'APP' : `APP · ${source}`;
}

export interface CollapsedRuntimeLogEntry {
  entry: RuntimeLogEntry;
  count: number;
  oldestAt: number;
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

function localDateKey(at: number) {
  const date = new Date(at);
  if (!Number.isFinite(date.getTime())) return 'unknown';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// 合并同一自然日内相邻的重复日志（相同等级、来源、消息与堆栈），保留最新时间戳并记录最早触发时间。
export function collapseAdjacentRuntimeLogs(list: RuntimeLogEntry[]): CollapsedRuntimeLogEntry[] {
  const result: CollapsedRuntimeLogEntry[] = [];
  for (const entry of list) {
    const prev = result[result.length - 1];
    if (
      prev
      && prev.entry.level === entry.level
      && prev.entry.source === entry.source
      && prev.entry.message === entry.message
      && (prev.entry.detail || '') === (entry.detail || '')
      && localDateKey(prev.entry.at) === localDateKey(entry.at)
    ) {
      prev.count += 1;
      prev.oldestAt = Math.min(prev.oldestAt, entry.at);
    } else {
      result.push({ entry, count: 1, oldestAt: entry.at });
    }
  }
  return result;
}

function literalLogQuery(query: string, flags: 'iu' | 'giu') {
  const keyword = query.trim();
  return keyword ? new RegExp(keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags) : null;
}

export function splitHighlightSegments(text: string, query: string): HighlightSegment[] {
  const pattern = literalLogQuery(query, 'giu');
  if (!pattern || !text) return [{ text, match: false }];
  const segments: HighlightSegment[] = [];
  let cursor = 0;
  for (const { 0: matched, index } of text.matchAll(pattern)) {
    if (index > cursor) segments.push({ text: text.slice(cursor, index), match: false });
    segments.push({ text: matched, match: true });
    cursor = index + matched.length;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), match: false });
  return segments.length ? segments : [{ text, match: false }];
}

// 搜索同时覆盖消息、来源、等级与堆栈，方便按错误关键字或模块名定位。
export function matchesRuntimeLogQuery(entry: RuntimeLogEntry, query: string) {
  const pattern = literalLogQuery(query, 'iu');
  if (!pattern) return true;
  const haystack = [entry.message, entry.source, entry.level, entry.detail || '', formatRuntimeLogTimestamp(entry.at)]
    .join('\n');
  return pattern.test(haystack);
}

export function subscribeRuntimeLogs(listener: (entries: RuntimeLogEntry[]) => void) {
  listeners.add(listener);
  listener(entries.slice());
  return () => {
    listeners.delete(listener);
  };
}

export function clearRuntimeLogs() {
  entries = [];
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  persistNow();
  publish();
}

export function logRuntime(
  level: RuntimeLogLevel,
  message: string,
  source = 'APP',
  detail?: string
) {
  if (!captureEnabled || LEVEL_PRIORITY[level] < LEVEL_PRIORITY[minimumLevel]) return;
  appendRuntimeLog(level, message, source, detail);
}

function appendRuntimeLog(level: RuntimeLogLevel, message: string, source: string, detail?: string) {
  const text = typeof message === 'string' ? redactSensitiveText(message.trim()) : '';
  if (!text) return;
  entries.push({
    id: `${Date.now().toString(36)}-${(++entrySequence).toString(36)}`,
    at: Date.now(),
    level,
    message: truncate(text, MAX_MESSAGE_LENGTH),
    source: truncate(source.trim() || 'APP', 80),
    detail: detail ? truncate(redactSensitiveText(detail), MAX_DETAIL_LENGTH) : undefined
  });
  if (entries.length > RUNTIME_LOG_LIMIT) entries.splice(0, entries.length - RUNTIME_LOG_LIMIT);
  schedulePersist();
  publish();
}

// 用户操作属于本机操作记录，不受诊断日志等级筛选影响；总开关关闭时仍停止记录。
export function logRuntimeOperation(message: string, detail?: string) {
  if (!captureEnabled) return;
  appendRuntimeLog('info', `操作：${message}`, 'operation', detail);
}

function formatConsoleValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value instanceof Error) return `${value.name}: ${value.message}`;
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (typeof value === 'object') {
    try {
      const serialized = JSON.stringify(value);
      if (serialized) return truncate(serialized, 800);
    } catch {}
  }
  return String(value);
}

function formatConsoleArgs(args: unknown[]) {
  return truncate(args.map(formatConsoleValue).join(' '), MAX_MESSAGE_LENGTH);
}

function errorDetail(args: unknown[]) {
  const error = args.find((value): value is Error => value instanceof Error);
  return error ? error.stack || `${error.name}: ${error.message}` : undefined;
}

function reportWindowError(event: ErrorEvent) {
  logRuntime('error', event.message || '未捕获的脚本错误', 'window', event.error instanceof Error ? event.error.stack : undefined);
}

function reportUnhandledRejection(event: PromiseRejectionEvent) {
  const reason = event.reason;
  logRuntime('error', `未处理的 Promise 拒绝：${formatConsoleValue(reason)}`, 'promise', reason instanceof Error ? reason.stack : undefined);
}

function reportSecurityPolicyViolation(event: Event) {
  const violation = event as Partial<SecurityPolicyViolationEvent>;
  const directive = violation.effectiveDirective || violation.violatedDirective || 'unknown';
  const blocked = violation.blockedURI || '(inline)';
  const sourceLoc = violation.sourceFile
    ? `${violation.sourceFile}${violation.lineNumber ? `:${violation.lineNumber}` : ''}`
    : undefined;
  logRuntime('error', `CSP 拦截（${directive}）：${blocked}`, 'csp', sourceLoc);
}

function runtimeActionLabel(element: Element) {
  const ariaLabel = element.getAttribute('aria-label')?.trim();
  const title = element.getAttribute('title')?.trim();
  const labelledBy = element.getAttribute('aria-labelledby')
    ?.split(/\s+/)
    .map(id => document.getElementById(id)?.textContent?.trim())
    .filter(Boolean)
    .join(' ');
  const labels = 'labels' in element
    ? Array.from((element as HTMLInputElement).labels || [], label => label.textContent?.trim()).filter(Boolean).join(' ')
    : '';
  const field = element.getAttribute('placeholder') || element.getAttribute('name') || element.id;
  // 用 textContent 兜底：innerText 会强制布局，点击监听里每帧读一次会拖慢书架滚动。
  const text = element.textContent || '';
  return truncate((ariaLabel || title || labelledBy || labels || field || text).replace(/\s+/g, ' ').trim(), 120);
}

function isEditableTarget(target: EventTarget | null) {
  return target instanceof Element && !!target.closest('input, textarea, select, [contenteditable="true"]');
}

function reportUserClick(event: MouseEvent) {
  if (!captureEnabled) return;
  if (!(event.target instanceof Element)) return;
  const action = event.target.closest(
    'button, a[href], [role="button"], [role="menuitem"], [role="switch"], [role="tab"], [role="option"], summary, label, input[type="button"], input[type="submit"], input[type="reset"], input[type="checkbox"], input[type="radio"], input[type="file"]'
  );
  if (action) {
    const label = runtimeActionLabel(action);
    if (label) logRuntimeOperation(`点击「${label}」`);
    return;
  }
  if (event.target.closest('.md-scrim, .reader-back-scrim, .fixed.inset-0')) {
    logRuntimeOperation('点击遮罩关闭浮层');
  }
}

function reportUserChange(event: Event) {
  if (!captureEnabled) return;
  if (!(event.target instanceof Element)) return;
  const label = runtimeActionLabel(event.target);
  if (label) logRuntimeOperation(`修改「${label}」`);
}

function reportUserSubmit(event: SubmitEvent) {
  if (!captureEnabled) return;
  const form = event.target;
  if (!(form instanceof Element)) return;
  const label = runtimeActionLabel(form);
  logRuntimeOperation(label ? `提交「${label}」` : '提交表单');
}

function reportUserDrop(event: DragEvent) {
  if (!captureEnabled) return;
  const target = event.target instanceof Element ? event.target : null;
  const readerShelf = !!target?.closest('.md-shelf-grid, [data-shelf-home], [data-collection-id]');
  logRuntimeOperation(readerShelf ? '拖放书架项目' : '拖放文件');
}

function reportUserShortcut(event: KeyboardEvent) {
  if (!captureEnabled) return;
  if (event.repeat || isEditableTarget(event.target)) return;
  if (['Control', 'Meta', 'Shift', 'Alt'].includes(event.key)) return;
  const isShortcut = event.ctrlKey || event.metaKey || event.altKey || event.key === 'Escape' || event.key === 'F11';
  if (!isShortcut) return;
  logRuntimeOperation(`键盘操作「${event.key}」`);
}

function installUserOperationListeners() {
  // jsdom 测试与纯 Node 环境可能只注入 window 而没有 document，不能假设两者同时存在。
  if (typeof document === 'undefined') return;
  document.addEventListener('click', reportUserClick, true);
  document.addEventListener('change', reportUserChange, true);
  document.addEventListener('submit', reportUserSubmit, true);
  document.addEventListener('drop', reportUserDrop, true);
  if (typeof window !== 'undefined') window.addEventListener('keydown', reportUserShortcut, true);
}

function removeUserOperationListeners() {
  if (typeof document === 'undefined') return;
  document.removeEventListener('click', reportUserClick, true);
  document.removeEventListener('change', reportUserChange, true);
  document.removeEventListener('submit', reportUserSubmit, true);
  document.removeEventListener('drop', reportUserDrop, true);
  if (typeof window !== 'undefined') window.removeEventListener('keydown', reportUserShortcut, true);
}

export function installRuntimeLogCapture() {
  if (captureInstalled) return () => {};
  captureInstalled = true;
  const originalLog = console.log;
  const originalInfo = console.info;
  const originalDebug = console.debug;
  const originalWarn = console.warn;
  const originalError = console.error;

  const captureInfo = (original: typeof console.log) => (...args: unknown[]) => {
    original.apply(console, args);
    logRuntime('info', formatConsoleArgs(args), 'console', errorDetail(args));
  };

  console.log = captureInfo(originalLog);
  console.info = captureInfo(originalInfo);
  console.debug = captureInfo(originalDebug);
  console.warn = (...args: unknown[]) => {
    originalWarn.apply(console, args);
    logRuntime('warning', formatConsoleArgs(args), 'console', errorDetail(args));
  };
  console.error = (...args: unknown[]) => {
    originalError.apply(console, args);
    logRuntime('error', formatConsoleArgs(args), 'console', errorDetail(args));
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('error', reportWindowError);
    window.addEventListener('unhandledrejection', reportUnhandledRejection);
    window.addEventListener('securitypolicyviolation', reportSecurityPolicyViolation);
    installUserOperationListeners();
  }

  return () => {
    console.log = originalLog;
    console.info = originalInfo;
    console.debug = originalDebug;
    console.warn = originalWarn;
    console.error = originalError;
    if (typeof window !== 'undefined') {
      window.removeEventListener('error', reportWindowError);
      window.removeEventListener('unhandledrejection', reportUnhandledRejection);
      window.removeEventListener('securitypolicyviolation', reportSecurityPolicyViolation);
      removeUserOperationListeners();
    }
    captureInstalled = false;
  };
}
