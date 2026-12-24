/**
 * Floor plan editor. The job modal embeds it; /floor-plans opens the same editor full page.
 * Geometry is saved on the job. Hardware quantities come from the shared engine.
 */
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { HardwareRule, HardwareSheet, PlanObject } from '@paarth/floor-plan-engine';
import {
  buildHardwareSheet,
  arcPoints,
  describeRail,
  drawPxPerInch,
  flightCorners,
  formatInches,
  HARDWARE_KEYS,
  mountingEdgeSegments,
  omitObject,
  parseDistanceToInches,
  pxPerInch,
  resolvedMount,
  snapPoint,
  suggestMount,
  translatePost,
  treadLines,
} from '@paarth/floor-plan-engine';
import * as pdfjs from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  Alert,
  Box,
  Button,
  Dialog,
  IconButton,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  Menu,
  MenuItem,
  Switch,
  TextField,
  ToggleButton,
  ToggleButtonGroup,
  Typography,
} from '@mui/material';
import { Close, OpenInFull, Undo } from '@mui/icons-material';
import toast from 'react-hot-toast';
import api from '../utils/axios';
import { useAuth } from '../context/AuthContext';
import {
  applyLineSplits,
  ARC_STEPS,
  arcBulge,
  arcMiddle,
  arrayCopies,
  blankGridDots,
  blankGridPitch,
  blankUnitsPerInch,
  BLANK_SHEET,
  clampSheetScale,
  createGroup,
  entityAreaSqIn,
  formatArea,
  formatMeasure,
  intersectBoxes,
  isDraftingShape,
  type InferenceLock,
  NEWEL_SIDE_IN,
  newelHalf,
  postHardwareLines,
  railHardwareLines,
  railKindFromGeometry,
  railKindPatch,
  railStyle,
  type RailKind,
  objectVertices,
  parseArrayCount,
  parseDegrees,
  closeAgainstShapes,
  closeLineQuad,
  parseInchPair,
  quadToRect,
  rectOriginForAim,
  rectCorners,
  rectHit,
  rotateObjects,
  selectionBounds,
  sheetScaleFromWheel,
  sheetScaleStep,
  shownViewBox,
  snapDraftPoint,
  snapLinePoint,
  snapOffsetToCorners,
  type LineSnap,
} from './cadDrafting';

/** Blank border around the grid dots, in page units. */
const PAPER_MARGIN = 12;
const SELECT_STROKE = '#106a9b';
const SELECT_FILL = 'rgba(16,106,155,0.2)';

pdfjs.GlobalWorkerOptions.workerSrc = pdfWorker;

let floorPlanSave: Promise<void> = Promise.resolve();

function trackFloorPlanSave<T>(work: Promise<T>): Promise<T> {
  const settled = work.then(() => undefined, () => undefined);
  floorPlanSave = floorPlanSave.then(() => settled);
  return work;
}

type Point = { x: number; y: number };
type Tool =
  | 'select'
  | 'move'
  | 'scale'
  | 'pan'
  | 'erase'
  | 'wall'
  | 'landing'
  | 'flight'
  | 'newel'
  | 'waterfall'
  | 'line'
  | 'rail'
  | 'rect'
  | 'rotate'
  | 'measure'
  | 'mountEdge'
  | 'calibrate'
  | 'curve'
  | 'fitting';

type PageCell = { x: number; y: number; w: number; h: number };
type AlignGuide = { axis: 'x' | 'y'; at: number; from: number; to: number };

type PlanRecord = {
  id: string;
  name: string;
  background: {
    fileId: string;
    page: number;
    locked?: boolean;
    width?: number | null;
    height?: number | null;
  } | null;
  calibration: { a: Point; b: Point; inches: number } | null;
  sheetScale?: number;
  sheetOrigin?: { x?: number; y?: number } | null;
  objects: PlanObject[];
  supplies?: Array<{ key: string; qty: number }>;
};

type DraftPoint = Point & { snap?: { kind?: string; targetId?: string; style?: string; fittingKey?: string; fittingKind?: string } | null };
type RailSegment = {
  slope: string;
  pitch?: number | null;
  rise?: number | null;
  run?: number | null;
  fieldInches?: number | null;
  curve?: string;
  through?: Point | null;
};
type RailDraft = {
  points: DraftPoint[];
  segments: RailSegment[];
  preview: DraftPoint | null;
  dragging: boolean;
  rawStart?: Point;
};
/** Two-point arc: first the chord, then the bulge. */
type ArcDraft = { start: Point; end: Point | null };

const HARDWARE_GROUPS: Array<{ label: string; codes: string[] }> = [
  { label: 'L.B.   .57N   P.W.', codes: ['L.B.', '.57N', 'P.W.'] },
  { label: 'L.B.   P.W.', codes: ['L.B.', 'P.W.'] },
  { label: 'R.C.   .5N   R.W.', codes: ['R.C.', '.5N', 'R.W.'] },
  { label: 'R.D.   R.W.', codes: ['R.D.', 'R.W.'] },
];

const SHOP_SUPPLIES: Array<{ key: string; label: string }> = [
  { key: 'wo-plugs', label: 'White oak plugs, all sizes (WO)' },
  { key: 'torque-heads', label: 'Torque heads' },
  { key: 'dowels-58', label: 'Dowels (5/8")' },
  { key: 'glue-stick', label: 'Glue stick' },
  { key: 'wedges', label: 'Wedges' },
];

const DRAW_TOOLS: Array<{ id: Tool; label: string; key?: string }> = [
  { id: 'select', label: 'Select', key: 'Space' },
  { id: 'move', label: 'Move', key: 'M' },
  { id: 'scale', label: 'Scale', key: 'S' },
  { id: 'rotate', label: 'Rotate', key: 'Q' },
  { id: 'measure', label: 'Measure', key: 'T' },
  { id: 'erase', label: 'Eraser', key: 'E' },
  { id: 'line', label: 'Line', key: 'L' },
  { id: 'rail', label: 'Railing', key: 'Ctrl+R' },
  { id: 'rect', label: 'Rectangle', key: 'R' },
  { id: 'newel', label: 'Newel', key: 'N' },
  { id: 'curve', label: 'Curve', key: 'C' },
  { id: 'wall', label: 'Wall' },
  { id: 'mountEdge', label: 'Mounting edge' },
  { id: 'fitting', label: 'Fitting' },
  { id: 'pan', label: 'Pan', key: 'H' },
];

const TOOL_KEYS: Record<string, Tool> = {
  e: 'erase',
  l: 'line',
  r: 'rect',
  n: 'newel',
  c: 'curve',
  m: 'move',
  s: 'scale',
  q: 'rotate',
  t: 'measure',
  h: 'pan',
};

const ERASE_CURSOR = `url("data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28"><path d="M5 18 L14 7 L24 15 L15 26 H7 Z" fill="#f48fb1" stroke="#880e4f" stroke-width="1.6"/></svg>')}") 5 22, cell`;

function uid() {
  return crypto.randomUUID();
}

function autoPostNumber(name: string) {
  const letter = name.match(/^Post ([A-Z])$/);
  if (letter) return letter[1].charCodeAt(0) - 64;
  const digits = name.match(/^Post (\d+)$/);
  return digits ? Number(digits[1]) : null;
}

function takeNewelName(used: Set<string>, prefer: number | null) {
  if (prefer && prefer > 0 && !used.has(`Newel ${prefer}`)) {
    const label = `Newel ${prefer}`;
    used.add(label);
    return label;
  }
  let number = 1;
  while (used.has(`Newel ${number}`)) number += 1;
  const label = `Newel ${number}`;
  used.add(label);
  return label;
}

function nextPostLabel(objects: PlanObject[]) {
  const used = new Set(
    objects.filter((obj) => obj.type === 'post').map((obj) => (obj.name || '').trim()),
  );
  return takeNewelName(used, null);
}

function nextRailLabel(objects: PlanObject[]) {
  const used = new Set(
    objects.filter((obj) => obj.type === 'rail').map((obj) => (obj.name || '').trim()),
  );
  for (let index = 1; index < 500; index += 1) {
    const label = `Rail ${index}`;
    if (!used.has(label)) return label;
  }
  return `Rail ${used.size + 1}`;
}

function viewPoint(event: { clientX: number; clientY: number }, svg: SVGSVGElement) {
  const ctm = svg.getScreenCTM();
  if (ctm) {
    const point = svg.createSVGPoint();
    point.x = event.clientX;
    point.y = event.clientY;
    const local = point.matrixTransform(ctm.inverse());
    return { x: local.x, y: local.y };
  }
  const rect = svg.getBoundingClientRect();
  const box = svg.viewBox.baseVal;
  return {
    x: box.x + ((event.clientX - rect.left) / (rect.width || 1)) * box.width,
    y: box.y + ((event.clientY - rect.top) / (rect.height || 1)) * box.height,
  };
}

function planPoint(
  event: { clientX: number; clientY: number },
  svg: SVGSVGElement,
  scale = 1,
  origin?: Point,
) {
  const pt = viewPoint(event, svg);
  const x = pt.x - (origin?.x || 0);
  const y = pt.y - (origin?.y || 0);
  if (!(scale > 0) || Math.abs(scale - 1) < 1e-6) return { x, y };
  return { x: x / scale, y: y / scale };
}

function sheetOriginOf(raw?: { x?: number; y?: number } | null): Point {
  const limit = 20000;
  const x = Number(raw?.x);
  const y = Number(raw?.y);
  return {
    x: Number.isFinite(x) ? Math.max(-limit, Math.min(limit, x)) : 0,
    y: Number.isFinite(y) ? Math.max(-limit, Math.min(limit, y)) : 0,
  };
}

function withPostNames(objects: PlanObject[]) {
  const used = new Set<string>();
  let changed = false;
  const next = objects.map((obj) => {
    if (obj.type !== 'post') return obj;
    const current = (obj.name || '').trim();
    const prefer = autoPostNumber(current);
    if (current && prefer == null && !used.has(current)) {
      used.add(current);
      return obj;
    }
    const label = takeNewelName(used, prefer);
    if (label !== current) changed = true;
    return label === current ? obj : { ...obj, name: label };
  });
  return changed ? next : objects;
}

function withRailNames(objects: PlanObject[]) {
  const used = new Set<string>();
  let changed = false;
  const next = objects.map((obj) => {
    if (obj.type !== 'rail') return obj;
    const current = (obj.name || '').trim();
    if (current && !used.has(current)) {
      used.add(current);
      return obj;
    }
    changed = true;
    let index = 1;
    let label = `Rail ${index}`;
    while (used.has(label)) {
      index += 1;
      label = `Rail ${index}`;
    }
    used.add(label);
    return { ...obj, name: label };
  });
  return changed ? next : objects;
}

function withPieceNames(objects: PlanObject[]) {
  return withRailNames(withPostNames(objects));
}

function sameHardware(current: Array<{ code: string; qty: number }> | undefined, next: Array<{ code: string; qty: number }>) {
  const lines = current || [];
  return lines.length === next.length && next.every((line, index) => lines[index]?.code === line.code && lines[index]?.qty === line.qty);
}

/** Post-to-post rails keep a rake or balcony kit from the slope or the saved profile. */
function withRailKits(objects: PlanObject[]): PlanObject[] {
  let changed = false;
  const next = objects.map((obj) => {
    if (obj.type !== 'rail') return obj;
    const kind = railStyle(obj);
    if (!kind) return obj;
    const patch = railKindPatch(kind, obj);
    const hardware = patch.hardware || [];
    const segments = patch.segments || obj.segments;
    const profile = String(patch.profile || '');
    const sameSegments = (obj.segments || []).length === (segments || []).length
      && (segments || []).every((segment, index) => (obj.segments || [])[index]?.slope === segment.slope);
    if (obj.profile === profile && sameHardware(obj.hardware, hardware) && sameSegments) return obj;
    changed = true;
    return { ...obj, ...patch };
  });
  return changed ? next : objects;
}

function withPieceKits(objects: PlanObject[], plan: PlanRecord): PlanObject[] {
  return withRailKits(withPostKits(objects, plan));
}

/** Posts take their hardware from the mount. An unset mount keeps a side mount the drawing already resolved. */
function withPostKits(objects: PlanObject[], plan: PlanRecord): PlanObject[] {
  const doc = { ...plan, objects };
  let changed = false;
  const next = objects.map((obj) => {
    if (obj.type !== 'post') return obj;
    const mountMode = obj.mountMode === 'side' || (obj.mountMode !== 'top' && resolvedMount(obj, doc).mount === 'side')
      ? 'side'
      : 'top';
    const hardware = postHardwareLines(mountMode);
    const footprint = { w: NEWEL_SIDE_IN, d: NEWEL_SIDE_IN };
    const sizeMatches = obj.footprint?.w === NEWEL_SIDE_IN && obj.footprint?.d === NEWEL_SIDE_IN;
    if (obj.mountMode === mountMode && sameHardware(obj.hardware, hardware) && sizeMatches) return obj;
    changed = true;
    return { ...obj, mountMode, hardware, footprint };
  });
  return changed ? next : objects;
}

function pieceSort(obj: PlanObject) {
  const number = Number(String(obj.name || '').match(/(\d+)/)?.[1] || 0);
  return (obj.type === 'post' ? 0 : 1000) + (Number.isFinite(number) ? number : 0);
}

function pointInPoly(pt: Point, corners: Point[]) {
  let inside = false;
  for (let i = 0, j = corners.length - 1; i < corners.length; j = i, i += 1) {
    const yi = corners[i].y;
    const yj = corners[j].y;
    const intersect = yi > pt.y !== yj > pt.y
      && pt.x < ((corners[j].x - corners[i].x) * (pt.y - yi)) / (yj - yi || 0.00001) + corners[i].x;
    if (intersect) inside = !inside;
  }
  return inside;
}

function distToSegment(pt: Point, a: Point, b: Point) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(pt.x - (a.x + dx * t), pt.y - (a.y + dy * t));
}

function railStroke(
  points: Array<Point | null | undefined>,
  segments?: Array<{ curve?: string; through?: Point | null }>,
) {
  const out: Point[] = [];
  points.forEach((point, index) => {
    if (!point) return;
    const prev = index > 0 ? points[index - 1] : null;
    const segment = segments?.[index - 1];
    if (prev && segment?.curve === 'arc' && segment.through) {
      out.push(...arcPoints(prev, segment.through, point).slice(out.length ? 1 : 0));
      return;
    }
    out.push(point);
  });
  return out;
}

function selectionRect(a: Point, b: Point) {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.abs(b.x - a.x), h: Math.abs(b.y - a.y) };
}

function pointInBox(point: Point, box: { x: number; y: number; w: number; h: number }, pad = 0) {
  return point.x >= box.x - pad
    && point.x <= box.x + box.w + pad
    && point.y >= box.y - pad
    && point.y <= box.y + box.h + pad;
}

function segmentsCross(a: Point, b: Point, c: Point, d: Point) {
  const side = (p: Point, q: Point, r: Point) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
  return side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0;
}

function segmentHitsRect(a: Point, b: Point, box: { x: number; y: number; w: number; h: number }, pad = 0) {
  if (pointInBox(a, box, pad) || pointInBox(b, box, pad)) return true;
  const left = box.x - pad;
  const right = box.x + box.w + pad;
  const top = box.y - pad;
  const bottom = box.y + box.h + pad;
  const edges: Array<[Point, Point]> = [
    [{ x: left, y: top }, { x: right, y: top }],
    [{ x: right, y: top }, { x: right, y: bottom }],
    [{ x: right, y: bottom }, { x: left, y: bottom }],
    [{ x: left, y: bottom }, { x: left, y: top }],
  ];
  return edges.some(([c, d]) => segmentsCross(a, b, c, d));
}

function railSelectPad(obj: PlanObject, list: PlanObject[], scale: number | null) {
  const halves = (obj.points || []).map((point) => {
    const id = point.snap?.targetId;
    if (!id) return 0;
    const post = list.find((item) => item.id === id && item.type === 'post');
    return post ? displayHalf(post, scale) : 0;
  }).filter((value) => value > 0);
  const thickness = halves.length ? halves.reduce((sum, value) => sum + value, 0) / halves.length : 11;
  return thickness / 2;
}

function idsInRect(list: PlanObject[], a: Point, b: Point, scale: number | null) {
  const box = selectionRect(a, b);
  const ids: string[] = [];
  const px = scale && scale > 0 ? scale : blankUnitsPerInch();
  list.forEach((obj) => {
    if (obj.type === 'post') {
      const half = displayHalf(obj, scale);
      const x = (obj.x || 0) - half;
      const y = (obj.y || 0) - half;
      const hit = x < box.x + box.w && x + half * 2 > box.x && y < box.y + box.h && y + half * 2 > box.y;
      if (hit) ids.push(obj.id);
      return;
    }
    if (obj.type === 'rect' || obj.type === 'group') {
      const corners = obj.type === 'rect'
        ? rectCorners(obj, px)
        : [{ x: obj.x || 0, y: obj.y || 0 }, ...((obj.children || []).flatMap((child) => (
          child.type === 'rect' ? rectCorners(child, px) : [{ x: child.x || 0, y: child.y || 0 }]
        )))];
      const hit = corners.some((point) => pointInBox(point, box))
        || (corners.length > 1 && corners.some((point, index) => index > 0 && segmentHitsRect(corners[index - 1], point, box)));
      if (hit) ids.push(obj.id);
      return;
    }
    if (obj.type === 'rail' && obj.points?.length) {
      const stroke = railStroke(obj.points, obj.segments);
      const pad = railSelectPad(obj, list, scale);
      const hit = stroke.length === 1
        ? pointInBox(stroke[0], box, pad)
        : stroke.some((point, index) => index > 0 && segmentHitsRect(stroke[index - 1], point, box, pad));
      if (hit) ids.push(obj.id);
      return;
    }
    const points = obj.points || [];
    if (points.some((point) => point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h)) {
      ids.push(obj.id);
      return;
    }
    if ((obj.type === 'fitting' || obj.type === 'flight') && obj.x != null && obj.y != null
      && obj.x >= box.x && obj.x <= box.x + box.w && obj.y >= box.y && obj.y <= box.y + box.h) {
      ids.push(obj.id);
      return;
    }
    if (obj.type === 'mountEdge' && obj.a && obj.b) {
      const inside = [obj.a, obj.b].some((point) => point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h);
      if (inside) ids.push(obj.id);
    }
  });
  return ids;
}

function alignPosts(list: PlanObject[], x: number, y: number, threshold: number, pad: number, ignoreId?: string | string[]) {
  const skip = new Set(Array.isArray(ignoreId) ? ignoreId : ignoreId ? [ignoreId] : []);
  const others = list.filter((obj) => obj.type === 'post' && !skip.has(obj.id));
  let nextX = x;
  let nextY = y;
  let bestX = threshold + 0.001;
  let bestY = threshold + 0.001;
  others.forEach((post) => {
    const dx = Math.abs((post.x || 0) - x);
    const dy = Math.abs((post.y || 0) - y);
    if (dx < bestX) {
      bestX = dx;
      nextX = post.x || 0;
    }
    if (dy < bestY) {
      bestY = dy;
      nextY = post.y || 0;
    }
  });
  const guides: AlignGuide[] = [];
  const snappedX = bestX <= threshold;
  const snappedY = bestY <= threshold;
  if (!snappedX) nextX = x;
  if (!snappedY) nextY = y;
  if (snappedX) {
    const ys = others.filter((post) => Math.abs((post.x || 0) - nextX) < 0.5).map((post) => post.y || 0);
    ys.push(nextY);
    guides.push({ axis: 'x', at: nextX, from: Math.min(...ys) - pad, to: Math.max(...ys) + pad });
  }
  if (snappedY) {
    const xs = others.filter((post) => Math.abs((post.y || 0) - nextY) < 0.5).map((post) => post.x || 0);
    xs.push(nextX);
    guides.push({ axis: 'y', at: nextY, from: Math.min(...xs) - pad, to: Math.max(...xs) + pad });
  }
  return { x: nextX, y: nextY, guides };
}

const PLAN_INK = '#3a3d46';

const SNAP_INK: Partial<Record<LineSnap['kind'], string>> = {
  vertex: '#2e7d32',
  midpoint: '#00acc1',
  edge: '#c62828',
  parallel: '#c2185b',
  perpendicular: '#c2185b',
  align: '#1565c0',
  grid: '#106a9b',
};

/** Horizontal draws red and vertical draws green while a line is locked to that axis. */
function axisInk(axis?: 'x' | 'y') {
  if (axis === 'x') return '#d32f2f';
  if (axis === 'y') return '#2e7d32';
  return PLAN_INK;
}

function snapLabel(snap: LineSnap) {
  if (snap.kind === 'vertex') return 'Endpoint';
  if (snap.kind === 'midpoint') return 'Midpoint';
  if (snap.kind === 'edge') return 'On edge';
  if (snap.kind === 'parallel') return 'Parallel';
  if (snap.kind === 'perpendicular') return 'Perpendicular';
  if (snap.kind === 'align') return 'On line';
  if (snap.kind === 'axis') return snap.axis === 'x' ? 'On red axis' : 'On green axis';
  return '';
}

function snapInk(snap: LineSnap | null) {
  if (!snap) return PLAN_INK;
  if (snap.kind === 'parallel' || snap.kind === 'perpendicular') return '#c2185b';
  if (snap.kind === 'align') return '#1565c0';
  if (snap.axis) return axisInk(snap.axis);
  return PLAN_INK;
}

/** The point `distance` from start toward aim. With no direction yet it goes right. */
function alongAim(start: Point, aim: Point | null | undefined, distance: number): Point {
  let dx = (aim?.x ?? start.x) - start.x;
  let dy = (aim?.y ?? start.y) - start.y;
  const len = Math.hypot(dx, dy);
  if (len < 0.001) {
    dx = 1;
    dy = 0;
  } else {
    dx /= len;
    dy /= len;
  }
  return { x: start.x + dx * distance, y: start.y + dy * distance };
}

const PAINTS: Array<{ id: string; label: string; value: string }> = [
  { id: 'none', label: 'No fill', value: 'none' },
  { id: 'black', label: 'Black', value: '#1c1c1c' },
  { id: 'white', label: 'White', value: '#ffffff' },
  { id: 'gray', label: 'Gray', value: '#90a4ae' },
  { id: 'brown', label: 'Brown', value: '#6d4c41' },
  { id: 'tan', label: 'Tan', value: '#d7c4a3' },
  { id: 'blue', label: 'Blue', value: '#1565c0' },
  { id: 'red', label: 'Red', value: '#c62828' },
  { id: 'green', label: 'Green', value: '#2e7d32' },
  { id: 'gold', label: 'Gold', value: '#f9a825' },
];

function paintStyle(fill: string | undefined, picked: boolean, eraseHover: boolean) {
  if (eraseHover) return { fill: '#ffcdd2', stroke: '#c62828' };
  if (fill === 'none') {
    return { fill: picked ? SELECT_FILL : 'rgba(58,61,70,0.08)', stroke: picked ? SELECT_STROKE : PLAN_INK };
  }
  const color = fill || '#ffffff';
  if (picked) return { fill: color, stroke: SELECT_STROKE };
  if (color.toLowerCase() === '#ffffff') return { fill: '#ffffff', stroke: PLAN_INK };
  return { fill: color, stroke: color };
}

function withPaint(obj: PlanObject, color: string): PlanObject {
  const next: PlanObject = { ...obj };
  if (color) next.fill = color;
  else delete next.fill;
  if (obj.type === 'group' && obj.children) {
    next.children = obj.children.map((child) => (
      child.type === 'rect' ? withPaint(child, color) : child
    ));
  }
  return next;
}

function postEdgePoint(post: PlanObject, half: number, toward: Point) {
  const cx = post.x || 0;
  const cy = post.y || 0;
  const dx = toward.x - cx;
  const dy = toward.y - cy;
  const ax = Math.abs(dx);
  const ay = Math.abs(dy);
  if (ax < 1e-6 && ay < 1e-6) return { x: cx + half, y: cy };
  const t = half / Math.max(ax, ay);
  return { x: cx + dx * t, y: cy + dy * t };
}

function lockDirection(start: Point, cursor: Point, objects: PlanObject[]) {
  const vx = cursor.x - start.x;
  const vy = cursor.y - start.y;
  const len = Math.hypot(vx, vy);
  if (len < 1) return null;
  const candidates: Point[] = [];
  objects.forEach((obj) => {
    if (obj.type !== 'rail' || !obj.points || obj.points.length < 2) return;
    const a = obj.points[0];
    const b = obj.points[obj.points.length - 1];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) return;
    candidates.push({ x: dx / dist, y: dy / dist });
    candidates.push({ x: -dy / dist, y: dx / dist });
  });
  if (!candidates.length) candidates.push({ x: 1, y: 0 }, { x: 0, y: 1 });
  let best = candidates[0];
  let bestDot = -1;
  candidates.forEach((dir) => {
    const dot = Math.abs((vx * dir.x + vy * dir.y) / len);
    if (dot > bestDot) {
      bestDot = dot;
      const sign = vx * dir.x + vy * dir.y >= 0 ? 1 : -1;
      best = { x: dir.x * sign, y: dir.y * sign };
    }
  });
  return best;
}

function entryOnSquare(start: Point, dir: Point, cx: number, cy: number, half: number) {
  let tMin = -Infinity;
  let tMax = Infinity;
  const bounds: Array<[number, number, number]> = [
    [dir.x, cx - half - start.x, cx + half - start.x],
    [dir.y, cy - half - start.y, cy + half - start.y],
  ];
  bounds.forEach(([delta, min, max]) => {
    if (Math.abs(delta) < 1e-8) {
      if (0 < min || 0 > max) tMin = Infinity;
      return;
    }
    let t1 = min / delta;
    let t2 = max / delta;
    if (t1 > t2) {
      const swap = t1;
      t1 = t2;
      t2 = swap;
    }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
  });
  if (!(tMin > 4) || tMin > tMax) return null;
  return { x: start.x + dir.x * tMin, y: start.y + dir.y * tMin, t: tMin };
}

function paintEnds(points: DraftPoint[], thickness: number, objects: PlanObject[], selfId?: string) {
  if (points.length < 2) return points;
  const extra = thickness / 2;
  const next = points.map((point) => ({ ...point }));
  [0, next.length - 1].forEach((index) => {
    const point = points[index];
    if (point.snap?.kind === 'post' && point.snap.targetId) return;
    const joined = objects.some((obj) => (
      obj.id !== selfId
      && obj.type === 'rail'
      && (obj.points || []).some((other) => Math.hypot(other.x - point.x, other.y - point.y) < 2)
    ));
    if (!joined) return;
    const neighbor = points[index === 0 ? 1 : points.length - 2];
    const dx = point.x - neighbor.x;
    const dy = point.y - neighbor.y;
    const dist = Math.hypot(dx, dy) || 1;
    next[index] = { ...next[index], x: point.x + (dx / dist) * extra, y: point.y + (dy / dist) * extra };
  });
  return next;
}

function displayHalf(post: PlanObject, unitsPerInch: number | null) {
  void post;
  return newelHalf(unitsPerInch);
}

function lineInk(obj: PlanObject) {
  const weight = obj.lineWeight === 3 || obj.lineWeight === 6 ? obj.lineWeight : 1.5;
  return { weight, dash: obj.lineStyle === 'dotted' ? `${weight * 3} ${weight * 2}` : undefined };
}

function selectionCenter(list: PlanObject[], ids: string[]) {
  const wanted = new Set(ids);
  const points: Point[] = [];
  list.forEach((obj) => {
    if (!wanted.has(obj.id)) return;
    if (obj.x != null || obj.y != null) points.push({ x: obj.x || 0, y: obj.y || 0 });
    (obj.points || []).forEach((point) => points.push({ x: point.x, y: point.y }));
  });
  if (!points.length) return { x: 0, y: 0 };
  return {
    x: points.reduce((sum, point) => sum + point.x, 0) / points.length,
    y: points.reduce((sum, point) => sum + point.y, 0) / points.length,
  };
}

function shiftSelection(objects: PlanObject[], ids: string[], dx: number, dy: number) {
  const moving = new Set(ids);
  const next = objects.map((obj) => {
    if (!moving.has(obj.id)) return obj;
    if (obj.points) {
      return { ...obj, points: obj.points.map((point) => ({ ...point, x: point.x + dx, y: point.y + dy })) };
    }
    if (obj.type === 'mountEdge' && obj.a && obj.b) {
      return {
        ...obj,
        a: { x: obj.a.x + dx, y: obj.a.y + dy },
        b: { x: obj.b.x + dx, y: obj.b.y + dy },
      };
    }
    if (obj.type === 'group' && obj.children) {
      return {
        ...obj,
        x: (obj.x || 0) + dx,
        y: (obj.y || 0) + dy,
        children: obj.children.map((child) => ({
          ...child,
          x: (child.x || 0) + dx,
          y: (child.y || 0) + dy,
          points: child.points?.map((point) => ({ ...point, x: point.x + dx, y: point.y + dy })),
        })),
      };
    }
    return { ...obj, x: (obj.x || 0) + dx, y: (obj.y || 0) + dy };
  });
  return next.map((obj) => {
    if (obj.type !== 'rail' || moving.has(obj.id) || !obj.points) return obj;
    return {
      ...obj,
      points: obj.points.map((point) => (
        point.snap?.kind === 'post' && point.snap.targetId && moving.has(point.snap.targetId)
          ? { ...point, x: point.x + dx, y: point.y + dy }
          : point
      )),
    };
  });
}

function duplicateIds(objects: PlanObject[], ids: string[]) {
  const idMap = new Map<string, string>();
  ids.forEach((id) => idMap.set(id, uid()));
  let pool = objects.slice();
  const clones = objects.filter((obj) => idMap.has(obj.id)).map((obj) => {
    const clone: PlanObject = {
      ...obj,
      id: idMap.get(obj.id) || uid(),
      hardware: obj.hardware?.map((line) => ({ ...line })),
      footprint: obj.footprint ? { ...obj.footprint } : obj.footprint,
      points: obj.points?.map((point) => ({
        ...point,
        snap: point.snap
          ? {
              ...point.snap,
              targetId: point.snap.targetId && idMap.has(point.snap.targetId)
                ? (idMap.get(point.snap.targetId) || point.snap.targetId)
                : point.snap.targetId,
            }
          : point.snap,
      })),
    };
    if (obj.type === 'post') {
      clone.name = nextPostLabel(pool);
      pool = [...pool, clone];
    } else if (obj.type === 'rail') {
      clone.name = nextRailLabel(pool);
      pool = [...pool, clone];
    } else if (obj.type === 'group' && obj.children) {
      clone.children = obj.children.map((child) => ({
        ...child,
        id: uid(),
        hardware: child.hardware?.map((line) => ({ ...line })),
        footprint: child.footprint ? { ...child.footprint } : child.footprint,
        points: child.points?.map((point) => ({ ...point, snap: point.snap ? { ...point.snap } : point.snap })),
      }));
    }
    return clone;
  });
  return {
    objects: [...objects, ...clones],
    cloneIds: clones.map((obj) => obj.id),
    idMap,
  };
}

function applyScale(base: PlanObject[], ids: string[], center: Point, factor: number) {
  const moving = new Set(ids);
  const clamped = Math.min(6, Math.max(0.25, factor));
  return base.map((obj) => {
    if (!moving.has(obj.id)) return obj;
    if (obj.type === 'post') {
      return {
        ...obj,
        x: center.x + ((obj.x || 0) - center.x) * clamped,
        y: center.y + ((obj.y || 0) - center.y) * clamped,
      };
    }
    if (obj.type === 'rect') {
      return {
        ...obj,
        x: center.x + ((obj.x || 0) - center.x) * clamped,
        y: center.y + ((obj.y || 0) - center.y) * clamped,
        wIn: Math.max(0.25, (Number(obj.wIn) || 0) * clamped),
        dIn: Math.max(0.25, (Number(obj.dIn) || 0) * clamped),
      };
    }
    if (obj.points) {
      return {
        ...obj,
        points: obj.points.map((point) => ({
          ...point,
          x: center.x + (point.x - center.x) * clamped,
          y: center.y + (point.y - center.y) * clamped,
        })),
      };
    }
    if (obj.a && obj.b) {
      return {
        ...obj,
        a: { x: center.x + (obj.a.x - center.x) * clamped, y: center.y + (obj.a.y - center.y) * clamped },
        b: { x: center.x + (obj.b.x - center.x) * clamped, y: center.y + (obj.b.y - center.y) * clamped },
      };
    }
    return {
      ...obj,
      x: center.x + ((obj.x || 0) - center.x) * clamped,
      y: center.y + ((obj.y || 0) - center.y) * clamped,
    };
  });
}

function moveObject(objects: PlanObject[], id: string, dx: number, dy: number) {
  return objects.map((obj) => {
    if (obj.id !== id) return obj;
    if (obj.type === 'post') return translatePost(objects, id, dx, dy).find((item) => item.id === id) || obj;
    if (obj.type === 'flight' || obj.type === 'fitting') {
      return { ...obj, x: (obj.x || 0) + dx, y: (obj.y || 0) + dy };
    }
    if (obj.type === 'mountEdge' && obj.a && obj.b) {
      return {
        ...obj,
        a: { x: obj.a.x + dx, y: obj.a.y + dy },
        b: { x: obj.b.x + dx, y: obj.b.y + dy },
      };
    }
    if (obj.points) {
      return {
        ...obj,
        points: obj.points.map((point) => (
          point.snap?.kind === 'post'
            ? point
            : { ...point, x: point.x + dx, y: point.y + dy }
        )),
      };
    }
    return obj;
  });
}

function moveFreeGeometry(objects: PlanObject[], id: string, dx: number, dy: number) {
  const target = objects.find((obj) => obj.id === id);
  if (!target) return objects;
  if (target.type === 'post') return translatePost(objects, id, dx, dy);
  if (target.type === 'rail') {
    const postIds = new Set(
      (target.points || []).map((point) => (point.snap?.kind === 'post' ? point.snap.targetId : '')).filter(Boolean),
    );
    let next = objects;
    postIds.forEach((postId) => {
      next = translatePost(next, postId, dx, dy);
    });
    return next.map((obj) => {
      if (obj.id !== id || obj.type !== 'rail') return obj;
      return {
        ...obj,
        points: (obj.points || []).map((point) => (
          point.snap?.kind === 'post' ? point : { ...point, x: point.x + dx, y: point.y + dy }
        )),
      };
    });
  }
  return moveObject(objects, id, dx, dy);
}

function esc(value: unknown) {
  return String(value ?? '').replace(/[&<>"]/g, (char) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char] || char
  ));
}

const FLOOR_PLAN_RETURN_PATHS = ['/pipeline', '/pipeline-view', '/completed-jobs'];

export function floorPlanPagePath(jobId: string, fromPathname: string, planId?: string) {
  const from = FLOOR_PLAN_RETURN_PATHS.includes(fromPathname) ? fromPathname : '/pipeline';
  const params = new URLSearchParams({ jobId, from });
  if (planId) params.set('planId', planId);
  return `/floor-plans?${params.toString()}`;
}

export function floorPlanReturnHref(jobId: string, from: string | null) {
  const path = from && FLOOR_PLAN_RETURN_PATHS.includes(from) ? from : '/pipeline';
  return `${path}?${new URLSearchParams({ jobId, tab: 'floorPlans' }).toString()}`;
}

export default function FloorPlanWorkspace({
  job,
  fullPage = false,
}: {
  job: { _id?: string; title?: string };
  fullPage?: boolean;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const requestedPlanId = searchParams.get('planId');
  const { user, isAdmin } = useAuth();
  const canEditRules = Boolean(isAdmin() || user?.role === 'manager');
  const jobId = job?._id;
  const [plans, setPlans] = useState<PlanRecord[]>([]);
  const [rules, setRules] = useState<HardwareRule[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [objects, setObjects] = useState<PlanObject[]>([]);
  const [supplies, setSupplies] = useState<Array<{ key: string; qty: number }>>([]);
  const [sheetObjects, setSheetObjects] = useState<PlanObject[]>([]);
  const [editStamp, setEditStamp] = useState(0);
  const [calibration, setCalibration] = useState<PlanRecord['calibration']>(null);
  const [name, setName] = useState('');
  const [background, setBackground] = useState<PlanRecord['background']>(null);
  const [scope, setScope] = useState<'plan' | 'job'>('plan');
  const [tool, setTool] = useState<Tool>('select');
  const [copyMode, setCopyMode] = useState(false);
  const [loading, setLoading] = useState(true);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editingIds, setEditingIds] = useState<string[]>([]);
  const [marquee, setMarquee] = useState<{ start: Point; current: Point } | null>(null);
  const [selectedPoint, setSelectedPoint] = useState<number | null>(null);
  const [highlight, setHighlight] = useState<string[]>([]);
  const [cursor, setCursor] = useState<Point | null>(null);
  const [hoverId, setHoverId] = useState<string | null>(null);
  const [guides, setGuides] = useState<AlignGuide[]>([]);
  const [railDraft, setRailDraft] = useState<RailDraft | null>(null);
  const [railLockGuide, setRailLockGuide] = useState<{ a: Point; b: Point } | null>(null);
  const [arcDraft, setArcDraft] = useState<ArcDraft | null>(null);
  const [lineSnap, setLineSnap] = useState<LineSnap | null>(null);
  const [wallDraft, setWallDraft] = useState<Point[] | null>(null);
  const [rubber, setRubber] = useState<{ kind: Tool; start: Point; current: Point } | null>(null);
  const [postDraft, setPostDraft] = useState({
    name: 'Newel 1',
    kind: 'newel',
    material: 'wood',
    model: '',
    w: '',
    mountMode: 'auto',
  });
  const [railProfile, setRailProfile] = useState('');
  const [fittingKind, setFittingKind] = useState('');
  const [view, setView] = useState({ x: -40, y: -40, w: 1400, h: 900 });
  const [svgBox, setSvgBox] = useState({ w: 0, h: 0 });
  const [sheetScale, setSheetScale] = useState(1);
  const sheetScaleRef = useRef(1);
  const [sheetOrigin, setSheetOrigin] = useState<Point>({ x: 0, y: 0 });
  const sheetOriginRef = useRef<Point>({ x: 0, y: 0 });
  const [bg, setBg] = useState<{ url: string; width: number; height: number; pages: number } | null>(null);
  const [bgFailed, setBgFailed] = useState(false);
  const [pageCells, setPageCells] = useState<PageCell[]>([]);
  const [calPoints, setCalPoints] = useState<Point[]>([]);
  const [calOpen, setCalOpen] = useState(false);
  const [calText, setCalText] = useState('');
  const [rulesOpen, setRulesOpen] = useState(false);
  const [ruleDraft, setRuleDraft] = useState<HardwareRule[]>([]);
  const [jobFiles, setJobFiles] = useState<Array<{ _id: string; originalName?: string; mimetype?: string }>>([]);
  const [filePick, setFilePick] = useState('');
  const [vcb, setVcb] = useState('');
  const [paint, setPaint] = useState('#ffffff');
  const [rectStart, setRectStart] = useState<Point | null>(null);
  const [rectPreview, setRectPreview] = useState<Point | null>(null);
  const [lineStart, setLineStart] = useState<Point | null>(null);
  const [linePreview, setLinePreview] = useState<Point | null>(null);
  const lineOriginRef = useRef<Point | null>(null);
  const lineChainRef = useRef<string[]>([]);
  const [measurePoints, setMeasurePoints] = useState<Point[]>([]);
  const [measureLive, setMeasureLive] = useState<Point | null>(null);
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);
  const [sheetExtent, setSheetExtent] = useState({ w: BLANK_SHEET.gridWidth, h: BLANK_SHEET.gridHeight });
  const [placeCopy, setPlaceCopy] = useState<{
    sourceIds: string[];
    grab: Point;
    cursor: Point;
  } | null>(null);
  const placeCopyRef = useRef(placeCopy);
  placeCopyRef.current = placeCopy;
  const lastCopyDeltaRef = useRef<Point | null>(null);
  const rotatePivotRef = useRef<Point | null>(null);
  const vcbRef = useRef('');
  const commitVcbRef = useRef<() => void>(() => {});
  const svgRef = useRef<SVGSVGElement | null>(null);
  const objectsRef = useRef(objects);
  const pastRef = useRef<PlanObject[][]>([]);
  const copyModeRef = useRef(false);
  const copyTapRef = useRef(false);
  const shiftRef = useRef(false);
  const inferenceLockRef = useRef<InferenceLock | null>(null);
  const lastLineSnapRef = useRef<LineSnap | null>(null);
  const shiftLockRef = useRef(false);
  const lastClientRef = useRef<{ x: number; y: number } | null>(null);
  const railContinueRef = useRef<Point | null>(null);
  const lastPointerRef = useRef<Point | null>(null);
  copyModeRef.current = copyMode;
  const dragRef = useRef<{
    kind: string;
    id?: string;
    ids?: string[];
    index?: number;
    base?: PlanObject[];
    last: Point;
    planLast?: Point;
    originObject?: Point;
    anchor?: Point;
    copyOrigin?: Point;
    originX?: number;
    originY?: number;
    moved?: boolean;
  } | null>(null);
  const saveGen = useRef(0);
  const frameRef = useRef(0);
  const pendingMove = useRef<{ clientX: number; clientY: number } | null>(null);
  const flushMoveRef = useRef<(pt: Point, clientX: number, clientY: number) => void>(() => {});
  const erasedRef = useRef<Set<string>>(new Set());
  const ignoreClick = useRef(false);
  const activeIdRef = useRef(activeId);
  activeIdRef.current = activeId;
  const railRef = useRef(railDraft);
  const profileRef = useRef(railProfile);
  objectsRef.current = objects;
  sheetScaleRef.current = sheetScale;
  sheetOriginRef.current = sheetOrigin;
  railRef.current = railDraft;
  profileRef.current = railProfile;

  const activePlan = plans.find((plan) => plan.id === activeId) || null;

  useEffect(() => {
    if (!jobId) return undefined;
    let cancelled = false;
    (async () => {
      try {
        await floorPlanSave;
        if (cancelled) return;
        const [planRes, ruleRes] = await Promise.all([
          api.get(`/jobs/${jobId}/floor-plans`),
          api.get('/jobs/floor-plan-rules'),
        ]);
        if (cancelled) return;
        const nextPlans = planRes.data.plans || [];
        setPlans(nextPlans);
        setRules(ruleRes.data.rules || []);
        const first = nextPlans.find((plan) => plan.id === requestedPlanId) || nextPlans[0];
        if (first) {
          const named = withPieceKits(withPieceNames(first.objects || []), first);
          setActiveId(first.id);
          setObjects(named);
          setSheetObjects(named);
          setCalibration(first.calibration || null);
          setSheetScale(clampSheetScale(first.sheetScale || 1));
          setSheetOrigin(sheetOriginOf(first.sheetOrigin));
          setBackground(first.background || null);
          setName(first.name || '');
          setSupplies(Array.isArray(first.supplies) ? first.supplies : []);
          setBg(null);
          setBgFailed(false);
          if (!first.background?.fileId) {
            const units = blankUnitsPerInch();
            const left = BLANK_SHEET.scheduleWidth + BLANK_SHEET.scheduleGap;
            setView({
              x: -left - 12,
              y: -units * 8,
              w: left + BLANK_SHEET.gridWidth + 36,
              h: BLANK_SHEET.gridHeight + units * 16,
            });
            setSheetExtent({ w: BLANK_SHEET.gridWidth, h: BLANK_SHEET.gridHeight });
          }
          if (named !== first.objects) {
            setPlans((prev) => prev.map((plan) => (plan.id === first.id ? { ...plan, objects: named } : plan)));
            setDirty(true);
            setEditStamp(1);
          }
        }
      } catch (error) {
        toast.error(error?.response?.data?.error || 'Could not open floor plans');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [jobId, requestedPlanId]);

  useEffect(() => {
    if (!jobId) return undefined;
    let cancelled = false;
    api.get(`/files/job/${jobId}`)
      .then((response) => {
        if (cancelled) return;
        const list = Array.isArray(response.data) ? response.data : [];
        setJobFiles(list.filter((file) => /^(application\/pdf|image\/jpeg|image\/jpg|image\/png|image\/webp)$/.test(file?.mimetype || '')));
      })
      .catch(() => {
        if (!cancelled) setJobFiles([]);
      });
    return () => {
      cancelled = true;
    };
  }, [jobId]);

  useEffect(() => {
    if (!editStamp) return undefined;
    const gen = saveGen.current;
    const handle = setTimeout(async () => {
      const draft = draftRef.current;
      if (!draft.jobId || !draft.activeId) return;
      setSaving(true);
      try {
        const response = await trackFloorPlanSave(api.patch(`/jobs/${draft.jobId}/floor-plans/${draft.activeId}`, {
          name: draft.name,
          calibration: draft.calibration,
          sheetScale: draft.sheetScale,
          sheetOrigin: draft.sheetOrigin,
          objects: objectsRef.current,
          background: draft.background,
          supplies: draft.supplies,
        }));
        if (saveGen.current !== gen) return;
        setPlans((prev) => prev.map((plan) => (plan.id === draft.activeId ? response.data.plan : plan)));
        setDirty(false);
      } catch (error) {
        if (saveGen.current === gen) toast.error(error?.response?.data?.error || 'Could not save the floor plan');
      } finally {
        if (saveGen.current === gen) setSaving(false);
      }
    }, 1200);
    return () => clearTimeout(handle);
  }, [editStamp]);

  useEffect(() => () => {
    if (frameRef.current) cancelAnimationFrame(frameRef.current);
  }, []);

  const draftRef = useRef({
    dirty: false,
    jobId: '' as string | undefined,
    activeId: null as string | null,
    name: '',
    calibration: null as PlanRecord['calibration'],
    sheetScale: 1,
    sheetOrigin: { x: 0, y: 0 } as Point,
    background: null as PlanRecord['background'],
    supplies: [] as Array<{ key: string; qty: number }>,
  });
  draftRef.current = { dirty, jobId, activeId, name, calibration, sheetScale, sheetOrigin, background, supplies };
  useEffect(() => () => {
    const draft = draftRef.current;
    if (!draft.dirty || !draft.jobId || !draft.activeId) return;
    trackFloorPlanSave(api.patch(`/jobs/${draft.jobId}/floor-plans/${draft.activeId}`, {
      name: draft.name,
      calibration: draft.calibration,
      sheetScale: draft.sheetScale,
      sheetOrigin: draft.sheetOrigin,
      objects: objectsRef.current,
      background: draft.background,
      supplies: draft.supplies,
    })).catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;
    let blobUrl = '';
    async function loadBackground() {
      if (!jobId || !activeId || !background?.fileId) {
        setBg(null);
        setBgFailed(false);
        return;
      }
      setBg(null);
      setBgFailed(false);
      try {
        const response = await api.get(`/jobs/${jobId}/floor-plans/${activeId}/background`, { responseType: 'blob' });
        if (cancelled) return;
        const blob: Blob = response.data;
        if (blob.type === 'application/pdf') {
          const data = new Uint8Array(await blob.arrayBuffer());
          const pdf = await pdfjs.getDocument({ data }).promise;
          if (cancelled) return;
          const pageNumber = Math.min((background.page || 0) + 1, pdf.numPages);
          const page = await pdf.getPage(pageNumber);
          const viewport = page.getViewport({ scale: 1.4 });
          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          await page.render({ canvasContext: ctx, viewport }).promise;
          if (cancelled) return;
          setBg({
            url: canvas.toDataURL('image/png'),
            width: canvas.width,
            height: canvas.height,
            pages: pdf.numPages,
          });
        } else {
          blobUrl = URL.createObjectURL(blob);
          const img = new Image();
          img.onload = () => {
            if (!cancelled) {
              setBg({ url: blobUrl, width: img.naturalWidth, height: img.naturalHeight, pages: 1 });
            }
          };
          img.onerror = () => {
            if (!cancelled) setBgFailed(true);
          };
          img.src = blobUrl;
        }
      } catch {
        if (!cancelled) {
          setBg(null);
          setBgFailed(true);
        }
      }
    }
    loadBackground();
    return () => {
      cancelled = true;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [jobId, activeId, background?.fileId, background?.page]);

  useEffect(() => {
    if (!bg?.url) {
      setPageCells([]);
      return undefined;
    }
    let cancelled = false;
    findPageCells(bg.url).then((cells) => {
      if (!cancelled) setPageCells(cells);
    }).catch(() => {
      if (!cancelled) setPageCells([]);
    });
    return () => {
      cancelled = true;
    };
  }, [bg?.url]);

  const livePlan: PlanRecord = {
    id: activeId || '',
    name,
    background,
    calibration,
    objects,
  };
  const blankMode = !background?.fileId;
  const blankUnits = blankUnitsPerInch();
  const gridPitch = blankMode ? blankGridPitch(blankUnits) : 0;
  const scale = blankMode ? blankUnits : pxPerInch(livePlan);
  const drawScale = blankMode ? blankUnits : drawPxPerInch(livePlan);
  const sheet: HardwareSheet = useMemo(
    () => buildHardwareSheet(
      plans.map((plan) => (
        plan.id === activeId ? { ...plan, name, calibration, objects: sheetObjects, background } : plan
      )),
      rules,
      scope === 'plan' ? { planId: activeId } : {},
    ),
    [plans, activeId, name, calibration, sheetObjects, background, rules, scope],
  );

  function markEdit() {
    saveGen.current += 1;
    setDirty(true);
    setEditStamp((stamp) => stamp + 1);
  }

  function mutate(next: PlanObject[], record = true) {
    if (record) pastRef.current = [...pastRef.current.slice(-39), objectsRef.current];
    objectsRef.current = next;
    setObjects(next);
    setSheetObjects(next);
    markEdit();
  }

  function undo() {
    const prev = pastRef.current[pastRef.current.length - 1];
    if (!prev) return;
    pastRef.current = pastRef.current.slice(0, -1);
    objectsRef.current = prev;
    setObjects(prev);
    setSheetObjects(prev);
    markEdit();
  }

  function chooseTool(next: Tool) {
    if (next === tool) return;
    setTool(next);
    if (next !== 'move') setCopyMode(false);
    setPlaceCopy(null);
    setRailDraft(null);
    setRailLockGuide(null);
    railContinueRef.current = null;
    setArcDraft(null);
    setLineSnap(null);
    inferenceLockRef.current = null;
    lastLineSnapRef.current = null;
    shiftLockRef.current = false;
    setWallDraft(null);
    setRubber(null);
    setGuides([]);
    setCalPoints([]);
    setRectStart(null);
    setRectPreview(null);
    setLineStart(null);
    setLinePreview(null);
    lineOriginRef.current = null;
    lineChainRef.current = [];
    setMeasurePoints([]);
    setMeasureLive(null);
    setContextMenu(null);
    if (next !== 'rotate' && next !== 'rect' && next !== 'measure' && next !== 'line' && next !== 'curve') setVcb('');
    if (next === 'erase') setSelectedId(null);
    if (next === 'newel') {
      setSelectedId(null);
      setPostDraft((current) => ({
        ...current,
        kind: 'newel',
        material: 'wood',
        name: nextPostLabel(objectsRef.current),
      }));
    }
  }

  async function createPlan() {
    if (!jobId) return;
    const response = await api.post(`/jobs/${jobId}/floor-plans`, { name: plans.length ? `Plan ${plans.length + 1}` : 'Main stair' });
    const plan = response.data.plan as PlanRecord;
    setPlans((prev) => [...prev, plan]);
    if (fullPage) {
      openPlan(plan);
      return plan;
    }
    navigate(floorPlanPagePath(jobId, location.pathname, plan.id));
    return plan;
  }

  async function deletePlan(planId: string) {
    if (!jobId || !planId) return;
    const plan = plans.find((item) => item.id === planId);
    if (!window.confirm(`Delete ${plan?.name || 'this floor plan'}?`)) return;
    try {
      await api.delete(`/jobs/${jobId}/floor-plans/${planId}`);
      const rest = plans.filter((item) => item.id !== planId);
      setPlans(rest);
      if (activeId === planId) {
        if (rest[0]) openPlan(rest[0]);
        else {
          setActiveId(null);
          setObjects([]);
          setSheetObjects([]);
          objectsRef.current = [];
          setName('');
          setBackground(null);
          setCalibration(null);
          setSheetScale(1);
          setSheetOrigin({ x: 0, y: 0 });
          setSupplies([]);
          setBg(null);
          setDirty(false);
        }
      }
      toast.success('Floor plan deleted');
    } catch (error) {
      toast.error(error?.response?.data?.error || 'Could not delete that floor plan');
    }
  }

  async function persist(planId: string) {
    if (!jobId || !planId) return;
    const response = await trackFloorPlanSave(api.patch(`/jobs/${jobId}/floor-plans/${planId}`, {
      name,
      calibration,
      sheetScale: sheetScaleRef.current,
      sheetOrigin: sheetOriginRef.current,
      objects: objectsRef.current,
      background,
      supplies,
    }));
    setPlans((prev) => prev.map((plan) => (plan.id === planId ? response.data.plan : plan)));
    setDirty(false);
  }

  async function openPlan(plan: PlanRecord) {
    if (dirty && activeId && activeId !== plan.id) {
      try {
        await persist(activeId);
      } catch (error) {
        toast.error(error?.response?.data?.error || 'Could not save the floor plan');
      }
    }
    const named = withPieceKits(withPieceNames(plan.objects || []), plan);
    setActiveId(plan.id);
    setObjects(named);
    setSheetObjects(named);
    objectsRef.current = named;
    setCalibration(plan.calibration || null);
    setSheetScale(clampSheetScale(plan.sheetScale || 1));
    setSheetOrigin(sheetOriginOf(plan.sheetOrigin));
    setBackground(plan.background || null);
    setName(plan.name || '');
    setSupplies(Array.isArray(plan.supplies) ? plan.supplies : []);
    setBg(null);
    setBgFailed(false);
    setDirty(named !== plan.objects);
    if (named !== plan.objects) setEditStamp((stamp) => stamp + 1);
    setSelectedId(null);
    setSelectedPoint(null);
    pastRef.current = [];
    setRailDraft(null);
    setRailLockGuide(null);
    railContinueRef.current = null;
    setArcDraft(null);
    setLineSnap(null);
    setWallDraft(null);
    setRectStart(null);
    setRectPreview(null);
    setLineStart(null);
    setLinePreview(null);
    setMeasurePoints([]);
    setMeasureLive(null);
    setVcb('');
    setContextMenu(null);
    setHighlight([]);
    lastCopyDeltaRef.current = null;
    setSheetExtent({ w: BLANK_SHEET.gridWidth, h: BLANK_SHEET.gridHeight });
    setPlaceCopy(null);
    if (!plan.background?.fileId) {
      const units = blankUnitsPerInch();
      const left = BLANK_SHEET.scheduleWidth + BLANK_SHEET.scheduleGap;
      setView({
        x: -left - 12,
        y: -units * 8,
        w: left + BLANK_SHEET.gridWidth + 36,
        h: BLANK_SHEET.gridHeight + units * 16,
      });
    } else {
      setView({ x: -40, y: -40, w: 1400, h: 900 });
    }
  }

  async function removePlan() {
    if (!activeId) return;
    await deletePlan(activeId);
  }

  function planUnits(pixels: number) {
    const ctm = svgRef.current?.getScreenCTM();
    const viewUnits = ctm && Math.abs(ctm.a) > 0.0001
      ? pixels / Math.abs(ctm.a)
      : (svgRef.current ? (pixels * view.w) / (svgRef.current.clientWidth || 1) : pixels);
    const drawing = blankMode ? sheetScaleRef.current : 1;
    return drawing > 0 ? viewUnits / drawing : viewUnits;
  }

  function modelPoint(event: { clientX: number; clientY: number }) {
    const svg = svgRef.current;
    if (!svg) return { x: 0, y: 0 };
    return planPoint(
      event,
      svg,
      blankMode ? sheetScaleRef.current : 1,
      blankMode ? sheetOriginRef.current : undefined,
    );
  }

  function nearestPost(pt: Point) {
    let best: { post: PlanObject; half: number; distance: number } | null = null;
    const pad = planUnits(22);
    objectsRef.current.forEach((obj) => {
      if (obj.type !== 'post') return;
      const half = displayHalf(obj, scale);
      const distance = Math.hypot(pt.x - (obj.x || 0), pt.y - (obj.y || 0));
      if (distance <= half + pad && (!best || distance < best.distance)) best = { post: obj, half, distance };
    });
    return best;
  }

  function nearestRailEnd(pt: Point) {
    let best: Point | null = null;
    let bestDistance = planUnits(16);
    objectsRef.current.forEach((obj) => {
      if (obj.type !== 'rail' || !obj.points || obj.points.length < 2) return;
      [obj.points[0], obj.points[obj.points.length - 1]].forEach((point) => {
        const distance = Math.hypot(pt.x - point.x, pt.y - point.y);
        if (distance <= bestDistance) {
          bestDistance = distance;
          best = { x: point.x, y: point.y };
        }
      });
    });
    return best;
  }

  function edgeDraft(post: PlanObject, half: number, toward: Point): DraftPoint {
    const edge = postEdgePoint(post, half, toward);
    return {
      x: edge.x,
      y: edge.y,
      snap: { kind: 'post', targetId: post.id, style: 'terminates', fittingKey: '', fittingKind: '' },
    };
  }

  function snapRailEnd(pt: Point, toward: Point): DraftPoint {
    const near = nearestPost(pt);
    if (!near) return { x: pt.x, y: pt.y, snap: null };
    const other = nearestPost(toward);
    const aim = other ? { x: other.post.x || 0, y: other.post.y || 0 } : toward;
    return edgeDraft(near.post, near.half, aim);
  }

  function postOnLock(start: Point, dir: Point, cursor: Point) {
    const cursorT = (cursor.x - start.x) * dir.x + (cursor.y - start.y) * dir.y;
    let best: { x: number; y: number; t: number; post: PlanObject } | null = null;
    objectsRef.current.forEach((obj) => {
      if (obj.type !== 'post') return;
      const half = displayHalf(obj, scale);
      if (Math.hypot((obj.x || 0) - start.x, (obj.y || 0) - start.y) <= half + 1) return;
      const hit = entryOnSquare(start, dir, obj.x || 0, obj.y || 0, half);
      if (!hit || Math.abs(hit.t - cursorT) > half + planUnits(36)) return;
      if (!best || Math.abs(hit.t - cursorT) < Math.abs(best.t - cursorT)) best = { ...hit, post: obj };
    });
    return best;
  }

  function railBetween(rawStart: Point, rawEnd: Point) {
    let end = snapRailEnd(rawEnd, rawStart);
    const start = snapRailEnd(rawStart, end);
    end = snapRailEnd(rawEnd, start);
    return { start, end };
  }

  function railThickness(snaps: Array<{ targetId?: string } | null | undefined>) {
    const halves = snaps.map((snap) => {
      if (!snap?.targetId) return 0;
      const post = objectsRef.current.find((obj) => obj.id === snap.targetId && obj.type === 'post');
      return post ? displayHalf(post, scale) : 0;
    }).filter((value) => value > 0);
    if (!halves.length) return 11;
    return halves.reduce((sum, value) => sum + value, 0) / halves.length;
  }

  function snapped(pt: Point) {
    return snapPoint(livePlan, pt.x, pt.y, planUnits(18)) || { x: pt.x, y: pt.y, snap: null };
  }

  function snapThreshold() {
    const fromScreen = planUnits(18);
    if (gridPitch > 0) return Math.max(fromScreen, gridPitch * 0.48);
    return fromScreen;
  }

  function draftSnap(pt: Point, ignoreIds?: string[], skipPoints?: Point[]) {
    if (shiftRef.current) return { x: pt.x, y: pt.y, kind: 'free' as const };
    const threshold = snapThreshold();
    const rail = snapped(pt);
    if (rail.snap) return { x: rail.x, y: rail.y, kind: 'post' as const };
    return snapDraftPoint(pt, objectsRef.current, drawScale, threshold, {
      ignoreIds,
      skipPoints,
      gridPitch: blankMode ? gridPitch : 0,
    });
  }

  function lineSnapAt(pt: Point, from: Point | null): LineSnap {
    const snap = snapLinePoint(pt, objectsRef.current, drawScale, {
      from,
      radius: planUnits(14),
      axisRadius: planUnits(10),
      gridPitch: blankMode ? gridPitch : 0,
      gridRadius: planUnits(6),
      lock: inferenceLockRef.current,
    });
    lastLineSnapRef.current = snap;
    return snap;
  }

  function nearestVertex(pt: Point, ids?: string[]) {
    const threshold = planUnits(16);
    const pool = ids?.length
      ? objectsRef.current.filter((obj) => ids.includes(obj.id))
      : objectsRef.current;
    let best: { point: Point; id: string; distance: number } | null = null;
    pool.forEach((obj) => {
      objectVertices(obj, drawScale).forEach((vertex) => {
        const distance = Math.hypot(vertex.x - pt.x, vertex.y - pt.y);
        if (distance > threshold) return;
        if (!best || distance < best.distance) best = { point: vertex, id: obj.id, distance };
      });
    });
    return best;
  }

  function linedUp(x: number, y: number, ignoreId?: string | string[]) {
    return alignPosts(objectsRef.current, x, y, planUnits(10), planUnits(18), ignoreId);
  }

  function hideGuides() {
    setGuides((current) => (current.length ? [] : current));
  }

  function finishRail(dropLast: boolean) {
    const draft = railRef.current;
    if (!draft) return;
    let points = draft.points.slice();
    let segments = draft.segments.slice();
    if (dropLast && points.length > 2) {
      points = points.slice(0, -1);
      segments = segments.slice(0, -1);
    }
    while (points.length > 2) {
      const last = points[points.length - 1];
      const prev = points[points.length - 2];
      if (Math.hypot(last.x - prev.x, last.y - prev.y) >= 2) break;
      points = points.slice(0, -1);
      segments = segments.slice(0, -1);
    }
    if (points.length >= 2) {
      const ends = [points[0], points[points.length - 1]];
      const postToPost = ends.every((point) => point.snap?.kind === 'post' && point.snap.targetId)
        && ends[0].snap?.targetId !== ends[1].snap?.targetId;
      const kind: RailKind | null = postToPost
        ? (segments.some((segment) => segment.slope === 'sloped')
          ? 'rake'
          : railKindFromGeometry(points[0], points[points.length - 1]))
        : null;
      const kit = kind ? railKindPatch(kind, { id: 'draft', type: 'rail', points, segments } as PlanObject) : null;
      mutate([
        ...objectsRef.current,
        {
          id: uid(),
          type: 'rail',
          name: nextRailLabel(objectsRef.current),
          profile: kit?.profile || profileRef.current,
          points,
          segments: (kit?.segments || segments).slice(0, points.length - 1),
          ...(kit?.hardware ? { hardware: kit.hardware } : {}),
        } as PlanObject,
      ]);
    }
    setRailDraft(null);
    setRailLockGuide(null);
  }

  function finishWall(dropLast: boolean) {
    if (!wallDraft) return;
    let points = wallDraft;
    if (dropLast && points.length > 2) points = points.slice(0, -1);
    if (points.length >= 2) {
      mutate([...objectsRef.current, { id: uid(), type: 'wall', points, mountingEdges: [] }]);
    }
    setWallDraft(null);
  }

  function placePost(pt: Point) {
    const name = nextPostLabel(objectsRef.current);
    const lined = shiftRef.current ? { x: pt.x, y: pt.y, guides: [] as AlignGuide[] } : linedUp(pt.x, pt.y);
    const placed = {
      id: uid(),
      type: 'post',
      name,
      kind: postDraft.kind === 'waterfall' ? 'waterfall' : 'newel',
      material: postDraft.material,
      model: postDraft.model,
      mountMode: 'top',
      x: lined.x,
      y: lined.y,
      footprint: { w: NEWEL_SIDE_IN, d: NEWEL_SIDE_IN },
      hardware: postHardwareLines('top'),
    };
    const next = [...objectsRef.current, placed];
    mutate(next);
    setPostDraft((current) => ({ ...current, name: nextPostLabel(next) }));
    setSelectedId(null);
    setHighlight([]);
  }

  function removeSelected() {
    const ids = highlight.length ? highlight : (selectedId ? [selectedId] : []);
    if (selectedPoint != null && ids.length === 1) {
      const rail = objectsRef.current.find((obj) => obj.id === ids[0] && obj.type === 'rail');
      if (rail?.points && rail.points.length > 2) {
        const points = rail.points.filter((_, index) => index !== selectedPoint);
        const dropAt = selectedPoint === 0 ? 0 : selectedPoint - 1;
        const segments = (rail.segments || []).filter((_, index) => index !== dropAt);
        mutate(objectsRef.current.map((obj) => (
          obj.id === rail.id ? { ...obj, points, segments: segments.slice(0, points.length - 1) } : obj
        )));
        setSelectedPoint(null);
      }
      return;
    }
    if (!ids.length) return;
    let next = objectsRef.current;
    ids.forEach((id) => {
      next = omitObject(next, id).filter((obj) => !(obj.type === 'fitting' && obj.railId === id));
    });
    mutate(next);
    setSelectedId(null);
    setHighlight([]);
    setSelectedPoint(null);
  }

  function hitPad(pixels = 18) {
    const svg = svgRef.current;
    if (!svg) return pixels;
    const rect = svg.getBoundingClientRect();
    const width = svg.viewBox.baseVal.width || view.w || 1;
    const viewUnits = Math.max(12, (pixels / (rect.width || 1)) * width);
    const drawing = blankMode ? sheetScaleRef.current : 1;
    return drawing > 0 ? viewUnits / drawing : viewUnits;
  }

  function postHit(post: PlanObject, pt: Point, pad: number) {
    const half = displayHalf(post, scale);
    const x = post.x || 0;
    const y = post.y || 0;
    const labelHalf = Math.min(42, String(post.name || 'Newel').length * 3.6);
    const reach = Math.max(half, labelHalf);
    return pt.x >= x - reach - pad
      && pt.x <= x + reach + pad
      && pt.y >= y - half - pad - 18
      && pt.y <= y + half + pad;
  }

  function hitTest(pt: Point) {
    const current = objectsRef.current;
    const pad = hitPad();
    const postPad = hitPad(16);
    let nearest: { id: string; distance: number } | null = null;
    current.forEach((obj) => {
      if (obj.type !== 'post' || !postHit(obj, pt, postPad)) return;
      const distance = Math.hypot((obj.x || 0) - pt.x, (obj.y || 0) - pt.y);
      if (!nearest || distance < nearest.distance) nearest = { id: obj.id, distance };
    });
    if (nearest) return { id: nearest.id, type: 'post' as const };
    for (const obj of current) {
      if (obj.type === 'rect' && rectHit(obj, pt, drawScale, pad)) {
        return { id: obj.id, type: 'rect' as const };
      }
      if (obj.type === 'group') {
        const childHit = (obj.children || []).some((child) => (
          child.type === 'rect' ? rectHit(child, pt, drawScale, pad) : Math.hypot((child.x || 0) - pt.x, (child.y || 0) - pt.y) <= pad + 12
        ));
        if (childHit || Math.hypot((obj.x || 0) - pt.x, (obj.y || 0) - pt.y) <= pad + 12) {
          return { id: obj.id, type: 'group' as const };
        }
      }
    }
    for (const obj of current) {
      if (obj.type === 'rail') {
        for (let index = 0; index < (obj.points || []).length; index += 1) {
          const point = obj.points![index];
          if (Math.hypot(point.x - pt.x, point.y - pt.y) <= pad) {
            return { id: obj.id, type: 'rail' as const, pointIndex: index };
          }
        }
      }
      if (obj.type === 'fitting' && Math.hypot((obj.x || 0) - pt.x, (obj.y || 0) - pt.y) <= pad) {
        return { id: obj.id, type: 'fitting' as const };
      }
    }
    for (const obj of current) {
      if (obj.type === 'flight' && pointInPoly(pt, flightCorners(obj, drawScale))) return { id: obj.id, type: 'flight' as const };
      if (obj.type === 'landing' && obj.points && pointInPoly(pt, obj.points)) return { id: obj.id, type: 'landing' as const };
      if (obj.type === 'shape' && obj.points && pointInPoly(pt, obj.points)) return { id: obj.id, type: 'shape' as const };
      if (obj.type === 'rail' && obj.points) {
        const reach = pad + railThickness(obj.points.map((point) => point.snap)) / 2;
        for (let index = 0; index < obj.points.length - 1; index += 1) {
          const segment = obj.segments?.[index];
          const samples = segment?.curve === 'arc' && segment.through
            ? arcPoints(obj.points[index], segment.through, obj.points[index + 1], 12)
            : [obj.points[index], obj.points[index + 1]];
          for (let sample = 0; sample < samples.length - 1; sample += 1) {
            if (distToSegment(pt, samples[sample], samples[sample + 1]) <= reach) {
              return { id: obj.id, type: 'rail' as const };
            }
          }
        }
      }
      if (obj.type === 'wall' && obj.points) {
        for (let index = 0; index < obj.points.length - 1; index += 1) {
          if (distToSegment(pt, obj.points[index], obj.points[index + 1]) <= pad) {
            return { id: obj.id, type: 'wall' as const };
          }
        }
      }
      if (obj.type === 'mountEdge' && obj.a && obj.b && distToSegment(pt, obj.a, obj.b) <= pad) {
        return { id: obj.id, type: 'mountEdge' as const };
      }
    }
    return null;
  }

  function eraseAt(pt: Point) {
    const hit = hitTest(pt);
    if (!hit || erasedRef.current.has(hit.id)) return;
    const record = erasedRef.current.size === 0;
    erasedRef.current.add(hit.id);
    const next = omitObject(objectsRef.current, hit.id)
      .filter((obj) => !(obj.type === 'fitting' && obj.railId === hit.id));
    mutate(next, record);
    setSelectedId((current) => (current === hit.id ? null : current));
    setSelectedPoint(null);
  }

  function onContextMenu(event: React.MouseEvent<SVGSVGElement>) {
    event.preventDefault();
    if (!svgRef.current) return;
    const hit = hitTest(modelPoint(event));
    const chosen = highlight.length ? highlight : (selectedId ? [selectedId] : []);
    const drafting = objectsRef.current.filter((obj) => isDraftingShape(obj) && (
      hit && chosen.includes(hit.id) ? chosen.includes(obj.id) : (hit ? obj.id === hit.id : chosen.includes(obj.id))
    ));
    if (drafting.length || (hit && isDraftingShape(objectsRef.current.find((obj) => obj.id === hit.id)))) {
      const ids = drafting.length
        ? drafting.map((obj) => obj.id)
        : (hit ? [hit.id] : chosen.filter((id) => isDraftingShape(objectsRef.current.find((obj) => obj.id === id))));
      if (hit && !chosen.includes(hit.id)) {
        setSelectedId(hit.id);
        setHighlight(ids);
      } else if (ids.length) {
        setHighlight(ids);
        setSelectedId(ids[0]);
      }
      setContextMenu({ x: event.clientX, y: event.clientY });
      return;
    }
    if (!hit || hit.type === 'post' || hit.type !== 'rail') {
      if (hit?.type === 'post' && !chosen.includes(hit.id)) {
        setSelectedId(hit.id);
        setHighlight([hit.id]);
      }
      return;
    }
    const posts = chosen.includes(hit.id)
      ? objectsRef.current.filter((obj) => obj.type === 'rail' && chosen.includes(obj.id))
      : objectsRef.current.filter((obj) => obj.id === hit.id);
    if (!chosen.includes(hit.id)) {
      setSelectedId(hit.id);
      setHighlight([hit.id]);
    }
    setEditingIds(posts.map((post) => post.id));
  }

  function growSheetToFit(list: PlanObject[]) {
    if (background?.fileId) return;
    const bounds = selectionBounds(list, list.map((obj) => obj.id), drawScale);
    if (!bounds) return;
    const drawing = sheetScaleRef.current || 1;
    const origin = sheetOriginRef.current;
    const vis = {
      x: bounds.x * drawing + origin.x,
      y: bounds.y * drawing + origin.y,
      w: bounds.w * drawing,
      h: bounds.h * drawing,
    };
    const needW = Math.max(BLANK_SHEET.gridWidth, vis.x + vis.w + blankUnitsPerInch() * 24);
    const needH = Math.max(BLANK_SHEET.gridHeight, Math.abs(Math.min(0, vis.y)) + vis.h + blankUnitsPerInch() * 24);
    setSheetExtent((current) => (
      needW > current.w || needH > current.h
        ? { w: Math.max(current.w, needW), h: Math.max(current.h, needH) }
        : current
    ));
    setView((current) => {
      if (vis.x + vis.w < current.x + current.w && vis.y + vis.h < current.y + current.h && vis.x > current.x && vis.y > current.y) {
        return current;
      }
      const pad = blankUnitsPerInch() * 18;
      return {
        x: Math.min(current.x, vis.x - pad),
        y: Math.min(current.y, vis.y - pad),
        w: Math.max(current.w, vis.w + pad * 2),
        h: Math.max(current.h, vis.h + pad * 2),
      };
    });
  }

  function placeRectangle(origin: Point, wIn: number, dIn: number) {
    const next: PlanObject = {
      id: uid(),
      type: 'rect',
      x: origin.x,
      y: origin.y,
      wIn,
      dIn,
      rotation: 0,
      fill: paint === 'none' ? 'none' : (paint || '#ffffff'),
    };
    const list = [...objectsRef.current, next];
    mutate(list);
    setSelectedId(next.id);
    setHighlight([next.id]);
    setRectStart(null);
    setRectPreview(null);
    setVcb('');
    growSheetToFit(list);
  }

  function placePostRail(start: Point, end: Point) {
    const first = nearestPost(start);
    const second = nearestPost(end);
    if (!first || !second || first.post.id === second.post.id) return false;
    const from = { x: first.post.x || 0, y: first.post.y || 0 };
    const to = { x: second.post.x || 0, y: second.post.y || 0 };
    if (Math.hypot(to.x - from.x, to.y - from.y) < 1) return false;
    const { start: a, end: b } = railBetween(from, to);
    const kind: RailKind = railKindFromGeometry(from, to);
    const rail = {
      id: uid(),
      type: 'rail',
      name: nextRailLabel(objectsRef.current),
      points: [a, b],
      ...railKindPatch(kind),
    } as PlanObject;
    const next = [...objectsRef.current, rail];
    mutate(next);
    setSelectedId(rail.id);
    setHighlight([rail.id]);
    setLineStart(null);
    setLinePreview(null);
    lineOriginRef.current = null;
    lineChainRef.current = [];
    setVcb('');
    growSheetToFit(next);
    return true;
  }

  function placeLine(start: Point, end: Point) {
    if (Math.hypot(end.x - start.x, end.y - start.y) < 1) return false;
    if (placePostRail(start, end)) return true;
    const line: PlanObject = {
      id: uid(),
      type: 'wall',
      name: 'Line',
      points: [start, end],
      mountingEdges: [],
    };
    const split = applyLineSplits([...objectsRef.current, line], start, end, drawScale, uid);
    const reach = Math.max(2, drawScale * 0.45);
    const loop = closeLineQuad(split.objects, line.id, reach, [...lineChainRef.current, line.id]);
    const closed = loop
      ? { removeIds: loop.removeIds, shapes: [loop.points] }
      : closeAgainstShapes(split.objects, line.id, drawScale, reach);
    const fill = paint === 'none' ? 'none' : (paint || '#ffffff');
    if (closed) {
      const shapes = closed.shapes.map((points): PlanObject => {
        const rect = quadToRect(points, drawScale);
        return rect
          ? {
            id: uid(),
            type: 'rect',
            name: 'Shape',
            x: rect.x,
            y: rect.y,
            wIn: rect.wIn,
            dIn: rect.dIn,
            rotation: 0,
            fill,
          }
          : {
            id: uid(),
            type: 'shape',
            name: 'Shape',
            points,
            fill,
          };
      });
      const next = split.objects.filter((obj) => !closed.removeIds.includes(obj.id));
      next.push(...shapes);
      mutate(next);
      setSelectedId(shapes[0].id);
      setHighlight(shapes.map((shape) => shape.id));
      setLineStart(null);
      setLinePreview(null);
      lineOriginRef.current = null;
      lineChainRef.current = [];
      setVcb('');
      growSheetToFit(next);
      return true;
    }
    mutate(split.objects);
    if (split.createdIds.length) {
      setHighlight(split.createdIds);
      setSelectedId(split.createdIds[0] || null);
    } else {
      setSelectedId(line.id);
      setHighlight([line.id]);
    }
    lineChainRef.current = [...lineChainRef.current, line.id];
    setLineStart(end);
    setLinePreview(end);
    setVcb('');
    growSheetToFit(split.objects);
    return false;
  }

  function placeArc(start: Point, end: Point, bulge: number) {
    const points = Math.abs(bulge) < 0.5
      ? [start, end]
      : arcPoints(start, arcMiddle(start, end, bulge), end, ARC_STEPS);
    const arc: PlanObject = {
      id: uid(),
      type: 'wall',
      name: points.length > 2 ? 'Arc' : 'Line',
      points: points.map((point, index) => {
        if (index === 0) return { x: start.x, y: start.y };
        if (index === points.length - 1) return { x: end.x, y: end.y };
        return { x: point.x, y: point.y };
      }),
      mountingEdges: [],
    };
    const next = [...objectsRef.current, arc];
    mutate(next);
    setSelectedId(arc.id);
    setHighlight([arc.id]);
    setArcDraft(null);
    setVcb('');
    growSheetToFit(next);
  }

  function commitVcb() {
    const text = vcb.trim();
    if (!text) return;
    const count = parseArrayCount(text);
    if (count != null) {
      const ids = highlight.length ? highlight : (selectedId ? [selectedId] : []);
      const delta = lastCopyDeltaRef.current;
      if (!ids.length || !delta) {
        toast.error('Move a copy first, then type *n');
        return;
      }
      const result = arrayCopies(objectsRef.current, ids, delta, count, uid);
      mutate(result.objects);
      setHighlight(result.cloneIds);
      setSelectedId(result.cloneIds[result.cloneIds.length - 1] || null);
      setVcb('');
      growSheetToFit(result.objects);
      return;
    }
    if (tool === 'rotate') {
      const degrees = parseDegrees(text);
      if (degrees == null) return;
      const ids = highlight.length ? highlight : (selectedId ? [selectedId] : []);
      if (!ids.length) return;
      const center = rotatePivotRef.current || selectionCenter(objectsRef.current, ids);
      mutate(rotateObjects(objectsRef.current, ids, center, degrees));
      setVcb('');
      return;
    }
    if (tool === 'curve' && arcDraft) {
      const inches = parseDistanceToInches(text);
      if (inches == null || !(inches > 0)) return;
      const aim = cursor || arcDraft.start;
      if (!arcDraft.end) {
        setArcDraft({ start: arcDraft.start, end: alongAim(arcDraft.start, aim, inches * drawScale) });
        setVcb('');
        return;
      }
      const side = arcBulge(arcDraft.start, arcDraft.end, aim).bulge < 0 ? -1 : 1;
      placeArc(arcDraft.start, arcDraft.end, side * inches * drawScale);
      return;
    }
    if (tool === 'line' || lineStart) {
      const inches = parseDistanceToInches(text);
      if (inches != null && inches > 0) {
        if (!lineStart) {
          toast.error('Click a start point, aim the direction, then type the length');
          return;
        }
        const end = alongAim(lineStart, linePreview || cursor, inches * drawScale);
        const onCorner = snapLinePoint(end, objectsRef.current, drawScale, { radius: 0.5 });
        placeLine(lineStart, { x: onCorner.x, y: onCorner.y });
        return;
      }
    }
    if (tool === 'rect' && rectStart) {
      const pair = parseInchPair(text);
      if (!pair) {
        toast.error('Type width,depth in inches, like 42,10');
        return;
      }
      const aim = rectPreview || cursor;
      placeRectangle(
        rectOriginForAim(rectStart, aim, pair.w * drawScale, pair.d * drawScale),
        pair.w,
        pair.d,
      );
      return;
    }
    const pair = parseInchPair(text);
    if (pair) {
      const target = objectsRef.current.find((obj) => obj.id === selectedId);
      if (target?.type === 'rect') {
        updateSelected({ wIn: pair.w, dIn: pair.d });
        setVcb('');
        return;
      }
      if (tool === 'rect') {
        toast.error('Click a corner first, then type width,depth');
      }
    }
  }
  vcbRef.current = vcb;
  commitVcbRef.current = commitVcb;

  function onPointerDown(event: React.PointerEvent<SVGSVGElement>) {
    if (!svgRef.current || event.button === 2) return;
    shiftRef.current = event.shiftKey;
    setEditingIds([]);
    event.currentTarget.focus();
    const pt = modelPoint(event);
    if (event.button === 1 || tool === 'pan') {
      dragRef.current = {
        kind: 'pan',
        last: { x: event.clientX, y: event.clientY },
        originX: event.clientX,
        originY: event.clientY,
        moved: true,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (tool === 'erase') {
      erasedRef.current = new Set();
      eraseAt(pt);
      dragRef.current = { kind: 'erase', last: pt };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (tool === 'rail' && !railRef.current) {
      const continued = railContinueRef.current;
      railContinueRef.current = null;
      const near = continued ? null : nearestPost(pt);
      const joint = near || continued ? null : nearestRailEnd(pt);
      const origin = continued || (near ? { x: near.post.x || 0, y: near.post.y || 0 } : (joint || pt));
      const draft: RailDraft = {
        rawStart: { x: origin.x, y: origin.y },
        points: [{ x: origin.x, y: origin.y }],
        segments: [],
        preview: { x: origin.x, y: origin.y },
        dragging: true,
      };
      railRef.current = draft;
      setRailDraft(draft);
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (tool === 'line') {
      const snap = lineSnapAt(pt, lineStart);
      let at: Point = { x: snap.x, y: snap.y };
      if (!lineStart) {
        setLineStart(at);
        setLinePreview(at);
        lineOriginRef.current = at;
        lineChainRef.current = [];
        setVcb('');
      } else {
        const origin = lineOriginRef.current;
        if (origin && lineChainRef.current.length >= 3) {
          const reach = Math.max(planUnits(12), drawScale * 0.75);
          if (Math.hypot(at.x - origin.x, at.y - origin.y) <= reach) at = { x: origin.x, y: origin.y };
        }
        placeLine(lineStart, at);
      }
      ignoreClick.current = true;
      return;
    }
    if (tool === 'curve') {
      const snap = lineSnapAt(pt, arcDraft && !arcDraft.end ? arcDraft.start : null);
      const at = { x: snap.x, y: snap.y };
      if (!arcDraft) {
        setArcDraft({ start: at, end: null });
        setVcb('');
      } else if (!arcDraft.end) {
        if (Math.hypot(at.x - arcDraft.start.x, at.y - arcDraft.start.y) >= 1) {
          setArcDraft({ start: arcDraft.start, end: at });
          setVcb('');
        }
      } else {
        placeArc(arcDraft.start, arcDraft.end, arcBulge(arcDraft.start, arcDraft.end, at, planUnits(10)).bulge);
      }
      ignoreClick.current = true;
      return;
    }
    if (tool === 'landing' || tool === 'mountEdge') {
      setRubber({ kind: tool, start: pt, current: pt });
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (tool === 'move' || tool === 'scale') {
      const at = draftSnap(pt);
      if (tool === 'move' && event.shiftKey) {
        const hit = hitTest(pt);
        if (hit) {
          const next = highlight.includes(hit.id)
            ? highlight.filter((id) => id !== hit.id)
            : [...highlight, hit.id];
          setHighlight(next);
          setSelectedId(next[next.length - 1] || null);
          ignoreClick.current = true;
          return;
        }
      }
      if (tool === 'move' && copyModeRef.current) {
        if (placeCopyRef.current) {
          const grab = placeCopyRef.current.grab;
          const sourceIds = placeCopyRef.current.sourceIds;
          const dx = at.x - grab.x;
          const dy = at.y - grab.y;
          const dup = duplicateIds(objectsRef.current, sourceIds);
          const placed = shiftSelection(dup.objects, dup.cloneIds, dx, dy);
          mutate(placed);
          setHighlight(dup.cloneIds);
          setSelectedId(dup.cloneIds[0] || null);
          lastCopyDeltaRef.current = { x: dx, y: dy };
          setPlaceCopy(null);
          ignoreClick.current = true;
          return;
        }
        const chosen = highlight.length ? highlight.slice() : (selectedId ? [selectedId] : []);
        const hit = hitTest(pt);
        const ids = hit && chosen.includes(hit.id) ? chosen : (hit ? [hit.id] : chosen);
        if (hit && !chosen.includes(hit.id)) {
          setSelectedId(hit.id);
          setHighlight([hit.id]);
        }
        if (!ids.length) return;
        const vertex = nearestVertex(at, ids) || nearestVertex(pt, ids);
        const grab = vertex?.point || selectionCenter(objectsRef.current, ids);
        const sourceIds = vertex && ids.includes(vertex.id) ? ids : ids;
        setSelectedId(sourceIds[0]);
        setHighlight(sourceIds);
        setPlaceCopy({ sourceIds, grab, cursor: at });
        ignoreClick.current = true;
        return;
      }
      const hit = hitTest(pt);
      const ids = hit && highlight.includes(hit.id) ? highlight.slice() : (hit ? [hit.id] : highlight.slice());
      if (hit && !highlight.includes(hit.id)) {
        setSelectedId(hit.id);
        setHighlight([hit.id]);
      }
      if (tool === 'scale') {
        if (!ids.length) return;
        dragRef.current = {
          kind: 'pending-scale',
          ids,
          anchor: selectionCenter(objectsRef.current, ids),
          planLast: pt,
          base: objectsRef.current.map((obj) => ({
            ...obj,
            points: obj.points?.map((point) => ({ ...point, snap: point.snap ? { ...point.snap } : point.snap })),
            footprint: obj.footprint ? { ...obj.footprint } : obj.footprint,
            hardware: obj.hardware?.map((line) => ({ ...line })),
          })),
          last: { x: event.clientX, y: event.clientY },
          originX: event.clientX,
          originY: event.clientY,
          moved: false,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        return;
      }
      if (!hit) {
        dragRef.current = {
          kind: blankMode ? 'pan-grid' : 'pan',
          last: { x: event.clientX, y: event.clientY },
          originX: event.clientX,
          originY: event.clientY,
          moved: false,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        return;
      }
      dragRef.current = {
        kind: 'pending-move',
        id: hit.id,
        ids: highlight.includes(hit.id) ? highlight.slice() : [hit.id],
        last: { x: event.clientX, y: event.clientY },
        planLast: at,
        originX: event.clientX,
        originY: event.clientY,
        moved: false,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (tool === 'rect') {
      const at = draftSnap(pt);
      if (!rectStart) {
        setRectStart(at);
        setRectPreview(at);
      } else {
        const wIn = Math.abs(at.x - rectStart.x) / drawScale;
        const dIn = Math.abs(at.y - rectStart.y) / drawScale;
        if (wIn >= 0.5 && dIn >= 0.5) {
          placeRectangle(
            { x: Math.min(rectStart.x, at.x), y: Math.min(rectStart.y, at.y) },
            Math.round(wIn * 100) / 100,
            Math.round(dIn * 100) / 100,
          );
        } else {
          setRectStart(at);
          setRectPreview(at);
        }
      }
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (tool === 'measure') {
      const at = draftSnap(pt);
      if (!measurePoints.length) {
        setMeasurePoints([at]);
        setMeasureLive(at);
      } else if (measurePoints.length === 1) {
        setMeasurePoints([measurePoints[0], at]);
        setMeasureLive(null);
        const inches = Math.hypot(at.x - measurePoints[0].x, at.y - measurePoints[0].y) / drawScale;
        setVcb(formatMeasure(inches));
      } else {
        setMeasurePoints([at]);
        setMeasureLive(at);
      }
      return;
    }
    if (tool === 'rotate') {
      const ids = highlight.length ? highlight : (selectedId ? [selectedId] : []);
      if (!ids.length) return;
      const center = selectionCenter(objectsRef.current, ids);
      rotatePivotRef.current = center;
      dragRef.current = {
        kind: 'pending-rotate',
        ids,
        anchor: center,
        planLast: pt,
        base: objectsRef.current.map((obj) => ({
          ...obj,
          points: obj.points?.map((point) => ({ ...point, snap: point.snap ? { ...point.snap } : point.snap })),
          children: obj.children?.map((child) => ({ ...child })),
          footprint: obj.footprint ? { ...obj.footprint } : obj.footprint,
          hardware: obj.hardware?.map((line) => ({ ...line })),
        })),
        last: { x: event.clientX, y: event.clientY },
        originX: event.clientX,
        originY: event.clientY,
        moved: false,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
      return;
    }
    if (tool === 'select' || tool === 'newel') {
      const hit = hitTest(pt);
      if (tool === 'newel') {
        if (hit?.type !== 'post') return;
        setSelectedId(hit.id);
        setHighlight([hit.id]);
        setSelectedPoint(null);
        ignoreClick.current = true;
        return;
      }
      if (event.ctrlKey || event.metaKey) {
        dragRef.current = {
          kind: 'pending-pan',
          last: { x: event.clientX, y: event.clientY },
          planLast: pt,
          originX: event.clientX,
          originY: event.clientY,
          moved: false,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
        return;
      }
      dragRef.current = {
        kind: 'pending-select',
        id: hit?.id,
        ids: event.shiftKey ? highlight.slice() : [],
        last: { x: event.clientX, y: event.clientY },
        planLast: pt,
        originX: event.clientX,
        originY: event.clientY,
        moved: false,
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  }

  function showObjects(next: PlanObject[]) {
    objectsRef.current = next;
    setObjects(next);
  }

  function updateRailDraft(pt: Point) {
    const draft = railRef.current;
    if (!draft?.rawStart) return null;
    const rawStart = draft.rawStart;
    let aim = pt;
    let locked: Point | null = null;
    if (shiftRef.current) {
      locked = lockDirection(rawStart, pt, objectsRef.current);
      if (locked) {
        const travel = (pt.x - rawStart.x) * locked.x + (pt.y - rawStart.y) * locked.y;
        aim = {
          x: rawStart.x + locked.x * Math.max(travel, 0),
          y: rawStart.y + locked.y * Math.max(travel, 0),
        };
      }
    }
    let ends: { start: DraftPoint; end: DraftPoint };
    if (locked) {
      const hit = postOnLock(rawStart, locked, aim);
      const startNear = nearestPost(rawStart);
      const start = startNear
        ? edgeDraft(startNear.post, startNear.half, aim)
        : { x: rawStart.x, y: rawStart.y, snap: null };
      const end = hit
        ? { x: hit.x, y: hit.y, snap: { kind: 'post', targetId: hit.post.id, style: 'terminates', fittingKey: '', fittingKind: '' } }
        : { x: aim.x, y: aim.y, snap: null };
      ends = { start, end };
      const span = Math.max(view.w, view.h);
      setRailLockGuide({
        a: { x: rawStart.x - locked.x * span, y: rawStart.y - locked.y * span },
        b: { x: rawStart.x + locked.x * span, y: rawStart.y + locked.y * span },
      });
    } else {
      const near = nearestPost(pt);
      if (near) aim = { x: near.post.x || 0, y: near.post.y || 0 };
      else {
        const joint = nearestRailEnd(pt);
        if (joint) aim = joint;
      }
      ends = railBetween(rawStart, aim);
      setRailLockGuide(null);
    }
    const next = { ...draft, points: [ends.start], preview: ends.end };
    railRef.current = next;
    setRailDraft(next);
    return ends;
  }

  function flushMove(pt: Point, clientX: number, clientY: number) {
    lastPointerRef.current = pt;
    const drag = dragRef.current;
    const under = hitTest(pt);
    const railNear = tool === 'rail' ? nearestPost(pt) : null;
    const nextHover = railNear?.post.id || ((under?.type === 'post' || under?.type === 'rail') ? under.id : null);
    setHoverId((current) => (current === nextHover ? current : nextHover));
    const placing = placeCopyRef.current;
    if (placing) {
      const at = draftSnap(pt, undefined, [placing.grab]);
      setPlaceCopy({ ...placing, cursor: at });
      setCursor(at);
      setGuides([
        { axis: 'x', at: at.x, from: at.y - planUnits(18), to: at.y + planUnits(18) },
        { axis: 'y', at: at.y, from: at.x - planUnits(18), to: at.x + planUnits(18) },
      ]);
      return;
    }
    if ((tool === 'line' || tool === 'curve') && !drag) {
      const from = tool === 'line' ? lineStart : (arcDraft && !arcDraft.end ? arcDraft.start : null);
      const at = lineSnapAt(pt, from);
      setCursor(at);
      setLineSnap(at);
      hideGuides();
      if (tool === 'line' && lineStart) setLinePreview({ x: at.x, y: at.y });
      return;
    }
    if (tool === 'move' && copyModeRef.current) {
      const at = draftSnap(pt);
      setCursor(at);
      if (at.kind === 'vertex' || at.kind === 'grid') {
        setGuides([
          { axis: 'x', at: at.x, from: at.y - planUnits(14), to: at.y + planUnits(14) },
          { axis: 'y', at: at.y, from: at.x - planUnits(14), to: at.x + planUnits(14) },
        ]);
      } else {
        hideGuides();
      }
    } else if (tool === 'move' || tool === 'scale' || tool === 'rotate') {
      setCursor(blankMode ? draftSnap(pt) : pt);
    }
    if (tool === 'rect' && rectStart) setRectPreview(draftSnap(pt));
    if (tool === 'measure' && measurePoints.length === 1) {
      const at = draftSnap(pt);
      setMeasureLive(at);
      const inches = Math.hypot(at.x - measurePoints[0].x, at.y - measurePoints[0].y) / drawScale;
      setVcb(formatMeasure(inches));
    }
    const placingPost = tool === 'newel' && drag?.kind !== 'object' && drag?.kind !== 'point' && drag?.kind !== 'pending-move';
    if (placingPost) {
      if (shiftRef.current) {
        setCursor(pt);
        hideGuides();
      } else {
        const lined = linedUp(pt.x, pt.y);
        const at = blankMode ? draftSnap({ x: lined.x, y: lined.y }) : { x: lined.x, y: lined.y };
        setCursor(at);
        setGuides(lined.guides);
      }
    } else if (tool === 'wall' || tool === 'curve' || tool === 'erase' || tool === 'rect' || tool === 'measure' || tool === 'select' || blankMode) {
      const at = draftSnap(pt);
      setCursor(at);
      if (blankMode && (at.kind === 'grid' || at.kind === 'vertex') && !drag) {
        setGuides([
          { axis: 'x', at: at.x, from: at.y - planUnits(12), to: at.y + planUnits(12) },
          { axis: 'y', at: at.y, from: at.x - planUnits(12), to: at.x + planUnits(12) },
        ]);
      } else if (!drag && tool !== 'move') {
        hideGuides();
      }
    }
    if (drag?.kind === 'erase') {
      eraseAt(pt);
      return;
    }
    if (rubber) {
      setRubber({ ...rubber, current: pt });
      return;
    }
    if (railRef.current && (tool === 'rail' || tool === 'curve') && drag?.kind !== 'pending-move' && drag?.kind !== 'object' && drag?.kind !== 'point') {
      if (tool === 'rail' && railRef.current.rawStart) {
        updateRailDraft(pt);
      } else if (tool === 'rail') {
        const at = snapped(pt);
        const free = at.snap ? at : draftSnap(pt);
        setRailDraft((draft) => (draft ? { ...draft, preview: { x: free.x, y: free.y, snap: at.snap || null } } : draft));
      }
      return;
    }
    if (!drag) return;
    const originX = drag.originX ?? clientX;
    const originY = drag.originY ?? clientY;
    if (!drag.moved && Math.hypot(clientX - originX, clientY - originY) < 5) return;
    if (!drag.moved) {
      drag.moved = true;
      if (drag.kind === 'pending-move' && drag.id) {
        pastRef.current = [...pastRef.current.slice(-39), objectsRef.current];
        let ids = drag.ids?.length ? drag.ids : [drag.id];
        const moving = objectsRef.current.find((obj) => obj.id === drag.id);
        if (moving?.type === 'post' && drag.planLast) {
          drag.originObject = { x: moving.x || 0, y: moving.y || 0 };
          drag.anchor = { x: drag.planLast.x, y: drag.planLast.y };
        }
        drag.copyOrigin = selectionCenter(objectsRef.current, ids);
        drag.kind = 'object';
      } else if (drag.kind === 'pending-scale') {
        pastRef.current = [...pastRef.current.slice(-39), objectsRef.current];
        drag.kind = 'scale';
      } else if (drag.kind === 'pending-rotate') {
        pastRef.current = [...pastRef.current.slice(-39), objectsRef.current];
        drag.kind = 'rotate';
      } else if (drag.kind === 'pending-pan') {
        drag.kind = 'pan';
        drag.last = { x: clientX, y: clientY };
      } else if (drag.kind === 'pending-select') {
        drag.kind = 'select';
      }
    }
    if (drag.kind === 'rotate' && drag.anchor && drag.planLast && drag.base && drag.ids) {
      const start = Math.atan2(drag.planLast.y - drag.anchor.y, drag.planLast.x - drag.anchor.x);
      const now = Math.atan2(pt.y - drag.anchor.y, pt.x - drag.anchor.x);
      const degrees = ((now - start) * 180) / Math.PI;
      showObjects(rotateObjects(drag.base, drag.ids, drag.anchor, degrees));
      setVcb(`${Math.round(degrees * 10) / 10}`);
      return;
    }
    if (drag.kind === 'select' && drag.planLast) {
      const found = idsInRect(objectsRef.current, drag.planLast, pt, scale);
      const ids = drag.ids?.length ? [...new Set([...drag.ids, ...found])] : found;
      setMarquee({ start: drag.planLast, current: pt });
      setHighlight(ids);
      setSelectedId(ids[0] || null);
      setSelectedPoint(null);
      return;
    }
    if (drag.kind === 'scale' && drag.anchor && drag.planLast && drag.base && drag.ids) {
      const start = Math.hypot(drag.planLast.x - drag.anchor.x, drag.planLast.y - drag.anchor.y);
      const now = Math.hypot(pt.x - drag.anchor.x, pt.y - drag.anchor.y);
      const factor = 1 + (now - start) / planUnits(140);
      showObjects(applyScale(drag.base, drag.ids, drag.anchor, factor));
      return;
    }
    if (drag.kind === 'pan' || drag.kind === 'pan-grid') {
      const svg = svgRef.current;
      if (!svg) return;
      const rect = svg.getBoundingClientRect();
      const dx = ((clientX - drag.last.x) / (rect.width || 1)) * view.w;
      const dy = ((clientY - drag.last.y) / (rect.height || 1)) * view.h;
      drag.last = { x: clientX, y: clientY };
      if (drag.kind === 'pan-grid') {
        const limit = 20000;
        const next = {
          x: Math.max(-limit, Math.min(limit, sheetOriginRef.current.x + dx)),
          y: Math.max(-limit, Math.min(limit, sheetOriginRef.current.y + dy)),
        };
        sheetOriginRef.current = next;
        setSheetOrigin(next);
        return;
      }
      setView((current) => ({ ...current, x: current.x - dx, y: current.y - dy }));
      return;
    }
    if (drag.id && drag.planLast && (drag.kind === 'object' || drag.kind === 'point')) {
      const moving = objectsRef.current.find((obj) => obj.id === drag.id);
      const group = drag.ids?.length ? drag.ids : [drag.id];
      if (drag.kind === 'object' && moving?.type === 'post' && drag.originObject && drag.anchor) {
        const rawX = drag.originObject.x + (pt.x - drag.anchor.x);
        const rawY = drag.originObject.y + (pt.y - drag.anchor.y);
        if (shiftRef.current) {
          const dx = rawX - (moving.x || 0);
          const dy = rawY - (moving.y || 0);
          hideGuides();
          if (dx || dy) showObjects(shiftSelection(objectsRef.current, group, dx, dy));
          return;
        }
        const lined = linedUp(rawX, rawY, group);
        let dx = lined.x - (moving.x || 0);
        let dy = lined.y - (moving.y || 0);
        const snapped = snapOffsetToCorners(objectsRef.current, group, dx, dy, drawScale, planUnits(12), gridPitch);
        dx = snapped.dx;
        dy = snapped.dy;
        setGuides(snapped.guides.length ? snapped.guides : lined.guides);
        if (dx || dy) showObjects(shiftSelection(objectsRef.current, group, dx, dy));
        return;
      }
      if (drag.kind === 'object' && (group.length > 1 || moving?.type === 'rect' || moving?.type === 'group')) {
        const rawDx = pt.x - drag.planLast.x;
        const rawDy = pt.y - drag.planLast.y;
        if (shiftRef.current) {
          hideGuides();
          drag.planLast = pt;
          if (rawDx || rawDy) showObjects(shiftSelection(objectsRef.current, group, rawDx, rawDy));
          return;
        }
        const snapped = snapOffsetToCorners(objectsRef.current, group, rawDx, rawDy, drawScale, planUnits(12), gridPitch);
        setGuides(snapped.guides);
        drag.planLast = { x: drag.planLast.x + snapped.dx, y: drag.planLast.y + snapped.dy };
        if (snapped.dx || snapped.dy) showObjects(shiftSelection(objectsRef.current, group, snapped.dx, snapped.dy));
        return;
      }
      hideGuides();
      const dx = pt.x - drag.planLast.x;
      const dy = pt.y - drag.planLast.y;
      drag.planLast = pt;
      if (drag.kind === 'point' && drag.index != null) {
        const rail = objectsRef.current.find((obj) => obj.id === drag.id);
        const point = rail?.points?.[drag.index];
        if (point?.snap?.kind === 'post' && point.snap.targetId) {
          showObjects(translatePost(objectsRef.current, point.snap.targetId, dx, dy));
        } else if (rail) {
          showObjects(objectsRef.current.map((obj) => {
            if (obj.id !== rail.id || !obj.points) return obj;
            return {
              ...obj,
              points: obj.points.map((entry, index) => (
                index === drag.index ? { ...entry, x: entry.x + dx, y: entry.y + dy, snap: null } : entry
              )),
            };
          }));
        }
      } else {
        showObjects(moveFreeGeometry(objectsRef.current, drag.id, dx, dy));
      }
    }
  }
  flushMoveRef.current = flushMove;

  function onPointerMove(event: React.PointerEvent<SVGSVGElement>) {
    shiftRef.current = event.shiftKey;
    lastClientRef.current = { x: event.clientX, y: event.clientY };
    pendingMove.current = { clientX: event.clientX, clientY: event.clientY };
    if (frameRef.current) return;
    frameRef.current = requestAnimationFrame(() => {
      frameRef.current = 0;
      const svg = svgRef.current;
      const pending = pendingMove.current;
      if (!svg || !pending) return;
      flushMoveRef.current(modelPoint(pending), pending.clientX, pending.clientY);
    });
  }

  function onPointerUp(event: React.PointerEvent<SVGSVGElement>) {
    if (frameRef.current) {
      cancelAnimationFrame(frameRef.current);
      frameRef.current = 0;
    }
    const drag = dragRef.current;
    if (drag?.kind === 'erase') erasedRef.current = new Set();
    if (drag?.moved && drag.kind === 'pan-grid') {
      setDirty(true);
      setEditStamp((stamp) => stamp + 1);
      ignoreClick.current = true;
    }
    if (drag?.moved && (drag.kind === 'object' || drag.kind === 'point' || drag.kind === 'scale' || drag.kind === 'rotate')) {
      if (drag.kind === 'object' && copyModeRef.current && drag.copyOrigin && drag.ids?.length) {
        const now = selectionCenter(objectsRef.current, drag.ids);
        lastCopyDeltaRef.current = { x: now.x - drag.copyOrigin.x, y: now.y - drag.copyOrigin.y };
      }
      setSheetObjects(objectsRef.current);
      markEdit();
      growSheetToFit(objectsRef.current);
    }
    if (drag?.kind === 'select') {
      setMarquee(null);
      ignoreClick.current = true;
    } else if (drag?.kind === 'pending-select') {
      const base = drag.ids || [];
      if (drag.id && (event.shiftKey || shiftRef.current)) {
        const next = base.includes(drag.id) ? base.filter((id) => id !== drag.id) : [...base, drag.id];
        setHighlight(next);
        setSelectedId(next[next.length - 1] || null);
      } else if (drag.id) {
        setSelectedId(drag.id);
        setHighlight([drag.id]);
      } else if (!(event.shiftKey || shiftRef.current)) {
        setSelectedId(null);
        setHighlight([]);
      }
      setSelectedPoint(null);
      ignoreClick.current = true;
    }
    if (drag?.moved && (drag.kind === 'object' || drag.kind === 'point' || drag.kind === 'erase')) ignoreClick.current = true;
    const pt = svgRef.current ? modelPoint(event) : null;
    if (railRef.current?.dragging && pt && railRef.current.rawStart) {
      const ends = updateRailDraft(pt);
      const samePost = Boolean(ends?.start.snap?.targetId && ends.start.snap.targetId === ends.end.snap?.targetId);
      const kept = Boolean(ends && !samePost && Math.hypot(ends.end.x - ends.start.x, ends.end.y - ends.start.y) >= 4);
      railRef.current = null;
      setRailDraft(null);
      setRailLockGuide(null);
      railContinueRef.current = kept && (event.shiftKey || shiftRef.current) ? { x: ends!.end.x, y: ends!.end.y } : null;
      if (kept && ends) {
        ignoreClick.current = true;
        mutate([
          ...objectsRef.current,
          {
            id: uid(),
            type: 'rail',
            name: nextRailLabel(objectsRef.current),
            profile: profileRef.current,
            points: [ends.start, ends.end],
            segments: [{ slope: 'level' }],
          } as PlanObject,
        ]);
      }
    }
    if (rubber && pt) {
      const { start, kind } = rubber;
      const end = pt;
      if (Math.hypot(end.x - start.x, end.y - start.y) > 4) {
        if (kind === 'mountEdge') {
          mutate([...objectsRef.current, { id: uid(), type: 'mountEdge', a: start, b: end }]);
        } else if (kind === 'landing') {
          mutate([...objectsRef.current, {
            id: uid(),
            type: 'landing',
            mountingEdges: [],
            points: [
              { x: start.x, y: start.y },
              { x: end.x, y: start.y },
              { x: end.x, y: end.y },
              { x: start.x, y: end.y },
            ],
          }]);
        }
      }
      setRubber(null);
    }
    dragRef.current = null;
    if (tool !== 'newel') setGuides([]);
  }

  function onClick(event: React.MouseEvent<SVGSVGElement>) {
    if (!svgRef.current) return;
    shiftRef.current = event.shiftKey;
    if (ignoreClick.current) {
      ignoreClick.current = false;
      return;
    }
    const pt = modelPoint(event);
    if (tool === 'newel') {
      const hit = hitTest(pt);
      if (hit?.type === 'post') {
        setSelectedId(hit.id);
        return;
      }
      placePost(pt);
      return;
    }
    if (tool === 'flight') {
      mutate([...objectsRef.current, {
        id: uid(),
        type: 'flight',
        x: pt.x,
        y: pt.y,
        rotation: -90,
        widthIn: 42,
        lengthIn: 120,
        treadCount: 12,
        mountingEdges: [],
      }]);
      return;
    }
    if (tool === 'wall') {
      setWallDraft((draft) => [...(draft || []), pt]);
      return;
    }
    if (tool === 'rail' && railRef.current && !railRef.current.dragging && event.detail === 1) {
      const at = snapped(pt);
      setRailDraft((draft) => (draft ? {
        ...draft,
        points: [...draft.points, { x: at.x, y: at.y, snap: at.snap }],
        segments: [...draft.segments, { slope: 'level' }],
        preview: { x: at.x, y: at.y },
      } : draft));
      return;
    }
    if (tool === 'calibrate') {
      const next = [...calPoints, pt].slice(-2);
      setCalPoints(next);
      if (next.length === 2) setCalOpen(true);
      return;
    }
    if (tool === 'fitting') {
      let best: { rail: PlanObject; d: number; x: number; y: number } | null = null;
      objectsRef.current.forEach((obj) => {
        if (obj.type !== 'rail' || !obj.points) return;
        for (let index = 0; index < obj.points.length - 1; index += 1) {
          const a = obj.points[index];
          const b = obj.points[index + 1];
          const d = distToSegment(pt, a, b);
          if (d < 16 && (!best || d < best.d)) {
            const dx = b.x - a.x;
            const dy = b.y - a.y;
            const len2 = dx * dx + dy * dy || 1;
            let t = ((pt.x - a.x) * dx + (pt.y - a.y) * dy) / len2;
            t = Math.max(0, Math.min(1, t));
            best = { rail: obj, d, x: a.x + dx * t, y: a.y + dy * t };
          }
        }
      });
      if (best) {
        mutate([...objectsRef.current, {
          id: uid(),
          type: 'fitting',
          x: best.x,
          y: best.y,
          railId: best.rail.id,
          fittingKind,
          sharedKey: '',
        }]);
      }
    }
  }

  function setPaperScale(next: number) {
    if (Math.abs(next - sheetScaleRef.current) < 0.0005) return;
    sheetScaleRef.current = next;
    setSheetScale(next);
    setDirty(true);
    setEditStamp((stamp) => stamp + 1);
  }

  /** Ctrl + / Ctrl − on the keyboard. On a blank sheet it resizes the drawing on the paper. */
  function stepZoom(direction: 1 | -1) {
    if (!svgRef.current) return false;
    if (blankMode) {
      setPaperScale(sheetScaleStep(sheetScaleRef.current, direction));
      return true;
    }
    setView((current) => {
      const w = Math.max(500, Math.min(5600, direction > 0 ? current.w / 1.1 : current.w * 1.1));
      const h = current.h * (w / current.w);
      return { w, h, x: current.x + (current.w - w) / 2, y: current.y + (current.h - h) / 2 };
    });
    return true;
  }

  const zoomRef = useRef<(event: WheelEvent) => void>(() => {});
  zoomRef.current = (event: WheelEvent) => {
    const svg = svgRef.current;
    if (!svg) return;
    event.preventDefault();
    if (event.ctrlKey) copyTapRef.current = false;
    const pixels = event.deltaMode === 1 ? event.deltaY * 16 : event.deltaMode === 2 ? event.deltaY * 800 : event.deltaY;
    if ((event.ctrlKey || event.metaKey) && blankMode) {
      setPaperScale(sheetScaleFromWheel(sheetScaleRef.current, pixels));
      return;
    }
    const pt = viewPoint(event, svg);
    const delta = Math.max(-90, Math.min(90, pixels));
    const factor = Math.exp(delta * 0.001);
    setView((current) => {
      let w = current.w * factor;
      const minW = blankMode ? 220 : 500;
      if (w < minW) w = minW;
      if (w > 5600) w = 5600;
      if (Math.abs(w - current.w) < 0.5) return current;
      const h = current.h * (w / current.w);
      return {
        w,
        h,
        x: pt.x - ((pt.x - current.x) / current.w) * w,
        y: pt.y - ((pt.y - current.y) / current.h) * h,
      };
    });
  };

  function planNameFromFile(filename: string) {
    const base = filename.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').trim();
    return base.slice(0, 80) || 'Main stair';
  }

  async function ensurePlan(preferredName?: string) {
    if (!jobId) return null;
    if (activeIdRef.current) return activeIdRef.current;
    const response = await api.post(`/jobs/${jobId}/floor-plans`, {
      name: (preferredName || 'Main stair').slice(0, 80) || 'Main stair',
    });
    const plan = response.data.plan as PlanRecord;
    setPlans((prev) => [...prev, plan]);
    setActiveId(plan.id);
    activeIdRef.current = plan.id;
    setObjects([]);
    setSheetObjects([]);
    objectsRef.current = [];
    setCalibration(null);
    setSheetScale(1);
    setSheetOrigin({ x: 0, y: 0 });
    setBackground(null);
    setName(plan.name || '');
    setDirty(false);
    return plan.id;
  }

  async function onUpload(file: File | null) {
    if (!file || !jobId) return;
    try {
      const planId = await ensurePlan(planNameFromFile(file.name));
      if (!planId) return;
      const body = new FormData();
      body.append('file', file);
      const response = await api.post(`/jobs/${jobId}/floor-plans/${planId}/background`, body);
      const plan = response.data.plan as PlanRecord;
      setPlans((prev) => prev.map((item) => (item.id === plan.id ? plan : item)));
      setBackground(plan.background);
      setBg(null);
      setBgFailed(false);
      setDirty(false);
      toast.success('Plan background uploaded');
      if (!fullPage) navigate(floorPlanPagePath(jobId, location.pathname, planId));
    } catch (error) {
      toast.error(error?.response?.data?.error || 'Could not upload that plan');
    }
  }

  async function useExistingFile(fileId: string) {
    const file = jobFiles.find((item) => item._id === fileId);
    if (!file || !jobId) return;
    try {
      const planId = await ensurePlan(planNameFromFile(file.originalName || 'Floor plan'));
      if (!planId) return;
      const response = await api.patch(`/jobs/${jobId}/floor-plans/${planId}`, {
        background: { fileId, page: 0, locked: true },
      });
      const plan = response.data.plan as PlanRecord;
      setPlans((prev) => prev.map((item) => (item.id === plan.id ? plan : item)));
      setBackground(plan.background);
      setBg(null);
      setBgFailed(false);
      setDirty(false);
      toast.success('That file is the plan background');
    } catch (error) {
      toast.error(error?.response?.data?.error || 'Could not use that file');
    }
  }

  function applyPaint(color: string) {
    setPaint(color);
    const ids = highlight.length ? highlight : (selectedId ? [selectedId] : []);
    if (!ids.length) return;
    const chosen = new Set(ids);
    mutate(objectsRef.current.map((obj) => (
      chosen.has(obj.id) && (obj.type === 'rect' || obj.type === 'shape' || obj.type === 'landing' || obj.type === 'group')
        ? withPaint(obj, color)
        : obj
    )));
  }

  function updateSelected(patch: Partial<PlanObject>) {
    if (!selectedId) return;
    mutate(objects.map((obj) => (obj.id === selectedId ? { ...obj, ...patch } : obj)));
  }

  function setPostMount(id: string, mountMode: 'top' | 'side') {
    mutate(objectsRef.current.map((obj) => (
      obj.id === id && obj.type === 'post'
        ? { ...obj, mountMode, hardware: postHardwareLines(mountMode), footprint: { w: NEWEL_SIDE_IN, d: NEWEL_SIDE_IN } }
        : obj
    )));
  }

  function setRailKind(id: string, kind: RailKind) {
    mutate(objectsRef.current.map((obj) => (
      obj.id === id && obj.type === 'rail'
        ? { ...obj, ...railKindPatch(kind, obj) }
        : obj
    )));
  }

  function updatePost(id: string, patch: Partial<PlanObject>) {
    mutate(objectsRef.current.map((obj) => (obj.id === id ? { ...obj, ...patch } : obj)));
  }

  function printSheet() {
    const scopeLabel = scope === 'job' ? 'Whole job' : (name || 'Plan');
    const lineRows = sheet.lines.map((line) => `
      <tr>
        <td>${esc(line.description)}</td>
        <td>${esc(line.partNumber)}</td>
        <td>${esc(line.quantity)} ${esc(line.unit)}</td>
        <td>${esc([...new Set(line.sources.map((source) => source.planName))].join(', '))}</td>
      </tr>`).join('');
    const reviewRows = sheet.unresolved.map((item) => `
      <tr>
        <td>${esc(item.planName)}</td>
        <td>${esc(item.reason || 'Needs review')}</td>
      </tr>`).join('');
    const html = `<!DOCTYPE html><html><head><title>${esc(job?.title || 'Floor plan')}</title>
      <style>
        body { font-family: Arial, sans-serif; color: #000; margin: 24px; }
        h1 { font-size: 20px; margin: 0 0 4px; }
        table { border-collapse: collapse; width: 100%; margin-top: 12px; }
        th, td { border: 1px solid #000; padding: 6px 8px; text-align: left; font-size: 12px; }
        th { background: #f2f2f2; }
      </style></head><body>
      <h1>${esc(job?.title || 'Job')}</h1>
      <p>Hardware sheet · ${esc(scopeLabel)}</p>
      <table><thead><tr><th>Description</th><th>Part</th><th>Quantity</th><th>Plan</th></tr></thead>
      <tbody>${lineRows || '<tr><td colspan="4">No counted hardware yet.</td></tr>'}</tbody></table>
      <h2>Needs review</h2>
      <table><thead><tr><th>Plan</th><th>Item</th></tr></thead>
      <tbody>${reviewRows || '<tr><td colspan="2">Nothing waiting.</td></tr>'}</tbody></table>
      </body></html>`;
    const popup = window.open('', '_blank', 'noopener,noreferrer');
    if (!popup) {
      toast.error('Allow pop-ups to print the hardware sheet');
      return;
    }
    popup.document.write(html);
    popup.document.close();
    popup.focus();
    popup.print();
  }

  const selected = objects.find((obj) => obj.id === selectedId) || null;
  const editingPosts = objects
    .filter((obj) => (obj.type === 'post' || obj.type === 'rail') && editingIds.includes(obj.id))
    .sort((a, b) => pieceSort(a) - pieceSort(b) || (a.name || '').localeCompare(b.name || ''));
  const previewPost = cursor && tool === 'newel' && selected?.type !== 'post'
    ? {
      id: 'preview',
      type: 'post',
      name: postDraft.name,
      kind: postDraft.kind,
      material: postDraft.material,
      model: postDraft.model,
      mountMode: postDraft.mountMode,
      x: cursor.x,
      y: cursor.y,
      footprint: { w: Number(postDraft.w) || null, d: Number(postDraft.w) || null },
    }
    : null;
  const previewMount = previewPost ? suggestMount(previewPost, livePlan) : null;
  const edges = mountingEdgeSegments(livePlan);
  const grid = 12 * drawScale;

  const actionsRef = useRef({
    finishRail,
    finishWall: () => finishWall(false),
    undo,
    removeSelected,
    chooseTool,
    stepZoom,
    toggleCopy: () => {
      setCopyMode((current) => {
        if (current) setPlaceCopy(null);
        return !current;
      });
    },
    syncRail: () => {
      const point = lastPointerRef.current;
      if (point) updateRailDraft(point);
    },
    resyncPointer: () => {
      const client = lastClientRef.current;
      if (!client || !svgRef.current) return;
      flushMove(modelPoint({ clientX: client.x, clientY: client.y }), client.x, client.y);
    },
    tool,
    hasWall: Boolean(wallDraft),
    hasSelection: Boolean(selectedId),
  });
  actionsRef.current = {
    finishRail,
    finishWall: () => finishWall(false),
    undo,
    removeSelected,
    chooseTool,
    stepZoom,
    toggleCopy: () => {
      setCopyMode((current) => {
        if (current) setPlaceCopy(null);
        return !current;
      });
    },
    syncRail: () => {
      const point = lastPointerRef.current;
      if (point) updateRailDraft(point);
    },
    resyncPointer: () => {
      const client = lastClientRef.current;
      if (!client || !svgRef.current) return;
      flushMove(modelPoint({ clientX: client.x, clientY: client.y }), client.x, client.y);
    },
    tool,
    hasWall: Boolean(wallDraft),
    hasSelection: Boolean(selectedId),
  };

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (event.key !== 'Control') copyTapRef.current = false;
      if (event.key === 'Escape') {
        if (placeCopyRef.current) {
          setPlaceCopy(null);
          setGuides([]);
          event.preventDefault();
          return;
        }
        setRectStart(null);
        setRectPreview(null);
        setLineStart(null);
        setLinePreview(null);
        lineOriginRef.current = null;
        lineChainRef.current = [];
        setArcDraft(null);
        setLineSnap(null);
        inferenceLockRef.current = null;
        lastLineSnapRef.current = null;
        shiftLockRef.current = false;
        setMeasurePoints([]);
        setMeasureLive(null);
        setVcb('');
        setContextMenu(null);
        actionsRef.current.chooseTool('select');
      } else if (event.key === 'Enter') {
        if (vcbRef.current.trim()) {
          commitVcbRef.current();
          event.preventDefault();
          return;
        }
        actionsRef.current.finishRail(false);
        if (actionsRef.current.hasWall) actionsRef.current.finishWall();
      } else if (event.key === 'Backspace' && vcbRef.current) {
        setVcb((current) => current.slice(0, -1));
        event.preventDefault();
      } else if ((event.key === 'Delete' || event.key === 'Backspace') && actionsRef.current.hasSelection) {
        actionsRef.current.removeSelected();
        event.preventDefault();
      } else if (event.key === 'Shift') {
        shiftRef.current = true;
        const drawing = actionsRef.current.tool === 'line' || actionsRef.current.tool === 'curve';
        const snap = lastLineSnapRef.current;
        if (drawing && !event.repeat && snap) {
          if (snap.kind === 'axis' && snap.axis) {
            inferenceLockRef.current = { type: snap.axis };
            shiftLockRef.current = true;
          } else if ((snap.kind === 'parallel' || snap.kind === 'perpendicular') && snap.dir) {
            inferenceLockRef.current = { type: snap.kind, ux: snap.dir.ux, uy: snap.dir.uy };
            shiftLockRef.current = true;
          }
        }
        actionsRef.current.resyncPointer();
        actionsRef.current.syncRail();
      } else if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key) && !event.metaKey && !event.ctrlKey && !event.altKey) {
        const drawing = actionsRef.current.tool === 'line' || actionsRef.current.tool === 'curve';
        if (drawing) {
          const current = inferenceLockRef.current;
          const snap = lastLineSnapRef.current;
          let next: InferenceLock | null = current;
          if (event.key === 'ArrowRight') next = current?.type === 'x' ? null : { type: 'x' };
          else if (event.key === 'ArrowLeft') next = current?.type === 'y' ? null : { type: 'y' };
          else if (event.key === 'ArrowUp') next = null;
          else if (current?.type === 'parallel' || current?.type === 'perpendicular') next = null;
          else if (snap?.dir && (snap.kind === 'parallel' || snap.kind === 'perpendicular')) {
            next = { type: snap.kind, ux: snap.dir.ux, uy: snap.dir.uy };
          }
          inferenceLockRef.current = next;
          shiftLockRef.current = false;
          actionsRef.current.resyncPointer();
          event.preventDefault();
        }
      } else if (event.key === 'Control' && !event.repeat && actionsRef.current.tool === 'move') {
        copyTapRef.current = true;
        event.preventDefault();
      } else if ((event.metaKey || event.ctrlKey) && ['=', '+', '-', '_'].includes(event.key)) {
        if (actionsRef.current.stepZoom(event.key === '-' || event.key === '_' ? -1 : 1)) event.preventDefault();
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') {
        actionsRef.current.undo();
        event.preventDefault();
      } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'r') {
        copyTapRef.current = false;
        setVcb('');
        actionsRef.current.chooseTool('rail');
        event.preventDefault();
      } else if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.repeat && /^[0-9.,*\-=xX]$/.test(event.key)) {
        setVcb((current) => `${current}${event.key}`);
        event.preventDefault();
      } else if (!event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey && !event.repeat) {
        const key = event.key === ' ' ? ' ' : event.key.toLowerCase();
        const next = key === ' ' ? 'select' : TOOL_KEYS[key];
        if (next) {
          setVcb('');
          actionsRef.current.chooseTool(next);
          event.preventDefault();
        }
      }
    }
    function onKeyUp(event: KeyboardEvent) {
      if (event.key === 'Shift') {
        shiftRef.current = false;
        if (shiftLockRef.current) {
          shiftLockRef.current = false;
          inferenceLockRef.current = null;
        }
        actionsRef.current.resyncPointer();
        actionsRef.current.syncRail();
        return;
      }
      if (event.key !== 'Control' || !copyTapRef.current) return;
      copyTapRef.current = false;
      if (actionsRef.current.tool === 'move') actionsRef.current.toggleCopy();
    }
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, []);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return undefined;
    const onWheel = (event: WheelEvent) => zoomRef.current(event);
    svg.addEventListener('wheel', onWheel, { passive: false });
    return () => svg.removeEventListener('wheel', onWheel);
  }, [activeId, fullPage]);

  const planShown = Boolean(activePlan);
  useEffect(() => {
    const svg = svgRef.current;
    if (!svg || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      setSvgBox((current) => (
        Math.abs(current.w - width) < 1 && Math.abs(current.h - height) < 1 ? current : { w: width, h: height }
      ));
    });
    observer.observe(svg);
    return () => observer.disconnect();
  }, [activeId, fullPage, planShown]);

  useEffect(() => {
    if (!fullPage || !activeId) return undefined;
    const handle = window.setTimeout(() => svgRef.current?.focus(), 0);
    return () => window.clearTimeout(handle);
  }, [fullPage, activeId]);

  async function openFullPage() {
    if (!jobId) return;
    if (dirty && activeId) {
      try {
        await persist(activeId);
      } catch (error) {
        toast.error(error?.response?.data?.error || 'Could not save the floor plan');
        return;
      }
    }
    navigate(floorPlanPagePath(jobId, location.pathname));
  }

  if (!fullPage) {
    if (loading) {
      return (
        <Box sx={{ minHeight: 220, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Typography color="text.secondary">Loading floor plan…</Typography>
        </Box>
      );
    }
    return (
      <Box sx={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
          <Button variant="contained" onClick={() => { void createPlan(); }}>
            Generate new
          </Button>
          <UploadPlanButton onUpload={onUpload} />
        </Box>
        {!plans.length ? (
          <Box sx={{ minHeight: 200, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
            <Typography color="text.secondary">No floor plan yet. Generate a blank sheet or upload a shop drawing.</Typography>
          </Box>
        ) : (
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 2 }}>
            {plans.map((plan) => (
              <PlanDocument
                key={plan.id}
                jobId={jobId || ''}
                plan={plan}
                onOpen={() => navigate(floorPlanPagePath(jobId || '', location.pathname, plan.id))}
                onDelete={() => { void deletePlan(plan.id); }}
              />
            ))}
          </Box>
        )}
      </Box>
    );
  }

  const showPieces = !background?.fileId || Boolean(bg) || bgFailed;
  const sheetUnits = blankMode ? blankUnits : drawScale;
  const scheduleRows = blankMode ? hardwareTotals(objects).slice(0, 20) : [];
  const scheduleWidth = BLANK_SHEET.scheduleWidth;
  const scheduleLeft = -BLANK_SHEET.scheduleWidth - BLANK_SHEET.scheduleGap;
  const scheduleTop = -(BLANK_SHEET.originY - BLANK_SHEET.gridHeight - 36); // page y 36 → model
  const scheduleRowH = BLANK_SHEET.scheduleRowH;
  const scheduleFont = BLANK_SHEET.scheduleFont;
  const paper = {
    x: scheduleLeft,
    y: Math.min(scheduleTop, -sheetUnits * 4) - 12,
    w: scheduleWidth + BLANK_SHEET.scheduleGap + sheetExtent.w + sheetUnits * 8,
    h: Math.max(sheetExtent.h, scheduleRowH * 20) - Math.min(scheduleTop, 0) + sheetUnits * 16,
  };
  const dotsLeft = scheduleLeft + scheduleWidth + PAPER_MARGIN;
  const dotArea = blankMode
    ? intersectBoxes(
      {
        x: dotsLeft,
        y: paper.y + PAPER_MARGIN,
        w: paper.x + paper.w - PAPER_MARGIN - dotsLeft,
        h: paper.h - PAPER_MARGIN * 2,
      },
      shownViewBox(view, svgBox.w, svgBox.h),
    )
    : null;
  const blankDots = dotArea && sheetScale > 0
    ? blankGridDots(
      dotArea.w / sheetScale,
      dotArea.h / sheetScale,
      BLANK_SHEET.spacingIn,
      sheetUnits,
      { x: (dotArea.x - sheetOrigin.x) / sheetScale, y: (dotArea.y - sheetOrigin.y) / sheetScale },
    )
    : { dots: [] as Array<{ x: number; y: number; major: boolean }>, pitch: 0 };

  const eraseHoverId = tool === 'erase' && cursor ? hitTest(cursor)?.id || null : null;
  const measureInches = measurePoints.length
    ? Math.hypot(
      (measurePoints[1] || measureLive || measurePoints[0]).x - measurePoints[0].x,
      (measurePoints[1] || measureLive || measurePoints[0]).y - measurePoints[0].y,
    ) / drawScale
    : null;

  const typedRectPair = tool === 'rect' && rectStart ? parseInchPair(vcb) : null;
  const typedRectBox = typedRectPair
    ? (() => {
      const origin = rectOriginForAim(
        rectStart,
        rectPreview || cursor,
        typedRectPair.w * drawScale,
        typedRectPair.d * drawScale,
      );
      return {
        x: origin.x,
        y: origin.y,
        w: typedRectPair.w * drawScale,
        h: typedRectPair.d * drawScale,
      };
    })()
    : null;

  const arcAim = cursor || arcDraft?.start;
  const arcBulgeNow = tool === 'curve' && arcDraft?.end && arcAim
    ? arcBulge(arcDraft.start, arcDraft.end, arcAim, planUnits(10)).bulge
    : null;
  let arcPreview: Point[] | null = null;
  if (tool === 'curve' && arcDraft && arcAim) {
    arcPreview = arcDraft.end && arcBulgeNow != null
      ? arcPoints(arcDraft.start, arcMiddle(arcDraft.start, arcDraft.end, arcBulgeNow), arcDraft.end, ARC_STEPS)
      : [arcDraft.start, arcAim];
  }

  /** Only shown while something is being drawn; the box takes the typed value. */
  const inchText = (inches: number) => String(Math.round(inches * 16) / 16);
  let measureLabel = '';
  let measureHint = '';
  if (tool === 'line' && lineStart) {
    measureLabel = 'Length';
    if (linePreview) {
      measureHint = formatInches(Math.hypot(linePreview.x - lineStart.x, linePreview.y - lineStart.y) / drawScale);
    }
  } else if (tool === 'curve' && arcDraft) {
    measureLabel = arcDraft.end ? 'Bulge' : 'Length';
    if (arcDraft.end && arcBulgeNow != null) measureHint = formatInches(Math.abs(arcBulgeNow) / drawScale);
    else if (arcAim) {
      measureHint = formatInches(Math.hypot(arcAim.x - arcDraft.start.x, arcAim.y - arcDraft.start.y) / drawScale);
    }
  } else if (tool === 'rect' && rectStart) {
    measureLabel = 'Size';
    if (rectPreview) {
      measureHint = `${inchText(Math.abs(rectPreview.x - rectStart.x) / drawScale)}, ${inchText(Math.abs(rectPreview.y - rectStart.y) / drawScale)}`;
    }
  } else if (tool === 'measure' && measureInches != null) {
    measureLabel = 'Length';
    measureHint = formatInches(measureInches);
  } else if (tool === 'rotate') {
    measureLabel = 'Angle';
  } else if (placeCopy) {
    measureLabel = 'Distance';
    measureHint = formatInches(Math.hypot(placeCopy.cursor.x - placeCopy.grab.x, placeCopy.cursor.y - placeCopy.grab.y) / drawScale);
  }

  const layout = (
    <Box
      sx={{
        height: fullPage ? '100%' : 680,
        flex: fullPage ? 1 : undefined,
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
      }}
      tabIndex={-1}
    >
      {!activePlan && !loading && (
        <Box sx={{ flex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <UploadPlanButton onUpload={onUpload} />
        </Box>
      )}

      {activePlan && (
        <Box sx={{ flex: 1, minHeight: 0, display: 'flex', gap: 1 }}>
          <Box sx={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
            <Box
              sx={{
                flex: 1,
                minHeight: 280,
                position: 'relative',
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: 1,
                overflow: 'hidden',
                bgcolor: background ? '#111' : '#e3ebf0',
              }}
            >
              {editingPosts.length > 0 && (
                <PostComposition
                  posts={editingPosts}
                  onChange={updatePost}
                  onClose={() => setEditingIds([])}
                />
              )}
              {background?.fileId && !showPieces && (
                <Typography sx={{ position: 'absolute', inset: 0, zIndex: 1, display: 'flex', alignItems: 'center', justifyContent: 'center', color: '#fff' }}>
                  Loading plan…
                </Typography>
              )}
              <Menu
                open={Boolean(contextMenu)}
                onClose={() => setContextMenu(null)}
                anchorReference="anchorPosition"
                anchorPosition={contextMenu ? { top: contextMenu.y, left: contextMenu.x } : undefined}
              >
                <MenuItem
                  onClick={() => {
                    const ids = highlight.length ? highlight : (selectedId ? [selectedId] : []);
                    const result = createGroup(objectsRef.current, ids, uid);
                    setContextMenu(null);
                    if (!result) {
                      toast.error('Select rectangles to group');
                      return;
                    }
                    mutate(result.objects);
                    setSelectedId(result.groupId);
                    setHighlight([result.groupId]);
                  }}
                >
                  Create group
                </MenuItem>
              </Menu>
              <svg
                ref={svgRef}
                viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
                preserveAspectRatio="xMidYMid meet"
                width="100%"
                height="100%"
                tabIndex={0}
                style={{ touchAction: 'none', outline: 'none', cursor: tool === 'erase' ? ERASE_CURSOR : tool === 'pan' ? 'grab' : tool === 'move' ? 'move' : tool === 'scale' ? 'nwse-resize' : tool === 'select' ? 'default' : 'crosshair', display: 'block' }}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onClick={onClick}
                onContextMenu={onContextMenu}
                onDoubleClick={() => {
                  if (tool === 'rail') finishRail(false);
                  if (tool === 'wall') finishWall(true);
                }}
              >
                {blankMode && (
                  <g style={{ pointerEvents: 'none' }}>
                    <rect x={view.x} y={view.y} width={view.w} height={view.h} fill="#e3ebf0" />
                    <rect x={paper.x} y={paper.y} width={paper.w} height={paper.h} fill="#fff" />
                  </g>
                )}
                <g transform={blankMode ? `translate(${sheetOrigin.x} ${sheetOrigin.y}) scale(${sheetScale})` : undefined}>
                {blankMode && blankDots.dots.map((dot, index) => (
                  <circle
                    key={`dot-${index}`}
                    cx={dot.x}
                    cy={dot.y}
                    r={dot.major ? 2.25 : 1.55}
                    fill={dot.major ? '#3078a1' : '#90a7b7'}
                    style={{ pointerEvents: 'none' }}
                  />
                ))}
                {!blankMode && !background && (
                  <>
                    <defs>
                      <pattern id="floor-plan-grid" width={grid} height={grid} patternUnits="userSpaceOnUse">
                        <path d={`M ${grid} 0 L 0 0 0 ${grid}`} fill="none" stroke="#ddd" strokeWidth={1} />
                      </pattern>
                    </defs>
                    <rect x={view.x} y={view.y} width={view.w} height={view.h} fill="url(#floor-plan-grid)" />
                  </>
                )}
                {bg && (
                  <image href={bg.url} x={0} y={0} width={bg.width} height={bg.height} style={{ pointerEvents: 'none' }} />
                )}
                {showPieces && !blankMode && hardwareTotals(objects).map((row, index) => {
                  const cell = pageCells[index];
                  if (!cell) return null;
                  return (
                    <text
                      key={`${cell.x}-${cell.y}`}
                      x={cell.x + Math.max(6, cell.w * 0.08)}
                      y={cell.y + cell.h / 2}
                      fontSize={Math.max(12, Math.min(42, cell.h * 0.5))}
                      fill="#111"
                      dominantBaseline="middle"
                      style={{ pointerEvents: 'none' }}
                    >
                      {`${row.qty}  ${row.code}`}
                    </text>
                  );
                })}
                {showPieces && edges.map((edge) => (
                  <line
                    key={edge.id}
                    x1={edge.x1}
                    y1={edge.y1}
                    x2={edge.x2}
                    y2={edge.y2}
                    stroke={previewMount?.edgeIds?.includes(edge.id) ? '#e65100' : '#ef6c00'}
                    strokeWidth={previewMount?.edgeIds?.includes(edge.id) ? 5 : 3}
                    strokeLinecap="round"
                  />
                ))}
                {showPieces && objects.map((obj) => {
                  const eraseHover = eraseHoverId === obj.id;
                  const picked = highlight.includes(obj.id) || selectedId === obj.id;
                  if (obj.type === 'shape' && obj.points) {
                    const ink = paintStyle(obj.fill, picked, eraseHover);
                    return (
                      <polygon
                        key={obj.id}
                        points={obj.points.map((point) => `${point.x},${point.y}`).join(' ')}
                        fill={ink.fill}
                        stroke={ink.stroke}
                        strokeWidth={picked || eraseHover ? 3 : 1.5}
                      />
                    );
                  }
                  if (obj.type === 'wall' && obj.points) {
                    const ink = lineInk(obj);
                    return (
                      <polyline
                        key={obj.id}
                        points={obj.points.map((point) => `${point.x},${point.y}`).join(' ')}
                        fill="none"
                        stroke={eraseHover ? '#c62828' : picked ? SELECT_STROKE : PLAN_INK}
                        strokeWidth={ink.weight}
                        strokeDasharray={ink.dash}
                        strokeLinecap="butt"
                      />
                    );
                  }
                  if (obj.type === 'landing' && obj.points) {
                    const ink = obj.fill
                      ? paintStyle(obj.fill, picked, eraseHover)
                      : { fill: picked ? SELECT_FILL : 'rgba(120,144,156,0.25)', stroke: picked ? SELECT_STROKE : '#546e7a' };
                    return <polygon key={obj.id} points={obj.points.map((point) => `${point.x},${point.y}`).join(' ')} fill={ink.fill} stroke={ink.stroke} strokeWidth={picked ? 4 : 2} />;
                  }
                  if (obj.type === 'flight') {
                    const corners = flightCorners(obj, drawScale);
                    const start = { x: (corners[0].x + corners[1].x) / 2, y: (corners[0].y + corners[1].y) / 2 };
                    const end = { x: (corners[2].x + corners[3].x) / 2, y: (corners[2].y + corners[3].y) / 2 };
                    return (
                      <g key={obj.id}>
                        <polygon points={corners.map((point) => `${point.x},${point.y}`).join(' ')} fill={picked ? SELECT_FILL : 'rgba(25,118,210,0.12)'} stroke={picked ? SELECT_STROKE : '#1976d2'} strokeWidth={picked ? 4 : 2} />
                        {treadLines(obj, drawScale).map((line, index) => (
                          <line key={index} x1={line.x1} y1={line.y1} x2={line.x2} y2={line.y2} stroke="#90a4ae" strokeWidth={1} style={{ pointerEvents: 'none' }} />
                        ))}
                        <line x1={start.x} y1={start.y} x2={end.x} y2={end.y} stroke="#0d47a1" strokeWidth={2} />
                        <polygon
                          points={`${end.x},${end.y} ${end.x - 8},${end.y - 4} ${end.x - 8},${end.y + 4}`}
                          fill="#0d47a1"
                          transform={`rotate(${obj.rotation || 0} ${end.x} ${end.y})`}
                        />
                      </g>
                    );
                  }
                  if (obj.type === 'rail' && obj.points) {
                    const thickness = railThickness(obj.points.map((point) => point.snap));
                    const drawn = paintEnds(railStroke(obj.points, obj.segments) as DraftPoint[], thickness, objects, obj.id);
                    const start = obj.points[0];
                    const end = obj.points[obj.points.length - 1];
                    const labelX = ((start?.x || 0) + (end?.x || 0)) / 2;
                    const labelY = Math.min(start?.y || 0, end?.y || 0) - 8;
                    return (
                      <g key={obj.id}>
                        <polyline
                          points={drawn.map((point) => `${point.x},${point.y}`).join(' ')}
                          fill="none"
                          stroke={eraseHover ? '#c62828' : picked ? SELECT_STROKE : PLAN_INK}
                          strokeWidth={picked || eraseHover ? thickness + 2 : thickness}
                          strokeLinecap="butt"
                          strokeLinejoin="miter"
                        />
                        {hoverId === obj.id && (
                          <text
                            x={labelX}
                            y={labelY}
                            textAnchor="middle"
                            fontSize={13}
                            fill="#111"
                            stroke="#fff"
                            strokeWidth={3}
                            paintOrder="stroke"
                            style={{ pointerEvents: 'none' }}
                          >
                            {obj.name || 'Rail'}
                          </text>
                        )}
                      </g>
                    );
                  }
                  if (obj.type === 'rect') {
                    const w = (Number(obj.wIn) || 0) * drawScale;
                    const h = (Number(obj.dIn) || 0) * drawScale;
                    const rot = Number(obj.rotation) || 0;
                    const ink = paintStyle(obj.fill, picked, eraseHover);
                    return (
                      <rect
                        key={obj.id}
                        x={obj.x || 0}
                        y={obj.y || 0}
                        width={w}
                        height={h}
                        transform={`rotate(${rot} ${(obj.x || 0) + w / 2} ${(obj.y || 0) + h / 2})`}
                        fill={ink.fill}
                        stroke={ink.stroke}
                        strokeWidth={picked || eraseHover ? 3 : 1.5}
                      />
                    );
                  }
                  if (obj.type === 'group') {
                    return (
                      <g key={obj.id}>
                        {(obj.children || []).map((child) => {
                          if (child.type !== 'rect') return null;
                          const w = (Number(child.wIn) || 0) * drawScale;
                          const h = (Number(child.dIn) || 0) * drawScale;
                          const rot = Number(child.rotation) || 0;
                          const ink = paintStyle(child.fill, picked, eraseHover);
                          return (
                            <rect
                              key={child.id}
                              x={child.x || 0}
                              y={child.y || 0}
                              width={w}
                              height={h}
                              transform={`rotate(${rot} ${(child.x || 0) + w / 2} ${(child.y || 0) + h / 2})`}
                              fill={ink.fill}
                              stroke={ink.stroke}
                              strokeWidth={picked || eraseHover ? 3 : 1.5}
                            />
                          );
                        })}
                      </g>
                    );
                  }
                  if (obj.type === 'post') {
                    const half = displayHalf(obj, scale);
                    return (
                      <g key={obj.id}>
                        <rect
                          x={(obj.x || 0) - half}
                          y={(obj.y || 0) - half}
                          width={half * 2}
                          height={half * 2}
                          fill={picked ? SELECT_STROKE : PLAN_INK}
                          stroke={picked ? SELECT_STROKE : PLAN_INK}
                          strokeWidth={Math.max(0.35, half * 0.08)}
                        />
                        {hoverId === obj.id && (
                          <text
                            x={obj.x || 0}
                            y={(obj.y || 0) - half - 6}
                            textAnchor="middle"
                            fontSize={13}
                            fill="#111"
                            stroke="#fff"
                            strokeWidth={3}
                            paintOrder="stroke"
                            style={{ pointerEvents: 'none' }}
                          >
                            {obj.name || 'Newel'}
                          </text>
                        )}
                      </g>
                    );
                  }
                  if (obj.type === 'fitting') {
                    return <rect key={obj.id} x={(obj.x || 0) - 6} y={(obj.y || 0) - 6} width={12} height={12} transform={`rotate(45 ${obj.x} ${obj.y})`} fill={eraseHover ? '#c62828' : picked ? SELECT_STROKE : '#6d4c41'} />;
                  }
                  if (obj.type === 'mountEdge' && obj.a && obj.b) {
                    return <line key={obj.id} x1={obj.a.x} y1={obj.a.y} x2={obj.b.x} y2={obj.b.y} stroke={eraseHover ? '#c62828' : picked ? SELECT_STROKE : '#ef6c00'} strokeWidth={picked || eraseHover ? 5 : 3} />;
                  }
                  return null;
                })}
                {railLockGuide && (
                  <line
                    x1={railLockGuide.a.x}
                    y1={railLockGuide.a.y}
                    x2={railLockGuide.b.x}
                    y2={railLockGuide.b.y}
                    stroke="#e91e63"
                    strokeWidth={Math.max(1, view.w / 900)}
                    strokeDasharray="8 6"
                    strokeLinecap="butt"
                    style={{ pointerEvents: 'none' }}
                  />
                )}
                {railDraft?.rawStart && railDraft.points[0] && railDraft.preview && (() => {
                  const thickness = railThickness([railDraft.points[0].snap, railDraft.preview.snap]);
                  const [start, end] = paintEnds([railDraft.points[0], railDraft.preview], thickness, objects);
                  return (
                    <line
                      x1={start.x}
                      y1={start.y}
                      x2={end.x}
                      y2={end.y}
                      stroke={PLAN_INK}
                      strokeWidth={thickness}
                      strokeLinecap="butt"
                    />
                  );
                })()}
                {railDraft && !railDraft.rawStart && railDraft.points.length > 0 && (
                  <polyline
                    points={railStroke([...railDraft.points, railDraft.preview], railDraft.segments)
                      .map((point) => `${point.x},${point.y}`).join(' ')}
                    fill="none"
                    stroke={PLAN_INK}
                    strokeWidth={3}
                    strokeDasharray="6 4"
                  />
                )}
                {arcPreview && (
                  <polyline
                    points={arcPreview.map((point) => `${point.x},${point.y}`).join(' ')}
                    fill="none"
                    stroke={arcDraft?.end ? PLAN_INK : snapInk(lineSnap)}
                    strokeWidth={1.5}
                    strokeDasharray="6 4"
                    style={{ pointerEvents: 'none' }}
                  />
                )}
                {railDraft?.preview?.snap && !railDraft.rawStart && (
                  <circle cx={railDraft.preview.x} cy={railDraft.preview.y} r={12} fill="none" stroke="#2e7d32" strokeWidth={2} />
                )}
                {wallDraft && wallDraft.length > 0 && (
                  <polyline points={wallDraft.map((point) => `${point.x},${point.y}`).join(' ')} fill="none" stroke="#455a64" strokeDasharray="4 3" strokeWidth={2} />
                )}
                {tool === 'wall' && wallDraft && wallDraft.length > 0 && cursor && (
                  <line
                    x1={wallDraft[wallDraft.length - 1].x}
                    y1={wallDraft[wallDraft.length - 1].y}
                    x2={cursor.x}
                    y2={cursor.y}
                    stroke="#455a64"
                    strokeDasharray="4 3"
                    strokeWidth={2}
                  />
                )}
                {guides.map((guide) => (
                  guide.axis === 'x' ? (
                    <line
                      key={`x-${guide.at}`}
                      x1={guide.at}
                      y1={guide.from}
                      x2={guide.at}
                      y2={guide.to}
                      stroke="#e91e63"
                      strokeWidth={Math.max(1, view.w / 900)}
                      style={{ pointerEvents: 'none' }}
                    />
                  ) : (
                    <line
                      key={`y-${guide.at}`}
                      x1={guide.from}
                      y1={guide.at}
                      x2={guide.to}
                      y2={guide.at}
                      stroke="#e91e63"
                      strokeWidth={Math.max(1, view.w / 900)}
                      style={{ pointerEvents: 'none' }}
                    />
                  )
                ))}
                {marquee && (
                  <rect
                    x={Math.min(marquee.start.x, marquee.current.x)}
                    y={Math.min(marquee.start.y, marquee.current.y)}
                    width={Math.abs(marquee.current.x - marquee.start.x)}
                    height={Math.abs(marquee.current.y - marquee.start.y)}
                    fill="rgba(25,118,210,0.12)"
                    stroke="#1976d2"
                    strokeDasharray="5 3"
                    strokeWidth={Math.max(1, view.w / 700)}
                    style={{ pointerEvents: 'none' }}
                  />
                )}
                {rectStart && (typedRectBox || rectPreview) && (
                  <rect
                    x={typedRectBox ? typedRectBox.x : Math.min(rectStart.x, rectPreview.x)}
                    y={typedRectBox ? typedRectBox.y : Math.min(rectStart.y, rectPreview.y)}
                    width={typedRectBox ? typedRectBox.w : Math.abs(rectPreview.x - rectStart.x)}
                    height={typedRectBox ? typedRectBox.h : Math.abs(rectPreview.y - rectStart.y)}
                    fill="rgba(58,61,70,0.08)"
                    stroke={PLAN_INK}
                    strokeDasharray="6 4"
                    strokeWidth={1.5}
                    style={{ pointerEvents: 'none' }}
                  />
                )}
                {measurePoints.length > 0 && (
                  <g style={{ pointerEvents: 'none' }}>
                    <line
                      x1={measurePoints[0].x}
                      y1={measurePoints[0].y}
                      x2={(measurePoints[1] || measureLive || measurePoints[0]).x}
                      y2={(measurePoints[1] || measureLive || measurePoints[0]).y}
                      stroke="#106a9b"
                      strokeWidth={Math.max(1.5, view.w / 900)}
                    />
                    <circle cx={measurePoints[0].x} cy={measurePoints[0].y} r={4} fill="#106a9b" />
                    {(measurePoints[1] || measureLive) && (
                      <circle
                        cx={(measurePoints[1] || measureLive)!.x}
                        cy={(measurePoints[1] || measureLive)!.y}
                        r={4}
                        fill="#106a9b"
                      />
                    )}
                    {measureInches != null && (
                      <text
                        x={((measurePoints[0].x + (measurePoints[1] || measureLive || measurePoints[0]).x) / 2)}
                        y={((measurePoints[0].y + (measurePoints[1] || measureLive || measurePoints[0]).y) / 2) - 8}
                        textAnchor="middle"
                        fontSize={14}
                        fill="#106a9b"
                        stroke="#fff"
                        strokeWidth={3}
                        paintOrder="stroke"
                      >
                        {formatMeasure(measureInches)}
                      </text>
                    )}
                  </g>
                )}
                {lineStart && linePreview && (() => {
                  const fromPost = nearestPost(lineStart);
                  const toPost = nearestPost(linePreview);
                  const asRail = Boolean(fromPost && toPost && fromPost.post.id !== toPost.post.id);
                  const thickness = asRail
                    ? railThickness([
                      { targetId: fromPost!.post.id },
                      { targetId: toPost!.post.id },
                    ])
                    : 1.5;
                  return (
                    <line
                      x1={lineStart.x}
                      y1={lineStart.y}
                      x2={linePreview.x}
                      y2={linePreview.y}
                      stroke={snapInk(lineSnap)}
                      strokeWidth={thickness}
                      strokeDasharray={asRail ? undefined : '6 4'}
                      style={{ pointerEvents: 'none' }}
                    />
                  );
                })()}
                {(tool === 'line' || tool === 'curve') && lineSnap && (
                  <g style={{ pointerEvents: 'none' }}>
                    {lineSnap.align && (
                      <line
                        x1={lineSnap.align.x}
                        y1={lineSnap.align.y}
                        x2={lineSnap.x}
                        y2={lineSnap.y}
                        stroke="#7a8793"
                        strokeWidth={planUnits(1)}
                        strokeDasharray={`${planUnits(3)} ${planUnits(3)}`}
                      />
                    )}
                    {SNAP_INK[lineSnap.kind] && (
                      <circle
                        cx={lineSnap.x}
                        cy={lineSnap.y}
                        r={planUnits(lineSnap.kind === 'grid' ? 3.5 : 4.5)}
                        fill={SNAP_INK[lineSnap.kind]}
                        stroke="#fff"
                        strokeWidth={planUnits(1.2)}
                      />
                    )}
                    {snapLabel(lineSnap) && (
                      <text
                        x={lineSnap.x + planUnits(10)}
                        y={lineSnap.y - planUnits(10)}
                        fontSize={planUnits(11)}
                        fill="#162f47"
                        stroke="#fff"
                        strokeWidth={planUnits(3)}
                        paintOrder="stroke"
                      >
                        {snapLabel(lineSnap)}
                      </text>
                    )}
                  </g>
                )}
                {rubber && (
                  rubber.kind === 'mountEdge'
                    ? <line x1={rubber.start.x} y1={rubber.start.y} x2={rubber.current.x} y2={rubber.current.y} stroke="#ef6c00" strokeWidth={3} />
                    : <rect x={Math.min(rubber.start.x, rubber.current.x)} y={Math.min(rubber.start.y, rubber.current.y)} width={Math.abs(rubber.current.x - rubber.start.x)} height={Math.abs(rubber.current.y - rubber.start.y)} fill="rgba(120,144,156,0.2)" stroke="#546e7a" />
                )}
                {previewPost && previewMount && (
                  <g style={{ pointerEvents: 'none' }}>
                    <rect
                      x={previewPost.x - displayHalf(previewPost, scale)}
                      y={previewPost.y - displayHalf(previewPost, scale)}
                      width={displayHalf(previewPost, scale) * 2}
                      height={displayHalf(previewPost, scale) * 2}
                      fill={PLAN_INK}
                      stroke={PLAN_INK}
                    />
                  </g>
                )}
                {(highlight.length ? highlight : (selectedId ? [selectedId] : [])).map((id) => {
                  const obj = objects.find((item) => item.id === id);
                  if (!obj) return null;
                  const verts = objectVertices(obj, drawScale);
                  const handle = obj.type === 'post'
                    ? Math.max(0.55, newelHalf(drawScale) * 0.28)
                    : Math.max(0.9, drawScale * 0.35);
                  return (
                    <g key={`sel-${id}`} style={{ pointerEvents: 'none' }}>
                      {verts.map((vertex, index) => (
                        <circle
                          key={`${id}-v-${index}`}
                          cx={vertex.x}
                          cy={vertex.y}
                          r={handle}
                          fill="#fff"
                          stroke={SELECT_STROKE}
                          strokeWidth={Math.max(0.35, handle * 0.35)}
                        />
                      ))}
                    </g>
                  );
                })}
                {placeCopy && (() => {
                  const dx = placeCopy.cursor.x - placeCopy.grab.x;
                  const dy = placeCopy.cursor.y - placeCopy.grab.y;
                  const ghost = objects.filter((obj) => placeCopy.sourceIds.includes(obj.id));
                  const handle = Math.max(2.2, planUnits(4));
                  return (
                    <g style={{ pointerEvents: 'none', opacity: 0.55 }}>
                      {ghost.map((obj) => {
                        if (obj.type === 'rect') {
                          const w = (Number(obj.wIn) || 0) * drawScale;
                          const h = (Number(obj.dIn) || 0) * drawScale;
                          const rot = Number(obj.rotation) || 0;
                          return (
                            <rect
                              key={`ghost-${obj.id}`}
                              x={(obj.x || 0) + dx}
                              y={(obj.y || 0) + dy}
                              width={w}
                              height={h}
                              transform={`rotate(${rot} ${(obj.x || 0) + dx + w / 2} ${(obj.y || 0) + dy + h / 2})`}
                              fill={SELECT_FILL}
                              stroke={SELECT_STROKE}
                              strokeWidth={2}
                              strokeDasharray="6 4"
                            />
                          );
                        }
                        if (obj.type === 'group') {
                          return (
                            <g key={`ghost-${obj.id}`}>
                              {(obj.children || []).map((child) => {
                                if (child.type !== 'rect') return null;
                                const w = (Number(child.wIn) || 0) * drawScale;
                                const h = (Number(child.dIn) || 0) * drawScale;
                                const rot = Number(child.rotation) || 0;
                                return (
                                  <rect
                                    key={`ghost-${obj.id}-${child.id}`}
                                    x={(child.x || 0) + dx}
                                    y={(child.y || 0) + dy}
                                    width={w}
                                    height={h}
                                    transform={`rotate(${rot} ${(child.x || 0) + dx + w / 2} ${(child.y || 0) + dy + h / 2})`}
                                    fill={SELECT_FILL}
                                    stroke={SELECT_STROKE}
                                    strokeWidth={2}
                                    strokeDasharray="6 4"
                                  />
                                );
                              })}
                            </g>
                          );
                        }
                        if (obj.type === 'shape' && obj.points) {
                          const moved = obj.points.map((point) => `${point.x + dx},${point.y + dy}`).join(' ');
                          return (
                            <polygon
                              key={`ghost-${obj.id}`}
                              points={moved}
                              fill={obj.fill || SELECT_FILL}
                              stroke={SELECT_STROKE}
                              strokeWidth={2}
                              strokeDasharray="6 4"
                            />
                          );
                        }
                        return null;
                      })}
                      <circle cx={placeCopy.cursor.x} cy={placeCopy.cursor.y} r={handle} fill={SELECT_STROKE} />
                    </g>
                  );
                })()}
                {calPoints.map((point, index) => <circle key={index} cx={point.x} cy={point.y} r={5} fill="#c62828" />)}
                {tool === 'move' && copyMode && cursor && (
                  <g style={{ pointerEvents: 'none' }}>
                    <circle cx={cursor.x} cy={cursor.y} r={Math.max(2, planUnits(3.5))} fill={SELECT_STROKE} />
                    <text
                      x={cursor.x + planUnits(16)}
                      y={cursor.y - planUnits(16)}
                      fill="#111"
                      fontSize={planUnits(18)}
                      fontWeight="700"
                    >
                      {placeCopy ? 'place' : '+'}
                    </text>
                  </g>
                )}
                </g>
                {blankMode && (
                  <g style={{ pointerEvents: 'none' }}>
                    <rect
                      x={scheduleLeft}
                      y={scheduleTop}
                      width={scheduleWidth}
                      height={scheduleRowH * 20}
                      fill="#fff"
                    />
                    {Array.from({ length: 20 }, (_, index) => {
                      const y = scheduleTop + index * scheduleRowH;
                      const line = scheduleRows[index];
                      return (
                        <g key={`sched-${index}`}>
                          <rect
                            x={scheduleLeft + 8}
                            y={y}
                            width={scheduleWidth - 16}
                            height={scheduleRowH}
                            fill={index % 2 === 0 ? '#f6f9fb' : '#fff'}
                          />
                          <text
                            x={scheduleLeft + 16}
                            y={y + scheduleRowH * 0.62}
                            fontSize={scheduleFont}
                            fill="#162f47"
                          >
                            {line ? `${line.qty}  ${line.code}` : ''}
                          </text>
                        </g>
                      );
                    })}
                    <path
                      d={`M ${scheduleLeft + 8} ${scheduleTop} H ${scheduleLeft + scheduleWidth - 8} V ${scheduleTop + scheduleRowH * 20} H ${scheduleLeft + 8} Z`}
                      fill="none"
                      stroke="#8aa1b1"
                      strokeWidth={1.2}
                    />
                    {Array.from({ length: 21 }, (_, index) => {
                      const y = scheduleTop + index * scheduleRowH;
                      return (
                        <line
                          key={`sched-rule-${index}`}
                          x1={scheduleLeft + 8}
                          y1={y}
                          x2={scheduleLeft + scheduleWidth - 8}
                          y2={y}
                          stroke="#8aa1b1"
                          strokeWidth={1.2}
                        />
                      );
                    })}
                  </g>
                )}
              </svg>
            </Box>
            <Box
              sx={{
                mt: 1,
                flexShrink: 0,
                display: 'flex',
                alignItems: 'center',
                gap: 1.5,
                px: 1.5,
                py: 0.75,
                border: '1px solid',
                borderColor: 'divider',
                borderRadius: 1,
                bgcolor: 'background.paper',
                minHeight: 44,
              }}
            >
              {blankMode && (
                <Typography
                  variant="caption"
                  color="text.secondary"
                  sx={{ whiteSpace: 'nowrap' }}
                  title="Ctrl+scroll, or Ctrl + and Ctrl −, resizes the drawing on the paper, including the newels. Closing a line loop fills a wall shape, including an L. A line between two newels becomes a rail. Shift-click adds to the selection, then M and Ctrl copy everything selected. While drawing a line, Shift or the arrow keys lock the inference. Right arrow is the red axis, left arrow is the green axis, down arrow locks parallel or perpendicular."
                >
                  {`Paper ${Math.round(sheetScale * 100)}% · Shift ignores snap`}
                </Typography>
              )}
              <Box sx={{ ml: 'auto', display: 'flex', alignItems: 'center', gap: 1 }}>
                {measureLabel && (
                  <Typography variant="body2" color="text.secondary">{measureLabel}</Typography>
                )}
                <Box
                  component="input"
                  value={vcb}
                  onChange={(event) => setVcb(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') {
                      event.preventDefault();
                      commitVcb();
                    }
                  }}
                  placeholder={measureHint}
                  aria-label={measureLabel || 'Measurements'}
                  sx={{
                    border: '1px solid',
                    borderColor: 'divider',
                    borderRadius: 0,
                    outline: 0,
                    bgcolor: 'background.default',
                    font: 'inherit',
                    fontSize: 14,
                    fontVariantNumeric: 'tabular-nums',
                    width: 140,
                    px: 1,
                    py: 0.5,
                    textAlign: 'center',
                    color: 'inherit',
                  }}
                />
              </Box>
            </Box>
          </Box>
          <PlanTray
            objects={objects}
            selected={selected}
            plan={livePlan}
            paint={paint}
            supplies={supplies}
            onPick={(id) => {
              setHighlight([id]);
              setSelectedId(id);
            }}
            onSupply={(key, qty) => {
              setSupplies((current) => {
                const next = current.filter((line) => line.key !== key);
                if (qty > 0) next.push({ key, qty });
                return next;
              });
              markEdit();
            }}
            onPaint={applyPaint}
            onChange={updateSelected}
            onMount={setPostMount}
            onRailKind={setRailKind}
            tool={tool}
            onTool={chooseTool}
            drawScale={drawScale}
          />
        </Box>
      )}

      <Dialog open={calOpen} onClose={() => { setCalOpen(false); setCalPoints([]); }}>
        <DialogTitle>Known distance</DialogTitle>
        <DialogContent>
          <TextField
            autoFocus
            fullWidth
            margin="dense"
            label="Distance"
            placeholder={`6' 3 1/2"`}
            value={calText}
            onChange={(event) => setCalText(event.target.value)}
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={() => { setCalOpen(false); setCalPoints([]); }}>Cancel</Button>
          <Button
            variant="contained"
            onClick={() => {
              const inches = parseDistanceToInches(calText);
              if (!inches || calPoints.length < 2) {
                toast.error('Enter a distance such as 12\' 6" or 18 1/2"');
                return;
              }
              setCalibration({ a: calPoints[0], b: calPoints[1], inches });
              markEdit();
              setCalOpen(false);
              setCalPoints([]);
              setCalText('');
            }}
          >
            Set scale
          </Button>
        </DialogActions>
      </Dialog>

      <Dialog open={rulesOpen} onClose={() => setRulesOpen(false)} maxWidth="md" fullWidth>
        <DialogTitle>Hardware rules</DialogTitle>
        <DialogContent>
          <Typography variant="body2" color="text.secondary" sx={{ mb: 1 }}>
            A rule can add several parts. Leave a rule as “no extra hardware” when the assembly is intentionally bare. If two rules match equally, the sheet says needs review and adds neither.
          </Typography>
          {ruleDraft.map((rule, index) => (
            <RuleEditor
              key={rule.id || index}
              rule={rule}
              onChange={(next) => setRuleDraft((prev) => prev.map((item, itemIndex) => (itemIndex === index ? next : item)))}
              onRemove={() => setRuleDraft((prev) => prev.filter((_, itemIndex) => itemIndex !== index))}
            />
          ))}
          <Button
            size="small"
            onClick={() => setRuleDraft((prev) => [...prev, {
              appliesTo: 'post',
              postKind: 'any',
              material: 'any',
              model: '',
              mount: 'any',
              connectionStyle: 'any',
              fittingKind: '',
              explicitNone: false,
              lines: [{ description: '', partNumber: '', quantity: 1, unit: 'ea' }],
            }])}
          >
            Add rule
          </Button>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setRulesOpen(false)}>Cancel</Button>
          <Button
            variant="contained"
            onClick={async () => {
              try {
                const response = await api.put('/jobs/floor-plan-rules', { rules: ruleDraft });
                setRules(response.data.rules || []);
                setRulesOpen(false);
              } catch (error) {
                toast.error(error?.response?.data?.error || 'Could not save hardware rules');
              }
            }}
          >
            Save rules
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );

  return layout;
}

function PlanDocument({
  jobId,
  plan,
  onOpen,
  onDelete,
}: {
  jobId: string;
  plan: PlanRecord;
  onOpen: () => void;
  onDelete?: () => void;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!plan.background?.fileId || !jobId) return undefined;
    let cancelled = false;
    let blobUrl = '';
    (async () => {
      try {
        const response = await api.get(`/jobs/${jobId}/floor-plans/${plan.id}/background`, { responseType: 'blob' });
        if (cancelled) return;
        const blob: Blob = response.data;
        if (blob.type === 'application/pdf') {
          const data = new Uint8Array(await blob.arrayBuffer());
          const pdf = await pdfjs.getDocument({ data }).promise;
          if (cancelled) return;
          const page = await pdf.getPage(Math.min((plan.background?.page || 0) + 1, pdf.numPages));
          const viewport = page.getViewport({ scale: 0.7 });
          const canvas = document.createElement('canvas');
          canvas.width = Math.floor(viewport.width);
          canvas.height = Math.floor(viewport.height);
          const ctx = canvas.getContext('2d');
          if (!ctx) return;
          await page.render({ canvasContext: ctx, viewport }).promise;
          if (!cancelled) setUrl(canvas.toDataURL('image/jpeg', 0.72));
        } else {
          blobUrl = URL.createObjectURL(blob);
          if (!cancelled) setUrl(blobUrl);
        }
      } catch {
        if (!cancelled) setFailed(true);
      }
    })();
    return () => {
      cancelled = true;
      if (blobUrl) URL.revokeObjectURL(blobUrl);
    };
  }, [jobId, plan.id, plan.background?.fileId, plan.background?.page]);
  const hasFile = Boolean(plan.background?.fileId);
  const hasDrawing = Array.isArray(plan.objects) && plan.objects.length > 0;
  return (
    <Box
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') onOpen();
      }}
      className="plan-card"
      sx={{
        width: 280,
        cursor: 'pointer',
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: 1,
        overflow: 'hidden',
        bgcolor: 'background.paper',
        position: 'relative',
        '&:hover .plan-delete, &:focus-within .plan-delete': { opacity: 1 },
      }}
    >
      {onDelete && (
        <IconButton
          className="plan-delete"
          size="small"
          aria-label={`Delete ${plan.name || 'floor plan'}`}
          onClick={(event) => {
            event.stopPropagation();
            onDelete();
          }}
          sx={{
            position: 'absolute',
            top: 4,
            right: 4,
            zIndex: 1,
            width: 22,
            height: 22,
            p: 0,
            opacity: 0,
            color: 'rgba(0,0,0,0.7)',
            bgcolor: 'rgba(255,255,255,0.9)',
            boxShadow: '0 0 0 1px rgba(0,0,0,0.12)',
            '&:hover': { bgcolor: '#fff', color: '#111' },
          }}
        >
          <Close sx={{ fontSize: 14 }} />
        </IconButton>
      )}
      <Box sx={{ height: 200, bgcolor: '#f7f7f7', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        {url ? (
          <Box component="img" src={url} alt={plan.name || 'Floor plan'} sx={{ width: '100%', height: '100%', objectFit: 'contain' }} />
        ) : (
          <Typography variant="body2" color="text.secondary" sx={{ px: 2, textAlign: 'center' }}>
            {hasFile && !failed ? 'Loading plan…' : hasDrawing ? 'CAD plan' : 'Blank sheet'}
          </Typography>
        )}
      </Box>
      <Typography sx={{ px: 1.25, py: 1, fontWeight: 700 }}>{plan.name || 'Floor plan'}</Typography>
    </Box>
  );
}

function UploadPlanButton({ onUpload }: { onUpload: (file: File | null) => void }) {
  return (
    <Button component="label" variant="contained">
      Upload plan
      <input
        hidden
        type="file"
        accept="application/pdf,image/jpeg,image/png,image/webp"
        onChange={(event) => {
          onUpload(event.target.files?.[0] || null);
          event.target.value = '';
        }}
      />
    </Button>
  );
}

function loadBitmap(url: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('plan image'));
    img.src = url;
  });
}

/** The empty boxes already drawn on the uploaded page, in that image's pixel space. */
async function findPageCells(url: string): Promise<PageCell[]> {
  const img = await loadBitmap(url);
  const naturalW = img.naturalWidth;
  const naturalH = img.naturalHeight;
  if (!naturalW || !naturalH) return [];
  const scale = naturalW > 1400 ? 1400 / naturalW : 1;
  const width = Math.max(1, Math.round(naturalW * scale));
  const height = Math.max(1, Math.round(naturalH * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];
  ctx.drawImage(img, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;
  const inkAt = (x: number, y: number) => {
    const i = (y * width + x) * 4;
    return data[i] < 150 && data[i + 1] < 150 && data[i + 2] < 150;
  };
  const minRun = Math.round(width * 0.06);
  const limit = Math.round(width * 0.45);
  const raw: Array<{ y: number; x0: number; x1: number }> = [];
  for (let y = 0; y < height; y += 1) {
    let runStart = -1;
    let gap = 0;
    let inkCount = 0;
    let best: { x0: number; x1: number } | null = null;
    const finish = (x1: number) => {
      const length = x1 - runStart;
      if (length >= minRun && inkCount / length > 0.45 && (!best || length > best.x1 - best.x0)) {
        best = { x0: runStart, x1 };
      }
    };
    let x = 0;
    while (x < limit) {
      if (inkAt(x, y)) {
        if (runStart < 0) {
          runStart = x;
          inkCount = 0;
          gap = 0;
        }
        inkCount += 1;
        gap = 0;
        x += 1;
      } else if (runStart >= 0) {
        gap += 1;
        x += 1;
        if (gap >= 4) {
          finish(x - gap);
          runStart = -1;
          gap = 0;
          inkCount = 0;
        }
      } else {
        x += 1;
      }
    }
    if (runStart >= 0) finish(limit);
    if (best && best.x0 < width * 0.32) raw.push({ y, x0: best.x0, x1: best.x1 });
  }
  const collapsed: Array<{ y0: number; y1: number; x0: number; x1: number }> = [];
  raw.forEach((line) => {
    const prev = collapsed[collapsed.length - 1];
    if (prev && line.y - prev.y1 <= 4 && Math.abs(line.x0 - prev.x0) < 12 && Math.abs(line.x1 - prev.x1) < 12) {
      prev.y1 = line.y;
      prev.x0 = Math.min(prev.x0, line.x0);
      prev.x1 = Math.max(prev.x1, line.x1);
    } else {
      collapsed.push({ y0: line.y, y1: line.y, x0: line.x0, x1: line.x1 });
    }
  });
  const maxThick = Math.max(4, Math.round(height * 0.012));
  const thin = collapsed.filter((line) => line.y1 - line.y0 <= maxThick);
  const groups: Array<typeof thin> = [];
  thin.forEach((line) => {
    const group = groups.find((items) => Math.abs(items[0].x0 - line.x0) < 18 && Math.abs(items[0].x1 - line.x1) < 18);
    if (group) group.push(line);
    else groups.push([line]);
  });
  groups.sort((a, b) => b.length - a.length || a[0].x0 - b[0].x0);
  const group = groups[0];
  if (!group || group.length < 6) return [];
  group.sort((a, b) => a.y0 - b.y0);
  const back = 1 / scale;
  const cells: PageCell[] = [];
  for (let i = 0; i < group.length - 1; i += 1) {
    const cellH = group[i + 1].y0 - group[i].y1;
    const cellW = group[i].x1 - group[i].x0;
    if (cellH < 8 || cellW < 8) continue;
    cells.push({
      x: (group[i].x0 + 2) * back,
      y: (group[i].y1 + 1) * back,
      w: (cellW - 4) * back,
      h: (cellH - 2) * back,
    });
  }
  if (cells.length < 4) return [];
  const heights = cells.map((cell) => cell.h).sort((a, b) => a - b);
  const median = heights[Math.floor(heights.length / 2)] || 0;
  return cells.filter((cell) => cell.h > median * 0.55 && cell.h < median * 1.8);
}

function hardwareTotals(objects: PlanObject[]) {
  const qty = new Map<string, number>();
  objects.forEach((obj) => {
    if (obj.type !== 'post' && obj.type !== 'rail') return;
    const lines = obj.type === 'post'
      ? postHardwareLines(obj.mountMode === 'side' ? 'side' : 'top')
      : (() => {
        const kind = railStyle(obj);
        return kind ? railHardwareLines(kind) : (obj.hardware || []);
      })();
    lines.forEach((line) => {
      if (!line.code || !(line.qty > 0)) return;
      qty.set(line.code, (qty.get(line.code) || 0) + line.qty);
    });
  });
  const ordered = HARDWARE_KEYS
    .filter((item) => qty.has(item.code))
    .map((item) => ({ code: item.code, qty: qty.get(item.code) || 0 }));
  qty.forEach((count, code) => {
    if (!HARDWARE_KEYS.some((item) => item.code === code)) ordered.push({ code, qty: count });
  });
  return ordered;
}

function ChoiceToggle({
  value,
  options,
  onChange,
}: {
  value: string;
  options: Array<readonly [string, string]>;
  onChange: (value: string) => void;
}) {
  return (
    <Box sx={{ display: 'flex', border: '1px solid', borderColor: 'divider' }} onClick={(event) => event.stopPropagation()}>
      {options.map(([option, label]) => (
        <Box
          key={option}
          component="button"
          type="button"
          onClick={() => onChange(option)}
          sx={{
            border: 0,
            cursor: 'pointer',
            font: 'inherit',
            fontSize: 12,
            px: 1,
            py: 0.35,
            color: 'inherit',
            bgcolor: value === option ? 'action.selected' : 'transparent',
          }}
        >
          {label}
        </Box>
      ))}
    </Box>
  );
}

function MountToggle({ value, onChange }: { value: 'top' | 'side'; onChange: (mode: 'top' | 'side') => void }) {
  return (
    <ChoiceToggle
      value={value}
      options={[['top', 'Top mount'], ['side', 'Half mount']]}
      onChange={(next) => onChange(next === 'side' ? 'side' : 'top')}
    />
  );
}

function PostFields({
  post,
  autoFocus,
  onChange,
}: {
  post: PlanObject;
  autoFocus?: boolean;
  onChange: (patch: Partial<PlanObject>) => void;
}) {
  return (
    <Box sx={{ mb: 2.5 }}>
      <Typography variant="subtitle1" sx={{ fontWeight: 700 }}>{post.name || (post.type === 'rail' ? 'Rail' : 'Newel')}</Typography>
      {post.type !== 'rail' && (
        <TextField
          autoFocus={autoFocus}
          size="small"
          label="Post type"
          placeholder="SC-9"
          value={post.model || ''}
          onChange={(event) => onChange({ model: event.target.value.slice(0, 80) })}
          fullWidth
          sx={{ mt: 1 }}
        />
      )}
      {post.type === 'post' ? (
        <Box sx={{ mt: 1.5 }}>
          <MountToggle
            value={post.mountMode === 'side' ? 'side' : 'top'}
            onChange={(mode) => onChange({ mountMode: mode, hardware: postHardwareLines(mode), footprint: { w: NEWEL_SIDE_IN, d: NEWEL_SIDE_IN } })}
          />
          <Box sx={{ mt: 1 }}>
            {postHardwareLines(post.mountMode === 'side' ? 'side' : 'top').map((line) => (
              <Typography key={line.code} variant="body2">{`${line.qty}  ${line.code}`}</Typography>
            ))}
          </Box>
        </Box>
      ) : (
        <Box sx={{ mt: 1.5 }}>
          <RailKindToggle
            value={railStyle(post) || 'balcony'}
            onChange={(kind) => onChange(railKindPatch(kind, post))}
          />
          <Box sx={{ mt: 1 }}>
            {railHardwareLines(railStyle(post) || 'balcony').map((line) => (
              <Typography key={line.code} variant="body2">{`${line.qty}  ${line.code}`}</Typography>
            ))}
          </Box>
        </Box>
      )}
    </Box>
  );
}

function PostComposition({
  posts,
  onChange,
  onClose,
}: {
  posts: PlanObject[];
  onChange: (id: string, patch: Partial<PlanObject>) => void;
  onClose: () => void;
}) {
  return (
    <Dialog open onClose={onClose} maxWidth="sm" fullWidth>
      <DialogTitle>{
        posts.length > 1
          ? (posts.every((item) => item.type === 'rail') ? 'Rails' : posts.every((item) => item.type === 'post') ? 'Newels' : 'Hardware')
          : (posts[0]?.name || 'Hardware')
      }</DialogTitle>
      <DialogContent>
        {posts.map((post, index) => (
          <PostFields key={post.id} post={post} autoFocus={index === 0} onChange={(patch) => onChange(post.id, patch)} />
        ))}
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>Done</Button>
      </DialogActions>
    </Dialog>
  );
}

function PostObjectCard({
  posts,
  selectedId,
  draft,
  placed,
  plan,
  onPick,
  onPlaceAnother,
  onDraft,
  onPlaced,
}: {
  posts: PlanObject[];
  selectedId: string | null;
  draft: { name: string; kind: string; material: string; model: string; w: string; mountMode: string };
  placed: PlanObject | null;
  plan: PlanRecord;
  onPick: (id: string) => void;
  onPlaceAnother: () => void;
  onDraft: (patch: Partial<{ name: string; kind: string; material: string; model: string; w: string; mountMode: string }>) => void;
  onPlaced: (patch: Partial<PlanObject>) => void;
}) {
  const value = placed
    ? {
      name: placed.name || '',
      kind: placed.kind === 'waterfall' ? 'waterfall' : 'newel',
      material: placed.material === 'iron' ? 'iron' : 'wood',
      model: placed.model || '',
      w: placed.footprint?.w ? String(placed.footprint.w) : '',
      mountMode: placed.mountMode || 'auto',
    }
    : draft;
  const change = (patch: Partial<typeof value>) => {
    if (!placed) {
      onDraft(patch);
      return;
    }
    if (patch.w != null) {
      const size = Number(patch.w);
      onPlaced({ footprint: { w: size > 0 ? size : undefined, d: size > 0 ? size : undefined } });
    }
    const rest = { ...patch };
    delete rest.w;
    if (Object.keys(rest).length) onPlaced(rest);
  };
  const mount = placed ? resolvedMount(placed, plan) : null;
  return (
    <Box sx={{ border: '1px solid', borderColor: placed ? '#f9a825' : 'divider', borderRadius: 1, p: 1, mb: 1 }}>
      <Box sx={{ display: 'flex', gap: 0.5, flexWrap: 'wrap', alignItems: 'center', mb: 1 }}>
        {posts.map((post) => (
          <Button key={post.id} size="small" variant={post.id === selectedId ? 'contained' : 'text'} onClick={() => onPick(post.id)}>
            {post.name || 'Post'}
          </Button>
        ))}
        {placed && (
          <Button size="small" variant="outlined" onClick={onPlaceAnother}>Place {draft.name}</Button>
        )}
      </Box>
      <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 1 }}>
        {placed
          ? `Editing ${value.name || 'this post'}. Change the name, post, material, model, size, or mount. Press M, then drag, to move it.`
          : `Click empty plan to place ${value.name || 'this post'}. Click a post already on the plan to edit it.`}
      </Typography>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        <TextField size="small" label="Name" value={value.name} onChange={(event) => change({ name: event.target.value })} sx={{ width: 140 }} />
        <TextField select size="small" label="Post" value={value.kind} onChange={(event) => change({ kind: event.target.value })} sx={{ width: 140 }}>
          <MenuItem value="newel">Newel</MenuItem>
          <MenuItem value="waterfall">Waterfall</MenuItem>
        </TextField>
        <TextField select size="small" label="Material" value={value.material} onChange={(event) => change({ material: event.target.value })} sx={{ width: 120 }}>
          <MenuItem value="wood">Wood</MenuItem>
          <MenuItem value="iron">Iron</MenuItem>
        </TextField>
        <TextField size="small" label="Model" value={value.model} onChange={(event) => change({ model: event.target.value })} sx={{ width: 160 }} />
        <TextField size="small" label="Footprint in" value={value.w} onChange={(event) => change({ w: event.target.value })} sx={{ width: 120 }} />
        <TextField select size="small" label="Mount" value={value.mountMode} onChange={(event) => change({ mountMode: event.target.value })} sx={{ width: 170 }}>
          <MenuItem value="auto">Auto{mount ? (mount.mount === 'manual' ? ' · choose' : ` · ${mount.mount}`) : ''}</MenuItem>
          <MenuItem value="top">Top mount</MenuItem>
          <MenuItem value="side">Side mount</MenuItem>
        </TextField>
      </Box>
    </Box>
  );
}

function entityLabel(obj: PlanObject) {
  if (obj.name) return obj.name;
  if (obj.type === 'rect') return 'Rectangle';
  if (obj.type === 'shape') return 'Shape';
  if (obj.type === 'group') return 'Group';
  if (obj.type === 'post') return 'Newel';
  if (obj.type === 'rail') return 'Rail';
  if (obj.type === 'wall') return 'Line';
  if (obj.type === 'landing') return 'Landing';
  if (obj.type === 'flight') return 'Stair';
  if (obj.type === 'mountEdge') return 'Mounting edge';
  if (obj.type === 'fitting') return 'Fitting';
  return obj.type;
}

function ToolGlyph({ id }: { id: Tool }) {
  const ink = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const };
  let body: ReactNode = <circle cx="12" cy="12" r="3" {...ink} />;
  if (id === 'select') body = <path d="M6 4 L6 18 L9.5 14.5 L12.5 20 L14.5 19 L11.5 13.5 L16 13 Z" fill="currentColor" />;
  else if (id === 'move') body = <path d="M12 3 V21 M3 12 H21 M12 3 L9.5 6 M12 3 L14.5 6 M12 21 L9.5 18 M12 21 L14.5 18 M3 12 L6 9.5 M3 12 L6 14.5 M21 12 L18 9.5 M21 12 L18 14.5" {...ink} />;
  else if (id === 'erase') body = <path d="M5 16 L12 6 L20 13 L13 21 H7 Z" {...ink} />;
  else if (id === 'line') body = <path d="M5 19 L19 5" {...ink} />;
  else if (id === 'rect') body = <rect x="5" y="6" width="14" height="12" {...ink} />;
  else if (id === 'rail') body = <path d="M4 16 H20 M4 8 H20" {...ink} />;
  else if (id === 'newel') body = <rect x="8" y="4" width="8" height="16" {...ink} />;
  else if (id === 'pan') body = <path d="M12 4 V20 M4 12 H20 M8 8 L4 12 L8 16 M16 8 L20 12 L16 16 M8 8 L12 4 L16 8 M8 16 L12 20 L16 16" {...ink} />;
  else if (id === 'scale') body = <path d="M5 19 L19 5 M14 5 H19 V10 M5 14 V19 H10" {...ink} />;
  else if (id === 'rotate') body = <path d="M16 8 A6 6 0 1 0 18 13 M16 4 V8 H20" {...ink} />;
  else if (id === 'measure') body = <path d="M5 19 L19 5 M8 16 L10 14 M11 13 L13 11 M14 10 L16 8" {...ink} />;
  else if (id === 'curve') body = <path d="M5 18 C 8 6, 16 6, 19 18" {...ink} />;
  else if (id === 'wall') body = <path d="M4 18 H20 M7 18 V8 H17 V18" {...ink} />;
  else if (id === 'mountEdge') body = <path d="M5 16 H19" {...ink} />;
  else if (id === 'fitting') body = <path d="M8 12 H16 M12 8 V16" {...ink} />;
  return <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">{body}</svg>;
}

function ToolPalette({ tool, onPick }: { tool: Tool; onPick: (next: Tool) => void }) {
  return (
    <Box sx={{ display: 'grid', gridTemplateColumns: 'repeat(6, 1fr)', gap: 0.25 }}>
      {DRAW_TOOLS.map((item) => {
        const active = item.id === tool;
        return (
          <Box
            key={item.id}
            component="button"
            type="button"
            aria-label={item.label}
            aria-pressed={active}
            title={item.key ? `${item.label} (${item.key})` : item.label}
            onClick={() => onPick(item.id)}
            sx={{
              height: 32,
              p: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              border: '1px solid',
              borderColor: active ? 'primary.main' : 'transparent',
              borderRadius: 0,
              cursor: 'pointer',
              color: active ? 'primary.main' : 'text.primary',
              bgcolor: active ? 'action.selected' : 'transparent',
              '&:hover': { bgcolor: 'action.hover' },
            }}
          >
            <ToolGlyph id={item.id} />
          </Box>
        );
      })}
    </Box>
  );
}

function TraySection({
  title,
  aside,
  defaultOpen = true,
  open: openProp,
  onToggle,
  edge = 'bottom',
  children,
}: {
  title: string;
  aside?: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onToggle?: (next: boolean) => void;
  edge?: 'top' | 'bottom';
  children: ReactNode;
}) {
  const [localOpen, setLocalOpen] = useState(defaultOpen);
  const open = openProp ?? localOpen;
  return (
    <Box sx={{ [edge === 'top' ? 'borderTop' : 'borderBottom']: '1px solid', borderColor: 'divider' }}>
      <Box
        component="button"
        type="button"
        onClick={() => (onToggle ? onToggle(!open) : setLocalOpen((current) => !current))}
        aria-expanded={open}
        sx={{
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          gap: 0.75,
          px: 1,
          py: 0.45,
          border: 0,
          borderRadius: 0,
          cursor: 'pointer',
          bgcolor: 'action.hover',
          color: 'text.primary',
          font: 'inherit',
          fontSize: 12,
          fontWeight: 700,
          textAlign: 'left',
        }}
      >
        <Box component="span" sx={{ width: 12, color: 'text.secondary' }}>{open ? '▾' : '▸'}</Box>
        <Box component="span" sx={{ flex: 1 }}>{title}</Box>
        {aside != null && (
          <Box component="span" sx={{ color: 'text.secondary', fontWeight: 400 }}>{aside}</Box>
        )}
      </Box>
      {open && <Box sx={{ px: 1, py: 0.75 }}>{children}</Box>}
    </Box>
  );
}

function PlanTray({
  objects,
  selected,
  plan,
  paint,
  supplies,
  onPick,
  onSupply,
  onPaint,
  onChange,
  onMount,
  onRailKind,
  tool,
  onTool,
  drawScale,
}: {
  objects: PlanObject[];
  selected: PlanObject | null;
  plan: PlanRecord;
  paint: string;
  supplies: Array<{ key: string; qty: number }>;
  onPick: (id: string) => void;
  onSupply: (key: string, qty: number) => void;
  onPaint: (color: string) => void;
  onChange: (patch: Partial<PlanObject>) => void;
  onMount: (id: string, mode: 'top' | 'side') => void;
  onRailKind: (id: string, kind: RailKind) => void;
  tool: Tool;
  onTool: (next: Tool) => void;
  drawScale: number;
}) {
  const groups = objects.filter((obj) => obj.type === 'group');
  const hardware = objects.filter((obj) => obj.type === 'post' || obj.type === 'rail');
  const paintLabel = PAINTS.find((swatch) => swatch.value === paint)?.label || 'White';
  const activeTool = DRAW_TOOLS.find((item) => item.id === tool);
  const [infoOpen, setInfoOpen] = useState(false);
  const selectedKey = selected ? `${selected.type}:${selected.id}` : '';
  const [trackedSelection, setTrackedSelection] = useState(selectedKey);
  if (trackedSelection !== selectedKey) {
    setTrackedSelection(selectedKey);
    if (selected?.type === 'wall') setInfoOpen(true);
  }
  return (
    <Box
      sx={{
        width: { xs: 250, md: 300 },
        flexShrink: 0,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        border: '1px solid',
        borderColor: 'divider',
        borderRadius: 0,
        overflow: 'hidden',
        bgcolor: 'background.paper',
        color: 'text.primary',
      }}
    >
      <Box sx={{ px: 1, py: 0.6, fontSize: 12, fontWeight: 700, bgcolor: 'action.hover', borderBottom: '1px solid', borderColor: 'divider' }}>
        Default Tray
      </Box>
      <Box sx={{ overflow: 'auto', flex: 1, minHeight: 0 }}>
        <TraySection title="Entity Info" open={infoOpen} onToggle={setInfoOpen}>
          {selected ? (
            <EntityInfo object={selected} plan={plan} scale={drawScale} onChange={onChange} />
          ) : (
            <Typography variant="body2" color="text.secondary">Nothing selected.</Typography>
          )}
        </TraySection>
        <TraySection title="Entities" aside={objects.length || null} defaultOpen={false}>
          {objects.length === 0 && <Typography variant="caption" color="text.secondary">None</Typography>}
          {objects.map((obj) => (
            <Box
              key={obj.id}
              component="button"
              type="button"
              onClick={() => onPick(obj.id)}
              sx={{
                width: '100%',
                display: 'block',
                textAlign: 'left',
                border: 0,
                cursor: 'pointer',
                px: 0.75,
                py: 0.35,
                borderRadius: 0,
                font: 'inherit',
                fontSize: 13,
                color: 'inherit',
                bgcolor: selected?.id === obj.id ? 'action.selected' : 'transparent',
                '&:hover': { bgcolor: 'action.hover' },
              }}
            >
              {entityLabel(obj)}
            </Box>
          ))}
        </TraySection>
        <TraySection title="Groups" aside={groups.length || null} defaultOpen={groups.length > 0}>
          {groups.length === 0 && (
            <Typography variant="caption" color="text.secondary">None</Typography>
          )}
          {groups.map((obj) => (
            <Box
              key={obj.id}
              component="button"
              type="button"
              onClick={() => onPick(obj.id)}
              sx={{
                width: '100%',
                display: 'block',
                textAlign: 'left',
                border: 0,
                cursor: 'pointer',
                px: 0.75,
                py: 0.35,
                borderRadius: 0,
                font: 'inherit',
                fontSize: 13,
                color: 'inherit',
                bgcolor: selected?.id === obj.id ? 'action.selected' : 'transparent',
                '&:hover': { bgcolor: 'action.hover' },
              }}
            >
              {`${entityLabel(obj)} · ${obj.children?.length || 0}`}
            </Box>
          ))}
        </TraySection>
        <TraySection title="Hardware">
          <HardwarePanel
            embedded
            posts={hardware}
            supplies={supplies}
            onSupply={onSupply}
            selectedId={selected?.id || null}
            onPick={onPick}
            onMount={onMount}
            onRailKind={onRailKind}
          />
        </TraySection>
        <TraySection title="Materials">
          <Typography variant="caption" color="text.secondary" sx={{ display: 'block', mb: 0.75 }}>{paintLabel}</Typography>
          <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.75 }}>
            {PAINTS.map((swatch) => (
              <Box
                key={swatch.id}
                component="button"
                type="button"
                aria-label={swatch.label}
                title={swatch.label}
                onClick={() => onPaint(swatch.value)}
                sx={{
                  width: 22,
                  height: 22,
                  p: 0,
                  borderRadius: '50%',
                  cursor: 'pointer',
                  border: '1px solid rgba(0,0,0,0.2)',
                  bgcolor: swatch.value === 'none' ? '#fff' : swatch.value,
                  backgroundImage: swatch.value === 'none'
                    ? 'linear-gradient(135deg, transparent 46%, #c62828 46%, #c62828 54%, transparent 54%)'
                    : undefined,
                  boxShadow: paint === swatch.value ? '0 0 0 2px #106a9b' : 'none',
                }}
              />
            ))}
          </Box>
        </TraySection>
      </Box>
      <TraySection
        title="Tools"
        edge="top"
        aside={activeTool ? `${activeTool.label}${activeTool.key ? ` · ${activeTool.key}` : ''}` : null}
      >
        <ToolPalette tool={tool} onPick={onTool} />
      </TraySection>
    </Box>
  );
}

function RailKindToggle({ value, onChange }: { value: RailKind; onChange: (kind: RailKind) => void }) {
  return (
    <ChoiceToggle
      value={value}
      options={[['balcony', 'Balcony'], ['rake', 'Rake']]}
      onChange={(next) => onChange(next === 'rake' ? 'rake' : 'balcony')}
    />
  );
}

function HardwarePanel({
  posts,
  supplies,
  onSupply,
  selectedId,
  onPick,
  onMount,
  onRailKind,
  embedded = false,
}: {
  posts: PlanObject[];
  supplies: Array<{ key: string; qty: number }>;
  onSupply: (key: string, qty: number) => void;
  selectedId: string | null;
  onPick: (id: string) => void;
  onMount: (id: string, mode: 'top' | 'side') => void;
  onRailKind: (id: string, kind: RailKind) => void;
  embedded?: boolean;
}) {
  const [openIds, setOpenIds] = useState<string[]>([]);
  const [shopOpen, setShopOpen] = useState(false);
  const shopCount = supplies.filter((line) => line.qty > 0).length;
  const ordered = [...posts].sort((a, b) => pieceSort(a) - pieceSort(b) || (a.name || '').localeCompare(b.name || ''));
  const newels = ordered.filter((obj) => obj.type === 'post');
  const rails = ordered.filter((obj) => obj.type === 'rail');
  function toggle(id: string) {
    setOpenIds((current) => (current.includes(id) ? current.filter((item) => item !== id) : [...current, id]));
    onPick(id);
  }
  return (
    <Box sx={embedded ? { p: 0 } : { width: { xs: '100%', md: 280 }, overflow: 'auto', border: '1px solid', borderColor: 'divider', borderRadius: 1, p: 1.5 }}>
      {!embedded && <Typography variant="subtitle2" sx={{ fontWeight: 700 }}>Hardware sheet</Typography>}
      {posts.length === 0 && <Typography variant="caption" color="text.secondary">No newels or rails yet.</Typography>}
      {[{ title: 'Newels', items: newels }, { title: 'Rails', items: rails }].map((section) => (
        section.items.length ? (
          <Box key={section.title} sx={{ mt: 0.5 }}>
            <Typography variant="caption" color="text.secondary" sx={{ display: 'block', pb: 0.25 }}>{section.title}</Typography>
            {section.items.map((post) => {
              const mount = post.mountMode === 'side' ? 'side' : 'top';
              const railKind = post.type === 'rail' ? (railStyle(post) || 'balcony') : null;
              const lines = post.type === 'post'
                ? postHardwareLines(mount)
                : railKind
                  ? railHardwareLines(railKind)
                  : (post.hardware || []).filter((line) => line.qty > 0 && line.code);
              const open = openIds.includes(post.id);
              const picked = post.id === selectedId;
              return (
                <Box key={post.id} sx={{ borderTop: '1px solid', borderColor: 'divider' }}>
                  <Box
                    onClick={() => toggle(post.id)}
                    sx={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 0.75,
                      px: 0.5,
                      py: 0.4,
                      cursor: 'pointer',
                      bgcolor: picked ? 'action.selected' : 'transparent',
                    }}
                  >
                    <Typography variant="body2" sx={{ width: 12, color: 'text.secondary', lineHeight: 1 }}>{open ? '▾' : '▸'}</Typography>
                    <Typography variant="body2" sx={{ flex: 1 }}>{post.name || (post.type === 'rail' ? 'Rail' : 'Newel')}</Typography>
                    {post.type === 'post' && (
                      <MountToggle value={mount} onChange={(mode) => onMount(post.id, mode)} />
                    )}
                    {post.type === 'rail' && railKind && (
                      <RailKindToggle value={railKind} onChange={(kind) => onRailKind(post.id, kind)} />
                    )}
                  </Box>
                  {open && (
                    <Box sx={{ pl: 2.75, pb: 0.5 }}>
                      {post.model ? (
                        <Typography variant="caption" color="text.secondary" sx={{ display: 'block' }}>{post.model}</Typography>
                      ) : null}
                      {(post.type === 'post' || railKind) && lines.map((line) => (
                        <Typography key={line.code} variant="body2">{`${line.qty}  ${line.code}`}</Typography>
                      ))}
                      {post.type === 'rail' && !railKind && hardwareBlocks(lines).map((block, index) => (
                        block.kind === 'group' ? (
                          <BracedCodes key={block.codes.join('|')} codes={block.codes} qty={block.qty} />
                        ) : (
                          <Typography key={`${block.code}-${index}`} variant="body2">{`${block.qty}  ${block.code}`}</Typography>
                        )
                      ))}
                      {!post.model && lines.length === 0 && (
                        <Typography variant="caption" color="text.secondary">No hardware</Typography>
                      )}
                    </Box>
                  )}
                </Box>
              );
            })}
          </Box>
        ) : null
      ))}
      <Box sx={{ mt: 1, borderTop: '1px solid', borderBottom: '1px solid', borderColor: 'divider' }}>
        <Box
          component="button"
          type="button"
          onClick={() => setShopOpen((current) => !current)}
          aria-expanded={shopOpen}
          sx={{
            width: '100%',
            display: 'flex',
            alignItems: 'center',
            gap: 0.75,
            px: 0.5,
            py: 0.4,
            border: 0,
            borderRadius: 0,
            bgcolor: 'transparent',
            color: 'inherit',
            cursor: 'pointer',
            font: 'inherit',
            textAlign: 'left',
            '&:hover': { bgcolor: 'action.hover' },
          }}
        >
          <Typography variant="body2" sx={{ width: 12, color: 'text.secondary', lineHeight: 1 }}>{shopOpen ? '▾' : '▸'}</Typography>
          <Typography variant="body2" sx={{ flex: 1 }}>Shop</Typography>
          {shopCount > 0 && <Typography variant="caption" color="text.secondary">{shopCount}</Typography>}
        </Box>
        {shopOpen && SHOP_SUPPLIES.map((item) => {
          const qty = supplies.find((line) => line.key === item.key)?.qty || 0;
          return (
            <Box
              key={item.key}
              sx={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 1,
                py: 0.45,
                pl: 2.75,
                borderTop: '1px solid',
                borderColor: 'divider',
              }}
            >
              <Typography variant="body2" sx={{ fontSize: 12, lineHeight: 1.3 }}>{item.label}</Typography>
              <QtyField value={qty} onChange={(next) => onSupply(item.key, next)} />
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}

function hardwareBlocks(lines: Array<{ code: string; qty: number }>) {
  const used = new Set<number>();
  const blocks: Array<{ kind: 'group'; qty: number; codes: string[] } | { kind: 'line'; code: string; qty: number }> = [];
  HARDWARE_GROUPS.forEach((group) => {
    const indexes = group.codes.map((code) => lines.findIndex((line, index) => !used.has(index) && line.code === code && line.qty > 0));
    if (indexes.some((index) => index < 0)) return;
    const qty = lines[indexes[0]].qty;
    if (!indexes.every((index) => lines[index].qty === qty)) return;
    indexes.forEach((index) => used.add(index));
    blocks.push({ kind: 'group', qty, codes: group.codes });
  });
  lines.forEach((line, index) => {
    if (!used.has(index) && line.code && line.qty > 0) blocks.push({ kind: 'line', code: line.code, qty: line.qty });
  });
  return blocks;
}

function GroupBrace() {
  return (
    <Box
      component="svg"
      viewBox="0 0 18 100"
      preserveAspectRatio="none"
      aria-hidden="true"
      sx={{ width: 16, alignSelf: 'stretch', flexShrink: 0, color: 'text.primary' }}
    >
      <path
        d="M14 1 C 8 1, 8 22, 8 36 C 8 46, 2 48, 2 50 C 2 52, 8 54, 8 64 C 8 78, 8 99, 14 99"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.6"
        vectorEffect="non-scaling-stroke"
        strokeLinecap="round"
      />
    </Box>
  );
}

function BracedCodes({ codes, qty }: { codes: string[]; qty?: number }) {
  return (
    <Box sx={{ display: 'flex', alignItems: 'stretch', gap: 0.6, my: 0.25 }}>
      {qty != null && (
        <Typography variant="body2" sx={{ fontWeight: 700, minWidth: 18, alignSelf: 'center' }}>{qty}</Typography>
      )}
      <GroupBrace />
      <Box sx={{ display: 'flex', flexDirection: 'column', justifyContent: 'space-evenly' }}>
        {codes.map((code) => (
          <Typography key={code} variant="body2" sx={{ lineHeight: 1.35 }}>{code}</Typography>
        ))}
      </Box>
    </Box>
  );
}

function groupQuantity(rows: Array<{ code: string; qty: number }>, codes: string[]) {
  const counts = codes.map((code) => rows.reduce((sum, row) => (row.code === code ? sum + (row.qty || 0) : sum), 0));
  return counts.every((count) => count === counts[0]) ? counts[0] : Math.min(...counts);
}

function applyGroupQty(rows: Array<{ code: string; qty: number }>, codes: string[], qty: number) {
  const rest = rows.filter((row) => !codes.includes(row.code));
  if (qty <= 0) return rest;
  return [...rest, ...codes.map((code) => ({ code, qty }))];
}

function groupedCode(code: string) {
  return HARDWARE_GROUPS.some((group) => group.codes.includes(code));
}

function QtyField({
  value,
  onChange,
}: {
  value: number;
  onChange: (next: number) => void;
}) {
  const setQty = (qty: number) => onChange(Math.max(0, Math.min(9999, qty)));
  const step = {
    width: 22,
    height: 22,
    p: 0,
    border: 0,
    bgcolor: 'transparent',
    color: 'inherit',
    cursor: 'pointer',
    font: 'inherit',
    fontSize: 14,
    lineHeight: 1,
    '&:hover': { bgcolor: 'action.hover' },
  };
  return (
    <Box sx={{ display: 'inline-flex', alignItems: 'stretch', flexShrink: 0, border: '1px solid', borderColor: 'divider', borderRadius: 0 }}>
      <Box component="button" type="button" aria-label="Decrease" onClick={() => setQty(value - 1)} sx={{ ...step, borderRight: '1px solid', borderColor: 'divider' }}>−</Box>
      <Box
        component="input"
        value={String(value)}
        aria-label="Quantity"
        inputMode="numeric"
        onChange={(event) => {
          const digits = event.target.value.replace(/[^\d]/g, '');
          setQty(digits ? Number(digits) : 0);
        }}
        sx={{
          width: 28,
          height: 22,
          border: 0,
          outline: 0,
          bgcolor: 'transparent',
          color: 'inherit',
          font: 'inherit',
          fontSize: 12,
          textAlign: 'center',
          p: 0,
        }}
      />
      <Box component="button" type="button" aria-label="Increase" onClick={() => setQty(value + 1)} sx={{ ...step, borderLeft: '1px solid', borderColor: 'divider' }}>+</Box>
    </Box>
  );
}

const FLIGHT_EDGES = ['Start', 'Right', 'End', 'Left'];

function EntityInfo({
  object,
  plan,
  scale,
  onChange,
}: {
  object: PlanObject;
  plan: PlanRecord;
  scale: number;
  onChange: (patch: Partial<PlanObject>) => void;
}) {
  const rows: Array<[string, string]> = [];
  if (object.type === 'rect') {
    rows.push(['Size', `${formatInches(Number(object.wIn) || 0)} × ${formatInches(Number(object.dIn) || 0)}`]);
  } else if (object.type === 'group') {
    rows.push(['Shapes', String(object.children?.length || 0)]);
  } else if (object.type === 'wall') {
    const points = object.points || [];
    let length = 0;
    for (let index = 1; index < points.length; index += 1) {
      length += Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y);
    }
    rows.push(['Length', scale > 0 ? formatInches(length / scale) : formatInches(null)]);
  } else if (object.type === 'post') {
    rows.push(['Post', object.kind === 'waterfall' ? 'Waterfall' : 'Newel']);
    rows.push(['Material', object.material === 'iron' ? 'Iron' : 'Wood']);
    rows.push(['Size', `${formatInches(NEWEL_SIDE_IN)} × ${formatInches(NEWEL_SIDE_IN)}`]);
    if (object.model) rows.push(['Model', object.model]);
  } else if (object.type === 'flight') {
    rows.push(['Width', formatInches(Number(object.widthIn) || 0)]);
    rows.push(['Length', formatInches(Number(object.lengthIn) || 0)]);
    rows.push(['Treads', String(object.treadCount ?? 0)]);
  } else if (object.type === 'rail') {
    const kind = railStyle(object);
    if (kind) rows.push(['Rail', kind === 'rake' ? 'Rake' : 'Balcony']);
    else if (object.profile) rows.push(['Profile', object.profile]);
    describeRail(object, plan).forEach((segment) => {
      rows.push([
        `Segment ${segment.index + 1}`,
        `${segment.slope === 'sloped' ? 'Sloped' : 'Level'} · ${segment.planInches == null ? 'needs scale' : formatInches(segment.planInches)}`,
      ]);
    });
    (object.points || []).forEach((point, index) => {
      if (!point.snap) return;
      const joined = point.snap.kind === 'missing' ? 'needs reassignment' : point.snap.kind;
      rows.push([`End ${index + 1}`, `${joined} · ${point.snap.style || 'terminates'}`]);
    });
  } else if (object.type === 'fitting') {
    rows.push(['Fitting', object.fittingKind || 'Not set']);
    if (object.sharedKey) rows.push(['Shared key', object.sharedKey]);
  }
  if (object.mountingEdges?.length) {
    rows.push([
      'Mounting edges',
      object.mountingEdges
        .map((index) => (object.type === 'flight' ? FLIGHT_EDGES[index] : null) || `Edge ${index + 1}`)
        .join(', '),
    ]);
  }
  const area = entityAreaSqIn(object, scale);
  if (area != null) rows.push(['Area', formatArea(area)]);
  return (
    <Box sx={{ fontSize: 13 }}>
      <Typography variant="body2" sx={{ fontWeight: 600, mb: 0.5 }}>{entityLabel(object)}</Typography>
      {rows.map(([label, value]) => (
        <Box key={label} sx={{ display: 'flex', gap: 1.5, py: 0.15 }}>
          <Box component="span" sx={{ color: 'text.secondary', minWidth: 84 }}>{label}</Box>
          <Box component="span" sx={{ fontVariantNumeric: 'tabular-nums' }}>{value}</Box>
        </Box>
      ))}
      {object.type === 'wall' && (
        <Box sx={{ display: 'flex', flexDirection: 'column', gap: 0.75, mt: 1 }}>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Box component="span" sx={{ color: 'text.secondary', minWidth: 84 }}>Line</Box>
            <ChoiceToggle
              value={object.lineStyle === 'dotted' ? 'dotted' : 'solid'}
              options={[['solid', 'Solid'], ['dotted', 'Dotted']]}
              onChange={(value) => onChange({ lineStyle: value === 'dotted' ? 'dotted' : 'solid' })}
            />
          </Box>
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            <Box component="span" sx={{ color: 'text.secondary', minWidth: 84 }}>Weight</Box>
            <ChoiceToggle
              value={object.lineWeight === 6 ? '6' : object.lineWeight === 3 ? '3' : '1.5'}
              options={[['1.5', 'Thin'], ['3', 'Medium'], ['6', 'Thick']]}
              onChange={(value) => onChange({ lineWeight: Number(value) })}
            />
          </Box>
        </Box>
      )}
      {object.type === 'post' && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1 }}>
          <Box component="span" sx={{ color: 'text.secondary', minWidth: 84 }}>Mount</Box>
          <MountToggle
            value={object.mountMode === 'side' ? 'side' : 'top'}
            onChange={(mode) => onChange({
              mountMode: mode,
              hardware: postHardwareLines(mode),
              footprint: { w: NEWEL_SIDE_IN, d: NEWEL_SIDE_IN },
            })}
          />
        </Box>
      )}
      {object.type === 'rail' && railStyle(object) && (
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1 }}>
          <Box component="span" sx={{ color: 'text.secondary', minWidth: 84 }}>Rail</Box>
          <RailKindToggle
            value={railStyle(object)!}
            onChange={(kind) => onChange(railKindPatch(kind, object))}
          />
        </Box>
      )}
    </Box>
  );
}

function RuleEditor({
  rule,
  onChange,
  onRemove,
}: {
  rule: HardwareRule;
  onChange: (next: HardwareRule) => void;
  onRemove: () => void;
}) {
  return (
    <Box sx={{ border: '1px solid', borderColor: 'divider', borderRadius: 1, p: 1, mb: 1 }}>
      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
        <TextField select size="small" label="Applies to" value={rule.appliesTo} onChange={(event) => onChange({ ...rule, appliesTo: event.target.value })}>
          <MenuItem value="post">Post</MenuItem>
          <MenuItem value="connection">Connection</MenuItem>
          <MenuItem value="fitting">Fitting</MenuItem>
        </TextField>
        <TextField select size="small" label="Post" value={rule.postKind || 'any'} onChange={(event) => onChange({ ...rule, postKind: event.target.value })}>
          <MenuItem value="any">Any</MenuItem>
          <MenuItem value="newel">Newel</MenuItem>
          <MenuItem value="waterfall">Waterfall</MenuItem>
        </TextField>
        <TextField select size="small" label="Material" value={rule.material || 'any'} onChange={(event) => onChange({ ...rule, material: event.target.value })}>
          <MenuItem value="any">Any</MenuItem>
          <MenuItem value="wood">Wood</MenuItem>
          <MenuItem value="iron">Iron</MenuItem>
        </TextField>
        <TextField size="small" label="Model" value={rule.model || ''} onChange={(event) => onChange({ ...rule, model: event.target.value })} />
        <TextField select size="small" label="Mount" value={rule.mount || 'any'} onChange={(event) => onChange({ ...rule, mount: event.target.value })}>
          <MenuItem value="any">Any</MenuItem>
          <MenuItem value="top">Top</MenuItem>
          <MenuItem value="side">Side</MenuItem>
        </TextField>
        <TextField select size="small" label="Connection" value={rule.connectionStyle || 'any'} onChange={(event) => onChange({ ...rule, connectionStyle: event.target.value })}>
          <MenuItem value="any">Any</MenuItem>
          <MenuItem value="terminates">Terminates</MenuItem>
          <MenuItem value="continues">Continues</MenuItem>
          <MenuItem value="wall">Wall</MenuItem>
        </TextField>
        <TextField size="small" label="Fitting" value={rule.fittingKind || ''} onChange={(event) => onChange({ ...rule, fittingKind: event.target.value })} />
        <FormControlLabel
          control={<Switch size="small" checked={Boolean(rule.explicitNone)} onChange={(event) => onChange({ ...rule, explicitNone: event.target.checked, lines: event.target.checked ? [] : rule.lines })} />}
          label="No extra hardware"
        />
        <Button size="small" color="error" onClick={onRemove}>Remove</Button>
      </Box>
      {!rule.explicitNone && (rule.lines || []).map((line, index) => (
        <Box key={index} sx={{ display: 'flex', gap: 1, mt: 1 }}>
          <TextField size="small" label="Description" value={line.description || ''} onChange={(event) => {
            const lines = [...(rule.lines || [])];
            lines[index] = { ...line, description: event.target.value };
            onChange({ ...rule, lines });
          }} />
          <TextField size="small" label="Part" value={line.partNumber || ''} onChange={(event) => {
            const lines = [...(rule.lines || [])];
            lines[index] = { ...line, partNumber: event.target.value };
            onChange({ ...rule, lines });
          }} />
          <TextField size="small" label="Qty" type="number" value={line.quantity ?? 1} onChange={(event) => {
            const lines = [...(rule.lines || [])];
            lines[index] = { ...line, quantity: Number(event.target.value) };
            onChange({ ...rule, lines });
          }} sx={{ width: 80 }} />
          <TextField size="small" label="Unit" value={line.unit || 'ea'} onChange={(event) => {
            const lines = [...(rule.lines || [])];
            lines[index] = { ...line, unit: event.target.value };
            onChange({ ...rule, lines });
          }} sx={{ width: 80 }} />
        </Box>
      ))}
      {!rule.explicitNone && (
        <Button size="small" onClick={() => onChange({ ...rule, lines: [...(rule.lines || []), { description: '', partNumber: '', quantity: 1, unit: 'ea' }] })}>
          Add part
        </Button>
      )}
    </Box>
  );
}
