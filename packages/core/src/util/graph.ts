/**
 * Find cycles in a directed graph. Each result lists the nodes of one cycle in order, with the
 * first node repeated at the end. Edges to nodes that are not in the graph are ignored.
 */
export function findCycles(graph: ReadonlyMap<string, readonly string[]>): string[][] {
  const cycles: string[][] = [];
  const done = new Set<string>();
  const stack: string[] = [];

  const visit = (node: string): void => {
    const start = stack.indexOf(node);
    if (start >= 0) {
      cycles.push([...stack.slice(start), node]);
      return;
    }
    if (done.has(node)) return;
    stack.push(node);
    for (const next of new Set(graph.get(node))) {
      if (graph.has(next)) visit(next);
    }
    stack.pop();
    done.add(node);
  };

  for (const node of graph.keys()) visit(node);
  return cycles;
}
