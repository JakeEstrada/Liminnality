const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseDistanceToInches,
  suggestMount,
  resolvedMount,
  railSegments,
  describeRail,
  translatePost,
  omitObject,
  buildHardwareSheet,
  treadLines,
  squareIntersectsSegment,
} = require('../../shared/floorPlanEngine.cjs');

function calibrated(objects) {
  return {
    id: 'plan-a',
    name: 'Main stair',
    calibration: { a: { x: 0, y: 0 }, b: { x: 100, y: 0 }, inches: 100 },
    objects,
  };
}

const post = (extra) => ({
  id: 'post-1',
  type: 'post',
  kind: 'newel',
  material: 'wood',
  model: '3-1/2',
  mountMode: 'auto',
  footprint: { w: 20, d: 20 },
  x: 20,
  y: 0,
  ...extra,
});

const edge = {
  id: 'edge-1',
  type: 'mountEdge',
  a: { x: 0, y: 0 },
  b: { x: 10, y: 10 },
};

test('a corner of the post on a mounting edge is side mount, and clear of it is top mount', () => {
  const touching = calibrated([edge, post()]);
  const side = suggestMount(post(), touching);
  assert.equal(side.mount, 'side');
  assert.deepEqual(side.edgeIds, ['edge-1']);
  assert.equal(
    squareIntersectsSegment(20, 0, 10, { x1: 0, y1: 0, x2: 10, y2: 10 }),
    true,
  );

  const clearPost = post({ x: 80, y: 80 });
  const cleared = calibrated([edge, clearPost]);
  assert.equal(suggestMount(clearPost, cleared).mount, 'top');
});

test('a tread line does not change the mount, and an unprepared plan stays manual', () => {
  const flight = {
    id: 'flight-1',
    type: 'flight',
    x: 0,
    y: 200,
    rotation: 0,
    widthIn: 36,
    lengthIn: 100,
    treadCount: 4,
    mountingEdges: [],
  };
  const onTread = post({ id: 'post-tread', x: 50, y: 200 });
  const plan = calibrated([edge, flight, onTread]);
  const treads = treadLines(flight, 1);
  assert.ok(treads.some((line) => line.x1 === 50 && line.x2 === 50));
  assert.equal(suggestMount(onTread, plan).mount, 'top');

  const bare = calibrated([onTread]);
  assert.equal(suggestMount(onTread, bare).mount, 'manual');
  assert.match(suggestMount(onTread, bare).reason, /mounting edge/i);
});

test('a manual mount override survives save and reopen', () => {
  const placed = post({ x: 80, y: 80, mountMode: 'side' });
  const plan = calibrated([edge, placed]);
  assert.equal(suggestMount(placed, plan).mount, 'top');
  assert.equal(resolvedMount(placed, plan).mount, 'side');

  const reopened = JSON.parse(JSON.stringify(plan));
  const saved = reopened.objects.find((obj) => obj.id === 'post-1');
  assert.equal(saved.mountMode, 'side');
  assert.equal(resolvedMount(saved, reopened).mount, 'side');
});

test('a straight-diagonal-straight jog is one run with three segments and no fittings', () => {
  const rail = {
    id: 'rail-brodie',
    type: 'rail',
    profile: '6010',
    points: [
      { x: 0, y: 0 },
      { x: 80, y: 0 },
      { x: 110, y: 30 },
      { x: 180, y: 30 },
    ],
    segments: [{ slope: 'level' }, { slope: 'level' }, { slope: 'level' }],
  };
  const plan = calibrated([rail]);
  assert.equal(railSegments(rail).length, 3);
  assert.equal(plan.objects.length, 1);
  const sheet = buildHardwareSheet([plan], []);
  assert.equal(sheet.lines.some((line) => line.sources.some((source) => source.assembly === 'post')), false);
  assert.equal(
    sheet.unresolved.some((item) => item.assembly.startsWith('fitting') || item.assembly.startsWith('connection')),
    false,
  );
  const lengths = describeRail(rail, plan);
  assert.equal(lengths.length, 3);
  assert.ok(lengths.every((segment) => segment.actualInches > 0 && !segment.pending));
});

test('two rails on one landing post count the post, the mount, and a shared fitting once', () => {
  const landing = post({ id: 'landing', x: 40, y: 40, mountMode: 'top' });
  const snap = {
    kind: 'post',
    targetId: 'landing',
    style: 'continues',
    fittingKey: 'over-1',
    fittingKind: 'over-post',
  };
  const stair = {
    id: 'rail-stair',
    type: 'rail',
    profile: 'Stair',
    points: [
      { x: 0, y: 80 },
      { x: 40, y: 40, snap },
    ],
    segments: [{ slope: 'sloped', pitch: 32 }],
  };
  const level = {
    id: 'rail-level',
    type: 'rail',
    profile: 'Landing',
    points: [
      { x: 40, y: 40, snap: { ...snap } },
      { x: 120, y: 40 },
    ],
    segments: [{ slope: 'level' }],
  };
  const plan = calibrated([landing, stair, level]);
  const rules = [
    {
      appliesTo: 'post',
      postKind: 'newel',
      mount: 'top',
      lines: [{ description: 'Mounting assembly', partNumber: '', quantity: 1, unit: 'ea' }],
    },
    {
      appliesTo: 'connection',
      connectionStyle: 'continues',
      lines: [{ description: 'Rail-end connection', partNumber: '', quantity: 1, unit: 'ea' }],
    },
    {
      appliesTo: 'fitting',
      fittingKind: 'over-post',
      lines: [{ description: 'Over-post fitting', partNumber: '', quantity: 1, unit: 'ea' }],
    },
  ];
  const sheet = buildHardwareSheet([plan], rules);
  const qty = (description) => sheet.lines.find((line) => line.description === description)?.quantity;
  assert.equal(qty('Mounting assembly'), 1);
  assert.equal(qty('Rail-end connection'), 2);
  assert.equal(qty('Over-post fitting'), 1);
  const fitting = sheet.lines.find((line) => line.description === 'Over-post fitting');
  assert.deepEqual(fitting.sources[0].objectIds.sort(), ['rail-level', 'rail-stair']);
  assert.equal(sheet.unresolved.some((item) => item.assembly === 'post'), false);
});

test('deleting a wall flags a rail that was snapped to its edge', () => {
  const wall = { id: 'wall-1', type: 'wall', points: [{ x: 0, y: 0 }, { x: 40, y: 0 }], mountingEdges: [0] };
  const rail = {
    id: 'rail-1',
    type: 'rail',
    points: [
      { x: 0, y: 0, snap: { kind: 'wall', targetId: 'wall-1:0', style: 'wall', fittingKey: '', fittingKind: '' } },
      { x: 0, y: 40 },
    ],
  };
  const next = omitObject([wall, rail], 'wall-1');
  const kept = next.find((obj) => obj.id === 'rail-1');
  assert.equal(kept.points[0].snap.kind, 'missing');
});

test('changing a newel to a waterfall keeps the rail and swaps the hardware', () => {
  const shared = post({ id: 'p1', mountMode: 'top' });
  const rail = {
    id: 'rail-1',
    type: 'rail',
    profile: 'Rail',
    points: [
      { x: 0, y: 0 },
      {
        x: 20,
        y: 0,
        snap: { kind: 'post', targetId: 'p1', style: 'terminates', fittingKey: '', fittingKind: '' },
      },
    ],
    segments: [{ slope: 'level' }],
  };
  const rules = [
    {
      appliesTo: 'post',
      postKind: 'newel',
      mount: 'top',
      lines: [{ description: 'Newel hanger', partNumber: 'H', quantity: 2, unit: 'ea' }],
    },
    {
      appliesTo: 'post',
      postKind: 'waterfall',
      mount: 'top',
      lines: [{ description: 'Waterfall plate', partNumber: 'W', quantity: 1, unit: 'ea' }],
    },
  ];
  const asNewel = calibrated([shared, rail]);
  const before = buildHardwareSheet([asNewel], rules);
  assert.equal(before.lines.find((line) => line.description === 'Newel hanger').quantity, 2);

  const asWaterfall = calibrated([{ ...shared, kind: 'waterfall' }, rail]);
  assert.equal(asWaterfall.objects[1].points[1].snap.targetId, 'p1');
  const after = buildHardwareSheet([asWaterfall], rules);
  assert.equal(after.lines.some((line) => line.description === 'Newel hanger'), false);
  assert.equal(after.lines.find((line) => line.description === 'Waterfall plate').quantity, 1);

  const moved = translatePost(asWaterfall.objects, 'p1', 5, 0);
  assert.equal(moved.find((obj) => obj.id === 'p1').x, 25);
  assert.equal(moved.find((obj) => obj.id === 'rail-1').points[1].x, 25);

  const removed = omitObject(moved, 'p1');
  assert.equal(removed.find((obj) => obj.id === 'rail-1').points[1].snap.kind, 'missing');
  const flagged = buildHardwareSheet([{ ...asWaterfall, objects: removed }], rules);
  assert.ok(flagged.unresolved.some((item) => item.reason === 'Connection needs reassignment'));
});

test('a waterfall with no rule is needs review, and an explicit empty rule is not', () => {
  const waterfall = post({ kind: 'waterfall', mountMode: 'top' });
  const plan = calibrated([waterfall]);
  const open = buildHardwareSheet([plan], []);
  assert.ok(open.unresolved.some((item) => item.objectId === 'post-1' && item.reason === 'Needs review'));

  const none = buildHardwareSheet([plan], [
    { appliesTo: 'post', postKind: 'waterfall', mount: 'top', explicitNone: true, lines: [] },
  ]);
  assert.equal(none.unresolved.some((item) => item.objectId === 'post-1'), false);
  assert.equal(none.lines.length, 0);
});

test('ambiguous rules add nothing', () => {
  const placed = post({ mountMode: 'top' });
  const plan = calibrated([placed]);
  const rules = [
    { appliesTo: 'post', postKind: 'newel', mount: 'top', lines: [{ description: 'A', quantity: 1, unit: 'ea' }] },
    { appliesTo: 'post', postKind: 'newel', mount: 'top', lines: [{ description: 'B', quantity: 1, unit: 'ea' }] },
  ];
  const sheet = buildHardwareSheet([plan], rules);
  assert.equal(sheet.lines.length, 0);
  assert.match(sheet.unresolved[0].reason, /more than one hardware rule/);
});

test('active plan and whole job totals stay separate, and a background page adds nothing', () => {
  const rules = [
    { appliesTo: 'post', postKind: 'newel', mount: 'top', lines: [{ description: 'Lag', quantity: 4, unit: 'ea' }] },
  ];
  const main = {
    ...calibrated([post({ id: 'a', mountMode: 'top' })]),
    id: 'main',
    name: 'Main stair',
    background: { fileId: 'file', page: 0, locked: true },
  };
  const upstairs = {
    ...calibrated([post({ id: 'b', mountMode: 'top' })]),
    id: 'up',
    name: 'Upstairs landing',
    background: { fileId: 'file', page: 1, locked: true },
  };
  const one = buildHardwareSheet([main, upstairs], rules, { planId: 'main' });
  const both = buildHardwareSheet([main, upstairs], rules);
  assert.equal(one.lines[0].quantity, 4);
  assert.equal(one.lines[0].sources[0].planName, 'Main stair');
  assert.equal(both.lines[0].quantity, 8);
  assert.deepEqual(
    both.lines[0].sources.map((source) => source.planName).sort(),
    ['Main stair', 'Upstairs landing'],
  );

  const edited = {
    ...main,
    objects: [...main.objects, post({ id: 'c', x: 10, y: 10, mountMode: 'top' })],
  };
  const reloaded = JSON.parse(JSON.stringify([edited, upstairs]));
  assert.equal(buildHardwareSheet(reloaded, rules, { planId: 'main' }).lines[0].quantity, 8);
  assert.equal(buildHardwareSheet(reloaded, rules).lines[0].quantity, 12);
});

test('sloped rail length stays pending until pitch, rise/run, or a field length is set', () => {
  const rail = {
    id: 'slope',
    type: 'rail',
    points: [
      { x: 0, y: 0 },
      { x: 100, y: 0 },
    ],
    segments: [{ slope: 'sloped' }],
  };
  const plan = calibrated([rail]);
  assert.equal(describeRail(rail, plan)[0].pending, 'Needs pitch, rise/run, or a field length');
  assert.equal(describeRail(rail, plan)[0].planInches, 100);

  const field = { ...rail, segments: [{ slope: 'sloped', fieldInches: 140 }] };
  assert.equal(describeRail(field, plan)[0].actualInches, 140);

  const unscaled = { id: 'raw', objects: [rail] };
  assert.equal(describeRail(rail, unscaled)[0].pending, 'Needs scale');
});

test('a curved rail is the arc around the point you swing past, and it still needs a scale', () => {
  const rail = {
    id: 'curve',
    type: 'rail',
    points: [{ x: 0, y: 0 }, { x: 2, y: 0 }],
    segments: [{ slope: 'level', curve: 'arc', through: { x: 1, y: 1 } }],
  };
  const scaled = describeRail(rail, calibrated([rail]));
  assert.ok(Math.abs((scaled[0].actualInches || 0) - Math.PI) < 0.02);
  assert.ok((scaled[0].actualInches || 0) > 2);
  const unscaled = { id: 'raw', objects: [rail] };
  assert.equal(describeRail(rail, unscaled)[0].pending, 'Needs scale');
});

test('hardware typed on a post uses the shop key and adds nothing else', () => {
  const sheet = buildHardwareSheet([calibrated([post({
    hardware: [
      { code: 'LB', qty: 2 },
      { code: 'PW', qty: 2 },
      { code: '.5N', qty: 2 },
    ],
  })])], []);
  const byCode = Object.fromEntries(sheet.lines.map((line) => [line.partNumber, line.quantity]));
  assert.equal(byCode['L.B.'], 2);
  assert.equal(byCode['P.W.'], 2);
  assert.equal(byCode['.5N'], 2);
  assert.equal(sheet.lines.find((line) => line.partNumber === 'L.B.').description, 'L.B. · 3/8" x 4 1/2" 9/16 Hex lags');
  assert.equal(sheet.unresolved.filter((item) => item.objectId === 'post-1').length, 0);
});

test('a rail with saved hardware keeps that kit and skips connection rules', () => {
  const rail = {
    id: 'rail-1',
    type: 'rail',
    profile: 'Rake',
    points: [
      { x: 0, y: 0, snap: { kind: 'post', targetId: 'p1', style: 'terminates' } },
      { x: 40, y: 30, snap: { kind: 'post', targetId: 'p2', style: 'terminates' } },
    ],
    segments: [{ slope: 'sloped' }],
    hardware: [
      { code: 'R.D.', qty: 2 },
      { code: 'R.W.', qty: 2 },
      { code: '1" W-O', qty: 2 },
    ],
  };
  const rules = [{
    appliesTo: 'connection',
    connectionStyle: 'terminates',
    lines: [{ description: 'Rail-end connection', partNumber: '', quantity: 9, unit: 'ea' }],
  }];
  const sheet = buildHardwareSheet([calibrated([rail])], rules);
  const byCode = Object.fromEntries(sheet.lines.map((line) => [line.partNumber, line.quantity]));
  assert.equal(byCode['R.D.'], 2);
  assert.equal(byCode['R.W.'], 2);
  assert.equal(byCode['1" W-O'], 2);
  assert.equal(sheet.lines.some((line) => line.description === 'Rail-end connection'), false);
});

test('distance entry accepts feet, inches, and fractions', () => {
  assert.equal(parseDistanceToInches(`6' 3 1/2"`), 75.5);
  assert.equal(parseDistanceToInches('5 ft 2 in'), 62);
  assert.equal(parseDistanceToInches('18"'), 18);
  assert.equal(parseDistanceToInches('12 1/2'), 12.5);
  assert.equal(parseDistanceToInches(''), null);
});
