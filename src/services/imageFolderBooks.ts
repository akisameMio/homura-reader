/* ============================================================================
   HOMURA · 图片文件夹分组
   ----------------------------------------------------------------------------
   过滤 macOS 资源分叉 / 元数据垃圾文件，并将散装图片按所在目录分组生成漫画书。
   ========================================================================== */

/** 散装图片文件（File 及导入链路附加的相对路径字段） */
export interface ImageFolderInputFile extends Blob {
  name: string;
  webkitRelativePath?: string;
  customRelativePath?: string;
}

// macOS 打包/压缩留下的元数据目录，里面的 “图片” 不是真正的页面。
// 拖拽目录、文件夹句柄和旧存档都从这里进，必须在分组前统一滤掉。
export function isJunkImagePath(path: unknown) {
  return String(path || '')
    .split(/[\\/]/)
    .some(segment => segment === '__MACOSX' || segment === '.DS_Store' || segment.startsWith('._'));
}

// 把散装图片按所在文件夹分组，每组生成一本书
export function buildImageFolderBooks(imgFiles: ImageFolderInputFile[]) {
  if (!imgFiles || imgFiles.length === 0) return [];
  const folderGroups = new Map<string, { folderName: string; files: ImageFolderInputFile[] }>();
  imgFiles.forEach((f) => {
    const rel = f.customRelativePath || f.webkitRelativePath || '';
    if (isJunkImagePath(rel)) return;
    const parts = rel.split('/').filter(Boolean);
    let groupName = '本地漫画图集';
    if (parts.length >= 2) {
      groupName = parts[parts.length - 2];
    } else if (imgFiles.length === 1) {
      groupName = f.name.replace(/\.[^.]+$/, '');
    }
    const folderPath = parts.length >= 2 ? parts.slice(0, -1).join('/') : groupName;
    if (!folderGroups.has(folderPath)) folderGroups.set(folderPath, { folderName: groupName, files: [] });
    folderGroups.get(folderPath)!.files.push(f);
  });

  return [...folderGroups.values()].map(({ folderName, files: groupImgs }) => {
    groupImgs.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }));
    const coverBlob = typeof Blob !== 'undefined' && groupImgs[0] instanceof Blob
      ? groupImgs[0]
      : null;
    const firstCoverUrl = coverBlob ? URL.createObjectURL(coverBlob) : null;
    const pageItems = groupImgs.map((fileObj, idx) => ({
      file: fileObj,
      url: idx === 0 ? firstCoverUrl : null
    }));
    return {
      folderName,
      files: groupImgs,
      book: {
        id: 'img_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
        type: 'manga',
        format: 'images',
        title: folderName,
        cover: firstCoverUrl,
        coverBlob,
        pageItems: pageItems,
        pageCount: pageItems.length
      }
    };
  });
}
