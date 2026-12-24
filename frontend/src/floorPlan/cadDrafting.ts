import { flightCorners } from '@paarth/floor-plan-engine';
import type { PlanObject, Point } from '@paarth/floor-plan-engine';

export const BLANK_SHEET = {
  scaleRatio: 48,
  spacingIn: 12,
  originX: 345,
  originY: 984,
  gridWidth: 930,
  gridHeight: 870,
  pageW: 1320,
  pageH: 1020,
  unitsPerPrintedInch: 120,
  /** Hardware list column — matches Hardware-Grid.html page units. */
  scheduleWidth: 267,
  scheduleRowH: 47.4,
  scheduleFont: 18,
  scheduleGap: 42,
};

export function blankUnitsPerInch(scaleRatio = BLANK_SHEET.scaleRatio) {
  return BLANK_SHEET.unitsPerPrintedInch / scaleRatio;
}

export const SHEET_SCALE_MIN = 0.25;
export const SHEET_SCALE_MAX = 6;

/** Paper fit. 1 draws at the normal sheet size. The hardware list is not scaled. */
export function clampSheetScale(value: number) {
  if (!Number.isFinite(value) || value <= 0) return 1;
  return Math.min(SHEET_SCALE_MAX, Math.max(SHEET_SCALE_MIN, value));
}

/** Scroll up (negative deltaY) makes the drawing larger on the paper. */
export function sheetScaleFromWheel(current: number, deltaY: number) {
  const delta = Math.max(-90, Math.min(90, deltaY));
  return clampSheetScale(current * Math.exp(-delta * 0.0015));
}

/** A newel is a 3.5" square in the drawing, so paper zoom changes its size with everything else. */
export const NEWEL_SIDE_IN = 3.5;

export function newelHalf(unitsPerInch: number | null) {
  const unit = unitsPerInch && unitsPerInch > 0 ? unitsPerInch : 1;
  return (NEWEL_SIDE_IN / 2) * unit;
}

export type PostMount = 'top' | 'side';

/** Top mount and side (half) mount. Both include two 1" white oak plugs. */
export function postHardwareLines(mount: PostMount): Array<{ code: string; qty: number }> {
  const plugs = { code: '1" W-O', qty: 2 };
  if (mount === 'side') {
    return [{ code: 'L.B.', qty: 2 }, { code: '.57N', qty: 2 }, plugs];
  }
  return [{ code: 'L.A.', qty: 2 }, { code: '.57N', qty: 2 }, { code: 'P.W.', qty: 2 }, plugs];
}

export type RailKind = 'rake' | 'balcony';

const RAIL_LEVEL = Math.tan((12 * Math.PI) / 180);

/** A line that rises less than 12 degrees is a balcony rail. Steeper is a rake. */
export function railKindFromGeometry(a: Point, b: Point): RailKind {
  const dx = Math.abs(b.x - a.x);
  const dy = Math.abs(b.y - a.y);
  if (!(dx > 0) || dy / dx > RAIL_LEVEL) return 'rake';
  return 'balcony';
}

/** Rake: 2 R.D., 2 R.W., 2 plugs. Balcony: 2 R.C., 2 .5N, 2 R.W., 2 plugs. */
export function railHardwareLines(kind: RailKind): Array<{ code: string; qty: number }> {
  const plugs = { code: '1" W-O', qty: 2 };
  if (kind === 'balcony') {
    return [{ code: 'R.C.', qty: 2 }, { code: '.5N', qty: 2 }, { code: 'R.W.', qty: 2 }, plugs];
  }
  return [{ code: 'R.D.', qty: 2 }, { code: 'R.W.', qty: 2 }, plugs];
}

/** Saved choice wins. Otherwise a post-to-post rail follows its slope, then its angle. */
export function railStyle(obj: PlanObject): RailKind | null {
  if (obj.type !== 'rail') return null;
  if (obj.profile === 'Rake') return 'rake';
  if (obj.profile === 'Balcony') return 'balcony';
  const points = obj.points || [];
  if (points.length < 2) return null;
  const a = points[0]?.snap;
  const b = points[points.length - 1]?.snap;
  if (a?.kind !== 'post' || b?.kind !== 'post' || !a.targetId || !b.targetId || a.targetId === b.targetId) return null;
  if ((obj.segments || []).some((segment) => segment.slope === 'sloped')) return 'rake';
  return railKindFromGeometry(points[0], points[points.length - 1]);
}

export function railKindPatch(kind: RailKind, obj?: PlanObject): Partial<PlanObject> {
  const slope = kind === 'rake' ? 'sloped' : 'level';
  const segments = obj?.segments?.length
    ? obj.segments.map((segment, index) => (index === 0 ? { ...segment, slope } : segment))
    : [{ slope }];
  return {
    profile: kind === 'rake' ? 'Rake' : 'Balcony',
    hardware: railHardwareLines(kind),
    segments,
  };
}

/** Ctrl + / Ctrl − : one step is 10%. */
export function sheetScaleStep(current: number, direction: 1 | -1) {
  return clampSheetScale(direction > 0 ? current * 1.1 : current / 1.1);
}

type Box = { x: number; y: number; w: number; h: number };

/** What a `meet` viewBox really shows: a panel wider or taller than the viewBox shows extra drawing on both sides. */
export function shownViewBox(view: Box, width: number, height: number): Box {
  if (!(width > 0) || !(height > 0) || !(view.w > 0) || !(view.h > 0)) return view;
  const fit = Math.min(width / view.w, height / view.h);
  const w = width / fit;
  const h = height / fit;
  return { x: view.x - (w - view.w) / 2, y: view.y - (h - view.h) / 2, w, h };
}

export function intersectBoxes(a: Box, b: Box): Box | null {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.w, b.x + b.w);
  const bottom = Math.min(a.y + a.h, b.y + b.h);
  if (right <= x || bottom <= y) return null;
  return { x, y, w: right - x, h: bottom - y };
}

/**
 * A typed width/depth grows away from the first corner in the direction of the pointer.
 * Stored rectangles keep a positive size, so a drag up or left moves the origin.
 */
export function rectOriginForAim(
  start: Point,
  aim: Point | null | undefined,
  width: number,
  depth: number,
) {
  const dx = (aim?.x ?? start.x) - start.x;
  const dy = (aim?.y ?? start.y) - start.y;
  return {
    x: dx < 0 ? start.x - Math.abs(width) : start.x,
    y: dy < 0 ? start.y - Math.abs(depth) : start.y,
  };
}

export function parseInchPair(raw: string): { w: number; d: number } | null {
  const text = String(raw || '').trim().replace(/"/g, '');
  if (!text) return null;
  const parts = text.split(/[,x×\s]+/i).map((part) => part.trim()).filter(Boolean);
  if (parts.length !== 2) return null;
  const w = Number(parts[0]);
  const d = Number(parts[1]);
  if (!(w > 0) || !(d > 0) || !Number.isFinite(w) || !Number.isFinite(d)) return null;
  return { w, d };
}

export function parseArrayCount(raw: string): number | null {
  const text = String(raw || '').trim().toLowerCase();
  const match = text.match(/^[*=x]\s*(\d+)\s*$/);
  if (!match) return null;
  const count = Number(match[1]);
  if (!Number.isInteger(count) || count < 1 || count > 200) return null;
  return count;
}

export function parseDegrees(raw: string): number | null {
  const text = String(raw || '').trim().replace(/°/g, '');
  if (!text || /[,x*]/i.test(text)) return null;
  const value = Number(text);
  return Number.isFinite(value) ? value : null;
}

export function isDraftingShape(obj: PlanObject | null | undefined) {
  return Boolean(obj && (obj.type === 'rect' || obj.type === 'group'));
}

/** An arc is stored as a sampled line so move, rotate, and erase treat it like any other line. */
export const ARC_STEPS = 24;

export function isArc(obj: PlanObject | null | undefined) {
  return Boolean(obj && obj.type === 'wall' && obj.name === 'Arc' && (obj.points?.length || 0) > 2);
}

export function rectCorners(obj: PlanObject, scale: number): Point[] {
  const w = (Number(obj.wIn) || 0) * scale;
  const h = (Number(obj.dIn) || 0) * scale;
  const x = obj.x || 0;
  const y = obj.y || 0;
  const rad = ((Number(obj.rotation) || 0) * Math.PI) / 180;
  const cx = x + w / 2;
  const cy = y + h / 2;
  const local = [
    { x: -w / 2, y: -h / 2 },
    { x: w / 2, y: -h / 2 },
    { x: w / 2, y: h / 2 },
    { x: -w / 2, y: h / 2 },
  ];
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return local.map((point) => ({
    x: cx + point.x * cos - point.y * sin,
    y: cy + point.x * sin + point.y * cos,
  }));
}

/** Corners + center for rects/groups/posts; endpoints for rails. */
export function objectVertices(obj: PlanObject, scale: number): Point[] {
  if (obj.type === 'rect') {
    const corners = rectCorners(obj, scale);
    const cx = corners.reduce((sum, point) => sum + point.x, 0) / corners.length;
    const cy = corners.reduce((sum, point) => sum + point.y, 0) / corners.length;
    return [...corners, { x: cx, y: cy }];
  }
  if (obj.type === 'group') {
    const corners = (obj.children || []).flatMap((child) => (
      child.type === 'rect' ? rectCorners(child, scale) : [{ x: child.x || 0, y: child.y || 0 }]
    ));
    if (!corners.length) return [{ x: obj.x || 0, y: obj.y || 0 }];
    const minX = Math.min(...corners.map((point) => point.x));
    const maxX = Math.max(...corners.map((point) => point.x));
    const minY = Math.min(...corners.map((point) => point.y));
    const maxY = Math.max(...corners.map((point) => point.y));
    return [
      { x: minX, y: minY },
      { x: maxX, y: minY },
      { x: maxX, y: maxY },
      { x: minX, y: maxY },
      { x: (minX + maxX) / 2, y: (minY + maxY) / 2 },
      ...corners,
    ];
  }
  if (obj.type === 'post' || obj.type === 'fitting') {
    return [{ x: obj.x || 0, y: obj.y || 0 }];
  }
  if (isArc(obj)) {
    const points = obj.points!;
    return [points[0], points[points.length - 1], points[Math.floor(points.length / 2)]]
      .map((point) => ({ x: point.x, y: point.y }));
  }
  if (obj.points?.length) {
    const ends = obj.points.map((point) => ({ x: point.x, y: point.y }));
    if (ends.length === 1) return ends;
    const mid = {
      x: (ends[0].x + ends[ends.length - 1].x) / 2,
      y: (ends[0].y + ends[ends.length - 1].y) / 2,
    };
    return [...ends, mid];
  }
  if (obj.a && obj.b) {
    return [
      { x: obj.a.x, y: obj.a.y },
      { x: obj.b.x, y: obj.b.y },
      { x: (obj.a.x + obj.b.x) / 2, y: (obj.a.y + obj.b.y) / 2 },
    ];
  }
  if (obj.x != null || obj.y != null) return [{ x: obj.x || 0, y: obj.y || 0 }];
  return [];
}

export function collectVertices(
  objects: PlanObject[],
  scale: number,
  ignoreIds?: Iterable<string>,
) {
  const skip = new Set(ignoreIds || []);
  const points: Point[] = [];
  objects.forEach((obj) => {
    if (skip.has(obj.id)) return;
    objectVertices(obj, scale).forEach((point) => points.push(point));
  });
  return points;
}

export function snapToGrid(pt: Point, pitch: number, origin: Point = { x: 0, y: 0 }) {
  if (!(pitch > 0)) return { ...pt };
  return {
    x: origin.x + Math.round((pt.x - origin.x) / pitch) * pitch,
    y: origin.y + Math.round((pt.y - origin.y) / pitch) * pitch,
  };
}

export function nearestPoint(pt: Point, candidates: Point[], threshold: number) {
  let best: { point: Point; distance: number } | null = null;
  candidates.forEach((candidate) => {
    const distance = Math.hypot(candidate.x - pt.x, candidate.y - pt.y);
    if (distance > threshold) return;
    if (!best || distance < best.distance) best = { point: candidate, distance };
  });
  return best;
}

function skippedPoint(point: Point, skip?: Point[]) {
  if (!skip?.length) return false;
  return skip.some((item) => Math.hypot(item.x - point.x, item.y - point.y) < 0.75);
}

/**
 * Shape corners and centers snap first. A grid dot is only used when no vertex
 * is inside the radius, so a nearby dot cannot pull the cursor off a corner.
 */
export function snapDraftPoint(
  pt: Point,
  objects: PlanObject[],
  scale: number,
  threshold: number,
  options?: {
    ignoreIds?: Iterable<string>;
    /** Vertices to leave free, such as the corner a copy was picked up from. */
    skipPoints?: Point[];
    gridPitch?: number;
    gridOrigin?: Point;
  },
) {
  const vertices = collectVertices(objects, scale, options?.ignoreIds);
  const pitch = options?.gridPitch || 0;
  const grid = pitch > 0 ? snapToGrid(pt, pitch, options?.gridOrigin) : null;
  let best: { point: Point; distance: number; kind: 'vertex' | 'grid' } | null = null;
  vertices.forEach((candidate) => {
    if (skippedPoint(candidate, options?.skipPoints)) return;
    const distance = Math.hypot(candidate.x - pt.x, candidate.y - pt.y);
    if (distance > threshold) return;
    if (!best || distance < best.distance) best = { point: candidate, distance, kind: 'vertex' };
  });
  if (!best && grid) {
    const distance = Math.hypot(grid.x - pt.x, grid.y - pt.y);
    if (distance <= threshold) best = { point: grid, distance, kind: 'grid' };
  }
  if (best) return { ...best.point, kind: best.kind };
  return { ...pt, kind: 'free' as const };
}

export type Edge = { a: Point; b: Point };

export function objectEdges(obj: PlanObject, scale: number): Edge[] {
  const chain = (points: Point[], closed: boolean) => {
    const edges: Edge[] = [];
    const count = closed ? points.length : points.length - 1;
    for (let index = 0; index < count; index += 1) {
      const a = points[index];
      const b = points[(index + 1) % points.length];
      edges.push({ a: { x: a.x, y: a.y }, b: { x: b.x, y: b.y } });
    }
    return edges;
  };
  if (obj.type === 'rect') return chain(rectCorners(obj, scale), true);
  if (obj.type === 'flight') return chain(flightCorners(obj, scale), true);
  if (obj.type === 'group') return (obj.children || []).flatMap((child) => objectEdges(child, scale));
  if ((obj.type === 'shape' || obj.type === 'landing') && obj.points && obj.points.length > 2) {
    return chain(obj.points, true);
  }
  if (obj.type === 'wall' && obj.points && obj.points.length > 1) return chain(obj.points, false);
  if (obj.type === 'mountEdge' && obj.a && obj.b) {
    return [{ a: { x: obj.a.x, y: obj.a.y }, b: { x: obj.b.x, y: obj.b.y } }];
  }
  return [];
}

function lineCorners(obj: PlanObject, scale: number): Point[] {
  if (obj.type === 'rect') return rectCorners(obj, scale);
  if (obj.type === 'flight') return flightCorners(obj, scale);
  if (obj.type === 'group') return (obj.children || []).flatMap((child) => lineCorners(child, scale));
  if (isArc(obj)) {
    const points = obj.points!;
    return [points[0], points[points.length - 1]].map((point) => ({ x: point.x, y: point.y }));
  }
  if (obj.points?.length) return obj.points.map((point) => ({ x: point.x, y: point.y }));
  if (obj.a && obj.b) return [{ x: obj.a.x, y: obj.a.y }, { x: obj.b.x, y: obj.b.y }];
  if (obj.type === 'post' || obj.type === 'fitting') return [{ x: obj.x || 0, y: obj.y || 0 }];
  return [];
}

function lineMidpoints(obj: PlanObject, scale: number): Point[] {
  if (isArc(obj)) {
    const middle = obj.points![Math.floor(obj.points!.length / 2)];
    return [{ x: middle.x, y: middle.y }];
  }
  const mids = objectEdges(obj, scale).map(({ a, b }) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }));
  if (obj.type === 'rect') {
    const corners = rectCorners(obj, scale);
    mids.push({ x: (corners[0].x + corners[2].x) / 2, y: (corners[0].y + corners[2].y) / 2 });
  }
  return mids;
}

function projectToSegment(pt: Point, a: Point, b: Point) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len2)) : 0;
  const x = a.x + dx * t;
  const y = a.y + dy * t;
  return { x, y, d: Math.hypot(pt.x - x, pt.y - y) };
}

/** Where the horizontal ('x') or vertical ('y') line through `from` crosses an edge, as the coordinate along that axis. */
function axisCrossing(from: Point, axis: 'x' | 'y', a: Point, b: Point) {
  const across = axis === 'x' ? b.y - a.y : b.x - a.x;
  if (Math.abs(across) < 1e-9) return null;
  const t = axis === 'x' ? (from.y - a.y) / across : (from.x - a.x) / across;
  if (t < -1e-6 || t > 1 + 1e-6) return null;
  return axis === 'x' ? a.x + (b.x - a.x) * t : a.y + (b.y - a.y) * t;
}

export type LineSnapKind = 'vertex' | 'midpoint' | 'edge' | 'axis' | 'parallel' | 'perpendicular' | 'align' | 'grid' | 'free';
export type LineSnap = Point & {
  kind: LineSnapKind;
  axis?: 'x' | 'y';
  align?: Point;
  /** Direction a parallel or perpendicular lock can keep. */
  dir?: { ux: number; uy: number };
};
export type InferenceLock =
  | { type: 'x' | 'y' }
  | { type: 'parallel' | 'perpendicular'; ux: number; uy: number };

const AXIS_SLOPE = Math.tan((3 * Math.PI) / 180);
const DIRECTION_SLOPE = Math.tan((5 * Math.PI) / 180);

function edgeUnit(a: Point, b: Point) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 1e-6)) return null;
  return { ux: dx / len, uy: dy / len };
}

function projectThrough(from: Point, ux: number, uy: number, pt: Point) {
  const t = (pt.x - from.x) * ux + (pt.y - from.y) * uy;
  return { x: from.x + ux * t, y: from.y + uy * t };
}

function nearestDirected(
  from: Point,
  pt: Point,
  edges: Array<{ a: Point; b: Point }>,
  reach: number,
) {
  let best: { kind: 'parallel' | 'perpendicular'; ux: number; uy: number; gap: number; align?: Point } | null = null;
  edges.forEach((edge) => {
    const unit = edgeUnit(edge.a, edge.b);
    if (!unit) return;
    (['parallel', 'perpendicular'] as const).forEach((kind) => {
      const ux = kind === 'parallel' ? unit.ux : -unit.uy;
      const uy = kind === 'parallel' ? unit.uy : unit.ux;
      if (!directionClose(from, pt, ux, uy)) return;
      const point = projectThrough(from, ux, uy, pt);
      const gap = Math.hypot(point.x - pt.x, point.y - pt.y);
      if (gap > reach || (best && gap >= best.gap)) return;
      const onEdge = projectToSegment(point, edge.a, edge.b);
      best = { kind, ux, uy, gap, align: { x: onEdge.x, y: onEdge.y } };
    });
  });
  return best;
}

function directionClose(from: Point, pt: Point, ux: number, uy: number) {
  const dx = pt.x - from.x;
  const dy = pt.y - from.y;
  const len = Math.hypot(dx, dy);
  if (!(len > 1)) return false;
  const along = Math.abs((dx / len) * ux + (dy / len) * uy);
  return along >= Math.cos(Math.atan(DIRECTION_SLOPE));
}

/**
 * Snap for the line and arc tools. Endpoints, then midpoints. With a start point,
 * a pointer near horizontal or vertical locks to that axis and can stop where it
 * crosses an edge or lines up with a corner. Without a lock, the pointer can sit
 * on an edge. A grid dot only wins inside its own small radius, so lines between
 * dots stay where they are drawn.
 */
export function snapLinePoint(
  pt: Point,
  objects: PlanObject[],
  scale: number,
  options: {
    radius: number;
    from?: Point | null;
    axisRadius?: number;
    gridPitch?: number;
    gridRadius?: number;
    ignoreIds?: Iterable<string>;
    lock?: InferenceLock | null;
  },
): LineSnap {
  const radius = options.radius;
  const skip = new Set(options.ignoreIds || []);
  const pool = objects.filter((obj) => !skip.has(obj.id));
  const corners = pool.flatMap((obj) => lineCorners(obj, scale));
  const corner = nearestPoint(pt, corners, radius);
  if (corner) return { ...corner.point, kind: 'vertex' };
  const mid = nearestPoint(pt, pool.flatMap((obj) => lineMidpoints(obj, scale)), radius);
  if (mid) return { ...mid.point, kind: 'midpoint' };

  const edges = pool.flatMap((obj) => objectEdges(obj, scale));
  const pitch = options.gridPitch || 0;
  const gridRadius = options.gridRadius || 0;
  const from = options.from;
  const reach = options.axisRadius ?? radius;
  if (from) {
    const forced = options.lock?.type === 'x' || options.lock?.type === 'y' ? options.lock.type : null;
    const dx = pt.x - from.x;
    const dy = pt.y - from.y;
    const tolerance = Math.max(reach, Math.hypot(dx, dy) * AXIS_SLOPE);
    let axis: 'x' | 'y' | null = forced;
    if (!axis) {
      if (Math.abs(dy) <= tolerance && Math.abs(dy) <= Math.abs(dx)) axis = 'x';
      else if (Math.abs(dx) <= tolerance) axis = 'y';
    }
    if (axis) {
      const lock = axis;
      const along = lock === 'x' ? pt.x : pt.y;
      const place = (value: number) => (lock === 'x' ? { x: value, y: from.y } : { x: from.x, y: value });
      let crossing: number | null = null;
      let crossingGap = Infinity;
      for (const { a, b } of edges) {
        const value = axisCrossing(from, lock, a, b);
        if (value == null) continue;
        const gap = Math.abs(value - along);
        if (gap <= radius && gap < crossingGap) {
          crossing = value;
          crossingGap = gap;
        }
      }
      if (crossing != null) return { ...place(crossing), kind: 'edge', axis: lock };
      let align: Point | null = null;
      let alignGap = Infinity;
      for (const point of corners) {
        const gap = Math.abs((lock === 'x' ? point.x : point.y) - along);
        if (gap <= radius && gap < alignGap) {
          align = point;
          alignGap = gap;
        }
      }
      if (align) {
        return { ...place(lock === 'x' ? align.x : align.y), kind: 'axis', axis: lock, align: { x: align.x, y: align.y } };
      }
      if (pitch > 0 && gridRadius > 0) {
        const value = Math.round(along / pitch) * pitch;
        if (Math.abs(value - along) <= gridRadius) return { ...place(value), kind: 'axis', axis: lock };
      }
      return { ...place(along), kind: 'axis', axis: lock };
    }

    const directed = options.lock?.type === 'parallel' || options.lock?.type === 'perpendicular'
      ? { kind: options.lock.type, ux: options.lock.ux, uy: options.lock.uy, gap: 0 }
      : nearestDirected(from, pt, edges, reach);
    if (directed && (options.lock || directed.gap <= reach)) {
      const point = projectThrough(from, directed.ux, directed.uy, pt);
      return { ...point, kind: directed.kind, dir: { ux: directed.ux, uy: directed.uy }, align: directed.align };
    }
  }

  let onEdge: { x: number; y: number; d: number } | null = null;
  for (const { a, b } of edges) {
    const hit = projectToSegment(pt, a, b);
    if (hit.d <= radius && (!onEdge || hit.d < onEdge.d)) onEdge = hit;
  }
  if (onEdge) return { x: onEdge.x, y: onEdge.y, kind: 'edge' };
  let aligned: { point: Point; align: Point; gap: number } | null = null;
  corners.forEach((corner) => {
    const dx = Math.abs(corner.x - pt.x);
    const dy = Math.abs(corner.y - pt.y);
    if (dx <= radius && dx <= dy && (!aligned || dx < aligned.gap)) {
      aligned = { point: { x: corner.x, y: pt.y }, align: corner, gap: dx };
    }
    if (dy <= radius && dy < dx && (!aligned || dy < aligned.gap)) {
      aligned = { point: { x: pt.x, y: corner.y }, align: corner, gap: dy };
    }
  });
  if (aligned) return { ...aligned.point, kind: 'align', align: aligned.align };
  if (pitch > 0 && gridRadius > 0) {
    const dot = snapToGrid(pt, pitch);
    if (Math.hypot(dot.x - pt.x, dot.y - pt.y) <= gridRadius) return { ...dot, kind: 'grid' };
  }
  return { x: pt.x, y: pt.y, kind: 'free' };
}

/** Middle of a two-point arc whose bulge is `bulge` units off the chord, along the chord normal (-dy, dx). */
export function arcMiddle(start: Point, end: Point, bulge: number): Point {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const chord = Math.hypot(dx, dy);
  const mx = (start.x + end.x) / 2;
  const my = (start.y + end.y) / 2;
  if (!(chord > 0)) return { x: mx, y: my };
  return { x: mx - (dy / chord) * bulge, y: my + (dx / chord) * bulge };
}

/** Bulge follows the pointer across the chord, and locks to a half circle when the pointer is close to one. */
export function arcBulge(start: Point, end: Point, cursor: Point, halfSnap = 0) {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const chord = Math.hypot(dx, dy);
  if (!(chord > 0)) return { bulge: 0, half: false };
  const mx = (start.x + end.x) / 2;
  const my = (start.y + end.y) / 2;
  const bulge = (cursor.x - mx) * (-dy / chord) + (cursor.y - my) * (dx / chord);
  if (halfSnap > 0 && Math.abs(Math.abs(bulge) - chord / 2) <= halfSnap) {
    return { bulge: (bulge < 0 ? -1 : 1) * (chord / 2), half: true };
  }
  return { bulge, half: false };
}

export function blankGridPitch(unitsPerInch = blankUnitsPerInch(), spacingIn = BLANK_SHEET.spacingIn) {
  return spacingIn * unitsPerInch;
}

function segmentIntersection(a: Point, b: Point, c: Point, d: Point): Point | null {
  const dx1 = b.x - a.x;
  const dy1 = b.y - a.y;
  const dx2 = d.x - c.x;
  const dy2 = d.y - c.y;
  const den = dx1 * dy2 - dy1 * dx2;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c.x - a.x) * dy2 - (c.y - a.y) * dx2) / den;
  const u = ((c.x - a.x) * dy1 - (c.y - a.y) * dx1) / den;
  if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) return null;
  return { x: a.x + t * dx1, y: a.y + t * dy1 };
}

/**
 * Split an axis-aligned (or lightly rotated) rectangle with a cutting segment
 * when the cut hits opposite sides. Returns null if the cut does not bisect it.
 */
export function splitRectBySegment(
  rect: PlanObject,
  a: Point,
  b: Point,
  scale: number,
  makeId: () => string,
): { left: PlanObject; right: PlanObject } | null {
  if (rect.type !== 'rect') return null;
  const rotation = ((Number(rect.rotation) || 0) % 360 + 360) % 360;
  if (rotation > 0.5 && rotation < 359.5) return null;
  const w = (Number(rect.wIn) || 0) * scale;
  const h = (Number(rect.dIn) || 0) * scale;
  if (!(w > 1) || !(h > 1)) return null;
  const x = rect.x || 0;
  const y = rect.y || 0;
  const edges: Array<{ name: 'left' | 'right' | 'top' | 'bottom'; p: Point; q: Point }> = [
    { name: 'top', p: { x, y }, q: { x: x + w, y } },
    { name: 'right', p: { x: x + w, y }, q: { x: x + w, y: y + h } },
    { name: 'bottom', p: { x: x + w, y: y + h }, q: { x, y: y + h } },
    { name: 'left', p: { x, y: y + h }, q: { x, y } },
  ];
  const hits: Array<{ name: 'left' | 'right' | 'top' | 'bottom'; point: Point }> = [];
  edges.forEach((edge) => {
    const hit = segmentIntersection(a, b, edge.p, edge.q);
    if (!hit) return;
    if (hits.some((entry) => Math.hypot(entry.point.x - hit.x, entry.point.y - hit.y) < 0.5)) return;
    hits.push({ name: edge.name, point: hit });
  });
  if (hits.length < 2) return null;
  const names = new Set(hits.map((hit) => hit.name));
  const pad = Math.max(scale * 0.25, 0.5);
  if (names.has('top') && names.has('bottom')) {
    const cutX = (hits.find((hit) => hit.name === 'top')!.point.x + hits.find((hit) => hit.name === 'bottom')!.point.x) / 2;
    if (cutX <= x + pad || cutX >= x + w - pad) return null;
    const leftW = (cutX - x) / scale;
    const rightW = (x + w - cutX) / scale;
    return {
      left: { ...rect, id: makeId(), wIn: Math.round(leftW * 1000) / 1000, dIn: Number(rect.dIn) || 0, x, y, rotation: 0 },
      right: { ...rect, id: makeId(), wIn: Math.round(rightW * 1000) / 1000, dIn: Number(rect.dIn) || 0, x: cutX, y, rotation: 0 },
    };
  }
  if (names.has('left') && names.has('right')) {
    const cutY = (hits.find((hit) => hit.name === 'left')!.point.y + hits.find((hit) => hit.name === 'right')!.point.y) / 2;
    if (cutY <= y + pad || cutY >= y + h - pad) return null;
    const topD = (cutY - y) / scale;
    const bottomD = (y + h - cutY) / scale;
    return {
      left: { ...rect, id: makeId(), wIn: Number(rect.wIn) || 0, dIn: Math.round(topD * 1000) / 1000, x, y, rotation: 0 },
      right: { ...rect, id: makeId(), wIn: Number(rect.wIn) || 0, dIn: Math.round(bottomD * 1000) / 1000, x, y: cutY, rotation: 0 },
    };
  }
  return null;
}

export function applyLineSplits(
  objects: PlanObject[],
  a: Point,
  b: Point,
  scale: number,
  makeId: () => string,
) {
  const next: PlanObject[] = [];
  const created: string[] = [];
  objects.forEach((obj) => {
    if (obj.type !== 'rect') {
      next.push(obj);
      return;
    }
    const split = splitRectBySegment(obj, a, b, scale, makeId);
    if (!split) {
      next.push(obj);
      return;
    }
    next.push(split.left, split.right);
    created.push(split.left.id, split.right.id);
  });
  return { objects: next, createdIds: created };
}

export function rectHit(obj: PlanObject, pt: Point, scale: number, pad = 0) {
  const corners = rectCorners(obj, scale);
  if (corners.length < 4) return false;
  let inside = false;
  for (let i = 0, j = corners.length - 1; i < corners.length; j = i, i += 1) {
    const yi = corners[i].y;
    const yj = corners[j].y;
    const intersect = yi > pt.y !== yj > pt.y
      && pt.x < ((corners[j].x - corners[i].x) * (pt.y - yi)) / (yj - yi || 0.00001) + corners[i].x;
    if (intersect) inside = !inside;
  }
  if (inside) return true;
  if (pad <= 0) return false;
  for (let i = 0; i < corners.length; i += 1) {
    const a = corners[i];
    const b = corners[(i + 1) % corners.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    let t = len2 ? ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    if (Math.hypot(pt.x - (a.x + dx * t), pt.y - (a.y + dy * t)) <= pad) return true;
  }
  return false;
}

export function rotatePoint(point: Point, center: Point, degrees: number): Point {
  const rad = (degrees * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  return {
    x: center.x + dx * cos - dy * sin,
    y: center.y + dx * sin + dy * cos,
  };
}

export function rotateObjects(objects: PlanObject[], ids: string[], center: Point, degrees: number) {
  const moving = new Set(ids);
  return objects.map((obj) => {
    if (!moving.has(obj.id)) return obj;
    if (obj.type === 'rect' || obj.type === 'post' || obj.type === 'group' || obj.type === 'flight' || obj.type === 'fitting') {
      const next = rotatePoint({ x: obj.x || 0, y: obj.y || 0 }, center, degrees);
      return {
        ...obj,
        x: next.x,
        y: next.y,
        rotation: ((Number(obj.rotation) || 0) + degrees + 3600) % 360,
        children: obj.children?.map((child) => rotateNested(child, { x: obj.x || 0, y: obj.y || 0 }, next, degrees)),
      };
    }
    if (obj.points) {
      return {
        ...obj,
        points: obj.points.map((point) => ({ ...point, ...rotatePoint(point, center, degrees) })),
      };
    }
    if (obj.a && obj.b) {
      return {
        ...obj,
        a: rotatePoint(obj.a, center, degrees),
        b: rotatePoint(obj.b, center, degrees),
      };
    }
    return obj;
  });
}

function rotateNested(child: PlanObject, oldOrigin: Point, newOrigin: Point, degrees: number): PlanObject {
  const local = { x: (child.x || 0) - oldOrigin.x, y: (child.y || 0) - oldOrigin.y };
  const spun = rotatePoint({ x: oldOrigin.x + local.x, y: oldOrigin.y + local.y }, oldOrigin, degrees);
  return {
    ...child,
    x: newOrigin.x + (spun.x - oldOrigin.x),
    y: newOrigin.y + (spun.y - oldOrigin.y),
    rotation: ((Number(child.rotation) || 0) + degrees + 3600) % 360,
  };
}

export function selectionBounds(objects: PlanObject[], ids: string[], scale: number) {
  const wanted = new Set(ids);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  objects.forEach((obj) => {
    if (!wanted.has(obj.id)) return;
    if (obj.type === 'rect') {
      rectCorners(obj, scale).forEach((point) => {
        minX = Math.min(minX, point.x);
        minY = Math.min(minY, point.y);
        maxX = Math.max(maxX, point.x);
        maxY = Math.max(maxY, point.y);
      });
      return;
    }
    if (obj.x != null || obj.y != null) {
      minX = Math.min(minX, obj.x || 0);
      minY = Math.min(minY, obj.y || 0);
      maxX = Math.max(maxX, obj.x || 0);
      maxY = Math.max(maxY, obj.y || 0);
    }
    (obj.points || []).forEach((point) => {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    });
  });
  if (!Number.isFinite(minX)) return null;
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

export function snapOffsetToCorners(
  objects: PlanObject[],
  ids: string[],
  dx: number,
  dy: number,
  scale: number,
  threshold: number,
  gridPitch = 0,
) {
  const moving = new Set(ids);
  const movingCorners: Point[] = [];
  const fixedCorners: Point[] = [];
  objects.forEach((obj) => {
    const corners = objectVertices(obj, scale);
    if (moving.has(obj.id)) {
      corners.forEach((point) => movingCorners.push({ x: point.x + dx, y: point.y + dy }));
    } else {
      corners.forEach((point) => fixedCorners.push(point));
    }
  });
  let best = threshold + 0.001;
  let snapDx = dx;
  let snapDy = dy;
  let bestGrid = threshold + 0.001;
  let gridDx = dx;
  let gridDy = dy;
  const guides: Array<{ axis: 'x' | 'y'; at: number; from: number; to: number }> = [];
  movingCorners.forEach((from) => {
    fixedCorners.forEach((to) => {
      const dist = Math.hypot(from.x - to.x, from.y - to.y);
      if (dist < best) {
        best = dist;
        snapDx = dx + (to.x - from.x);
        snapDy = dy + (to.y - from.y);
      }
    });
    if (gridPitch > 0) {
      const grid = snapToGrid(from, gridPitch);
      const dist = Math.hypot(from.x - grid.x, from.y - grid.y);
      if (dist < bestGrid) {
        bestGrid = dist;
        gridDx = dx + (grid.x - from.x);
        gridDy = dy + (grid.y - from.y);
      }
    }
  });
  if (best > threshold && bestGrid <= threshold) {
    best = bestGrid;
    snapDx = gridDx;
    snapDy = gridDy;
  }
  if (best <= threshold) {
    const at = { x: 0, y: 0 };
    movingCorners.forEach((from) => {
      const x = from.x + (snapDx - dx);
      const y = from.y + (snapDy - dy);
      at.x = x;
      at.y = y;
    });
    guides.push({ axis: 'x', at: at.x, from: at.y - 18, to: at.y + 18 });
    guides.push({ axis: 'y', at: at.y, from: at.x - 18, to: at.x + 18 });
    return { dx: snapDx, dy: snapDy, guides };
  }
  return { dx, dy, guides: [] };
}

export function arrayCopies(objects: PlanObject[], ids: string[], delta: Point, count: number, makeId: () => string) {
  let next = objects.slice();
  let lastIds = ids.slice();
  const allCloneIds: string[] = [];
  for (let step = 0; step < count; step += 1) {
    const idMap = new Map<string, string>();
    lastIds.forEach((id) => idMap.set(id, makeId()));
    const clones = next.filter((obj) => idMap.has(obj.id)).map((obj) => cloneDraft(obj, idMap.get(obj.id) || makeId(), delta));
    next = [...next, ...clones];
    lastIds = clones.map((obj) => obj.id);
    allCloneIds.push(...lastIds);
  }
  return { objects: next, cloneIds: allCloneIds };
}

function cloneDraft(obj: PlanObject, id: string, delta: Point): PlanObject {
  return {
    ...obj,
    id,
    x: (obj.x || 0) + delta.x,
    y: (obj.y || 0) + delta.y,
    hardware: obj.hardware?.map((line) => ({ ...line })),
    footprint: obj.footprint ? { ...obj.footprint } : obj.footprint,
    points: obj.points?.map((point) => ({
      ...point,
      x: point.x + delta.x,
      y: point.y + delta.y,
      snap: point.snap ? { ...point.snap } : point.snap,
    })),
    children: obj.children?.map((child) => cloneDraft(child, `${id}:${child.id}`, delta)),
    a: obj.a ? { x: obj.a.x + delta.x, y: obj.a.y + delta.y } : obj.a,
    b: obj.b ? { x: obj.b.x + delta.x, y: obj.b.y + delta.y } : obj.b,
  };
}

export function createGroup(objects: PlanObject[], ids: string[], makeId: () => string) {
  const wanted = new Set(ids);
  const children = objects.filter((obj) => wanted.has(obj.id) && isDraftingShape(obj));
  if (!children.length) return null;
  const rest = objects.filter((obj) => !wanted.has(obj.id) || !isDraftingShape(obj));
  const xs = children.map((obj) => obj.x || 0);
  const ys = children.map((obj) => obj.y || 0);
  const origin = { x: Math.min(...xs), y: Math.min(...ys) };
  const group: PlanObject = {
    id: makeId(),
    type: 'group',
    name: 'Group',
    x: origin.x,
    y: origin.y,
    rotation: 0,
    children: children.map((child) => ({
      ...child,
      hardware: child.hardware?.map((line) => ({ ...line })),
      footprint: child.footprint ? { ...child.footprint } : child.footprint,
      points: child.points?.map((point) => ({ ...point, snap: point.snap ? { ...point.snap } : point.snap })),
      children: child.children?.map((entry) => ({ ...entry })),
    })),
  };
  return { objects: [...rest, group], groupId: group.id };
}

export function blankGridDots(
  extentW: number,
  extentH: number,
  spacingIn: number,
  unitsPerInch: number,
  windowOrigin?: Point,
) {
  const base = spacingIn * unitsPerInch;
  const majorEvery = 5;
  const dots: Array<{ x: number; y: number; major: boolean }> = [];
  if (!(base > 0) || !(extentW > 0) || !(extentH > 0)) return { dots, pitch: base || 0 };
  const originX = windowOrigin?.x || 0;
  const originY = windowOrigin?.y || 0;
  let skip = 1;
  const cols = Math.max(1, Math.ceil(extentW / base));
  const rows = Math.max(1, Math.ceil(extentH / base));
  while ((cols / skip) * (rows / skip) > 8000) skip += 1;
  const pitch = base * skip;
  const startCol = Math.ceil(originX / pitch);
  const startRow = Math.ceil(originY / pitch);
  const endCol = Math.floor((originX + extentW) / pitch);
  const endRow = Math.floor((originY + extentH) / pitch);
  for (let i = startCol; i <= endCol; i += 1) {
    for (let j = startRow; j <= endRow; j += 1) {
      const col = Math.round((i * pitch) / base);
      const row = Math.round((j * pitch) / base);
      dots.push({
        x: i * pitch,
        y: j * pitch,
        major: col % majorEvery === 0 && row % majorEvery === 0,
      });
    }
  }
  return { dots, pitch: base };
}

function pointKey(point: Point, eps: number) {
  return `${Math.round(point.x / eps)}:${Math.round(point.y / eps)}`;
}

function polygonArea(points: Point[]) {
  let sum = 0;
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index];
    const b = points[(index + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

/** Square inches covered by a shape, or null for lines, posts, and other pieces without an area. */
export function entityAreaSqIn(obj: PlanObject, scale: number): number | null {
  if (obj.type === 'rect') return Math.abs((Number(obj.wIn) || 0) * (Number(obj.dIn) || 0));
  if (obj.type === 'flight') return Math.abs((Number(obj.widthIn) || 0) * (Number(obj.lengthIn) || 0));
  if (obj.type === 'group') {
    const parts = (obj.children || [])
      .map((child) => entityAreaSqIn(child, scale))
      .filter((value): value is number => value != null);
    return parts.length ? parts.reduce((sum, value) => sum + value, 0) : null;
  }
  if ((obj.type === 'shape' || obj.type === 'landing') && (obj.points?.length || 0) >= 3 && scale > 0) {
    return polygonArea(obj.points!) / (scale * scale);
  }
  return null;
}

export function formatArea(sqIn: number | null) {
  if (sqIn == null || !Number.isFinite(sqIn)) return '';
  return `${Number((sqIn / 144).toFixed(2)).toLocaleString('en-US')} sq ft`;
}

function nearPoint(a: Point, b: Point, eps: number) {
  return Math.hypot(a.x - b.x, a.y - b.y) <= eps;
}

/** The chain, in draw order, plus the new line, when that chain lands back on its start. */
function polygonFromChain(byId: Map<string, PlanObject>, ids: string[], eps: number): Point[] | null {
  if (ids.length < 3) return null;
  const segments = ids.map((id) => byId.get(id)?.points);
  if (segments.some((points) => !points || points.length !== 2)) return null;
  const first = segments[0]!;
  const second = segments[1]!;
  let start: Point;
  let cursor: Point;
  if (nearPoint(first[1], second[0], eps) || nearPoint(first[1], second[1], eps)) {
    start = first[0];
    cursor = first[1];
  } else if (nearPoint(first[0], second[0], eps) || nearPoint(first[0], second[1], eps)) {
    start = first[1];
    cursor = first[0];
  } else {
    return null;
  }
  const points: Point[] = [{ x: start.x, y: start.y }];
  for (let index = 1; index < segments.length; index += 1) {
    const pts = segments[index]!;
    const next = nearPoint(pts[0], cursor, eps) ? pts[1] : nearPoint(pts[1], cursor, eps) ? pts[0] : null;
    if (!next) return null;
    points.push({ x: cursor.x, y: cursor.y });
    cursor = next;
  }
  if (!nearPoint(cursor, start, eps)) return null;
  if (polygonArea(points) <= 1) return null;
  return points;
}

/**
 * When a new 2-point line closes a loop of three or more lines, those lines
 * become one shape. The chain just drawn wins, so an L stays the whole L
 * even when a tread makes a smaller loop. Otherwise the tightest loop wins.
 */
export function closeLineQuad(
  objects: PlanObject[],
  newId: string,
  eps = 1.5,
  chainIds?: string[],
) {
  const lines = objects.filter((obj) => (
    obj.type === 'wall'
    && (obj.name === 'Line' || !obj.name)
    && !obj.mountingEdges?.length
    && obj.points
    && obj.points.length === 2
  ));
  const byId = new Map(lines.map((line) => [line.id, line]));
  const fresh = byId.get(newId);
  if (!fresh?.points) return null;
  if (chainIds?.length) {
    const ids = [...chainIds.filter((id) => id !== newId && byId.has(id)), newId];
    const chained = polygonFromChain(byId, ids, eps);
    if (chained) return { removeIds: ids, points: chained };
  }
  const nodes = new Map<string, Point>();
  const edges = new Map<string, Array<{ to: string; id: string }>>();
  const addNode = (point: Point) => {
    const key = pointKey(point, eps);
    if (!nodes.has(key)) nodes.set(key, { x: point.x, y: point.y });
    return key;
  };
  lines.forEach((line) => {
    const a = addNode(line.points![0]);
    const b = addNode(line.points![1]);
    if (a === b) return;
    edges.set(a, [...(edges.get(a) || []), { to: b, id: line.id }]);
    edges.set(b, [...(edges.get(b) || []), { to: a, id: line.id }]);
  });
  const start = pointKey(fresh.points[0], eps);
  const end = pointKey(fresh.points[1], eps);
  if (start === end) return null;

  const paths: Array<{ ids: string[]; nodes: string[] }> = [];
  const usedEdges = new Set<string>();
  const usedNodes = new Set<string>([end]);
  const accEdges: string[] = [];
  const accNodes: string[] = [end];
  let budget = 8000;
  const walk = (from: string) => {
    if (budget <= 0) return;
    (edges.get(from) || []).forEach((edge) => {
      if (budget <= 0) return;
      budget -= 1;
      if (edge.id === newId || usedEdges.has(edge.id)) return;
      if (edge.to === start && accEdges.length >= 2) {
        paths.push({ ids: [...accEdges, edge.id], nodes: [...accNodes, edge.to] });
        return;
      }
      if (usedNodes.has(edge.to) || accEdges.length >= 23) return;
      usedEdges.add(edge.id);
      usedNodes.add(edge.to);
      accEdges.push(edge.id);
      accNodes.push(edge.to);
      walk(edge.to);
      accEdges.pop();
      accNodes.pop();
      usedNodes.delete(edge.to);
      usedEdges.delete(edge.id);
    });
  };
  walk(end);
  if (!paths.length) return null;

  let best: { removeIds: string[]; points: Point[] } | null = null;
  let bestArea = Infinity;
  paths.forEach((path) => {
    const startPoint = nodes.get(start);
    if (!startPoint) return;
    const points = [
      startPoint,
      ...path.nodes.slice(0, -1).map((key) => nodes.get(key)).filter((point): point is Point => Boolean(point)),
    ];
    if (points.length < 3) return;
    const area = polygonArea(points);
    if (area > 1 && area < bestArea) {
      bestArea = area;
      best = { removeIds: [newId, ...path.ids], points };
    }
  });
  return best;
}

/** Closed outlines that already cover paper, so a loop inside one is not filled twice. */
function solidOutlines(obj: PlanObject, scale: number): Point[][] {
  if (obj.type === 'rect') return [rectCorners(obj, scale)];
  if (obj.type === 'flight') return [flightCorners(obj, scale)];
  if (obj.type === 'group') return (obj.children || []).flatMap((child) => solidOutlines(child, scale));
  if ((obj.type === 'shape' || obj.type === 'landing') && (obj.points?.length || 0) > 2) return [obj.points!];
  return [];
}

function insidePolygon(pt: Point, points: Point[]) {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i, i += 1) {
    const a = points[i];
    const b = points[j];
    if (a.y > pt.y !== b.y > pt.y && pt.x < ((b.x - a.x) * (pt.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/** A point well inside a polygon, including an L or U where the average of the corners can fall outside. */
function interiorPoint(points: Point[]): Point | null {
  const levels = [...new Set(points.map((point) => point.y))].sort((a, b) => a - b);
  let y = 0;
  let tallest = 0;
  for (let index = 1; index < levels.length; index += 1) {
    const gap = levels[index] - levels[index - 1];
    if (gap > tallest) {
      tallest = gap;
      y = (levels[index] + levels[index - 1]) / 2;
    }
  }
  if (!(tallest > 0)) return null;
  const xs: number[] = [];
  points.forEach((a, index) => {
    const b = points[(index + 1) % points.length];
    if (a.y > y !== b.y > y) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
  });
  xs.sort((a, b) => a - b);
  let best: Point | null = null;
  let widest = 0;
  for (let index = 0; index + 1 < xs.length; index += 2) {
    const width = xs[index + 1] - xs[index];
    if (width > widest) {
      widest = width;
      best = { x: (xs[index] + xs[index + 1]) / 2, y };
    }
  }
  return best;
}

/** Drop points that sit on a straight run, so a side made of several stair edges is one side. */
function dropStraightPoints(points: Point[]) {
  const kept = points.slice();
  for (let index = 0; index < kept.length && kept.length > 3;) {
    const before = kept[(index + kept.length - 1) % kept.length];
    const after = kept[(index + 1) % kept.length];
    if (projectToSegment(kept[index], before, after).d < 0.25) kept.splice(index, 1);
    else index += 1;
  }
  return kept;
}

/**
 * Areas a new line closes off using edges that are already on the drawing: the
 * side of a landing, a tread, a stair, or another line it touches partway along.
 * Every edge is split where another one meets it, then the area on each side of
 * the new line is traced. Areas that are already solid are left alone.
 */
export function closeAgainstShapes(
  objects: PlanObject[],
  newId: string,
  scale: number,
  eps = 1.5,
): { removeIds: string[]; shapes: Point[][] } | null {
  const isLine = (obj: PlanObject) => (
    obj.type === 'wall' && (obj.name === 'Line' || !obj.name) && !obj.mountingEdges?.length && obj.points?.length === 2
  );
  const fresh = objects.find((obj) => obj.id === newId);
  if (!fresh || !isLine(fresh)) return null;

  // Shapes go first so their exact corners win when a line end is merged into one.
  const sources = [...objects.filter((obj) => !isLine(obj)), ...objects.filter(isLine)];
  const segments = sources
    .filter((obj) => obj.type !== 'mountEdge')
    .flatMap((obj) => objectEdges(obj, scale).map((edge) => ({ ...edge, lineId: isLine(obj) ? obj.id : '' })))
    .filter((edge) => Math.hypot(edge.b.x - edge.a.x, edge.b.y - edge.a.y) > 0.01);

  // A line that stops just short of a shape is pulled onto it: a corner first, then the edge.
  const borders = segments.filter((edge) => !edge.lineId);
  const seat = (end: Point): Point => {
    const corner = nearestPoint(end, borders.flatMap((edge) => [edge.a, edge.b]), eps);
    if (corner) return corner.point;
    const spots = borders.map((edge) => projectToSegment(end, edge.a, edge.b));
    return nearestPoint(end, spots, eps)?.point || end;
  };
  segments.forEach((edge) => {
    if (!edge.lineId) return;
    edge.a = seat(edge.a);
    edge.b = seat(edge.b);
  });

  const nodes: Point[] = [];
  const cells = new Map<string, number[]>();
  const nodeAt = (point: Point) => {
    const col = Math.floor(point.x / eps);
    const row = Math.floor(point.y / eps);
    let found = -1;
    let gap = eps;
    for (let i = col - 1; i <= col + 1; i += 1) {
      for (let j = row - 1; j <= row + 1; j += 1) {
        (cells.get(`${i}:${j}`) || []).forEach((index) => {
          const distance = Math.hypot(nodes[index].x - point.x, nodes[index].y - point.y);
          if (distance <= gap) {
            gap = distance;
            found = index;
          }
        });
      }
    }
    if (found >= 0) return found;
    nodes.push({ x: point.x, y: point.y });
    const key = `${col}:${row}`;
    cells.set(key, [...(cells.get(key) || []), nodes.length - 1]);
    return nodes.length - 1;
  };
  segments.forEach((edge) => {
    nodeAt(edge.a);
    nodeAt(edge.b);
  });

  const links = new Map<number, Set<number>>();
  const lineSteps = new Map<string, Array<[number, number]>>();
  segments.forEach((edge, index) => {
    const stops: Point[] = [edge.a, edge.b];
    segments.forEach((other, otherIndex) => {
      if (otherIndex === index) return;
      if (Math.max(other.a.x, other.b.x) < Math.min(edge.a.x, edge.b.x) - eps) return;
      if (Math.min(other.a.x, other.b.x) > Math.max(edge.a.x, edge.b.x) + eps) return;
      if (Math.max(other.a.y, other.b.y) < Math.min(edge.a.y, edge.b.y) - eps) return;
      if (Math.min(other.a.y, other.b.y) > Math.max(edge.a.y, edge.b.y) + eps) return;
      [other.a, other.b].forEach((end) => {
        if (projectToSegment(end, edge.a, edge.b).d <= eps) stops.push(end);
      });
      const cross = segmentIntersection(edge.a, edge.b, other.a, other.b);
      if (cross) stops.push(cross);
    });
    const dx = edge.b.x - edge.a.x;
    const dy = edge.b.y - edge.a.y;
    const along = (point: Point) => (point.x - edge.a.x) * dx + (point.y - edge.a.y) * dy;
    const path = [...new Set(stops.map(nodeAt))].sort((a, b) => along(nodes[a]) - along(nodes[b]));
    for (let step = 1; step < path.length; step += 1) {
      const from = path[step - 1];
      const to = path[step];
      links.set(from, (links.get(from) || new Set<number>()).add(to));
      links.set(to, (links.get(to) || new Set<number>()).add(from));
      if (edge.lineId) lineSteps.set(edge.lineId, [...(lineSteps.get(edge.lineId) || []), [from, to]]);
    }
  });

  // Loose ends cannot be part of an outline.
  const loose = [...links.keys()].filter((node) => links.get(node)!.size < 2);
  while (loose.length) {
    const node = loose.pop()!;
    (links.get(node) || new Set<number>()).forEach((next) => {
      const back = links.get(next);
      back?.delete(node);
      if (back?.size === 1) loose.push(next);
    });
    links.delete(node);
  }

  const around = new Map<number, number[]>();
  const turn = (at: number, from: number) => {
    if (!around.has(at)) {
      const angle = (to: number) => Math.atan2(nodes[to].y - nodes[at].y, nodes[to].x - nodes[at].x);
      around.set(at, [...(links.get(at) || [])].sort((a, b) => angle(a) - angle(b)));
    }
    const list = around.get(at)!;
    return list[(list.indexOf(from) + list.length - 1) % list.length];
  };

  const solids = objects.flatMap((obj) => solidOutlines(obj, scale));
  const walked = new Set<string>();
  const shapes: Point[][] = [];
  const outlineSteps = new Set<string>();
  (lineSteps.get(newId) || []).flatMap(([a, b]) => [[a, b], [b, a]]).forEach(([first, second]) => {
    if (!links.get(first)?.has(second) || walked.has(`${first}>${second}`)) return;
    const ring: number[] = [];
    let from = first;
    let to = second;
    do {
      walked.add(`${from}>${to}`);
      ring.push(from);
      const next = turn(to, from);
      from = to;
      to = next;
    } while ((from !== first || to !== second) && ring.length < 5000);
    if (new Set(ring).size !== ring.length) return;
    const points = ring.map((node) => ({ ...nodes[node] }));
    // The outside of the drawing is traced the other way round, so its area is negative.
    const signed = points.reduce((sum, point, index) => {
      const next = points[(index + 1) % points.length];
      return sum + point.x * next.y - next.x * point.y;
    }, 0) / 2;
    if (signed <= eps * eps) return;
    const middle = interiorPoint(points);
    if (!middle || solids.some((outline) => insidePolygon(middle, outline))) return;
    shapes.push(dropStraightPoints(points));
    ring.forEach((node, index) => {
      const next = ring[(index + 1) % ring.length];
      outlineSteps.add(`${node}>${next}`);
      outlineSteps.add(`${next}>${node}`);
    });
  });
  if (!shapes.length) return null;

  // A line that runs past the new shape, such as a long stringer, stays on the drawing.
  const removeIds = [...lineSteps.entries()]
    .filter(([, steps]) => steps.every(([a, b]) => outlineSteps.has(`${a}>${b}`)))
    .map(([id]) => id);
  return { removeIds, shapes };
}

/** An axis-aligned closed quad is stored as a rectangle so it can be resized like one. */
export function quadToRect(points: Point[], scale: number) {
  if (points.length !== 4 || !(scale > 0)) return null;
  const slop = Math.max(0.75, scale * 0.08);
  for (let index = 0; index < 4; index += 1) {
    const a = points[index];
    const b = points[(index + 1) % 4];
    if (Math.abs(a.x - b.x) > slop && Math.abs(a.y - b.y) > slop) return null;
  }
  const minX = Math.min(...points.map((point) => point.x));
  const maxX = Math.max(...points.map((point) => point.x));
  const minY = Math.min(...points.map((point) => point.y));
  const maxY = Math.max(...points.map((point) => point.y));
  if (maxX - minX < slop || maxY - minY < slop) return null;
  return {
    x: minX,
    y: minY,
    wIn: (maxX - minX) / scale,
    dIn: (maxY - minY) / scale,
  };
}

export function formatMeasure(inches: number | null) {
  if (inches == null || !Number.isFinite(inches)) return '';
  const abs = Math.abs(inches);
  const feet = Math.floor(abs / 12);
  const inch = Math.round((abs - feet * 12) * 16) / 16;
  const whole = Math.floor(inch);
  const frac = inch - whole;
  const sixteenths = Math.round(frac * 16);
  let n = sixteenths;
  let d = 16;
  while (n && n % 2 === 0 && d % 2 === 0) {
    n /= 2;
    d /= 2;
  }
  const fracText = n ? ` ${n}/${d}` : '';
  const sign = inches < 0 ? '-' : '';
  if (feet > 0) return `${sign}${feet}'-${whole}${fracText}"`;
  return `${sign}${whole}${fracText}"`;
}
