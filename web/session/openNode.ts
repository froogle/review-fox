import type { ChangedFile, DiagramNode } from '../api';
import type { CodeTab, CodeTarget } from '../sessionState/reviewFocus';

export function nodeTarget(node: DiagramNode, files: ChangedFile[] | null): CodeTarget {
  const inPr = new Map((files ?? []).map((f) => [f.path, f]));
  const tabOf = (path: string): CodeTab => {
    const diff = inPr.get(path);
    return diff ? { path, diff } : { path };
  };
  const changedTabs = node.files.filter((p) => inPr.has(p)).map(tabOf);
  const tabs = node.changed && changedTabs.length > 0 ? changedTabs : node.files.map(tabOf);
  return { title: node.label, tabs, active: tabs[0]?.path ?? '', nodeId: node.id };
}
