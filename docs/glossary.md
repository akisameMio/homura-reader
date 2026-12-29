# HOMURA 领域词汇表（Glossary）

本词汇表定义项目核心存储与导入链路的标准中文表述及对应的规范英文命名（代码符号与模块路径），以消除跨模块、文档和协作过程中的命名歧义。

---

## 核心概念

| 中文表述 | 规范英文命名 | 代码位置 / 类型 | 定义 |
| --- | --- | --- | --- |
| 书籍来源 | **Book Source** | [`BookSource`](../src/types.ts) | 描述一本书原始载体与存储位置的描述符，统一覆盖 AppData 原生路径（`nativePath`）、原位置引用（`nativeReference`）、`FileSystemFileHandle`（`handle`）、OPFS（`opfsPath`）、IndexedDB 内嵌副本（`blob`）、WebDAV 远端引用（`kind: 'webdav'`）及托管小说存档（`kind: 'managed'`）。 |
| 书籍来源打开器 | **Book Source Opener** | [`bookSourceOpen.ts`](../src/services/bookSourceOpen.ts) | 按统一降级链把任意 Book Source 按调用意图（阅读、导入、校验、详情预览、远程范围读取）打开为可消费会话（`Book` / `EpubArchive`）的唯一入口模块，并强制执行安全限额不回退等边界策略。 |
| 导入流水线 | **Import Pipeline** | [`importPipeline.ts`](../src/services/importPipeline.ts) | 不依赖 Vue / Pinia 的无头导入执行引擎，负责任务独占并发控制、内存与批次限额调度以及事务性暂存与失败回滚。 |
| 书库仓储 | **Book Repository** | [`bookRepository.ts`](../src/services/bookRepository.ts) | 负责书目元数据裁剪、导入来源暂存与落盘、冷启动恢复、删除/清空、重连源文件、保留智能存档、未用原生授权回收以及书库生命周期失效广播（`onBookLifecycle`）的唯一领域仓储入口。 |
| 详情页外壳 | **Detail Surface** | [`useDetailSurface.ts`](../src/composables/useDetailSurface.ts) | 统一管理书本与系列详情页的容器形变、封面飞行同步、封面保活、浏览器历史栈（含 600ms 兜底）、Android 预见式返回四阶段以及滚动锁定与卸载清理的共享组合式控制器。 |
