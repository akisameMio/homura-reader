/* ============================================================================
   HOMURA · 目录树构建与扁平可见行引擎
   ----------------------------------------------------------------------------
   将 PDF / CHM / EPUB / 小说章节列表统一转换为树状结构，并按折叠状态拍平为
   带轨道掩码（rails）的可见行数组，原生兼容固定行高虚拟滚动与 YouTube 风格
   圆弧分支连线 + 「展开 X 节」折叠行。
   ========================================================================== */

export interface TocFlatInputItem<T = unknown> {
  id: string;
  title: string;
  depth: number;
  disabled?: boolean;
  isActive?: boolean;
  indexLabel?: string;
  payload: T;
}

export interface TocTreeNode<T = unknown> {
  id: string;
  title: string;
  /** 规范化后的 0-based 层级深度 */
  depth: number;
  parentId: string | null;
  disabled: boolean;
  isActive: boolean;
  indexLabel?: string;
  payload: T;
  children: TocTreeNode<T>[];
  /** 所有后代节点总数（含多级子孙） */
  descendantCount: number;
  /** 是否包含当前阅读中的后代节点 */
  hasActiveDescendant: boolean;
}

export interface TocVisibleRow<T = unknown> {
  kind: 'node' | 'expand-toggle';
  /** Vue v-for 唯一键 */
  key: string;
  /** 关联的树节点 ID（expand-toggle 行指向其所属父节点 ID） */
  nodeId: string;
  title: string;
  /** 视觉分支深度（0 表示挂在左侧总主干线下的顶层节点，1 表示二级子节点，依此类推） */
  depth: number;
  /**
   * 祖先轨道掩码，长度为 depth：
   * rails[col] === true 表示第 col 列祖先在当前行之后仍有兄弟节点，需要画贯穿整行的竖线。
   */
  rails: boolean[];
  /** 当前行是否是父级下的最后一项（决定本列连线在圆弧处收尾还是继续向下延伸） */
  isLastChild: boolean;
  /** 当前节点行下方是否紧接子级连线（展开的子节点或折叠态的「展开 X 节」行） */
  hasChildRail: boolean;
  hasChildren: boolean;
  expanded: boolean;
  /** 直属子节点数 */
  directChildCount: number;
  /** 所有后代节点数 */
  descendantCount: number;
  disabled: boolean;
  isActive: boolean;
  hasActiveDescendant: boolean;
  indexLabel?: string;
  payload: T;
}

/**
 * 将带 depth 的线性目录数组构建为规范树结构。
 * 兼容异常跳级（如 depth 从 0 直接跳到 2）与负数 depth。
 */
export function buildTocTree<T>(items: TocFlatInputItem<T>[]): TocTreeNode<T>[] {
  const roots: TocTreeNode<T>[] = [];
  const stack: Array<{ rawDepth: number; node: TocTreeNode<T> }> = [];

  for (const item of items) {
    const rawDepth = Math.max(0, Number.isFinite(item.depth) ? Math.floor(item.depth) : 0);
    while (stack.length > 0 && stack[stack.length - 1].rawDepth >= rawDepth) {
      stack.pop();
    }
    const parent = stack.length > 0 ? stack[stack.length - 1].node : null;
    const node: TocTreeNode<T> = {
      id: item.id,
      title: item.title,
      depth: parent ? parent.depth + 1 : 0,
      parentId: parent ? parent.id : null,
      disabled: !!item.disabled,
      isActive: !!item.isActive,
      indexLabel: item.indexLabel,
      payload: item.payload,
      children: [],
      descendantCount: 0,
      hasActiveDescendant: false
    };
    if (parent) parent.children.push(node);
    else roots.push(node);
    stack.push({ rawDepth, node });
  }

  const annotate = (nodes: TocTreeNode<T>[]): { count: number; hasActive: boolean } => {
    let total = 0;
    let anyActive = false;
    for (const node of nodes) {
      if (node.children.length > 0) {
        const sub = annotate(node.children);
        node.descendantCount = sub.count;
        node.hasActiveDescendant = sub.hasActive;
      }
      total += 1 + node.descendantCount;
      if (node.isActive || node.hasActiveDescendant) anyActive = true;
    }
    return { count: total, hasActive: anyActive };
  };
  annotate(roots);

  return roots;
}

/** 收集目标节点（或当前活跃节点）的所有祖先节点 ID，用于自动展开阅读路径 */
export function collectActiveAncestorIds<T>(roots: TocTreeNode<T>[]): Set<string> {
  const ancestors = new Set<string>();
  const walk = (nodes: TocTreeNode<T>[]): boolean => {
    let found = false;
    for (const node of nodes) {
      const childFound = node.children.length > 0 ? walk(node.children) : false;
      if (childFound) {
        ancestors.add(node.id);
        found = true;
      } else if (node.isActive) {
        found = true;
      }
    }
    return found;
  };
  walk(roots);
  return ancestors;
}

/**
 * 计算默认折叠集合：
 * 还原 YouTube 评论树体验——存在多级目录时默认折叠非当前阅读路径的分支，
 * 仅自动展开包含当前阅读章节的祖先路径（若没有活跃章节，则全部保持折叠待按需展开）。
 */
export function computeDefaultCollapsedIds<T>(
  roots: TocTreeNode<T>[],
  options: { expandActivePath?: boolean } = {}
): Set<string> {
  const expandActivePath = options.expandActivePath !== false;
  const activeAncestors = expandActivePath ? collectActiveAncestorIds(roots) : new Set<string>();
  const collapsed = new Set<string>();

  const walk = (nodes: TocTreeNode<T>[]) => {
    for (const node of nodes) {
      if (node.children.length > 0) {
        if (!activeAncestors.has(node.id)) {
          collapsed.add(node.id);
        }
        walk(node.children);
      }
    }
  };
  walk(roots);

  return collapsed;
}

/**
 * 根据折叠状态把目录树拍平为可见行数组，并为每行计算精确的轨道掩码。
 * 所有书的顶层节点均挂在左侧第 0 列总主干线上。
 */
export function flattenVisibleTocRows<T>(
  roots: TocTreeNode<T>[],
  collapsedIds: ReadonlySet<string>
): TocVisibleRow<T>[] {
  const rows: TocVisibleRow<T>[] = [];

  const visit = (nodes: TocTreeNode<T>[], ancestorRails: boolean[]) => {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      const isLastChild = i === nodes.length - 1;
      const hasChildren = node.children.length > 0;
      const expanded = hasChildren && !collapsedIds.has(node.id);

      rows.push({
        kind: 'node',
        key: node.id,
        nodeId: node.id,
        title: node.title,
        depth: node.depth,
        rails: ancestorRails.slice(),
        isLastChild,
        // 只要有子节点，无论展开还是折叠（折叠时下方挂「展开 X 节」行），节点圆点下方都要伸出子主干线
        hasChildRail: hasChildren,
        hasChildren,
        expanded,
        directChildCount: node.children.length,
        descendantCount: node.descendantCount,
        disabled: node.disabled,
        isActive: node.isActive,
        hasActiveDescendant: node.hasActiveDescendant,
        indexLabel: node.indexLabel,
        payload: node.payload
      });

      if (!hasChildren) continue;

      const childAncestorRails = [...ancestorRails, !isLastChild];
      rows.push({
        kind: 'expand-toggle',
        key: `${node.id}::expand`,
        nodeId: node.id,
        title: node.title,
        depth: node.depth + 1,
        rails: childAncestorRails,
        isLastChild: !expanded,
        hasChildRail: false,
        hasChildren: false,
        expanded,
        directChildCount: node.children.length,
        descendantCount: node.descendantCount,
        disabled: false,
        isActive: false,
        hasActiveDescendant: node.hasActiveDescendant,
        payload: node.payload
      });
      if (expanded) {
        visit(node.children, childAncestorRails);
      }
    }
  };

  visit(roots, []);
  return rows;
}
