export function collectRetryNodeIds(input: {
  nodeId: string;
  edges: Array<{ source: string; target: string }>;
  includeDownstream: boolean;
}): string[] {
  const ids = new Set([input.nodeId]);
  if (!input.includeDownstream) return [...ids];
  let expanded = true;
  while (expanded) {
    expanded = false;
    input.edges.forEach((edge) => {
      if (ids.has(edge.source) && !ids.has(edge.target)) {
        ids.add(edge.target);
        expanded = true;
      }
    });
  }
  return [...ids];
}
