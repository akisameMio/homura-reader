/* ============================================================================
   HOMURA · Storybook 软件更新与日志 Fixtures
   ========================================================================== */

import type { NormalizedRelease } from '../../src/services/updates.ts';

export const MOCK_CURRENT_VERSION = '2.4.0';
export const MOCK_NEXT_VERSION = '2.5.0';
export const MOCK_TOTAL_BYTES = 48_600_000;

export const MOCK_PACKAGE_INFO = {
  label: 'macOS (Universal)',
  note: 'dmg 安装包（演示数据）',
  asset: {
    name: 'HOMURA_2.5.0_universal.dmg',
    url: 'https://github.com/Leon-Ning-san/HomuraReader/releases',
    browser_download_url: 'https://github.com/Leon-Ning-san/HomuraReader/releases',
    size: MOCK_TOTAL_BYTES,
    downloadCount: 1280
  }
};

export type MockRelease = NormalizedRelease & { id: string };

export function createMockReleases(): MockRelease[] {
  return [
    {
      id: 'sb-release-250',
      version: MOCK_NEXT_VERSION,
      tag: `v${MOCK_NEXT_VERSION}`,
      title: `HOMURA v${MOCK_NEXT_VERSION}`,
      publishedAt: '2026-12-20T10:00:00Z',
      dateLabel: '2026-12-20',
      htmlUrl: 'https://github.com/Leon-Ning-san/HomuraReader/releases',
      notes: {
        intro: '新增应用内全局 Toast 提示系统与独立 Storybook 组件工作台。',
        itemCount: 5,
        groups: [
          {
            title: '新增',
            items: [
              '新增全局 Toast 提示系统，支持 Top Layer 置顶与堆叠去重',
              '新增 Storybook 组件工作台，支持多轴主题与无障碍巡检'
            ]
          },
          {
            title: '改进',
            items: [
              '统一书架、详情页、设置页与阅读器的操作反馈样式',
              '优化 WebDAV 后台自动同步的静默提醒策略'
            ]
          },
          {
            title: '修复',
            items: ['修复编辑作品信息失败时错误提示被弹窗遮挡的问题']
          }
        ]
      },
      assets: [MOCK_PACKAGE_INFO.asset]
    },
    {
      id: 'sb-release-240',
      version: MOCK_CURRENT_VERSION,
      tag: `v${MOCK_CURRENT_VERSION}`,
      title: `HOMURA v${MOCK_CURRENT_VERSION}`,
      publishedAt: '2026-12-10T10:00:00Z',
      dateLabel: '2026-12-10',
      htmlUrl: 'https://github.com/Leon-Ning-san/HomuraReader/releases',
      notes: {
        intro: '常规稳定性维护与阅读排版体验打磨。',
        itemCount: 2,
        groups: [
          {
            title: '改进',
            items: ['优化大型 EPUB 漫画的封面生成速度与内存占用']
          },
          {
            title: '修复',
            items: ['修复部分竖排轻小说章节跳转后的页码回显误差']
          }
        ]
      },
      assets: [MOCK_PACKAGE_INFO.asset]
    }
  ];
}

export function createEmptyNotesRelease(): MockRelease {
  return {
    id: 'sb-release-empty',
    version: MOCK_NEXT_VERSION,
    tag: `v${MOCK_NEXT_VERSION}`,
    title: `HOMURA v${MOCK_NEXT_VERSION}`,
    publishedAt: '2026-12-20T10:00:00Z',
    dateLabel: '2026-12-20',
    htmlUrl: 'https://github.com/Leon-Ning-san/HomuraReader/releases',
    notes: { intro: '', itemCount: 0, groups: [] },
    assets: [MOCK_PACKAGE_INFO.asset]
  };
}

export function createUpdateDownloadState(progress: number) {
  const clamped = Math.max(0, Math.min(100, Math.round(progress)));
  return {
    progress: clamped,
    downloadedBytes: Math.round((MOCK_TOTAL_BYTES * clamped) / 100),
    totalBytes: MOCK_TOTAL_BYTES,
    fileName: MOCK_PACKAGE_INFO.asset.name,
    path: '/Users/demo/Downloads/HOMURA_2.5.0_universal.dmg',
    size: MOCK_TOTAL_BYTES,
    version: MOCK_NEXT_VERSION,
    packageLabel: MOCK_PACKAGE_INFO.label,
    platform: 'macos'
  };
}

export const MOCK_CHECK_ERROR = { message: '网络连接超时，请检查代理或稍后重试' };
export const MOCK_DOWNLOAD_ERROR = { message: '下载连接中断，已保留当前界面状态' };
