import { describe, expect, it } from 'vitest';
import type { PlanObject } from '@paarth/floor-plan-engine';
import { rectOriginForAim, snapDraftPoint } from './cadDrafting';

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
