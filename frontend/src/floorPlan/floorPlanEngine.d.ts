export type Point = { x: number; y: number };
export type MountName = 'top' | 'side' | 'manual';

export type Snap = {
  kind: 'post' | 'wall' | 'missing';
  targetId: string;
  style?: string;
  fittingKey?: string;
  fittingKind?: string;
};

export type PlanObject = {
  id: string;
  type: string;
  x?: number;
  y?: number;
  name?: string;
  kind?: string;
  material?: string;
  model?: string;
  mountMode?: string;
  footprint?: { w?: number; d?: number };
  visualScale?: number;
  points?: Array<Point & { snap?: Snap | null }>;
  segments?: Array<{
    slope?: string;
    pitch?: number | null;
    rise?: number | null;
    run?: number | null;
    fieldInches?: number | null;
    curve?: string;
    through?: Point | null;
  }>;
  profile?: string;
  a?: Point;
  b?: Point;
  widthIn?: number;
  lengthIn?: number;
  wIn?: number;
  dIn?: number;
  treadCount?: number;
  rotation?: number;
  mountingEdges?: number[];
  /** Solid paint. Empty means an outline only. */
  fill?: string;
  /** Drawn lines: dotted, and a heavier weight (3 or 6). Omitted means a thin solid line. */
  lineStyle?: 'solid' | 'dotted';
  lineWeight?: number;
  hardware?: Array<{ code: string; qty: number }>;
  fittingKind?: string;
  sharedKey?: string;
  railId?: string;
  children?: PlanObject[];
};

export type FloorPlanDoc = {
  id?: string;
  name?: string;
  calibration?: { a: Point; b: Point; inches: number } | null;
  objects?: PlanObject[];
  background?: {
    fileId?: string;
    page?: number;
    locked?: boolean;
    width?: number | null;
    height?: number | null;
  } | null;
};

export type HardwareRule = {
  id?: string;
  appliesTo: 'post' | 'connection' | 'fitting' | string;
  postKind?: string;
  material?: string;
  model?: string;
  mount?: string;
  connectionStyle?: string;
  fittingKind?: string;
  explicitNone?: boolean;
  lines?: Array<{ description?: string; partNumber?: string; quantity?: number; unit?: string }>;
};

export type SheetSource = {
  planId: string;
  planName: string;
  objectId: string;
  objectIds?: string[];
  assembly: string;
  reason?: string;
};

export type HardwareSheet = {
  lines: Array<{
    description: string;
    partNumber: string;
    unit: string;
    quantity: number;
    sources: SheetSource[];
  }>;
  unresolved: SheetSource[];
};

export function parseDistanceToInches(input: string): number | null;
export function formatInches(inches: number | null): string;
export function pxPerInch(plan: FloorPlanDoc | null | undefined): number | null;
export function drawPxPerInch(plan: FloorPlanDoc | null | undefined): number;
export function squareIntersectsSegment(
  cx: number,
  cy: number,
  half: number,
  segment: { x1: number; y1: number; x2: number; y2: number },
): boolean;
export function flightCorners(flight: PlanObject, scale: number): Point[];
export function treadLines(
  flight: PlanObject,
  scale: number,
): Array<{ x1: number; y1: number; x2: number; y2: number }>;
export function mountingEdgeSegments(
  plan: FloorPlanDoc,
): Array<{ id: string; objectId: string; x1: number; y1: number; x2: number; y2: number }>;
export function suggestMount(
  post: PlanObject,
  plan: FloorPlanDoc,
): { mount: MountName; edgeIds: string[]; reason: string };
export function resolvedMount(
  post: PlanObject,
  plan: FloorPlanDoc,
): { mount: MountName; edgeIds: string[]; source: string; reason: string };
export function snapPoint(
  plan: FloorPlanDoc,
  x: number,
  y: number,
  radius: number,
): { x: number; y: number; snap: Snap } | null;
export function arcPoints(a: Point, through: Point, b: Point, steps?: number): Point[];
export function describeRail(
  rail: PlanObject,
  plan: FloorPlanDoc,
): Array<{
  index: number;
  slope: string;
  planInches: number | null;
  actualInches: number | null;
  pending: string | null;
}>;
export function translatePost(objects: PlanObject[], postId: string, dx: number, dy: number): PlanObject[];
export function omitObject(objects: PlanObject[], objectId: string): PlanObject[];
export const HARDWARE_KEYS: Array<{ code: string; description: string }>;
export function matchHardwareKey(input: string): { code: string; description: string } | null;
export function buildHardwareSheet(
  plans: FloorPlanDoc[],
  rules: HardwareRule[],
  options?: { planId?: string | null },
): HardwareSheet;

declare const floorPlanEngine: {
  parseDistanceToInches: typeof parseDistanceToInches;
  formatInches: typeof formatInches;
  pxPerInch: typeof pxPerInch;
  drawPxPerInch: typeof drawPxPerInch;
  flightCorners: typeof flightCorners;
  treadLines: typeof treadLines;
  mountingEdgeSegments: typeof mountingEdgeSegments;
  suggestMount: typeof suggestMount;
  resolvedMount: typeof resolvedMount;
  snapPoint: typeof snapPoint;
  describeRail: typeof describeRail;
  translatePost: typeof translatePost;
  omitObject: typeof omitObject;
  buildHardwareSheet: typeof buildHardwareSheet;
};

export default floorPlanEngine;
