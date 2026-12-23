import type { DiffRange } from '../git/diff';
import { keepHeadLines } from '../git/headLines';
import type { Diagram } from './diagram';

export async function checkCallSites(range: DiffRange, graph: Diagram): Promise<Diagram> {
  const kept = new Set(
    await keepHeadLines(
      range,
      graph.edges.flatMap((e) => e.sites ?? []),
      (s) => s.file,
    ),
  );
  const edges = graph.edges.map(({ sites, ...edge }) => {
    const left = sites?.filter((s) => kept.has(s)) ?? [];
    return left.length > 0 ? { ...edge, sites: left } : edge;
  });
  return { ...graph, edges };
}
