import type { DiffRange } from '../git/diff';
import { keepHeadLines } from '../git/headLines';
import type { BaseMap, CallSite, Diagram, DiagramEdge } from './diagram';

export async function checkCallSites(range: DiffRange, graph: Diagram): Promise<Diagram> {
  const kept = new Set(
    await keepHeadLines(
      range,
      graph.edges.flatMap((e) => e.sites ?? []),
      (s) => s.file,
    ),
  );
  return keepSites(graph, (s) => kept.has(s));
}

export function baseSitesAtHead(
  base: BaseMap,
  baseSha: string,
  changedPaths: Set<string>,
): Diagram {
  return keepSites(base.graph, (s) => base.baseSha === baseSha && !changedPaths.has(s.file));
}

export function withoutCallSites(graph: Diagram): Diagram {
  return keepSites(graph, () => false);
}

export function dropCallSitesIn(graph: Diagram, paths: Set<string>): Diagram {
  return keepSites(graph, (s) => !paths.has(s.file));
}

function keepSites(graph: Diagram, keep: (site: CallSite) => boolean): Diagram {
  const edges = graph.edges.map(({ sites, ...edge }) => {
    const left = sites?.filter(keep) ?? [];
    return left.length > 0 ? { ...edge, sites: left } : edge;
  });
  return { ...graph, edges };
}

export function withBaseSites(graph: Diagram, base: Diagram): Diagram {
  const baseSites = new Map(base.edges.map((e) => [linkKey(e), e.sites]));
  const edges = graph.edges.map((edge) => {
    const sites = baseSites.get(linkKey(edge));
    return hasSites(edge.sites) || !hasSites(sites) ? edge : { ...edge, sites };
  });
  return { ...graph, edges };
}

function linkKey(edge: DiagramEdge): string {
  return JSON.stringify([edge.from, edge.to]);
}

function hasSites(sites: CallSite[] | undefined): sites is CallSite[] {
  return sites !== undefined && sites.length > 0;
}
