export const SEVERITIES = ['blocker', 'major', 'minor', 'nit'] as const; // worst first
export type Severity = (typeof SEVERITIES)[number];

// The parts of the API shapes (web/api.ts) the matching reads; shared/ can't import them.
export interface MatchedFinding {
  id: number;
  file: string;
  severity: Severity;
}

export interface MatchedRun<F extends MatchedFinding> {
  name: string;
  status: string;
  findings: F[];
}

export interface MatchedDraft {
  findingId: number | null;
  state: string;
}

export interface MatchedNode {
  id: string;
  files: string[];
}

export type NodeFinding<F extends MatchedFinding> = F & { agentName: string };

export interface NodeFindings<F extends MatchedFinding> {
  worst: Severity;
  counts: Record<Severity, number>;
  findings: NodeFinding<F>[]; // worst first
}

// Repo-relative paths can come back as `./a`, `/a` or `a\b`; compare them as `a/b`.
const norm = (path: string) => path.replaceAll('\\', '/').replace(/^(\.\/|\/)+/, '');

// Findings worst first (those of one severity keep their order), counted; undefined for none.
export function summarise<F extends MatchedFinding>(
  all: NodeFinding<F>[],
): NodeFindings<F> | undefined {
  const findings = all.toSorted(
    (a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity),
  );
  const [first] = findings;
  if (!first) return undefined;
  const counts = { blocker: 0, major: 0, minor: 0, nit: 0 };
  for (const f of findings) counts[f.severity]++;
  return { worst: first.severity, counts, findings };
}

// Which review findings land on which diagram node (spec §7): a finding belongs to every node
// whose `files` lists its file. `runs` is each agent's newest run; only finished ones count, minus
// findings whose suggested draft the user discarded or that were suppressed as repeats (#22).
// Nodes without findings are left out.
export function nodeFindings<F extends MatchedFinding>(
  nodes: MatchedNode[],
  runs: MatchedRun<F>[],
  drafts: MatchedDraft[],
): Map<string, NodeFindings<F>> {
  const hidden = new Set(
    drafts
      .filter((d) => d.state === 'discarded' || d.state === 'suppressed')
      .map((d) => d.findingId),
  );

  const findings = runs
    .filter((r) => r.status === 'done')
    .flatMap((r) =>
      r.findings.filter((f) => !hidden.has(f.id)).map((f) => ({ ...f, agentName: r.name })),
    );
  return placeOnNodes(nodes, findings);
}

export function placeOnNodes<F extends MatchedFinding>(
  nodes: MatchedNode[],
  findings: NodeFinding<F>[],
): Map<string, NodeFindings<F>> {
  const byFile = new Map<string, NodeFinding<F>[]>();
  for (const f of findings) {
    const file = norm(f.file);
    byFile.set(file, [...(byFile.get(file) ?? []), { ...f, file }]);
  }

  const result = new Map<string, NodeFindings<F>>();
  for (const n of nodes) {
    const files = [...new Set(n.files.map(norm))];
    const summary = summarise<F>(files.flatMap((file) => byFile.get(file) ?? []));
    if (summary) result.set(n.id, summary);
  }
  return result;
}

export interface CutMap<N extends MatchedNode & { group?: string }, G extends { id: string }> {
  groups: (G & { parent?: string })[];
  nodes: N[];
  edges: { from: string; to: string }[];
}

export function mapAroundFile<
  N extends MatchedNode & { group?: string },
  G extends { id: string },
  M extends CutMap<N, G>,
>(map: M, file: string): M {
  const target = norm(file);
  const core = new Set(
    map.nodes.filter((n) => n.files.some((f) => norm(f) === target)).map((n) => n.id),
  );
  const edges = map.edges.filter((e) => core.has(e.from) || core.has(e.to));
  const kept = new Set([...core, ...edges.flatMap((e) => [e.from, e.to])]);
  const nodes = map.nodes.filter((n) => kept.has(n.id));
  return { ...map, nodes, edges, groups: groupsAround(map.groups, nodes) };
}

export function groupsAround<G extends { id: string; parent?: string }>(
  groups: G[],
  nodes: { group?: string }[],
): G[] {
  const byId = new Map(groups.map((g) => [g.id, g]));
  const kept = new Set<string>();
  for (const n of nodes) {
    for (let g = n.group === undefined ? undefined : byId.get(n.group); g && !kept.has(g.id);) {
      kept.add(g.id);
      g = g.parent === undefined ? undefined : byId.get(g.parent);
    }
  }
  return groups.filter((g) => kept.has(g.id));
}
