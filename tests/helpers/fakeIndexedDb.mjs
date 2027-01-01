/* ============================================================================
   HOMURA · 共享的 IndexedDB 测试替身
   ----------------------------------------------------------------------------
   供 readingStats / smartStorage 等单测复用，尽量贴近真实 IDB 行为：
   - 版本升级：请求版本大于当前版本时触发 onupgradeneeded（带升级事务），
     由被测代码自行 createObjectStore / createIndex；
   - 对象仓库与索引：keyPath、byDateKey 这类索引、get / getAll / put / delete /
     clear / openCursor；
   - 事务：请求异步执行、oncomplete 等到最后一个请求结束、支持 abort 与错误传播；
   - 可注入故障：failFirstTransaction 模拟连接失效（InvalidStateError）。
   ========================================================================== */

/**
 * 创建 fake indexedDB 工厂。返回对象同时暴露开箱即用的 IDBFactory（open）
 * 与测试检查用的统计字段（stores / operations / transactions / 计数器）。
 *
 * @param {object} [options]
 * @param {number} [options.version] 数据库当前版本，默认 0（首次 open 即升级）
 * @param {Record<string, object | Array>} [options.stores] 预置仓库：
 *   `{ [name]: { keyPath?, indexes?: { [indexName]: field }, records?: object[] } }`，
 *   也兼容 `[key, value]` 键值对数组或记录数组。
 * @param {'InvalidStateError' | Error | null} [options.failFirstTransaction]
 *   首个普通事务同步抛错，用于模拟连接失效。
 */
export function createFakeIndexedDB(options = {}) {
  const { version: initialVersion = 0, stores: initialStores = {}, failFirstTransaction = null } = options;

  const stores = new Map();
  const meta = new Map();

  function initStore(name, keyPath, records, indexes) {
    const data = new Map();
    for (const record of records) data.set(record[keyPath], structuredClone(record));
    const indexMap = new Map();
    for (const [indexName, field] of Object.entries(indexes)) {
      indexMap.set(indexName, { keyPath: field, unique: false });
    }
    stores.set(name, data);
    meta.set(name, { keyPath, indexes: indexMap });
    return data;
  }

  for (const [name, config] of Object.entries(initialStores)) {
    let normalized;
    if (Array.isArray(config)) {
      // 兼容 [key, value] 键值对数组（smartStorage 旧夹具写法）与纯记录数组
      const records = config.length > 0 && Array.isArray(config[0]) ? config.map(pair => pair[1]) : config;
      normalized = { records };
    } else {
      normalized = config;
    }
    initStore(name, normalized.keyPath ?? 'bookId', normalized.records ?? [], normalized.indexes ?? {});
  }

  const operations = [];
  const transactions = [];
  let version = initialVersion;
  let openCount = 0;
  let closeCount = 0;
  let upgradeEvents = 0;
  let lastRequestedVersion = initialVersion;
  let transactionCount = 0;

  function upgradeHandle(name) {
    return {
      indexNames: { contains: idx => meta.get(name).indexes.has(idx) },
      createIndex(indexName, field, opts = {}) {
        meta.get(name).indexes.set(indexName, { keyPath: field, unique: Boolean(opts.unique) });
      }
    };
  }

  function createTransaction(storeNames, mode) {
    let pending = 1;
    let completed = false;
    let aborted = false;
    const tx = {
      error: null,
      oncomplete: null,
      onerror: null,
      onabort: null,
      abort() {
        if (aborted) return;
        aborted = true;
        queueMicrotask(() => tx.onabort?.());
      },
      objectStore(name) {
        if (!stores.has(name)) {
          throw new DOMException(`对象仓库不存在：${name}`, 'NotFoundError');
        }
        if (mode !== 'versionchange' && !storeNames.includes(name)) {
          throw new DOMException(`对象仓库未包含在当前事务中：${name}`, 'NotFoundError');
        }
        const data = stores.get(name);
        const storeMeta = meta.get(name);
        return {
          ...upgradeHandle(name),
          get(key) {
            operations.push({ store: name, operation: 'get', value: key });
            return schedule(() => {
              const value = data.get(key);
              return value === undefined ? undefined : structuredClone(value);
            });
          },
          getAll() {
            operations.push({ store: name, operation: 'getAll' });
            return schedule(() => [...data.values()].map(value => structuredClone(value)));
          },
          put(value) {
            const key = value[storeMeta.keyPath];
            operations.push({ store: name, operation: 'put', value: key });
            return schedule(() => {
              if (mode !== 'readonly') data.set(key, structuredClone(value));
              return key;
            });
          },
          delete(key) {
            operations.push({ store: name, operation: 'delete', value: key });
            return schedule(() => {
              if (mode !== 'readonly') data.delete(key);
            });
          },
          clear() {
            operations.push({ store: name, operation: 'clear' });
            return schedule(() => {
              if (mode !== 'readonly') data.clear();
            });
          },
          openCursor() {
            operations.push({ store: name, operation: 'openCursor' });
            pending += 1;
            const request = { result: null, error: null, onsuccess: null, onerror: null };
            const entries = [...data.entries()].map(([key, value]) => [key, structuredClone(value)]);
            let index = 0;
            const advance = () => {
              if (aborted) {
                pending -= 1;
                return;
              }
              if (index >= entries.length) {
                request.result = null;
                request.onsuccess?.();
                pending -= 1;
                maybeComplete();
                return;
              }
              const [key, value] = entries[index++];
              request.result = {
                key,
                value,
                continue: () => queueMicrotask(advance)
              };
              request.onsuccess?.();
            };
            queueMicrotask(advance);
            return request;
          },
          index(indexName) {
            const indexInfo = storeMeta.indexes.get(indexName);
            if (!indexInfo) {
              throw new DOMException(`索引不存在：${indexName}`, 'NotFoundError');
            }
            return {
              getAll(query) {
                operations.push({ store: name, operation: 'index.getAll', index: indexName, value: query });
                return schedule(() => {
                  return [...data.values()]
                    .filter(value => query === undefined || value[indexInfo.keyPath] === query)
                    .map(value => structuredClone(value));
                });
              }
            };
          }
        };
      }
    };
    const maybeComplete = () => {
      if (completed || aborted || pending !== 0) return;
      completed = true;
      queueMicrotask(() => {
        if (!aborted) tx.oncomplete?.();
      });
    };
    const schedule = operation => {
      pending += 1;
      const request = { result: undefined, error: null, onsuccess: null, onerror: null };
      queueMicrotask(() => {
        if (aborted) {
          pending -= 1;
          return;
        }
        try {
          request.result = operation();
          request.onsuccess?.();
        } catch (error) {
          request.error = error;
          tx.error = error;
          request.onerror?.();
          tx.onerror?.();
        } finally {
          pending -= 1;
          maybeComplete();
        }
      });
      return request;
    };
    // 事务创建即视为有 1 个挂起任务，避免同步无请求时 oncomplete 过早触发
    queueMicrotask(() => {
      pending -= 1;
      maybeComplete();
    });
    return tx;
  }

  const database = {
    objectStoreNames: {
      contains: name => stores.has(name),
      get length() {
        return stores.size;
      }
    },
    onversionchange: null,
    onclose: null,
    close() {
      closeCount += 1;
    },
    createObjectStore(name, { keyPath = 'bookId' } = {}) {
      initStore(name, keyPath, [], {});
      return upgradeHandle(name);
    },
    transaction(names, mode = 'readonly') {
      transactionCount += 1;
      if (transactionCount === 1 && failFirstTransaction) {
        if (typeof failFirstTransaction === 'string') {
          throw new DOMException('The database connection is closing.', failFirstTransaction);
        }
        throw failFirstTransaction;
      }
      const storeNames = Array.isArray(names) ? names : [names];
      for (const name of storeNames) {
        if (!stores.has(name)) {
          throw new DOMException(`对象仓库不存在：${name}`, 'NotFoundError');
        }
      }
      transactions.push({ stores: [...storeNames], mode });
      return createTransaction(storeNames, mode);
    }
  };

  return {
    stores,
    operations,
    transactions,
    get version() {
      return version;
    },
    get openCount() {
      return openCount;
    },
    get closeCount() {
      return closeCount;
    },
    get upgradeEvents() {
      return upgradeEvents;
    },
    get lastRequestedVersion() {
      return lastRequestedVersion;
    },
    open(_name, requestedVersion) {
      openCount += 1;
      lastRequestedVersion = typeof requestedVersion === 'number' ? requestedVersion : version;
      const request = {
        result: database,
        error: null,
        transaction: null,
        onupgradeneeded: null,
        onsuccess: null,
        onerror: null,
        onblocked: null
      };
      queueMicrotask(() => {
        if (typeof requestedVersion === 'number' && requestedVersion > version) {
          const oldVersion = version;
          version = requestedVersion;
          upgradeEvents += 1;
          request.transaction = createTransaction([], 'versionchange');
          request.onupgradeneeded?.({ oldVersion, newVersion: requestedVersion });
        }
        request.onsuccess?.();
      });
      return request;
    }
  };
}
