// Where a mode's steps and routes go in its diagram. The success path from the start step runs
// left to right; steps off it (a review the work loops back through) sit in a lane below.
import {
  AGENT_ROUTE_END,
  AGENT_ROUTE_RETURN,
  type AgentMode,
  agentStepOutcomes,
} from "@t3tools/contracts";

export type FlowSize = "regular" | "compact";

const SIZES = {
  regular: { width: 116, height: 52, gapX: 22, gapY: 72 },
  // Fits a six-step mode in the settings column.
  compact: { width: 92, height: 44, gapX: 22, gapY: 64 },
} as const;
// A third line in each card, for the model of a role that doesn't follow the thread's.
const MODEL_LINE = 12;
const END_WIDTH = 48;
const PAD_X = 12;
// Room above the main line for arcs that skip forward or loop back along it.
const PAD_TOP = 34;
const PAD_BOTTOM = 12;
export const END_ID = "$end";

export interface FlowNode {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly row: 0 | 1;
}

export interface FlowEdge {
  readonly from: string;
  readonly to: string;
  readonly outcome: string;
  /** The step's first outcome: drawn plain, without a label. */
  readonly success: boolean;
  readonly path: string;
  readonly labelX: number;
  readonly labelY: number;
}

export interface FlowLayout {
  readonly width: number;
  readonly height: number;
  readonly nodes: ReadonlyArray<FlowNode>;
  readonly edges: ReadonlyArray<FlowEdge>;
  /** Steps with a route back to whoever sent them work. */
  readonly returns: ReadonlySet<string>;
}

const successTarget = (mode: AgentMode, id: string): string | undefined => {
  const step = mode.steps.find((candidate) => candidate.id === id);
  const first = step === undefined ? undefined : agentStepOutcomes(step)[0];
  return first === undefined ? undefined : step?.routes[first];
};

export function layoutFlow(
  mode: AgentMode,
  size: FlowSize = "regular",
  modelLine = false,
): FlowLayout {
  const { width: nodeWidth, gapX, gapY } = SIZES[size];
  const nodeHeight = SIZES[size].height + (modelLine ? MODEL_LINE : 0);
  const ids = new Set(mode.steps.map((step) => step.id));
  const main: Array<string> = [];
  for (
    let id: string | undefined = mode.start;
    id !== undefined && ids.has(id) && !main.includes(id);
  ) {
    main.push(id);
    id = successTarget(mode, id);
  }
  // A pull request step already ends the flow; an End node is only drawn for `end` routes.
  const endsSomewhere = mode.steps.some((step) =>
    Object.values(step.routes).some((target) => target === AGENT_ROUTE_END),
  );
  const column = new Map<string, number>(main.map((id, index) => [id, index]));

  // Off-path steps go below, under the steps that send work to them.
  const taken = new Set<number>();
  for (const step of mode.steps.filter((candidate) => !column.has(candidate.id))) {
    const sources = mode.steps
      .filter((candidate) => Object.values(candidate.routes).includes(step.id))
      .map((candidate) => column.get(candidate.id))
      .filter((value): value is number => value !== undefined);
    let at =
      sources.length === 0
        ? 0
        : Math.round(sources.reduce((sum, value) => sum + value, 0) / sources.length);
    while (taken.has(at)) at += 1;
    taken.add(at);
    column.set(step.id, at);
  }

  const rowY = (row: 0 | 1) => PAD_TOP + row * (nodeHeight + gapY);
  const columnX = (col: number) => PAD_X + col * (nodeWidth + gapX);
  const nodes: Array<FlowNode> = [...column.entries()].map(([id, col]) => {
    const row = main.includes(id) ? 0 : 1;
    return { id, row, x: columnX(col), y: rowY(row), width: nodeWidth, height: nodeHeight };
  });
  if (endsSomewhere) {
    nodes.push({
      id: END_ID,
      row: 0,
      x: columnX(main.length) - gapX / 2,
      y: rowY(0),
      width: END_WIDTH,
      height: nodeHeight,
    });
  }
  const byId = new Map(nodes.map((node) => [node.id, node]));

  const edges: Array<FlowEdge> = [];
  const returns = new Set<string>();
  for (const step of mode.steps) {
    const outcomes = agentStepOutcomes(step);
    for (const outcome of outcomes) {
      const raw = step.routes[outcome];
      if (raw === undefined) continue;
      if (raw === AGENT_ROUTE_RETURN) {
        returns.add(step.id);
        continue;
      }
      const to = raw === AGENT_ROUTE_END ? END_ID : raw;
      const source = byId.get(step.id);
      const target = byId.get(to);
      if (source === undefined || target === undefined || source === target) continue;
      // An outcome that goes where an earlier one goes adds nothing to the picture.
      if (edges.some((edge) => edge.from === step.id && edge.to === to)) continue;
      edges.push({
        from: step.id,
        to,
        outcome,
        success: outcome === outcomes[0],
        ...route(source, target, gapX),
      });
    }
  }
  const lowest = nodes.some((node) => node.row === 1) ? 1 : 0;
  return {
    width: Math.max(...nodes.map((node) => node.x + node.width)) + PAD_X,
    height: rowY(lowest) + nodeHeight + PAD_BOTTOM,
    nodes,
    edges,
    returns,
  };
}

/** A curve from `source` to `target`, and the middle of it for a label. */
function route(source: FlowNode, target: FlowNode, gapX: number) {
  const cx = (node: FlowNode) => node.x + node.width / 2;
  let points: [number, number, number, number, number, number, number, number];
  const adjacent =
    source.row === target.row &&
    target.x > source.x &&
    target.x - (source.x + source.width) <= gapX + 1;
  if (adjacent) {
    const y = source.y + source.height / 2;
    const x1 = source.x + source.width;
    const x2 = target.x;
    points = [x1, y, (x1 + x2) / 2, y, (x1 + x2) / 2, y, x2, y];
  } else if (source.row === target.row) {
    // Skipping ahead or looping back along a row: an arc over it (or under, for the lower row).
    const up = source.row === 0;
    const y = up ? source.y : source.y + source.height;
    const lift = (up ? -1 : 1) * Math.min(30, 16 + Math.abs(target.x - source.x) / 24);
    const x1 = cx(source) + (target.x > source.x ? 12 : -12);
    const x2 = cx(target) + (target.x > source.x ? -12 : 12);
    points = [x1, y, x1, y + lift * 1.3, x2, y + lift * 1.3, x2, y];
  } else {
    const down = target.row > source.row;
    const offset = target.x === source.x ? 0 : target.x > source.x ? 14 : -14;
    const x1 = cx(source) + offset;
    const x2 = cx(target) - offset;
    const y1 = down ? source.y + source.height : source.y;
    const y2 = down ? target.y : target.y + target.height;
    const bend = (y2 - y1) / 2;
    points = [x1, y1, x1, y1 + bend, x2, y2 - bend, x2, y2];
  }
  const [x1, y1, c1x, c1y, c2x, c2y, x2, y2] = points;
  return {
    path: `M ${x1} ${y1} C ${c1x} ${c1y} ${c2x} ${c2y} ${x2} ${y2}`,
    labelX: (x1 + 3 * c1x + 3 * c2x + x2) / 8,
    labelY: (y1 + 3 * c1y + 3 * c2y + y2) / 8,
  };
}
