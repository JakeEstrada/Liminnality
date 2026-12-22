# Floor plan

The floor plan is custom drawing code in this app. Nothing like SketchUp, Fabric, Konva, Paper.js, or AutoCAD sits underneath it. The canvas is one SVG element. React draws the shapes. A small shared math file turns those shapes into inches and a hardware list. Mongo stores the shapes as JSON on the job.

`Hardware-Grid.html` in the repo is a static reference for the left hardware column. The running editor does not load it.

## Where the code lives

| Piece | File | Job |
| --- | --- | --- |
| Editor | `frontend/src/floorPlan/FloorPlanWorkspace.tsx` | Tools, pointer, SVG, trays, autosave |
| Drafting math | `frontend/src/floorPlan/cadDrafting.ts` | Grid, snap, rectangles, groups, closed lines |
| Shared engine | `shared/floorPlanEngine.cjs` | Inches, rails, mounts, hardware sheet |
| Types for that engine | `frontend/src/floorPlan/floorPlanEngine.d.ts` | TypeScript view of the `.cjs` file |
| Full-page route | `frontend/src/pages/FloorPlansPage.tsx` | `/floor-plans?jobId=` |
| Job tab | `frontend/src/components/jobs/JobDetailModal.tsx` | Same editor, inside the job window |
| API | `backend/src/controllers/floorPlanController.js` | Load, save, background file, rules |
| Routes | `backend/src/routes/jobs.js` | `/jobs/:id/floor-plans` |
| Plan document | `backend/src/models/FloorPlan.js` | One plan per stair / sheet |
| Hardware rules | `backend/src/models/HardwareRule.js` | Company rules, not per plan |

Vite aliases `@paarth/floor-plan-engine` to `shared/floorPlanEngine.cjs`, so the browser and the API run the same hardware math. The frontend typechecks against `floorPlanEngine.d.ts`. The backend requires the `.cjs` file directly.

PDF backgrounds use `pdfjs-dist` only to paint a page onto a canvas. The print button builds a plain HTML table and calls `window.print()`. It does not use a CAD export library.

## How a person reaches it

A job can have many plans ("Main stair", "Plan 2"). Each plan is its own `FloorPlan` row.

- The Floor Plans tab on a job embeds `FloorPlanWorkspace`.
- Open in a new page goes to `/floor-plans?jobId=&planId=`. Back returns to that job's Floor Plans tab.
- `floorPlansComplete` on the job is a paperwork checkbox. Drawing or saving a plan does not flip it.

## Two ways to draw

**Blank sheet.** This is the dotted grid with the hardware list on the left. It is the mode when the plan has no background file. Sizes are real inches from the start. The grid is 12 inches. One printed inch on the reference sheet is 120 drawing units, and the default scale ratio is 48, so one real inch is 2.5 drawing units (`120 / 48`). A 12 inch square is 30 units across. That 30 is also the snap pitch.

**Traced background.** Upload a JPEG, PNG, WebP, or PDF, or pick a file already on the job. The picture is locked behind the drawing. Uploaded pixels are not measurements. Until someone calibrates two points and types the real distance, the engine reports "Needs scale". After that, pixels per inch is the distance between those two points divided by the typed inches. Sketching before calibration uses a stand-in of 8 pixels per inch so the tools still move.

The blank sheet and the traced sheet share the same object list. They do not share the paper zoom. `sheetScale` and `sheetOrigin` only move the blank grid.

## Coordinates

Everything a tool places is stored in **model space**.

- On a blank sheet, model space is the dotted grid. The top-left dot is `(0, 0)`. X grows right, Y grows down, same as SVG.
- On a traced sheet, model space is the background image's pixel space.

The SVG `viewBox` is the camera. Scrolling the wheel (without Ctrl) changes the viewBox. That zooms the whole window, hardware list included. Middle-mouse, the Pan tool (`H`), and Ctrl-drag in Select also move the viewBox.

On a blank sheet there is a second transform, only around the drawing:

```
translate(sheetOrigin.x sheetOrigin.y) scale(sheetScale)
```

SVG applies the right-hand transform first, so a model point `(x, y)` lands at `(x * sheetScale + sheetOrigin.x, y * sheetScale + sheetOrigin.y)`. Pointer events reverse that: subtract the origin, then divide by the scale. The hardware list sits outside that group, so Ctrl-scroll resizes the drawing on the paper and leaves the list the same size. `sheetScale` is clamped from 0.25 to 6. It is not baked into the object coordinates, so inches and undo stay in model space.

Move on empty background adds the drag, in view space, to `sheetOrigin`. That slides the grid and the drawing together. The list stays put. Clicking a shape still moves only that shape. `sheetOrigin` is clamped to ±20000.

## What is stored

`FloorPlan` fields:

| Field | Meaning |
| --- | --- |
| `jobId` | Parent job |
| `name` | Up to 80 characters |
| `background` | File id, page, lock, pixel size. `null` on a blank sheet |
| `calibration` | `{ a, b, inches }` or `null` |
| `sheetScale` | Paper zoom, default 1 |
| `sheetOrigin` | `{ x, y }`, default 0 |
| `objects` | The drawing, up to 2000 items |
| `supplies` | Shop counts: `{ key, qty }` |

Objects are Mixed JSON. The API does not trust the client shape. `sanitizeObject` keeps only known types and known fields, then the editor replaces its copy with the saved plan.

Autosave waits 1.2 seconds after an edit, then `PATCH /jobs/:id/floor-plans/:planId`. Saves are chained so an older response cannot overwrite a newer one. Read-only accounts get 403.

### Object types the API keeps

| `type` | What it is | Fields that survive a save |
| --- | --- | --- |
| `post` | Newel | name, kind (`newel` or `waterfall`), material (`wood` or `iron`), model, mount, x, y, footprint, visualScale, hardware lines |
| `rail` | Railing polyline | points (optional snap on each), segments (slope, pitch, arc), profile |
| `wall` | Wall, or a drafted line | points, mounting edge indexes |
| `landing` | Closed landing | points, mounting edge indexes |
| `flight` | Stair run | x, y, rotation, widthIn, lengthIn, treadCount, mounting edges |
| `mountEdge` | A mounting segment | `a`, `b` |
| `rect` | Rectangle | x, y, wIn, dIn, rotation, name |
| `group` | Group of rectangles | x, y, rotation, name, children (rects or nested groups only) |
| `fitting` | Hardware fitting marker | x, y, railId, fittingKind, sharedKey |

Hardware on a post or rail is `{ code, qty }`, at most 40 lines. Quantity has to be a positive number. The code is a shop key such as `L.B.` or `.57N`. The full key list is `HARDWARE_KEYS` in `shared/floorPlanEngine.cjs`.

Shop supplies are separate from that list. The five keys are `wo-plugs`, `torque-heads`, `dowels-58`, `glue-stick`, and `wedges`. They live on the plan, not on a newel.

### Editor fields the save currently drops

The editor also keeps a few fields the sanitizer does not copy back:

- `fill` on a rectangle or closed shape. The screen uses it (solid white by default, or `none`). A reload comes back without it.
- `name: 'Line'` on a drafted line. The line tool stores a line as `type: 'wall'` with that name so four joined lines can be found and closed. After a save, the wall comes back with points only.
- `type: 'shape'`. A closed quad that is not axis-aligned is stored this way in the editor. `shape` is not in the API's type set, so that object is removed on the next save. An axis-aligned closed quad is stored as `rect`, and that one does persist.

## How a tool places something

`FloorPlanWorkspace` keeps the object array in React state and a ref (`objectsRef`) so pointer handlers see the latest list. `mutate` writes both, pushes undo, and bumps `editStamp`, which starts the autosave.

Tools and keys:

| Key | Tool |
| --- | --- |
| Space | Select |
| M | Move |
| S | Scale |
| Q | Rotate |
| T | Measure |
| E | Eraser |
| L | Line |
| R | Rectangle |
| Ctrl or Cmd + R | Railing |
| N | Newel |
| C | Curve |
| H | Pan |

Wall, Landing, Stair, Mounting edge, Calibrate, and Fitting are on the tool tray and have no single-letter key. The tray is a floating palette. Its position is saved in `localStorage` under `paarth-floor-tool-tray`.

Pointer flow on the SVG:

1. `onPointerDown` hit-tests in model space. A hit starts a drag of that object. Move on empty space starts a grid pan. Select on empty space starts a marquee.
2. `onPointerMove` updates a preview. Line, rectangle, and newel previews are not in the object list yet.
3. `onPointerUp` commits. A short line under 1 model unit is thrown away.
4. `onClick` places a newel, or the next corner of a line, wall, or rail, when the gesture was not a drag.

While a line or rectangle is in progress, the value control bar (VCB) accepts typed sizes. `48,48` or `48 x 48` is width and depth in inches. The rectangle grows away from the first corner toward the pointer, including up and left. `*4` arrays the current selection. A bare number can be a rotation in degrees.

### Line, rectangle, and closed shape

`L` creates a `wall` named `Line` with exactly two points and a stroke the same weight as a rectangle (1.5 model units). It chains: the end of one segment is the start of the next. The first click is remembered as the origin.

On the fourth segment, if the click is near that origin, the end is forced onto the origin. `closeLineQuad` then walks the graph of two-point `Line` walls and looks for a loop of length 4. The smallest positive area wins. `quadToRect` turns an axis-aligned loop into a `rect`. Anything else becomes a `shape`. The four walls are removed. Default fill is solid white. The Materials swatch `No fill` stores `none`, which draws as a light transparent fill.

A line that crosses a rectangle can split that rectangle. `applyLineSplits` does that before the close check.

`R` places a `rect` directly from two corners or from a typed pair. Rails are a different tool. A rail is a thick polyline with snaps, pitch, and hardware. `L` does not create one.

### Newels, rails, stairs

A newel is a `post` at one point, named `Newel 1`, `Newel 2`, and so on. Footprint is a square in inches. Hardware lines are typed on the post. If the post has no hardware lines, the hardware sheet falls through to company rules based on kind, material, model, and mount.

Mount is `auto`, `top`, or `side`. Auto looks at whether the post square meets a mounting edge. Tread lines inside a stair are drawn only. They are not mounting edges and they never change the sheet.

A rail is a chain of points. Each point can snap to a post or a wall, with a style (`terminates`, `continues`, or `wall`). Segments can be straight or an arc through a third point. `describeRail` turns each segment into a plan length and, once the sheet is calibrated, an actual length in inches. On a blank sheet the scale is already known, so those lengths are real.

A flight stores width, length, rotation, and a tread count. The treads are generated when drawing, not stored as their own objects.

### Snap

On the blank sheet, `snapDraftPoint` tries vertices first (corners, centers, line ends), then grid dots. Vertices inside the snap radius beat the grid. The radius stays about the same on screen when the paper is zoomed, because it is divided by `sheetScale`.

Shift turns snap off for the current point. Newels, lines, rectangles, and drags then use the raw cursor. Rails still axis-lock while Shift is held. Releasing Shift recomputes from the last mouse position without waiting for another move.

Copy (`M` with the copy toggle) skips the grab point so the copy can still snap its other corners.

### Groups

Groups are rectangles only. Right-click the selection and choose Create group. `createGroup` pulls those rects (and existing groups) out of the list, nests them on a `group`, and uses the top-left of the members as the group origin. The right-hand tray lists groups after they exist. It does not create them.

Move, scale, and rotate treat a group as one object and apply the change to the children.

## The picture on screen

One `<svg>` fills the canvas. Drawing order:

1. Page wash. On a blank sheet that is the blue margin and the white paper, under the dots.
2. A transformed group: grid dots, then objects, guides, marquee, and previews. Dots are generated only for the visible window, and the generator thins them out if a frame would exceed 8000 dots. Major dots are every fifth column and row.
3. After that group, the hardware schedule. Twenty rows, opaque white or off-white, so dots never show through. The column width, row height, and type size match the old `Hardware-Grid.html` page units (`scheduleWidth` 267, `scheduleRowH` 47.4, `scheduleFont` 18). The schedule totals hardware codes on posts and rails. It is a picture of the drawing, not the shop-supply list.

The right tray is `PlanTray`. Sections are Entity Info, Entities, Groups, Hardware, and Materials. Hardware embeds the same quantity editor used when a newel is selected. Materials applies a fill to the selection. The tray uses the app theme, so it is dark when the rest of the app is dark.

Undo is an in-memory stack in the editor. It is not a separate document on the server. The next autosave writes the undone list.

## Hardware sheet

`buildHardwareSheet(plans, rules)` is the part both sides share.

For each plan it walks posts, rails, and fittings:

- A post with typed hardware contributes those codes and quantities. A known code is labeled from `HARDWARE_KEYS`.
- A post with no typed hardware and a resolved top or side mount looks up a `HardwareRule` where `appliesTo` is `post`. The most specific matching rule wins. `explicitNone` means "this combination takes nothing" and is not left as unresolved.
- Each rail segment contributes a length in inches, or an unresolved row if the scale is missing.
- Each rail endpoint with a snap contributes a connection rule. Shared fittings are grouped so one fitting is not counted twice.
- Rows with the same description, part, and unit are summed. Each source keeps the plan name and the object id.

`GET` plan responses can include this sheet. The Print button prints the lines plus the unresolved list. Company rules are `GET/PUT /jobs/floor-plan-rules`, editable by super admin, admin, and manager. A rule with no rows is simply unused. The app does not invent quantities.

## Background files

`POST /jobs/:id/floor-plans/:planId/background` accepts one image or PDF. The file is stored with the normal file pipeline (local disk or S3). The plan keeps the file id and, for a PDF, the page index. `GET .../background` streams it back. The editor draws an image directly. A PDF is rendered with PDF.js onto a canvas and shown as a bitmap. The locked flag keeps the picture from being dragged with the drawing.

Deleting a plan deletes the `FloorPlan` row. It does not mark the job's paperwork complete or incomplete.

## Tests

- `frontend/src/floorPlan/cadDrafting.snap.test.ts` covers rectangle direction, closing four lines into a rect, vertex-over-grid snap, paper zoom direction, and the visible dot window.
- `backend/test/floorPlanEngine.test.js` covers inches, mounts, rails, and the hardware sheet.
- `backend/test/floorPlanAccess.test.js` covers who can read and write plans, and that drawing does not flip `floorPlansComplete`.

Run the drafting tests with `npx vitest run src/floorPlan/cadDrafting.snap.test.ts` from `frontend`. Run the API tests with the backend test runner.

## What this is, in one pass

A plan is a list of plain objects in a coordinate space. The editor is a React component that hit-tests and draws those objects as SVG. `cadDrafting.ts` is the grid, the snap, and the rectangle and group operations. `floorPlanEngine.cjs` is the only shared library, and it is ours: distances, rail lengths, and the hardware rollup. Mongo stores the list. The API strips anything it does not recognize before that write.
