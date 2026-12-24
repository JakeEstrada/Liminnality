import { describe, expect, it } from 'vitest';
import type { PlanObject, Point } from '@paarth/floor-plan-engine';
import {
  arcBulge,
  arcMiddle,
  blankGridDots,
  clampSheetScale,
  NEWEL_SIDE_IN,
  newelHalf,
  postHardwareLines,
  railHardwareLines,
  railKindFromGeometry,
  railStyle,
  closeAgainstShapes,
  closeLineQuad,
  entityAreaSqIn,
  formatArea,
  intersectBoxes,
  objectVertices,
  quadToRect,
  rectOriginForAim,
  sheetScaleFromWheel,
  sheetScaleStep,
  shownViewBox,
  snapDraftPoint,
  snapLinePoint,
} from './cadDrafting';

const scale = 2.5;
const pitch = 12 * scale;

function rect(partial: Partial<PlanObject> = {}): PlanObject {
  return {
    id: 'a',
    type: 'rect',
    x: 10,
    y: 10,
    wIn: 24,
    dIn: 12,
    rotation: 0,
    ...partial,
  } as PlanObject;
}

describe('rectOriginForAim', () => {
  it('grows up and to the right when the pointer is in that direction', () => {
    const start = { x: 100, y: 200 };
    const origin = rectOriginForAim(start, { x: 140, y: 80 }, 48, 48);
    expect(origin).toEqual({ x: 100, y: 152 });
  });

  it('keeps the first corner as the top-left when the pointer is down and right', () => {
    const start = { x: 100, y: 200 };
    const origin = rectOriginForAim(start, { x: 160, y: 260 }, 48, 36);
    expect(origin).toEqual({ x: 100, y: 200 });
  });
});

function line(id: string, a: Point, b: Point): PlanObject {
  return { id, type: 'wall', name: 'Line', points: [a, b] } as PlanObject;
}

describe('closeLineQuad', () => {
  it('turns four closed lines into one shape and leaves other lines', () => {
    const objects = [
      line('a', { x: 0, y: 0 }, { x: 40, y: 0 }),
      line('b', { x: 40, y: 0 }, { x: 40, y: 20 }),
      line('c', { x: 40, y: 20 }, { x: 0, y: 20 }),
      line('d', { x: 0, y: 20 }, { x: 0, y: 0 }),
      line('extra', { x: 80, y: 0 }, { x: 100, y: 0 }),
    ];
    const closed = closeLineQuad(objects, 'd', 1);
    expect(closed?.removeIds.sort()).toEqual(['a', 'b', 'c', 'd']);
    expect(closed?.points).toHaveLength(4);
    expect(quadToRect(closed!.points, 2)).toEqual({ x: 0, y: 0, wIn: 20, dIn: 10 });
  });

  it('does not close three lines', () => {
    const objects = [
      line('a', { x: 0, y: 0 }, { x: 40, y: 0 }),
      line('b', { x: 40, y: 0 }, { x: 40, y: 20 }),
      line('c', { x: 40, y: 20 }, { x: 0, y: 20 }),
    ];
    expect(closeLineQuad(objects, 'c', 1)).toBeNull();
  });

  it('still closes lines that were saved before they kept the Line name', () => {
    const objects = [
      line('a', { x: 0, y: 0 }, { x: 40, y: 0 }),
      line('b', { x: 40, y: 0 }, { x: 40, y: 20 }),
      line('c', { x: 40, y: 20 }, { x: 0, y: 20 }),
      line('d', { x: 0, y: 20 }, { x: 0, y: 0 }),
    ].map((obj) => (obj.id === 'd' ? obj : { ...obj, name: undefined }));
    expect(closeLineQuad(objects, 'd', 1)?.removeIds.sort()).toEqual(['a', 'b', 'c', 'd']);
  });

  it('closes an L even when a chord would make a smaller loop', () => {
    const objects = [
      line('a', { x: 0, y: 0 }, { x: 60, y: 0 }),
      line('b', { x: 60, y: 0 }, { x: 60, y: 20 }),
      line('c', { x: 60, y: 20 }, { x: 40, y: 20 }),
      line('d', { x: 40, y: 20 }, { x: 40, y: 50 }),
      line('e', { x: 40, y: 50 }, { x: 0, y: 50 }),
      line('f', { x: 0, y: 50 }, { x: 0, y: 0 }),
      line('chord', { x: 0, y: 0 }, { x: 40, y: 20 }),
    ];
    const closed = closeLineQuad(objects, 'f', 1, ['a', 'b', 'c', 'd', 'e']);
    expect(closed?.removeIds.sort()).toEqual(['a', 'b', 'c', 'd', 'e', 'f']);
    expect(closed?.points).toHaveLength(6);
  });

  it('closes a six-sided outline that was not drawn as one chain', () => {
    const objects = [
      line('a', { x: 0, y: 0 }, { x: 60, y: 0 }),
      line('b', { x: 60, y: 0 }, { x: 60, y: 20 }),
      line('c', { x: 60, y: 20 }, { x: 40, y: 20 }),
      line('d', { x: 40, y: 20 }, { x: 40, y: 50 }),
      line('e', { x: 40, y: 50 }, { x: 0, y: 50 }),
      line('f', { x: 0, y: 50 }, { x: 0, y: 0 }),
    ];
    expect(closeLineQuad(objects, 'f', 1)?.points).toHaveLength(6);
  });
});

describe('closeAgainstShapes', () => {
  // A 7' x 4' landing with 48" x 10" treads running down from the right side of it.
  const landing = rect({ id: 'landing', x: 0, y: 0, wIn: 84, dIn: 48 });
  const treads = [0, 1, 2, 3].map((index) => rect({ id: `t${index}`, x: 90, y: 120 + index * 25, wIn: 48, dIn: 10 }));
  const box = (points: Point[]) => quadToRect(points, scale);

  it('fills the corner between a landing and a stair from two lines', () => {
    const down = line('down', { x: 0, y: 120 }, { x: 0, y: 145 });
    expect(closeAgainstShapes([landing, ...treads, down], 'down', scale, 2)).toBeNull();
    const objects = [landing, ...treads, down, line('across', { x: 0, y: 145 }, { x: 90, y: 145 })];
    expect(closeLineQuad(objects, 'across', 2, ['down', 'across'])).toBeNull();
    const closed = closeAgainstShapes(objects, 'across', scale, 2);
    expect(closed?.removeIds.sort()).toEqual(['across', 'down']);
    expect(closed?.shapes).toHaveLength(1);
    expect(box(closed!.shapes[0])).toEqual({ x: 0, y: 120, wIn: 36, dIn: 10 });
  });

  it('meets a tread partway along and a little short of the edge', () => {
    const objects = [
      landing,
      ...treads,
      line('down', { x: 0, y: 121 }, { x: 0, y: 180 }),
      line('across', { x: 0, y: 180 }, { x: 88.8, y: 180 }),
    ];
    const closed = closeAgainstShapes(objects, 'across', scale, 2);
    expect(closed?.shapes).toHaveLength(1);
    expect(closed?.shapes[0]).toHaveLength(4);
    expect(box(closed!.shapes[0])).toMatchObject({ x: 0, y: 120, dIn: 24 });
  });

  it('closes against a stair placed with the stair tool', () => {
    const flight = { id: 'f', type: 'flight', x: 115, y: 120, widthIn: 20, lengthIn: 40, rotation: 90, treadCount: 4 } as PlanObject;
    const objects = [
      landing,
      flight,
      line('down', { x: 0, y: 120 }, { x: 0, y: 170 }),
      line('across', { x: 0, y: 170 }, { x: 90, y: 170 }),
    ];
    expect(box(closeAgainstShapes(objects, 'across', scale, 2)!.shapes[0])).toEqual({ x: 0, y: 120, wIn: 36, dIn: 20 });
  });

  it('keeps a long line that only partly borders the new shape', () => {
    const objects = [
      landing,
      line('stringer', { x: 90, y: 120 }, { x: 90, y: 400 }),
      line('down', { x: 0, y: 120 }, { x: 0, y: 145 }),
      line('across', { x: 0, y: 145 }, { x: 90, y: 145 }),
    ];
    const closed = closeAgainstShapes(objects, 'across', scale, 2);
    expect(closed?.shapes).toHaveLength(1);
    expect(closed?.removeIds.sort()).toEqual(['across', 'down']);
  });

  it('leaves solid areas and open lines alone', () => {
    const inside = line('in', { x: 0, y: 0 }, { x: 100, y: 120 });
    expect(closeAgainstShapes([landing, inside], 'in', scale, 2)).toBeNull();
    const bridge = line('bridge', { x: 210, y: 60 }, { x: 300, y: 60 });
    const other = rect({ id: 'other', x: 300, y: 0, wIn: 24, dIn: 48 });
    expect(closeAgainstShapes([landing, other, bridge], 'bridge', scale, 2)).toBeNull();
  });

  it('fills both sides when a line divides an open pocket', () => {
    const objects = [
      rect({ id: 'top', x: 0, y: 0, wIn: 80, dIn: 10 }),
      rect({ id: 'left', x: 0, y: 25, wIn: 10, dIn: 40 }),
      rect({ id: 'right', x: 175, y: 25, wIn: 10, dIn: 40 }),
      rect({ id: 'bottom', x: 0, y: 125, wIn: 80, dIn: 10 }),
      line('mid', { x: 100, y: 25 }, { x: 100, y: 125 }),
    ];
    const closed = closeAgainstShapes(objects, 'mid', scale, 2);
    expect(closed?.shapes).toHaveLength(2);
    expect(closed?.removeIds).toEqual(['mid']);
  });
});

describe('snapLinePoint', () => {
  const loose = { radius: 10, axisRadius: 8, gridPitch: pitch, gridRadius: 6 };

  it('snaps parallel to an existing edge and perpendicular to one', () => {
    const objects = [line('a', { x: 0, y: 0 }, { x: 100, y: 40 })];
    const parallel = snapLinePoint({ x: 80, y: 2 }, objects, scale, { radius: 12, axisRadius: 14, from: { x: 0, y: -30 } });
    expect(parallel.kind).toBe('parallel');
    const run = parallel.x - 0;
    const rise = parallel.y - (-30);
    expect(rise / run).toBeCloseTo(40 / 100, 2);

    const perpendicular = snapLinePoint({ x: 18, y: -26 }, objects, scale, { radius: 12, axisRadius: 16, from: { x: 0, y: 20 } });
    expect(perpendicular.kind).toBe('perpendicular');
  });

  it('lines a point up with an endpoint that is not on the drawing axis', () => {
    const objects = [line('a', { x: 100, y: 80 }, { x: 140, y: 80 })];
    const snapped = snapLinePoint({ x: 102, y: 20 }, objects, scale, { radius: 10, axisRadius: 8, from: { x: 0, y: 0 } });
    expect(snapped).toMatchObject({ x: 100, kind: 'align', align: { x: 100, y: 80 } });
  });

  it('holds an arrow lock even when the pointer leaves the axis', () => {
    const snapped = snapLinePoint(
      { x: 80, y: 40 },
      [],
      scale,
      { radius: 10, axisRadius: 8, from: { x: 0, y: 0 }, lock: { type: 'x' } },
    );
    expect(snapped).toMatchObject({ x: 80, y: 0, kind: 'axis', axis: 'x' });
  });

  it('leaves a point between grid dots where it was drawn', () => {
    expect(snapLinePoint({ x: 44, y: 51 }, [], scale, loose)).toEqual({ x: 44, y: 51, kind: 'free' });
  });

  it('takes a grid dot only inside the small grid radius', () => {
    expect(snapLinePoint({ x: 32, y: 58 }, [], scale, loose)).toEqual({ x: 30, y: 60, kind: 'grid' });
  });

  it('locks a nearly level line to horizontal', () => {
    const snapped = snapLinePoint({ x: 200, y: 6 }, [], scale, { radius: 10, axisRadius: 8, from: { x: 0, y: 0 } });
    expect(snapped).toEqual({ x: 200, y: 0, kind: 'axis', axis: 'x' });
  });

  it('locks a long line that is within a few degrees of vertical', () => {
    const snapped = snapLinePoint({ x: 15, y: 400 }, [], scale, { radius: 10, axisRadius: 8, from: { x: 0, y: 0 } });
    expect(snapped).toMatchObject({ x: 0, y: 400, kind: 'axis', axis: 'y' });
  });

  it('prefers an endpoint over the axis lock', () => {
    const objects = [line('a', { x: 200, y: 5 }, { x: 260, y: 40 })];
    const snapped = snapLinePoint({ x: 198, y: 6 }, objects, scale, { radius: 10, axisRadius: 8, from: { x: 0, y: 0 } });
    expect(snapped).toEqual({ x: 200, y: 5, kind: 'vertex' });
  });

  it('stops a locked line where it crosses another line', () => {
    const objects = [line('a', { x: 150, y: -50 }, { x: 150, y: 80 })];
    const snapped = snapLinePoint({ x: 146, y: 3 }, objects, scale, { radius: 10, axisRadius: 8, from: { x: 0, y: 0 } });
    expect(snapped).toMatchObject({ x: 150, y: 0, kind: 'edge', axis: 'x' });
  });

  it('lines a locked line up with a corner it is level with', () => {
    const objects = [line('a', { x: 120, y: 90 }, { x: 180, y: 90 })];
    const snapped = snapLinePoint({ x: 123, y: 2 }, objects, scale, { radius: 10, axisRadius: 8, from: { x: 0, y: 0 } });
    expect(snapped).toEqual({ x: 120, y: 0, kind: 'axis', axis: 'x', align: { x: 120, y: 90 } });
  });

  it('sits on a line when nothing else is close', () => {
    const objects = [line('a', { x: 0, y: 0 }, { x: 100, y: 0 })];
    expect(snapLinePoint({ x: 40, y: 4 }, objects, scale, loose)).toEqual({ x: 40, y: 0, kind: 'edge' });
  });
});

describe('arcs', () => {
  it('locks the bulge to a half circle near one', () => {
    const start = { x: 0, y: 0 };
    const end = { x: 100, y: 0 };
    const near = arcBulge(start, end, { x: 50, y: 48 }, 5);
    expect(near).toEqual({ bulge: 50, half: true });
    expect(arcMiddle(start, end, near.bulge)).toEqual({ x: 50, y: 50 });
    expect(arcBulge(start, end, { x: 50, y: -20 }, 5)).toEqual({ bulge: -20, half: false });
  });

  it('snaps to the ends and middle of an arc, not every sample', () => {
    const points = Array.from({ length: 25 }, (_, index) => ({ x: index * 4, y: Math.sin((index / 24) * Math.PI) * 30 }));
    const arc = { id: 'arc', type: 'wall', name: 'Arc', points } as PlanObject;
    expect(objectVertices(arc, scale)).toEqual([points[0], points[24], points[12]]);
  });
});

describe('snapDraftPoint', () => {
  it('locks to a rectangle corner even when a grid dot is closer', () => {
    const corner = { x: 10 + 24 * scale, y: 10 };
    const pointer = { x: corner.x - 8, y: corner.y - 8 };
    const snapped = snapDraftPoint(pointer, [rect()], scale, 16, { gridPitch: pitch });
    expect(snapped.kind).toBe('vertex');
    expect(snapped.x).toBeCloseTo(corner.x);
    expect(snapped.y).toBeCloseTo(corner.y);
  });

  it('still snaps a copy onto the other corners of the shape it came from', () => {
    const shape = rect();
    const topRight = { x: 10 + 24 * scale, y: 10 };
    const bottomRight = { x: topRight.x, y: 10 + 12 * scale };
    const snapped = snapDraftPoint(
      { x: topRight.x - 4, y: topRight.y + 4 },
      [shape],
      scale,
      16,
      { gridPitch: pitch, skipPoints: [bottomRight] },
    );
    expect(snapped).toMatchObject({ x: topRight.x, y: topRight.y, kind: 'vertex' });
  });
});

describe('newel size and hardware', () => {
  it('draws a newel as a 3.5 inch square that follows the drawing scale', () => {
    const units = 2.5;
    expect(newelHalf(units) * 2 / units).toBe(NEWEL_SIDE_IN);
    expect(newelHalf(units) / 2).toBeCloseTo(newelHalf(units * 0.5));
  });

  it('builds the top and side kits, both with two white oak plugs', () => {
    const top = postHardwareLines('top');
    const side = postHardwareLines('side');
    expect(top).toEqual([
      { code: 'L.A.', qty: 2 },
      { code: '.57N', qty: 2 },
      { code: 'P.W.', qty: 2 },
      { code: '1" W-O', qty: 2 },
    ]);
    expect(side).toEqual([
      { code: 'L.B.', qty: 2 },
      { code: '.57N', qty: 2 },
      { code: '1" W-O', qty: 2 },
    ]);
  });

  it('builds a rake kit for a sloped rail and a balcony kit for a level one', () => {
    expect(railKindFromGeometry({ x: 0, y: 0 }, { x: 100, y: 4 })).toBe('balcony');
    expect(railKindFromGeometry({ x: 0, y: 0 }, { x: 40, y: 30 })).toBe('rake');
    expect(railHardwareLines('rake')).toEqual([
      { code: 'R.D.', qty: 2 },
      { code: 'R.W.', qty: 2 },
      { code: '1" W-O', qty: 2 },
    ]);
    expect(railHardwareLines('balcony')).toEqual([
      { code: 'R.C.', qty: 2 },
      { code: '.5N', qty: 2 },
      { code: 'R.W.', qty: 2 },
      { code: '1" W-O', qty: 2 },
    ]);
    const snap = (id: string) => ({ kind: 'post' as const, targetId: id, style: 'terminates' });
    expect(railStyle({
      id: 'r',
      type: 'rail',
      profile: 'Balcony',
      points: [
        { x: 0, y: 0, snap: snap('a') },
        { x: 10, y: 30, snap: snap('b') },
      ],
      segments: [{ slope: 'sloped' }],
    } as PlanObject)).toBe('balcony');
  });
});

describe('sheet scale', () => {
  it('grows the drawing when the wheel scrolls up and shrinks it when the wheel scrolls down', () => {
    expect(sheetScaleFromWheel(1, -80)).toBeGreaterThan(1);
    expect(sheetScaleFromWheel(1, 80)).toBeLessThan(1);
  });

  it('keeps the fit between a quarter and six times', () => {
    expect(clampSheetScale(0.01)).toBe(0.25);
    expect(clampSheetScale(20)).toBe(6);
    expect(clampSheetScale(Number.NaN)).toBe(1);
  });

  it('draws grid dots from the visible window without moving the origin', () => {
    const { dots, pitch } = blankGridDots(60, 30, 12, 2.5, { x: 30, y: 0 });
    expect(pitch).toBe(30);
    expect(dots.some((dot) => dot.x === 0)).toBe(false);
    expect(dots.some((dot) => dot.x === 30 && dot.y === 0)).toBe(true);
  });

  it('keeps drawing dots left of and above the origin and never past the window', () => {
    const { dots } = blankGridDots(70, 70, 12, 2.5, { x: -45, y: -45 });
    expect(dots.some((dot) => dot.x === -30 && dot.y === -30)).toBe(true);
    expect(dots.every((dot) => dot.x >= -45 && dot.x <= 25 && dot.y >= -45 && dot.y <= 25)).toBe(true);
  });

  it('steps Ctrl + and Ctrl − by ten percent inside the limits', () => {
    expect(sheetScaleStep(1, 1)).toBeCloseTo(1.1);
    expect(sheetScaleStep(1.1, -1)).toBeCloseTo(1);
    expect(sheetScaleStep(6, 1)).toBe(6);
    expect(sheetScaleStep(0.25, -1)).toBe(0.25);
  });
});

describe('visible paper', () => {
  it('widens the viewBox to the panel when the panel is wider', () => {
    const shown = shownViewBox({ x: 0, y: 0, w: 100, h: 100 }, 400, 200);
    expect(shown).toEqual({ x: -50, y: 0, w: 200, h: 100 });
  });

  it('overlaps two boxes and returns null when they miss', () => {
    expect(intersectBoxes({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: -5, w: 10, h: 10 })).toEqual({ x: 5, y: 0, w: 5, h: 5 });
    expect(intersectBoxes({ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: 0, w: 5, h: 5 })).toBeNull();
  });
});

describe('entity area', () => {
  it('measures rectangles, groups, and drawn shapes in square feet', () => {
    expect(formatArea(entityAreaSqIn(rect({ wIn: 36, dIn: 48 }), scale))).toBe('12 sq ft');
    const group = { id: 'g', type: 'group', children: [rect({ wIn: 12, dIn: 12 }), rect({ wIn: 24, dIn: 6 })] } as PlanObject;
    expect(entityAreaSqIn(group, scale)).toBe(288);
    const square = { id: 's', type: 'shape', points: [{ x: 0, y: 0 }, { x: 30, y: 0 }, { x: 30, y: 30 }, { x: 0, y: 30 }] } as PlanObject;
    expect(entityAreaSqIn(square, scale)).toBe(144);
    expect(formatArea(18)).toBe('0.13 sq ft');
  });

  it('has no area for lines and posts', () => {
    expect(entityAreaSqIn({ id: 'l', type: 'wall', points: [{ x: 0, y: 0 }, { x: 10, y: 0 }] } as PlanObject, scale)).toBeNull();
    expect(entityAreaSqIn({ id: 'p', type: 'post', x: 0, y: 0 } as PlanObject, scale)).toBeNull();
    expect(formatArea(null)).toBe('');
  });
});
