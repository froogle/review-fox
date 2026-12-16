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

  const byFile = new Map<string, NodeFinding<F>[]>();
  for (const r of runs) {
    if (r.status !== 'done') continue;
    for (const f of r.findings) {
      if (hidden.has(f.id)) continue;
      const file = norm(f.file);
      byFile.set(file, [...(byFile.get(file) ?? []), { ...f, file, agentName: r.name }]);
    }
  }

  const result = new Map<string, NodeFindings<F>>();
  for (const n of nodes) {
    const files = [...new Set(n.files.map(norm))];
    const summary = summarise<F>(files.flatMap((file) => byFile.get(file) ?? []));
    if (summary) result.set(n.id, summary);
  }
  return result;
}

// The parts of a map (web/api.ts's Diagram, server/diagram/diagram.ts's) the cut reads.
export interface CutMap<N extends MatchedNode & { group?: string }, G extends { id: string }> {
  groups: (G & { parent?: string })[];
  nodes: N[];
  edges: { from: string; to: string }[];
}

// The part of a map around one file (#81): the nodes whose `files` list it (matched as finding
// badges are), their direct neighbours, the edges touching those nodes, and the groups the kept
// nodes sit in with each group's parents. Layers and the rest are kept as they are. No nodes when
// the file is on none.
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
  const byId = new Map(map.groups.map((g) => [g.id, g]));
  const groups = new Set<string>();
  for (const n of nodes) {
    // Up from the node's group through its parents (a parent seen already ends the walk).
    for (let g = n.group === undefined ? undefined : byId.get(n.group); g && !groups.has(g.id);) {
      groups.add(g.id);
      g = g.parent === undefined ? undefined : byId.get(g.parent);
    }
  }
  return { ...map, nodes, edges, groups: map.groups.filter((g) => groups.has(g.id)) };
}
