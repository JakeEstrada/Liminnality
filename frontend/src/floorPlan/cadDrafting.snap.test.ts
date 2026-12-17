import { describe, expect, it } from 'vitest';
import type { PlanObject, Point } from '@paarth/floor-plan-engine';
import {
  blankGridDots,
  clampSheetScale,
  closeLineQuad,
  quadToRect,
  rectOriginForAim,
  sheetScaleFromWheel,
  snapDraftPoint,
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
});
