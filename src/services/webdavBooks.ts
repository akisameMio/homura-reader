/* ============================================================================
   HOMURA · WebDAV 远程书籍
   ----------------------------------------------------------------------------
   目录只读；压缩包与 PDF 用严格 HTTP Range 按需读取，不将原文件写入本地。
   凭据只存在当前客户端实例中，不进入书籍元数据或阅读进度。
   ========================================================================== */

import type { RangeSource } from '../types.ts';
import { canUseNativeBridge, invokeNativeCommand, NativeBridgeError, NativeErrorCode } from './nativeRuntime.ts';
import { WebDavClient, WebDavError, needsWebDavHttpApproval, normalizeWebDavUrl, webDavNativeMessage, type WebDavConfig } from './webdav.ts';
import { remoteRangeCache } from './remoteRangeCache.ts';

export interface DavEntry {
  href: string;
  name: string;
  directory: boolean;
  size: number | null;
  etag: string | null;
  lastModified?: number | null;
}
const MAX_RESPONSE = 8 * 1024 * 1024;
const MAX_LOGICAL_READ = 64 * 1024 * 1024;
const AUTO_CHUNK_BYTES = 2 * 1024 * 1024;
const PROPFIND = '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/><d:getcontentlength/><d:getetag/><d:getlastmodified/></d:prop></d:propfind>';

function directoryStatusError(status: number) {
  if (status === 401) return new WebDavError('AUTH', 'WebDAV 认证失败，请检查账号和密码', status);
  if (status === 403) return new WebDavError('AUTH', 'WebDAV 服务器拒绝访问此目录', status);
  if (status === 404) return new WebDavError('HTTP', 'WebDAV 目录不存在，请检查地址', status);
  if (status === 405 || status === 501) return new WebDavError('UNSUPPORTED', '服务器不支持 PROPFIND，请检查 WebDAV 服务地址', status);
  if (status >= 300 && status < 400) return new WebDavError('REDIRECT', 'WebDAV 地址发生重定向，请填写最终文件夹地址', status);
  if (status >= 200 && status < 300) return new WebDavError('INVALID_DATA', '服务器未返回 WebDAV 目录响应', status);
  return new WebDavError('HTTP', 'WebDAV 请求失败，请检查服务器设置后重试', status);
}

function invalid(reason?: string, detail?: Record<string, unknown>) {
  if (reason) console.warn('[HOMURA][webdav-books] 响应校验失败', reason, detail || {});
  return new WebDavError('INVALID_DATA', '远端目录或文件响应无效');
}

function parseContentRange(raw: string | null | undefined) {
  if (!raw) return null;
  const match = raw.trim().match(/^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = match[3] === '*' ? null : Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return null;
  if (total !== null && !Number.isSafeInteger(total)) return null;
  return { start, end, total };
}

export function decodeSafePathSegments(pathname: string): string[] {
  if (!pathname.startsWith('/')) throw invalid();
  const trimmed = pathname.endsWith('/') ? pathname.slice(1, -1) : pathname.slice(1);
  if (!trimmed) return [];
  const segments: string[] = [];
  for (const part of trimmed.split('/')) {
    if (!part) throw invalid();
    let decoded: string;
    try { decoded = decodeURIComponent(part); } catch { throw invalid(); }
    if (decoded === '.' || decoded === '..' || /[\\/\u0000-\u001f\u007f]/.test(decoded) || /%[0-9a-f]{2}/i.test(decoded)) throw invalid();
    segments.push(decoded);
  }
  return segments;
}

function normalizePercentHex(pathname: string): string {
  return pathname.replace(/%[0-9a-f]{2}/gi, match => match.toUpperCase());
}

export function sameDavPath(left: string, right: string): boolean {
  try {
    const a = new URL(left);
    const b = new URL(right);
    if (a.origin !== b.origin) return false;
    const aSegments = decodeSafePathSegments(a.pathname);
    const bSegments = decodeSafePathSegments(b.pathname);
    return aSegments.length === bSegments.length && aSegments.every((part, i) => part === bSegments[i]);
  } catch {
    return false;
  }
}

// 对解码后的段逐一验证，防止编码分隔符、反斜杠和目录穿越绕过根目录限制；
// 按解码后段比对归属，兼容坚果云等 PROPFIND 返回小写百分号或不同转义形式的路径。
export function scopedDavUrl(root: string, href: string, base = root): string {
  const normalizedRoot = normalizeWebDavUrl(root, true);
  let url: URL;
  try { url = new URL(href, base); } catch { throw invalid(); }
  const rootUrl = new URL(normalizedRoot);
  if (url.origin !== rootUrl.origin || url.username || url.password || url.search || url.hash
    || url.href.length > 4096) throw invalid();
  const rootSegments = decodeSafePathSegments(rootUrl.pathname);
  const urlSegments = decodeSafePathSegments(url.pathname);
  if (urlSegments.length < rootSegments.length
    || !rootSegments.every((part, i) => urlSegments[i] === part)) throw invalid();
  url.pathname = normalizePercentHex(url.pathname);
  return url.href;
}

export function parseDavDirectory(xml: string, root: string, directory: string): DavEntry[] {
  if (new TextEncoder().encode(xml).length > MAX_RESPONSE || /<!DOCTYPE|<!ENTITY/i.test(xml)) throw invalid();
  const doc = new DOMParser().parseFromString(xml.replace(/^[\uFEFF\s]+/, ''), 'application/xml');
  if (doc.querySelector('parsererror') || doc.documentElement.namespaceURI !== 'DAV:' || doc.documentElement.localName !== 'multistatus') throw invalid();
  const children = (el: Element, name: string) => Array.from(el.children).filter(child => child.namespaceURI === 'DAV:' && child.localName === name);
  const text = (el: Element, name: string) => children(el, name)[0]?.textContent?.trim() || '';
  const current = scopedDavUrl(root, directory);
  const currentUrl = new URL(current);
  const currentSegments = decodeSafePathSegments(currentUrl.pathname);
  const responses = children(doc.documentElement, 'response');
  if (responses.length > 20_001) throw new WebDavError('LIMIT_EXCEEDED', '远端目录条目过多');
  const entries = new Map<string, DavEntry>();
  for (const response of responses) {
    const raw = text(response, 'href');
    if (!raw) continue;
    let href: string;
    try { href = scopedDavUrl(root, raw, current); } catch { continue; }
    const url = new URL(href);
    const urlSegments = decodeSafePathSegments(url.pathname);
    if (urlSegments.length === currentSegments.length && currentSegments.every((part, i) => urlSegments[i] === part)) {
      const denied = /^HTTP\/\S+ ([45]\d\d)(?:\s|$)/.exec(text(response, 'status'));
      if (denied) throw directoryStatusError(Number(denied[1]));
      continue;
    }
    if (urlSegments.length !== currentSegments.length + 1
      || !currentSegments.every((part, i) => urlSegments[i] === part)) continue;
    const props = children(response, 'propstat').filter(stat => /^HTTP\/\S+ 2\d\d(?:\s|$)/.test(text(stat, 'status'))).flatMap(stat => children(stat, 'prop'));
    const resource = props.flatMap(prop => children(prop, 'resourcetype'));
    if (!resource.length) continue;
    const directory = resource.some(type => children(type, 'collection').length > 0);
    if (directory && !href.endsWith('/')) href += '/';
    const name = urlSegments[currentSegments.length];
    if (name.startsWith('.') || name === '__MACOSX') continue;
    if (!directory && !/\.(epub|cbz|zip|pdf|txt|md|mobi|prc|azw|azw3|kf8)$/i.test(name)) continue;
    const rawSize = props.map(prop => text(prop, 'getcontentlength')).find(Boolean) || '';
    const size = /^\d+$/.test(rawSize) && Number.isSafeInteger(Number(rawSize)) ? Number(rawSize) : null;
    const rawModified = props.map(prop => text(prop, 'getlastmodified')).find(Boolean) || '';
    const parsedModified = rawModified ? Date.parse(rawModified) : NaN;
    const lastModified = Number.isFinite(parsedModified) ? parsedModified : null;
    entries.set(href, { href, name, directory, size, etag: props.map(prop => text(prop, 'getetag')).find(Boolean) || null, lastModified });
  }
  return [...entries.values()].sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name, undefined, { numeric: true }));
}

interface ReadResponse {
  status: number;
  body: Uint8Array;
  contentRange: string | null;
  etag: string | null;
  lastModified: string | null;
  retryAfter?: string | null;
}

const MAX_CONCURRENT_PER_ORIGIN = 3;
const MIN_REQUEST_INTERVAL_MS = 80;
const RETRY_DELAYS_MS = [1000, 2200, 4500];
const MIN_RETRY_AFTER_MS = 250;
const MAX_RETRY_AFTER_MS = 15_000;

export function parseRetryAfterMs(raw: string | null | undefined, now = Date.now()): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds)) return null;
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, seconds * 1000));
  }
  const timestamp = Date.parse(trimmed);
  if (!Number.isFinite(timestamp)) return null;
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(MIN_RETRY_AFTER_MS, timestamp - now));
}

interface OriginQueueState {
  active: number;
  lastDispatchAt: number;
  cooldownUntil: number;
  waiters: Array<() => void>;
  cleanupTimer?: ReturnType<typeof setTimeout>;
}

const originQueues = new Map<string, OriginQueueState>();

function getOriginQueue(origin: string): OriginQueueState {
  let state = originQueues.get(origin);
  if (!state) {
    state = { active: 0, lastDispatchAt: 0, cooldownUntil: 0, waiters: [] };
    originQueues.set(origin, state);
  }
  return state;
}

function isLoopbackOrigin(origin: string) {
  try {
    const host = new URL(origin).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  } catch {
    return false;
  }
}

function releaseIdleOrigin(origin: string, state: OriginQueueState, interval: number) {
  clearTimeout(state.cleanupTimer);
  if (state.active || state.waiters.length) return;
  const remaining = Math.max(state.cooldownUntil, state.lastDispatchAt + interval) - Date.now();
  if (remaining > 0) {
    state.cleanupTimer = setTimeout(() => releaseIdleOrigin(origin, state, interval), remaining);
  } else if (originQueues.get(origin) === state) {
    originQueues.delete(origin);
  }
}

function sleepAbortable(ms: number, signal: AbortSignal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(new WebDavError('CANCELLED', '远程读取已取消'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new WebDavError('CANCELLED', '远程读取已取消'));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

async function acquireOriginSlot(origin: string, signal: AbortSignal): Promise<() => void> {
  const minInterval = isLoopbackOrigin(origin) ? 0 : MIN_REQUEST_INTERVAL_MS;
  while (true) {
    if (signal.aborted) throw new WebDavError('CANCELLED', '远程读取已取消');
    const state = getOriginQueue(origin);
    if (state.active >= MAX_CONCURRENT_PER_ORIGIN) {
      await new Promise<void>((resolve, reject) => {
        const wake = () => {
          signal.removeEventListener('abort', onAbort);
          resolve();
        };
        const onAbort = () => {
          const index = state.waiters.indexOf(wake);
          if (index >= 0) state.waiters.splice(index, 1);
          reject(new WebDavError('CANCELLED', '远程读取已取消'));
        };
        state.waiters.push(wake);
        signal.addEventListener('abort', onAbort, { once: true });
      });
      continue;
    }
    const now = Date.now();
    const waitUntil = Math.max(state.cooldownUntil, state.lastDispatchAt + minInterval);
    if (waitUntil > now) {
      await sleepAbortable(waitUntil - now, signal);
      continue;
    }
    state.active++;
    state.lastDispatchAt = Date.now();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      state.active = Math.max(0, state.active - 1);
      const next = state.waiters.shift();
      if (next) next();
      releaseIdleOrigin(origin, state, minInterval);
    };
  }
}

function recordOriginCooldown(origin: string, delayMs: number) {
  const state = getOriginQueue(origin);
  state.cooldownUntil = Math.max(state.cooldownUntil, Date.now() + delayMs);
}

export function resetWebDavRateLimiter() {
  for (const state of originQueues.values()) clearTimeout(state.cleanupTimer);
  originQueues.clear();
}

export class WebDavBooksClient {
  readonly root: string;
  private origin: string;
  private config: WebDavConfig;
  private controller = new AbortController();

  constructor(config: WebDavConfig) {
    // 复用同步客户端的地址和凭据校验，连接授权由原生命令核对。
    new WebDavClient(config);
    this.root = normalizeWebDavUrl(config.url, canUseNativeBridge());
    this.origin = new URL(this.root).origin;
    this.config = { ...config, url: this.root };
  }

  close() { this.controller.abort(); this.config.password = ''; }

  private async request(href: string, method: 'PROPFIND' | 'GET', range: string | null = null, validator: string | null = null, modified: string | null = null): Promise<ReadResponse> {
    if (this.controller.signal.aborted) throw new WebDavError('CANCELLED', '远程读取已取消');
    const url = scopedDavUrl(this.root, href);
    for (let attempt = 0; ; attempt++) {
      const release = await acquireOriginSlot(this.origin, this.controller.signal);
      let result: ReadResponse;
      let timedOut = false;
      try {
        if (canUseNativeBridge()) {
          const response = await invokeNativeCommand(null, 'webdav_read', {
            root: this.root, url, username: this.config.username, password: this.config.password,
            method, range, validator, modified
          }) as { status: number; body: string; contentRange: string | null; etag: string | null; lastModified: string | null; retryAfter?: string | null };
          const binary = atob(response.body);
          result = { ...response, body: Uint8Array.from(binary, char => char.charCodeAt(0)) };
        } else {
          if (needsWebDavHttpApproval(this.root)) throw new WebDavError('INVALID_CONFIG', '局域网 HTTP 仅在原生应用中可用');
          const controller = new AbortController();
          const abort = () => controller.abort();
          this.controller.signal.addEventListener('abort', abort, { once: true });
          const timer = setTimeout(() => { timedOut = true; abort(); }, 30_000);
          try {
            const headers: Record<string, string> = {};
            if (this.config.username || this.config.password) {
              const bytes = new TextEncoder().encode(`${this.config.username}:${this.config.password}`);
              headers.Authorization = `Basic ${btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join(''))}`;
            }
            if (method === 'PROPFIND') { headers.Depth = '1'; headers['Content-Type'] = 'application/xml; charset=utf-8'; }
            if (range) headers.Range = range;
            if (validator) headers['If-Match'] = validator;
            else if (modified) headers['If-Unmodified-Since'] = modified;
            const response = await fetch(url, { method, headers, body: method === 'PROPFIND' ? PROPFIND : null,
              signal: controller.signal, redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer' });
            // Range 不可用时立即停止，绝不悄悄接收整本书。
            if (range && response.status === 200) { await response.body?.cancel(); throw new WebDavError('UNSUPPORTED', '服务器不支持按需读取（HTTP Range）'); }
            const readBody = response.status === (method === 'PROPFIND' ? 207 : 206);
            if (!readBody) await response.body?.cancel();
            if (readBody && Number(response.headers.get('content-length')) > MAX_RESPONSE) { await response.body?.cancel(); throw new WebDavError('LIMIT_EXCEEDED', '单次远程读取超过 8 MiB 上限'); }
            const chunks: Uint8Array[] = [];
            let length = 0;
            const reader = readBody ? response.body?.getReader() : null;
            if (reader) try {
              while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                length += value.byteLength;
                if (length > MAX_RESPONSE) { await reader.cancel(); throw new WebDavError('LIMIT_EXCEEDED', '单次远程读取超过 8 MiB 上限'); }
                chunks.push(value);
              }
            } finally { reader.releaseLock(); }
            const body = new Uint8Array(length);
            let offset = 0;
            for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.length; }
            result = {
              status: response.status,
              body,
              contentRange: response.headers.get('content-range'),
              etag: response.headers.get('etag'),
              lastModified: response.headers.get('last-modified'),
              retryAfter: response.headers.get('retry-after')
            };
          } finally {
            clearTimeout(timer);
            this.controller.signal.removeEventListener('abort', abort);
          }
        }
      } catch (error) {
        release();
        if (error instanceof WebDavError) throw error;
        if (this.controller.signal.aborted) throw new WebDavError('CANCELLED', '远程读取已取消');
        if (error instanceof NativeBridgeError) {
          if (error.code === NativeErrorCode.LIMIT_EXCEEDED) throw new WebDavError('LIMIT_EXCEEDED', '单次远程读取超过 8 MiB 上限');
          const message = webDavNativeMessage(error) ?? '无法连接 WebDAV 服务器，请检查网络和服务地址';
          throw new WebDavError('NETWORK', message);
        }
        if (timedOut) throw new WebDavError('NETWORK', 'WebDAV 连接或响应超时');
        throw new WebDavError('NETWORK', '无法读取 WebDAV，请检查网络、地址和跨域配置');
      }
      if (result.status === 429 || result.status === 503) {
        const headerDelay = parseRetryAfterMs(result.retryAfter);
        const fallbackDelay = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)] + Math.floor(Math.random() * 220);
        const delayMs = headerDelay ?? fallbackDelay;
        recordOriginCooldown(this.origin, delayMs);
        release();
        if (this.controller.signal.aborted) throw new WebDavError('CANCELLED', '远程读取已取消');
        if (attempt < RETRY_DELAYS_MS.length) {
          await sleepAbortable(delayMs, this.controller.signal);
          continue;
        }
        const message = result.status === 503 ? 'WebDAV 服务暂不可用，请稍后重试' : '服务器请求过于频繁，请稍后再试';
        throw new WebDavError('RATE_LIMITED', message, result.status);
      }
      release();
      if (this.controller.signal.aborted) throw new WebDavError('CANCELLED', '远程读取已取消');
      if (method === 'PROPFIND') return result;
      if (result.status === 401 || result.status === 403) throw new WebDavError('AUTH', 'WebDAV 认证失败或没有访问权限');
      if (result.status === 412) throw new WebDavError('CHANGED', '远端书籍已变化，请重新打开');
      if (range && result.status === 200) throw new WebDavError('UNSUPPORTED', '服务器不支持按需读取（HTTP Range）');
      if (result.status < 200 || result.status >= 300) throw new WebDavError('HTTP', '远端读取失败，请检查文件是否存在及访问权限');
      return result;
    }
  }

  async list(directory = this.root): Promise<DavEntry[]> {
    const url = scopedDavUrl(this.root, directory);
    if (!url.endsWith('/')) throw invalid('list_url_not_dir');
    const response = await this.request(url, 'PROPFIND');
    if (response.status !== 207) throw directoryStatusError(response.status);
    let xml: string;
    try {
      xml = new TextDecoder('utf-8', { fatal: true }).decode(response.body);
    } catch {
      throw invalid('list_invalid_utf8');
    }
    return parseDavDirectory(xml, this.root, url);
  }

  async open(entry: DavEntry, options: { cacheBookId?: string } = {}): Promise<RangeSource> {
    if (entry.directory) throw invalid('open_directory');
    const probe = await this.request(entry.href, 'GET', 'bytes=0-0');
    const parsedRange = parseContentRange(probe.contentRange);
    const rangeValid = parsedRange?.start === 0 && parsedRange.end === 0;
    const fallbackSize = typeof entry.size === 'number' && Number.isSafeInteger(entry.size) ? entry.size : 0;
    const size = parsedRange?.total ?? fallbackSize;
    if (probe.status !== 206 || !rangeValid || !Number.isSafeInteger(size) || size < 1 || size > 16 * 1024 ** 3 || probe.body.length !== 1) {
      throw invalid('open_probe_invalid', {
        status: probe.status,
        contentRange: probe.contentRange,
        bodyLength: probe.body.length,
        entrySize: entry.size
      });
    }
    const probeEtag = probe.etag ? probe.etag.trim() : null;
    const etag = probeEtag && /^"[^"\r\n]*"$/.test(probeEtag) ? probeEtag : null;
    const modified = probe.lastModified && Number.isFinite(Date.parse(probe.lastModified)) ? probe.lastModified : null;
    // 部分服务器（如坚果云）返回未加引号的版本标识，在每次下载分块时核对原值以防文件变化。
    const bareEtag = !etag && probeEtag && probeEtag.length <= 1024 && probeEtag !== '*'
      && !probeEtag.startsWith('W/') && !probeEtag.startsWith('w/')
      && /^[A-Za-z0-9._:=+\/-]+$/.test(probeEtag)
      ? probeEtag : null;
    const cacheTag = etag ?? bareEtag;
    const cacheBookId = cacheTag ? options.cacheBookId : undefined;
    const cacheVersion = `${size}:${cacheTag}`;
    const signal = this.controller.signal;
    const readSingle = async (start: number, end: number): Promise<Uint8Array> => {
      if (signal.aborted) throw new WebDavError('CANCELLED', '远程读取已取消');
      if (cacheBookId) {
        const cached = await remoteRangeCache.get(cacheBookId, cacheVersion, start, end);
        if (signal.aborted) throw new WebDavError('CANCELLED', '远程读取已取消');
        if (cached) return cached;
      }
      const response = await this.request(entry.href, 'GET', `bytes=${start}-${end - 1}`, etag, modified);
      const parsed = parseContentRange(response.contentRange);
      const rangeOk = parsed?.start === start && parsed.end === end - 1
        && (parsed.total === null || parsed.total === size);
      const responseEtag = response.etag ? response.etag.trim() : null;
      const versionChanged = etag ? responseEtag && responseEtag !== etag : bareEtag && responseEtag !== bareEtag;
      if (response.status !== 206 || !rangeOk || response.body.length !== end - start || versionChanged) {
        console.warn('[HOMURA][webdav-books] 分块响应校验失败', {
          status: response.status,
          contentRange: response.contentRange,
          expected: `bytes ${start}-${end - 1}/${size}`,
          bodyLength: response.body.length
        });
        throw new WebDavError('CHANGED', '远端书籍已变化，请重新打开');
      }
      if (cacheBookId) {
        void remoteRangeCache.put(cacheBookId, cacheVersion, start, end, response.body);
      }
      return response.body;
    };
    return {
      size,
      get closed() { return signal.aborted; },
      read: async (start, end) => {
        if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start || end > size || end - start > MAX_LOGICAL_READ) {
          throw invalid('read_bounds_invalid', { start, end, size });
        }
        const length = end - start;
        if (length <= MAX_RESPONSE) {
          return readSingle(start, end);
        }
        // 单次逻辑读取超出 8 MiB HTTP Range 上限时自动拆分为 2 MiB 缓存分片拼接，不突破原生命令安全限额。
        const merged = new Uint8Array(length);
        for (let offset = 0; offset < length; offset += AUTO_CHUNK_BYTES) {
          const partLength = Math.min(AUTO_CHUNK_BYTES, length - offset);
          const part = await readSingle(start + offset, start + offset + partLength);
          merged.set(part, offset);
        }
        return merged;
      }
    };
  }
}
