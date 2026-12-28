import ClipperLib from 'clipper-lib';
import type { MainModule, Path64, Paths64, PolyPath64 } from 'clipper2-wasm/dist/clipper2z';

export interface ClipperIntPt {
  X: number;
  Y: number;
}

export interface ClipperNestedPoly {
  outer: ClipperIntPt[];
  holes: ClipperIntPt[][];
}

export interface ClipperWasmInitOptions {
  wasmBinary?: Uint8Array | ArrayBuffer;
}

let wasmModule: MainModule | null = null;
let initPromise: Promise<boolean> | null = null;
let hasWarnedInitError = false;

// Reusable scratch buffers & Emscripten wrapper objects to minimize GC and embind overhead.
let scratchBigInt = new BigInt64Array(4096 * 3);
let scratchSubjVec: Paths64 | null = null;
let scratchClipVec: Paths64 | null = null;
let scratchPath: Path64 | null = null;
let scratchTree: PolyPath64 | null = null;
const jsFallbackClipper = new ClipperLib.Clipper();
const jsFallbackTree = new ClipperLib.PolyTree();

function ensureScratchBigInt(neededLen: number): BigInt64Array {
  if (neededLen > scratchBigInt.length) {
    let cap = scratchBigInt.length;
    while (cap < neededLen) cap *= 2;
    scratchBigInt = new BigInt64Array(cap);
  }
  return scratchBigInt;
}

function initScratchHandles(M: MainModule): void {
  scratchSubjVec = new M.Paths64();
  scratchClipVec = new M.Paths64();
  scratchPath = new M.Path64();
  scratchTree = new M.PolyPath64();
}

/**
 * Loads and initializes the Clipper2 WASM module once.
 * Browser/Web Worker callers invoke this with no arguments (Vite resolves the `.wasm` asset).
 * Headless Node tests/benchmarks may pass `{ wasmBinary }`.
 */
export function initClipperWasm(options?: ClipperWasmInitOptions): Promise<boolean> {
  if (wasmModule) return Promise.resolve(true);
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const mod = await import('clipper2-wasm/dist/es/clipper2z.js');
      const factory = mod.default;
      const wasmBinary = options?.wasmBinary
        ? options.wasmBinary instanceof ArrayBuffer
          ? options.wasmBinary
          : options.wasmBinary.buffer.slice(
              options.wasmBinary.byteOffset,
              options.wasmBinary.byteOffset + options.wasmBinary.byteLength
            )
        : undefined;
      const M = await factory(wasmBinary ? { wasmBinary: wasmBinary as ArrayBuffer } : undefined);
      wasmModule = M;
      initScratchHandles(M);
      return true;
    } catch (err) {
      if (!hasWarnedInitError) {
        hasWarnedInitError = true;
        console.warn('[clipperWasm] Clipper2 WASM init failed; falling back to clipper-lib.', err);
      }
      initPromise = null;
      return false;
    }
  })();
  return initPromise;
}

export function isClipperWasmReady(): boolean {
  return wasmModule !== null;
}

export function getClipperEngineName(): 'clipper2-wasm' | 'clipper-lib' {
  return wasmModule !== null ? 'clipper2-wasm' : 'clipper-lib';
}

function ringSignedAreaInt(ring: ReadonlyArray<ClipperIntPt>): number {
  const n = ring.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = ring[i];
    const b = ring[(i + 1) % n];
    sum += a.X * b.Y - b.X * a.Y;
  }
  return sum * 0.5;
}

function ensureOrientationInt(ring: ClipperIntPt[], wantCCW: boolean): ClipperIntPt[] {
  const area = ringSignedAreaInt(ring);
  if (wantCCW ? area < 0 : area > 0) ring.reverse();
  return ring;
}

function appendPathToVec(vec: Paths64, sp: Path64, path: ReadonlyArray<ClipperIntPt>): void {
  const n = path.length;
  if (n < 3) return;
  const needed = n * 3;
  const buf = ensureScratchBigInt(needed);
  for (let i = 0, j = 0; i < n; i++, j += 3) {
    const p = path[i];
    buf[j] = BigInt(p.X);
    buf[j + 1] = BigInt(p.Y);
    buf[j + 2] = 0n;
  }
  sp.assign(buf.subarray(0, needed));
  vec.push_back(sp);
}

function fillPathsVec(vec: Paths64, sp: Path64, paths: ReadonlyArray<ReadonlyArray<ClipperIntPt>>): void {
  vec.clear();
  for (let i = 0; i < paths.length; i++) {
    appendPathToVec(vec, sp, paths[i]);
  }
}

function readPath64(p: Path64): ClipperIntPt[] {
  const v = p.view();
  const n = (v.length / 3) | 0;
  const out = new Array<ClipperIntPt>(n);
  for (let i = 0, j = 0; i < n; i++, j += 3) {
    out[i] = { X: Number(v[j]), Y: Number(v[j + 1]) };
  }
  return out;
}

function readPaths64(ps: Paths64): ClipperIntPt[][] {
  const count = ps.size();
  const out = new Array<ClipperIntPt[]>(count);
  let w = 0;
  for (let i = 0; i < count; i++) {
    const p = ps.get(i);
    const v = p.view();
    const n = (v.length / 3) | 0;
    if (n >= 3) {
      const ring = new Array<ClipperIntPt>(n);
      for (let k = 0, j = 0; k < n; k++, j += 3) {
        ring[k] = { X: Number(v[j]), Y: Number(v[j + 1]) };
      }
      out[w++] = ring;
    }
    p.delete();
  }
  out.length = w;
  return out;
}

function collectPolyPath64(
  root: PolyPath64,
  out: ClipperNestedPoly[],
  minOuterArea2: number,
  minHoleArea2: number
): void {
  const stack: PolyPath64[] = [];
  const rootCount = root.count();
  for (let i = 0; i < rootCount; i++) {
    stack.push(root.child(i));
  }
  while (stack.length > 0) {
    const node = stack.pop()!;
    const isHole = node.isHole();
    if (!isHole) {
      const outerArea = Math.abs(node.area());
      if (outerArea >= minOuterArea2) {
        const outerPoly = node.polygon();
        const outer = ensureOrientationInt(readPath64(outerPoly), true);
        outerPoly.delete();

        const holes: ClipperIntPt[][] = [];
        const childCount = node.count();
        for (let i = 0; i < childCount; i++) {
          const hNode = node.child(i);
          const hArea = Math.abs(hNode.area());
          if (hArea >= minHoleArea2) {
            const hPoly = hNode.polygon();
            holes.push(ensureOrientationInt(readPath64(hPoly), false));
            hPoly.delete();
          }
          const grandCount = hNode.count();
          for (let g = 0; g < grandCount; g++) {
            stack.push(hNode.child(g));
          }
        }
        out.push({ outer, holes });
      } else {
        const childCount = node.count();
        for (let i = 0; i < childCount; i++) {
          const hNode = node.child(i);
          const grandCount = hNode.count();
          for (let g = 0; g < grandCount; g++) {
            stack.push(hNode.child(g));
          }
        }
      }
    } else {
      const childCount = node.count();
      for (let i = 0; i < childCount; i++) {
        stack.push(node.child(i));
      }
    }
  }
}

function collectJsPolyTree(
  root: ClipperLib.PolyNode,
  out: ClipperNestedPoly[],
  minOuterArea2: number,
  minHoleArea2: number
): void {
  const stack: ClipperLib.PolyNode[] = root.Childs().slice();
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (!node.IsHole()) {
      const outer = ensureOrientationInt(node.Contour(), true);
      if (ringSignedAreaInt(outer) >= minOuterArea2) {
        const holes: ClipperIntPt[][] = [];
        const childs = node.Childs();
        for (let i = 0; i < childs.length; i++) {
          const hNode = childs[i];
          const hole = ensureOrientationInt(hNode.Contour(), false);
          if (Math.abs(ringSignedAreaInt(hole)) >= minHoleArea2) {
            holes.push(hole);
          }
          const grandChilds = hNode.Childs();
          for (let g = 0; g < grandChilds.length; g++) {
            stack.push(grandChilds[g]);
          }
        }
        out.push({ outer, holes });
      } else {
        const childs = node.Childs();
        for (let i = 0; i < childs.length; i++) {
          const grandChilds = childs[i].Childs();
          for (let g = 0; g < grandChilds.length; g++) {
            stack.push(grandChilds[g]);
          }
        }
      }
    } else {
      const childs = node.Childs();
      for (let i = 0; i < childs.length; i++) stack.push(childs[i]);
    }
  }
}

/** Flat NonZero union returning CCW outers and CW holes. */
export function clipperUnionPaths(paths: ReadonlyArray<ReadonlyArray<ClipperIntPt>>): ClipperIntPt[][] {
  if (paths.length === 0) return [];
  if (wasmModule && scratchSubjVec && scratchPath) {
    fillPathsVec(scratchSubjVec, scratchPath, paths);
    if (scratchSubjVec.size() === 0) return [];
    const sol = wasmModule.UnionSelf64(scratchSubjVec, wasmModule.FillRule.NonZero);
    const out = readPaths64(sol);
    sol.delete();
    return out;
  }
  jsFallbackClipper.Clear();
  jsFallbackClipper.AddPaths(paths as ClipperIntPt[][], ClipperLib.PolyType.ptSubject, true);
  const sol: ClipperIntPt[][] = [];
  jsFallbackClipper.Execute(
    ClipperLib.ClipType.ctUnion,
    sol,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero
  );
  return sol;
}

/** Flat NonZero difference returning CCW outers and CW holes. */
export function clipperDifferencePaths(
  subjects: ReadonlyArray<ReadonlyArray<ClipperIntPt>>,
  clips: ReadonlyArray<ReadonlyArray<ClipperIntPt>>
): ClipperIntPt[][] {
  if (subjects.length === 0) return [];
  if (clips.length === 0) return subjects.map((p) => p.slice());
  if (wasmModule && scratchSubjVec && scratchClipVec && scratchPath) {
    fillPathsVec(scratchSubjVec, scratchPath, subjects);
    if (scratchSubjVec.size() === 0) return [];
    fillPathsVec(scratchClipVec, scratchPath, clips);
    const sol = wasmModule.Difference64(scratchSubjVec, scratchClipVec, wasmModule.FillRule.NonZero);
    const out = readPaths64(sol);
    sol.delete();
    return out;
  }
  jsFallbackClipper.Clear();
  jsFallbackClipper.AddPaths(subjects as ClipperIntPt[][], ClipperLib.PolyType.ptSubject, true);
  jsFallbackClipper.AddPaths(clips as ClipperIntPt[][], ClipperLib.PolyType.ptClip, true);
  const sol: ClipperIntPt[][] = [];
  jsFallbackClipper.Execute(
    ClipperLib.ClipType.ctDifference,
    sol,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero
  );
  return sol;
}

/** NonZero intersection returning nested outer+holes polygons (CCW outer, CW holes). */
export function clipperIntersectPolyTree(
  subjects: ReadonlyArray<ReadonlyArray<ClipperIntPt>>,
  clipPaths: ReadonlyArray<ReadonlyArray<ClipperIntPt>>,
  minOuterArea2 = 0,
  minHoleArea2 = 0
): ClipperNestedPoly[] {
  if (subjects.length === 0 || clipPaths.length === 0) return [];
  const out: ClipperNestedPoly[] = [];
  if (wasmModule && scratchSubjVec && scratchClipVec && scratchPath && scratchTree) {
    fillPathsVec(scratchSubjVec, scratchPath, subjects);
    if (scratchSubjVec.size() === 0) return out;
    fillPathsVec(scratchClipVec, scratchPath, clipPaths);
    if (scratchClipVec.size() === 0) return out;
    scratchTree.clear();
    wasmModule.BooleanOpOut64(
      wasmModule.ClipType.Intersection,
      wasmModule.FillRule.NonZero,
      scratchSubjVec,
      scratchClipVec,
      scratchTree
    );
    collectPolyPath64(scratchTree, out, minOuterArea2, minHoleArea2);
    return out;
  }
  jsFallbackClipper.Clear();
  jsFallbackTree.Clear();
  jsFallbackClipper.AddPaths(subjects as ClipperIntPt[][], ClipperLib.PolyType.ptSubject, true);
  jsFallbackClipper.AddPaths(clipPaths as ClipperIntPt[][], ClipperLib.PolyType.ptClip, true);
  jsFallbackClipper.Execute(
    ClipperLib.ClipType.ctIntersection,
    jsFallbackTree,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero
  );
  collectJsPolyTree(jsFallbackTree, out, minOuterArea2, minHoleArea2);
  return out;
}

/** NonZero difference returning nested outer+holes polygons (CCW outer, CW holes). */
export function clipperDifferencePolyTree(
  subjects: ReadonlyArray<ReadonlyArray<ClipperIntPt>>,
  clips: ReadonlyArray<ReadonlyArray<ClipperIntPt>>,
  minOuterArea2 = 0,
  minHoleArea2 = 0
): ClipperNestedPoly[] {
  if (subjects.length === 0) return [];
  const out: ClipperNestedPoly[] = [];
  if (wasmModule && scratchSubjVec && scratchClipVec && scratchPath && scratchTree) {
    fillPathsVec(scratchSubjVec, scratchPath, subjects);
    if (scratchSubjVec.size() === 0) return out;
    fillPathsVec(scratchClipVec, scratchPath, clips);
    scratchTree.clear();
    wasmModule.BooleanOpOut64(
      wasmModule.ClipType.Difference,
      wasmModule.FillRule.NonZero,
      scratchSubjVec,
      scratchClipVec,
      scratchTree
    );
    collectPolyPath64(scratchTree, out, minOuterArea2, minHoleArea2);
    return out;
  }
  jsFallbackClipper.Clear();
  jsFallbackTree.Clear();
  jsFallbackClipper.AddPaths(subjects as ClipperIntPt[][], ClipperLib.PolyType.ptSubject, true);
  if (clips.length > 0) {
    jsFallbackClipper.AddPaths(clips as ClipperIntPt[][], ClipperLib.PolyType.ptClip, true);
  }
  jsFallbackClipper.Execute(
    ClipperLib.ClipType.ctDifference,
    jsFallbackTree,
    ClipperLib.PolyFillType.pftNonZero,
    ClipperLib.PolyFillType.pftNonZero
  );
  collectJsPolyTree(jsFallbackTree, out, minOuterArea2, minHoleArea2);
  return out;
}

/** Miter closed-polygon offset matching ClipperLib.ClipperOffset(miterLimit, arcTolerance). */
export function clipperInflatePaths(
  paths: ReadonlyArray<ReadonlyArray<ClipperIntPt>>,
  delta: number,
  miterLimit = 1.25,
  arcTolerance = 80
): ClipperIntPt[][] {
  if (paths.length === 0) return [];
  if (wasmModule && scratchSubjVec && scratchPath) {
    fillPathsVec(scratchSubjVec, scratchPath, paths);
    if (scratchSubjVec.size() === 0) return [];
    const sol = wasmModule.InflatePaths64(
      scratchSubjVec,
      delta,
      wasmModule.JoinType.Miter,
      wasmModule.EndType.Polygon,
      miterLimit,
      arcTolerance
    );
    const out = readPaths64(sol);
    sol.delete();
    return out;
  }
  const offset = new ClipperLib.ClipperOffset(miterLimit, arcTolerance);
  offset.AddPaths(paths as ClipperIntPt[][], ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
  const sol: ClipperIntPt[][] = [];
  offset.Execute(sol, delta);
  return sol;
}
