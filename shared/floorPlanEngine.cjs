/**
 * Floor-plan geometry and hardware sheet.
 * One module for the editor, the print view, and the API.
 * Uploaded backgrounds are never measured. Only objects added here count.
 */

const SKETCH_PX_PER_INCH = 8;
const EPS = 1e-6;

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function parseFraction(token) {
  const match = String(token || '').match(/^(\d+)\s*\/\s*(\d+)$/);
  if (!match) return null;
  const den = Number(match[2]);
  if (!den) return null;
  return Number(match[1]) / den;
}

/** Feet, inches, and fractions: 6' 3 1/2" · 12 1/2 · 18" · 5 ft 2 in */
function parseDistanceToInches(input) {
  const raw = String(input ?? '')
    .trim()
    .toLowerCase()
    .replace(/[′’]/g, "'")
    .replace(/[″“”]/g, '"');
  if (!raw) return null;

  let feet = 0;
  let rest = raw;
  const feetMatch = rest.match(/(-?\d+(?:\.\d+)?)\s*(?:'|ft\b|feet\b|foot\b)/);
  if (feetMatch) {
    feet = Number(feetMatch[1]);
    rest = rest.slice(0, feetMatch.index) + rest.slice(feetMatch.index + feetMatch[0].length);
  }
  rest = rest.replace(/"/g, ' ').replace(/\bin(?:ch(?:es)?)?\b/g, ' ').trim();

  let inches = 0;
  if (rest) {
    const parts = rest.split(/\s+/).filter(Boolean);
    if (parts.length === 1 && parts[0].includes('/')) {
      const fraction = parseFraction(parts[0]);
      if (fraction == null) return null;
      inches = fraction;
    } else if (parts.length === 2 && parts[1].includes('/')) {
      const whole = Number(parts[0]);
      const fraction = parseFraction(parts[1]);
      if (!Number.isFinite(whole) || fraction == null) return null;
      inches = whole + fraction;
    } else if (parts.length === 1) {
      inches = Number(parts[0]);
      if (!Number.isFinite(inches)) return null;
    } else {
      return null;
    }
  } else if (!feetMatch) {
    return null;
  }

  const total = feet * 12 + inches;
  if (!(total > 0)) return null;
  return total;
}

function formatInches(inches) {
  if (inches == null || !Number.isFinite(Number(inches))) return 'Needs scale';
  const sign = inches < 0 ? '-' : '';
  let abs = Math.abs(Number(inches));
  let sixteenths = Math.round(abs * 16);
  const whole = Math.floor(sixteenths / 16);
  sixteenths -= whole * 16;
  let n = sixteenths;
  let d = 16;
  while (n % 2 === 0 && d % 2 === 0 && n !== 0) {
    n /= 2;
    d /= 2;
  }
  const feet = Math.floor(whole / 12);
  const inch = whole % 12;
  const frac = n ? ` ${n}/${d}` : '';
  if (feet > 0) {
    return `${sign}${feet}' ${inch}${frac}"`;
  }
  return `${sign}${whole}${frac}"`;
}

/** Pixels per inch once two points and a distance are stored. Null until then. */
function pxPerInch(plan) {
  const cal = plan && plan.calibration;
  if (!cal || !cal.a || !cal.b) return null;
  const inches = num(cal.inches);
  if (!(inches > 0)) return null;
  const px = Math.hypot(Number(cal.b.x) - Number(cal.a.x), Number(cal.b.y) - Number(cal.a.y));
  if (!(px > 0)) return null;
  return px / inches;
}

function drawPxPerInch(plan) {
  return pxPerInch(plan) || SKETCH_PX_PER_INCH;
}

function orient(ax, ay, bx, by, cx, cy) {
  return (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
}

function pointOnSegment(ax, ay, bx, by, px, py) {
  const span = Math.hypot(bx - ax, by - ay) + 1;
  return (
    px >= Math.min(ax, bx) - EPS &&
    px <= Math.max(ax, bx) + EPS &&
    py >= Math.min(ay, by) - EPS &&
    py <= Math.max(ay, by) + EPS &&
    Math.abs(orient(ax, ay, bx, by, px, py)) <= EPS * span
  );
}

function segmentsIntersect(ax, ay, bx, by, cx, cy, dx, dy) {
  const o1 = orient(ax, ay, bx, by, cx, cy);
  const o2 = orient(ax, ay, bx, by, dx, dy);
  const o3 = orient(cx, cy, dx, dy, ax, ay);
  const o4 = orient(cx, cy, dx, dy, bx, by);
  const crosses = (p, q) => (p > EPS && q < -EPS) || (p < -EPS && q > EPS);
  if (crosses(o1, o2) && crosses(o3, o4)) return true;
  if (Math.abs(o1) <= EPS && pointOnSegment(ax, ay, bx, by, cx, cy)) return true;
  if (Math.abs(o2) <= EPS && pointOnSegment(ax, ay, bx, by, dx, dy)) return true;
  if (Math.abs(o3) <= EPS && pointOnSegment(cx, cy, dx, dy, ax, ay)) return true;
  if (Math.abs(o4) <= EPS && pointOnSegment(cx, cy, dx, dy, bx, by)) return true;
  return false;
}

function pointInSquare(px, py, cx, cy, half) {
  return px >= cx - half - EPS && px <= cx + half + EPS && py >= cy - half - EPS && py <= cy + half + EPS;
}

/** True when any part of the square meets the segment, including a single corner. */
function squareIntersectsSegment(cx, cy, half, segment) {
  if (!(half > 0)) return false;
  if (pointInSquare(segment.x1, segment.y1, cx, cy, half) || pointInSquare(segment.x2, segment.y2, cx, cy, half)) {
    return true;
  }
  const corners = [
    [cx - half, cy - half],
    [cx + half, cy - half],
    [cx + half, cy + half],
    [cx - half, cy + half],
  ];
  for (let i = 0; i < 4; i += 1) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    if (segmentsIntersect(a[0], a[1], b[0], b[1], segment.x1, segment.y1, segment.x2, segment.y2)) {
      return true;
    }
  }
  return false;
}

function flightCorners(flight, scale) {
  const px = scale > 0 ? scale : SKETCH_PX_PER_INCH;
  const width = (num(flight.widthIn) || 0) * px;
  const length = (num(flight.lengthIn) || 0) * px;
  const rad = ((num(flight.rotation) || 0) * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = Math.sin(rad);
  const vx = -uy;
  const vy = ux;
  const x = Number(flight.x) || 0;
  const y = Number(flight.y) || 0;
  const hw = width / 2;
  return [
    { x: x + vx * -hw, y: y + vy * -hw },
    { x: x + vx * hw, y: y + vy * hw },
    { x: x + ux * length + vx * hw, y: y + uy * length + vy * hw },
    { x: x + ux * length + vx * -hw, y: y + uy * length + vy * -hw },
  ];
}

/** Tread lines are drawn only. They are not mounting edges and never affect the sheet. */
function treadLines(flight, scale) {
  const count = Math.max(0, Math.floor(num(flight.treadCount) || 0));
  const corners = flightCorners(flight, scale);
  const lines = [];
  for (let i = 1; i < count; i += 1) {
    const t = i / count;
    const left = {
      x: corners[0].x + (corners[3].x - corners[0].x) * t,
      y: corners[0].y + (corners[3].y - corners[0].y) * t,
    };
    const right = {
      x: corners[1].x + (corners[2].x - corners[1].x) * t,
      y: corners[1].y + (corners[2].y - corners[1].y) * t,
    };
    lines.push({ x1: left.x, y1: left.y, x2: right.x, y2: right.y });
  }
  return lines;
}

function edgeFlagSet(value) {
  const flags = new Set();
  (Array.isArray(value) ? value : []).forEach((entry) => {
    const n = Number(entry);
    if (Number.isInteger(n) && n >= 0) flags.add(n);
  });
  return flags;
}

/**
 * Edges the shop marked as a place a post can fasten.
 * Rails, tread lines, dimensions, and the grid are left out.
 */
function mountingEdgeSegments(plan) {
  const scale = drawPxPerInch(plan);
  const segments = [];
  (plan?.objects || []).forEach((obj) => {
    if (!obj || !obj.id) return;
    if (obj.type === 'mountEdge' && obj.a && obj.b) {
      segments.push({
        id: String(obj.id),
        objectId: String(obj.id),
        x1: Number(obj.a.x) || 0,
        y1: Number(obj.a.y) || 0,
        x2: Number(obj.b.x) || 0,
        y2: Number(obj.b.y) || 0,
      });
      return;
    }
    if (obj.type === 'wall' || obj.type === 'landing') {
      const pts = Array.isArray(obj.points) ? obj.points : [];
      const closed = obj.type === 'landing';
      const count = closed ? pts.length : pts.length - 1;
      const flags = edgeFlagSet(obj.mountingEdges);
      for (let i = 0; i < count; i += 1) {
        if (!flags.has(i)) continue;
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        if (!a || !b) continue;
        segments.push({
          id: `${obj.id}:${i}`,
          objectId: String(obj.id),
          x1: Number(a.x) || 0,
          y1: Number(a.y) || 0,
          x2: Number(b.x) || 0,
          y2: Number(b.y) || 0,
        });
      }
      return;
    }
    if (obj.type === 'flight') {
      const corners = flightCorners(obj, scale);
      const flags = edgeFlagSet(obj.mountingEdges);
      for (let i = 0; i < 4; i += 1) {
        if (!flags.has(i)) continue;
        const a = corners[i];
        const b = corners[(i + 1) % 4];
        segments.push({
          id: `${obj.id}:${i}`,
          objectId: String(obj.id),
          x1: a.x,
          y1: a.y,
          x2: b.x,
          y2: b.y,
        });
      }
    }
  });
  return segments;
}

function postHalfPx(post, scale) {
  const side = num(post?.footprint?.w);
  if (!(scale > 0) || !(side > 0)) return null;
  return (side / 2) * scale;
}

function suggestMount(post, plan) {
  const scale = pxPerInch(plan);
  const half = postHalfPx(post, scale);
  const edges = mountingEdgeSegments(plan);
  if (!(scale > 0) || half == null) {
    return {
      mount: 'manual',
      edgeIds: [],
      reason: 'Choose a mount — the footprint is not scaled yet',
    };
  }
  if (!edges.length) {
    return {
      mount: 'manual',
      edgeIds: [],
      reason: 'Choose a mount — mark a mounting edge first',
    };
  }
  const hit = edges.filter((edge) => squareIntersectsSegment(post.x, post.y, half, edge));
  if (hit.length) {
    return { mount: 'side', edgeIds: hit.map((edge) => edge.id), reason: '' };
  }
  return { mount: 'top', edgeIds: [], reason: '' };
}

function resolvedMount(post, plan) {
  if (post?.mountMode === 'top' || post?.mountMode === 'side') {
    return { mount: post.mountMode, edgeIds: [], source: 'manual', reason: '' };
  }
  const suggestion = suggestMount(post, plan);
  return { ...suggestion, source: suggestion.mount === 'manual' ? 'unset' : 'auto' };
}

function projectPoint(x, y, segment) {
  const dx = segment.x2 - segment.x1;
  const dy = segment.y2 - segment.y1;
  const len2 = dx * dx + dy * dy;
  if (!(len2 > 0)) {
    return { x: segment.x1, y: segment.y1, d: Math.hypot(x - segment.x1, y - segment.y1) };
  }
  let t = ((x - segment.x1) * dx + (y - segment.y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const px = segment.x1 + dx * t;
  const py = segment.y1 + dy * t;
  return { x: px, y: py, d: Math.hypot(x - px, y - py) };
}

function snapPoint(plan, x, y, radius) {
  let best = null;
  (plan?.objects || []).forEach((obj) => {
    if (!obj || obj.type !== 'post') return;
    const d = Math.hypot((Number(obj.x) || 0) - x, (Number(obj.y) || 0) - y);
    if (d <= radius && (!best || d < best.d)) {
      best = {
        d,
        x: Number(obj.x) || 0,
        y: Number(obj.y) || 0,
        snap: { kind: 'post', targetId: String(obj.id), style: 'terminates', fittingKey: '', fittingKind: '' },
      };
    }
  });
  if (best) return { x: best.x, y: best.y, snap: best.snap };
  mountingEdgeSegments(plan).forEach((edge) => {
    const proj = projectPoint(x, y, edge);
    if (proj.d <= radius && (!best || proj.d < best.d)) {
      best = {
        d: proj.d,
        x: proj.x,
        y: proj.y,
        snap: { kind: 'wall', targetId: edge.id, style: 'wall', fittingKey: '', fittingKind: '' },
      };
    }
  });
  if (!best) return null;
  return { x: best.x, y: best.y, snap: best.snap };
}

function arcBetween(a, through, b) {
  const ax = Number(a?.x) || 0;
  const ay = Number(a?.y) || 0;
  const px = Number(through?.x) || 0;
  const py = Number(through?.y) || 0;
  const bx = Number(b?.x) || 0;
  const by = Number(b?.y) || 0;
  const d = 2 * (ax * (py - by) + px * (by - ay) + bx * (ay - py));
  if (Math.abs(d) < 1e-6) return null;
  const a2 = ax * ax + ay * ay;
  const p2 = px * px + py * py;
  const b2 = bx * bx + by * by;
  const cx = (a2 * (py - by) + p2 * (by - ay) + b2 * (ay - py)) / d;
  const cy = (a2 * (bx - px) + p2 * (ax - bx) + b2 * (px - ax)) / d;
  const r = Math.hypot(ax - cx, ay - cy);
  if (!(r > 0)) return null;
  const aAng = Math.atan2(ay - cy, ax - cx);
  const pAng = Math.atan2(py - cy, px - cx);
  const bAng = Math.atan2(by - cy, bx - cx);
  const turn = (from, to) => {
    let delta = to - from;
    while (delta < 0) delta += Math.PI * 2;
    while (delta >= Math.PI * 2) delta -= Math.PI * 2;
    return delta;
  };
  const ab = turn(aAng, bAng);
  const delta = turn(aAng, pAng) <= ab + 1e-4 ? ab : ab - Math.PI * 2;
  return { cx, cy, r, aAng, delta, length: Math.abs(delta) * r };
}

function arcPoints(a, through, b, steps) {
  const arc = arcBetween(a, through, b);
  const start = { x: Number(a?.x) || 0, y: Number(a?.y) || 0 };
  const end = { x: Number(b?.x) || 0, y: Number(b?.y) || 0 };
  if (!arc) return [start, end];
  const n = Math.max(4, Number(steps) || 24);
  const points = [];
  for (let i = 0; i <= n; i += 1) {
    const ang = arc.aAng + arc.delta * (i / n);
    points.push({ x: arc.cx + arc.r * Math.cos(ang), y: arc.cy + arc.r * Math.sin(ang) });
  }
  return points;
}

function railSegments(rail) {
  const points = Array.isArray(rail?.points) ? rail.points : [];
  const given = Array.isArray(rail?.segments) ? rail.segments : [];
  const count = Math.max(0, points.length - 1);
  const segments = [];
  for (let i = 0; i < count; i += 1) {
    const source = given[i] || {};
    const through = source.curve === 'arc' && source.through && Number.isFinite(Number(source.through.x)) && Number.isFinite(Number(source.through.y))
      ? { x: Number(source.through.x), y: Number(source.through.y) }
      : null;
    segments.push({
      slope: source.slope === 'sloped' ? 'sloped' : 'level',
      pitch: num(source.pitch),
      rise: num(source.rise),
      run: num(source.run),
      fieldInches: num(source.fieldInches),
      curve: through ? 'arc' : '',
      through,
    });
  }
  return segments;
}

function describeRail(rail, plan) {
  const scale = pxPerInch(plan);
  const points = Array.isArray(rail?.points) ? rail.points : [];
  return railSegments(rail).map((segment, index) => {
    const a = points[index];
    const b = points[index + 1];
    const arc = segment.curve === 'arc' && segment.through ? arcBetween(a, segment.through, b) : null;
    const px = arc ? arc.length : Math.hypot((Number(b?.x) || 0) - (Number(a?.x) || 0), (Number(b?.y) || 0) - (Number(a?.y) || 0));
    const planInches = scale ? px / scale : null;
    let actualInches = null;
    let pending = null;
    if (segment.slope === 'sloped' && segment.fieldInches > 0) {
      actualInches = segment.fieldInches;
    } else if (segment.slope !== 'sloped') {
      if (planInches == null) pending = 'Needs scale';
      else actualInches = planInches;
    } else if (segment.rise > 0 && segment.run > 0 && planInches != null) {
      actualInches = (planInches * Math.hypot(segment.rise, segment.run)) / segment.run;
    } else if (segment.pitch > 0 && segment.pitch < 90 && planInches != null) {
      actualInches = planInches / Math.cos((segment.pitch * Math.PI) / 180);
    } else if (planInches == null) {
      pending = 'Needs scale';
    } else {
      pending = 'Needs pitch, rise/run, or a field length';
    }
    return { index, slope: segment.slope, planInches, actualInches, pending };
  });
}

function translatePost(objects, postId, dx, dy) {
  return (objects || []).map((obj) => {
    if (obj.type === 'post' && obj.id === postId) {
      return { ...obj, x: (Number(obj.x) || 0) + dx, y: (Number(obj.y) || 0) + dy };
    }
    if (obj.type === 'rail') {
      return {
        ...obj,
        points: (obj.points || []).map((point) => {
          if (point.snap && point.snap.kind === 'post' && point.snap.targetId === postId) {
            return { ...point, x: (Number(point.x) || 0) + dx, y: (Number(point.y) || 0) + dy };
          }
          return point;
        }),
      };
    }
    return obj;
  });
}

function omitObject(objects, objectId) {
  return (objects || []).reduce((next, obj) => {
    if (obj.id === objectId) return next;
    if (obj.type !== 'rail') {
      next.push(obj);
      return next;
    }
    next.push({
      ...obj,
      points: (obj.points || []).map((point) => {
        if (!point.snap || (point.snap.targetId !== objectId && !String(point.snap.targetId).startsWith(`${objectId}:`))) return point;
        return {
          ...point,
          snap: {
            ...point.snap,
            kind: 'missing',
            targetId: objectId,
          },
        };
      }),
    });
    return next;
  }, []);
}

function ruleValueOpen(value) {
  return value == null || value === '' || value === 'any';
}

function ruleMatches(rule, assembly) {
  if (!rule || rule.appliesTo !== assembly.appliesTo) return false;
  if (!ruleValueOpen(rule.postKind) && rule.postKind !== assembly.postKind) return false;
  if (!ruleValueOpen(rule.material) && rule.material !== assembly.material) return false;
  if (!ruleValueOpen(rule.model) && rule.model !== assembly.model) return false;
  if (!ruleValueOpen(rule.mount) && rule.mount !== assembly.mount) return false;
  if (!ruleValueOpen(rule.connectionStyle) && rule.connectionStyle !== assembly.connectionStyle) return false;
  if (!ruleValueOpen(rule.fittingKind) && rule.fittingKind !== assembly.fittingKind) return false;
  return true;
}

function ruleSpecificity(rule, assembly) {
  let score = 0;
  const consider = (field) => {
    if (!ruleValueOpen(rule[field])) score += 1;
  };
  if (assembly.appliesTo === 'post') {
    consider('postKind');
    consider('material');
    consider('model');
    consider('mount');
  } else if (assembly.appliesTo === 'connection') {
    consider('connectionStyle');
    consider('postKind');
  } else if (assembly.appliesTo === 'fitting') {
    consider('fittingKind');
    consider('postKind');
  }
  return score;
}

function pickRule(rules, assembly) {
  const matches = (rules || []).filter((rule) => ruleMatches(rule, assembly));
  if (!matches.length) return { status: 'none' };
  let best = -1;
  matches.forEach((rule) => {
    best = Math.max(best, ruleSpecificity(rule, assembly));
  });
  const winners = matches.filter((rule) => ruleSpecificity(rule, assembly) === best);
  if (winners.length > 1) return { status: 'ambiguous' };
  return { status: 'one', rule: winners[0] };
}

function postById(objects, id) {
  return (objects || []).find((obj) => obj.type === 'post' && obj.id === id) || null;
}

function pushUnresolved(list, source, reason) {
  list.push({ ...source, reason });
}

function contribute(rules, assembly, source, contributions, unresolved) {
  const picked = pickRule(rules, assembly);
  if (picked.status === 'none') {
    pushUnresolved(unresolved, source, 'Needs review');
    return;
  }
  if (picked.status === 'ambiguous') {
    pushUnresolved(unresolved, source, 'Needs review — more than one hardware rule matches');
    return;
  }
  if (picked.rule.explicitNone) return;
  const lines = Array.isArray(picked.rule.lines) ? picked.rule.lines : [];
  if (!lines.length) {
    pushUnresolved(unresolved, source, 'Needs review');
    return;
  }
  lines.forEach((line) => {
    const quantity = num(line.quantity);
    if (!(quantity > 0) || !String(line.description || '').trim()) return;
    contributions.push({
      description: String(line.description).trim(),
      partNumber: String(line.partNumber || '').trim(),
      unit: String(line.unit || 'ea').trim() || 'ea',
      quantity,
      source,
    });
  });
}

const HARDWARE_KEYS = [
  { code: 'L.A.', description: '3/8" x 5" Hanger bolts' },
  { code: 'S.A.', description: '5/16" x 5" Hanger' },
  { code: 'L.B.', description: '3/8" x 4 1/2" 9/16 Hex lags' },
  { code: 'R.C.', description: '5/16" x 3 1/2" Hanger bolts' },
  { code: 'R.D.', description: '1/4" x 3 1/2" 3/8" Hex lags' },
  { code: 'R.W.', description: '3/4" Washer' },
  { code: 'P.W.', description: '7/8" Washer' },
  { code: '1.65 BFS', description: '1/8" x 1 5/8" Black Finish Screw' },
  { code: '2.5 BFS', description: '1/8" x 2 1/2" Black Finish Screw' },
  { code: '.5N', description: '1/2" Nut' },
  { code: '.57N', description: '9/16" Nut' },
  { code: '1.5" CC Pins', description: '1/2" Concrete Pins' },
  { code: '2" CC Pins', description: '2" Concrete Pins' },
  { code: '2.5" CC Pin', description: '2 1/2" Concrete Pins' },
  { code: '.35 CA', description: '3/8" x 5" Concrete Anchors' },
  { code: '1" W-O', description: '1" White Oak' },
  { code: '.65" W-O', description: '5/8" White Oak' },
  { code: '1" P', description: '1" Poplar' },
  { code: '.65 P', description: '5/8" Poplar' },
  { code: '1" R-O', description: '1" Red Oak' },
  { code: '.65" R-O', description: '5/8" Red Oak' },
  { code: '1" M', description: '1" Maple' },
  { code: '.65 M', description: '5/8" Maple' },
  { code: '1" C', description: '1" Cherry' },
  { code: '.65" C', description: '5/8" Cherry' },
  { code: '.35 DW', description: '3/8" Dowel' },
  { code: '.5 DW', description: '1/2" Dowel' },
  { code: 'DP', description: 'Dowel Pins' },
];

function hardwareKeyToken(value) {
  return String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function matchHardwareKey(input) {
  const token = hardwareKeyToken(input);
  if (!token) return null;
  return HARDWARE_KEYS.find((item) => hardwareKeyToken(item.code) === token) || null;
}

function buildHardwareSheet(plans, rules, options = {}) {
  const list = Array.isArray(plans) ? plans : [];
  const scoped = options.planId ? list.filter((plan) => String(plan.id) === String(options.planId)) : list;
  const contributions = [];
  const unresolved = [];
  const fittingGroups = new Map();

  scoped.forEach((plan) => {
    const planId = String(plan.id || '');
    const planName = plan.name || 'Plan';
    const objects = plan.objects || [];
    objects.forEach((obj) => {
      if (!obj || obj.type !== 'post') return;
      const mount = resolvedMount(obj, plan);
      const source = { planId, planName, objectId: String(obj.id), assembly: 'post' };
      const hardware = (Array.isArray(obj.hardware) ? obj.hardware : [])
        .filter((line) => num(line?.qty) > 0 && String(line?.code || '').trim());
      if (hardware.length) {
        hardware.forEach((line) => {
          const code = String(line.code).trim();
          const known = matchHardwareKey(code);
          contributions.push({
            description: known ? `${known.code} · ${known.description}` : code,
            partNumber: known ? known.code : code,
            unit: 'ea',
            quantity: num(line.qty),
            source,
          });
        });
        return;
      }
      if (mount.mount !== 'top' && mount.mount !== 'side') {
        pushUnresolved(unresolved, source, mount.reason || 'Choose a mount');
        return;
      }
      contribute(
        rules,
        {
          appliesTo: 'post',
          postKind: obj.kind === 'waterfall' ? 'waterfall' : 'newel',
          material: obj.material === 'iron' ? 'iron' : 'wood',
          model: String(obj.model || ''),
          mount: mount.mount,
          connectionStyle: '',
          fittingKind: '',
        },
        source,
        contributions,
        unresolved,
      );
    });

    objects.forEach((obj) => {
      if (!obj || obj.type !== 'rail') return;
      const described = describeRail(obj, plan);
      described.forEach((segment) => {
        const source = { planId, planName, objectId: String(obj.id), assembly: `segment:${segment.index}` };
        if (segment.pending || !(segment.actualInches > 0)) {
          pushUnresolved(unresolved, source, segment.pending || 'Needs scale');
          return;
        }
        const profile = String(obj.profile || 'Rail').trim() || 'Rail';
        const shape = (obj.segments || [])[segment.index]?.curve === 'arc' ? 'curve' : segment.slope;
        contributions.push({
          description: `${profile} · ${shape}`,
          partNumber: '',
          unit: 'in',
          quantity: segment.actualInches,
          source,
        });
      });
      const hardware = (Array.isArray(obj.hardware) ? obj.hardware : [])
        .filter((line) => num(line?.qty) > 0 && String(line?.code || '').trim());
      if (hardware.length) {
        const source = { planId, planName, objectId: String(obj.id), assembly: 'rail' };
        hardware.forEach((line) => {
          const code = String(line.code).trim();
          const known = matchHardwareKey(code);
          contributions.push({
            description: known ? `${known.code} · ${known.description}` : code,
            partNumber: known ? known.code : code,
            unit: 'ea',
            quantity: num(line.qty),
            source,
          });
        });
        return;
      }
      (obj.points || []).forEach((point, index) => {
        if (!point?.snap) return;
        const source = { planId, planName, objectId: String(obj.id), assembly: `connection:${index}` };
        if (point.snap.kind === 'missing') {
          pushUnresolved(unresolved, source, 'Connection needs reassignment');
          return;
        }
        if (point.snap.kind !== 'post' && point.snap.kind !== 'wall') return;
        const attached = point.snap.kind === 'post' ? postById(objects, point.snap.targetId) : null;
        contribute(
          rules,
          {
            appliesTo: 'connection',
            postKind: attached?.kind === 'waterfall' ? 'waterfall' : attached ? 'newel' : 'any',
            material: attached?.material === 'iron' ? 'iron' : attached ? 'wood' : 'any',
            model: '',
            mount: '',
            connectionStyle: point.snap.style || (point.snap.kind === 'wall' ? 'wall' : 'terminates'),
            fittingKind: '',
          },
          source,
          contributions,
          unresolved,
        );
        if (point.snap.fittingKind || point.snap.fittingKey) {
          const key = point.snap.fittingKey ? `key:${point.snap.fittingKey}` : `point:${obj.id}:${index}`;
          const objectId = String(obj.id);
          if (!fittingGroups.has(key)) {
            fittingGroups.set(key, {
              fittingKind: String(point.snap.fittingKind || ''),
              postKind: attached?.kind === 'waterfall' ? 'waterfall' : attached ? 'newel' : 'any',
              source: { planId, planName, objectId, objectIds: [objectId], assembly: `fitting:${key}` },
            });
          } else {
            const group = fittingGroups.get(key);
            if (!group.source.objectIds.includes(objectId)) group.source.objectIds.push(objectId);
          }
        }
      });
    });

    objects.forEach((obj) => {
      if (!obj || obj.type !== 'fitting') return;
      const key = obj.sharedKey ? `key:${obj.sharedKey}` : `fit:${obj.id}`;
      const objectId = String(obj.id);
      if (fittingGroups.has(key)) {
        const group = fittingGroups.get(key);
        if (!group.source.objectIds.includes(objectId)) group.source.objectIds.push(objectId);
        return;
      }
      fittingGroups.set(key, {
        fittingKind: String(obj.fittingKind || ''),
        postKind: 'any',
        source: { planId, planName, objectId, objectIds: [objectId], assembly: 'fitting' },
      });
    });
  });

  fittingGroups.forEach((group) => {
    if (!group.fittingKind) {
      pushUnresolved(unresolved, group.source, 'Needs review');
      return;
    }
    contribute(
      rules,
      {
        appliesTo: 'fitting',
        postKind: group.postKind,
        material: 'any',
        model: '',
        mount: '',
        connectionStyle: '',
        fittingKind: group.fittingKind,
      },
      group.source,
      contributions,
      unresolved,
    );
  });

  const grouped = new Map();
  contributions.forEach((item) => {
    const key = `${item.description}\u0000${item.partNumber}\u0000${item.unit}`;
    if (!grouped.has(key)) {
      grouped.set(key, {
        description: item.description,
        partNumber: item.partNumber,
        unit: item.unit,
        quantity: 0,
        sources: [],
      });
    }
    const row = grouped.get(key);
    row.quantity += item.quantity;
    row.sources.push(item.source);
  });

  return {
    lines: [...grouped.values()].map((row) => ({
      ...row,
      quantity: Math.round(row.quantity * 1000) / 1000,
    })),
    unresolved,
  };
}

exports.SKETCH_PX_PER_INCH = SKETCH_PX_PER_INCH;
exports.parseDistanceToInches = parseDistanceToInches;
exports.formatInches = formatInches;
exports.pxPerInch = pxPerInch;
exports.drawPxPerInch = drawPxPerInch;
exports.squareIntersectsSegment = squareIntersectsSegment;
exports.flightCorners = flightCorners;
exports.treadLines = treadLines;
exports.mountingEdgeSegments = mountingEdgeSegments;
exports.suggestMount = suggestMount;
exports.resolvedMount = resolvedMount;
exports.snapPoint = snapPoint;
exports.arcBetween = arcBetween;
exports.arcPoints = arcPoints;
exports.railSegments = railSegments;
exports.describeRail = describeRail;
exports.translatePost = translatePost;
exports.omitObject = omitObject;
exports.pickRule = pickRule;
exports.HARDWARE_KEYS = HARDWARE_KEYS;
exports.matchHardwareKey = matchHardwareKey;
exports.buildHardwareSheet = buildHardwareSheet;
