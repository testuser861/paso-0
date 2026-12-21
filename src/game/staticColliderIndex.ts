import type { StaticCollider } from './types';

export const DEFAULT_COLLIDER_CELL_SIZE = 32;

const KEY_OFFSET = 32768;
const KEY_STRIDE = 65536;

function colliderCellKey(cx: number, cz: number): number {
  return (cx + KEY_OFFSET) * KEY_STRIDE + (cz + KEY_OFFSET);
}

interface TileRecord {
  entryIds: number[];
  cellKeysByEntry: number[][];
}

/**
 * Spatial hash grid (default 32m cells) supporting dynamic per-tile insertion and removal
 * with zero-allocation queries into a caller-supplied output array.
 */
export class StaticColliderIndex {
  readonly cellSize: number;
  private readonly invCellSize: number;
  private readonly grid = new Map<number, number[]>();
  private readonly tiles = new Map<string, TileRecord>();
  private readonly entries: Array<StaticCollider | null> = [];
  private readonly freeIds: number[] = [];
  private entryStamps: Uint32Array = new Uint32Array(256);
  private queryStamp = 0;
  private activeCount = 0;

  constructor(cellSize: number = DEFAULT_COLLIDER_CELL_SIZE) {
    this.cellSize = cellSize;
    this.invCellSize = 1 / cellSize;
  }

  get size(): number {
    return this.activeCount;
  }

  get tileCount(): number {
    return this.tiles.size;
  }

  hasTile(tileId: string): boolean {
    return this.tiles.has(tileId);
  }

  private allocEntry(col: StaticCollider): number {
    let id: number;
    if (this.freeIds.length > 0) {
      id = this.freeIds.pop()!;
      this.entries[id] = col;
    } else {
      id = this.entries.length;
      this.entries.push(col);
      if (id >= this.entryStamps.length) {
        const next = new Uint32Array(this.entryStamps.length * 2);
        next.set(this.entryStamps);
        this.entryStamps = next;
      }
    }
    this.entryStamps[id] = 0;
    this.activeCount++;
    return id;
  }

  /**
   * Inserts all static colliders belonging to `tileId`. If `tileId` is already present,
   * its previous entries are cleanly removed first (idempotent replace).
   */
  insertTile(tileId: string, colliders: ReadonlyArray<StaticCollider>): void {
    if (this.tiles.has(tileId)) {
      this.removeTile(tileId);
    }

    const entryIds: number[] = [];
    const cellKeysByEntry: number[][] = [];

    for (let i = 0; i < colliders.length; i++) {
      const col = colliders[i];
      const id = this.allocEntry(col);
      const rx = col.kind === 'box' ? col.halfW : col.radius;
      const rz = col.kind === 'box' ? col.halfD : col.radius;
      const minCx = Math.floor((col.x - rx) * this.invCellSize);
      const maxCx = Math.floor((col.x + rx) * this.invCellSize);
      const minCz = Math.floor((col.z - rz) * this.invCellSize);
      const maxCz = Math.floor((col.z + rz) * this.invCellSize);

      const keys: number[] = [];
      for (let cx = minCx; cx <= maxCx; cx++) {
        for (let cz = minCz; cz <= maxCz; cz++) {
          const key = colliderCellKey(cx, cz);
          let bucket = this.grid.get(key);
          if (!bucket) {
            bucket = [];
            this.grid.set(key, bucket);
          }
          bucket.push(id);
          keys.push(key);
        }
      }

      entryIds.push(id);
      cellKeysByEntry.push(keys);
    }

    this.tiles.set(tileId, { entryIds, cellKeysByEntry });
  }

  /**
   * Removes all static colliders previously inserted under `tileId`.
   * Empty grid buckets are deleted so memory returns to baseline.
   */
  removeTile(tileId: string): boolean {
    const rec = this.tiles.get(tileId);
    if (!rec) return false;

    for (let i = 0; i < rec.entryIds.length; i++) {
      const id = rec.entryIds[i];
      const keys = rec.cellKeysByEntry[i];
      for (let k = 0; k < keys.length; k++) {
        const key = keys[k];
        const bucket = this.grid.get(key);
        if (!bucket) continue;
        const idx = bucket.indexOf(id);
        if (idx !== -1) {
          const last = bucket.length - 1;
          if (idx !== last) {
            bucket[idx] = bucket[last];
          }
          bucket.pop();
          if (bucket.length === 0) {
            this.grid.delete(key);
          }
        }
      }
      this.entries[id] = null;
      this.entryStamps[id] = 0;
      this.freeIds.push(id);
      this.activeCount--;
    }

    this.tiles.delete(tileId);
    return true;
  }

  /**
   * Writes every unique static collider overlapping the square [x - r, x + r] x [z - r, z + r]
   * into `out` (reusing `out` with zero allocations) and returns `out`.
   */
  queryNear(x: number, z: number, r: number, out: StaticCollider[]): StaticCollider[] {
    out.length = 0;
    const minCx = Math.floor((x - r) * this.invCellSize);
    const maxCx = Math.floor((x + r) * this.invCellSize);
    const minCz = Math.floor((z - r) * this.invCellSize);
    const maxCz = Math.floor((z + r) * this.invCellSize);

    if (minCx === maxCx && minCz === maxCz) {
      const bucket = this.grid.get(colliderCellKey(minCx, minCz));
      if (!bucket) return out;
      for (let i = 0; i < bucket.length; i++) {
        const col = this.entries[bucket[i]];
        if (col !== null) out.push(col);
      }
      return out;
    }

    this.queryStamp++;
    if (this.queryStamp === 0xffffffff) {
      this.entryStamps.fill(0);
      this.queryStamp = 1;
    }
    const stamp = this.queryStamp;

    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) {
        const bucket = this.grid.get(colliderCellKey(cx, cz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const id = bucket[i];
          if (this.entryStamps[id] !== stamp) {
            this.entryStamps[id] = stamp;
            const col = this.entries[id];
            if (col !== null) out.push(col);
          }
        }
      }
    }

    return out;
  }

  getAllColliders(): StaticCollider[] {
    const out: StaticCollider[] = [];
    for (let i = 0; i < this.entries.length; i++) {
      const col = this.entries[i];
      if (col !== null) out.push(col);
    }
    return out;
  }

  clear(): void {
    this.grid.clear();
    this.tiles.clear();
    this.entries.length = 0;
    this.freeIds.length = 0;
    this.entryStamps.fill(0);
    this.queryStamp = 0;
    this.activeCount = 0;
  }
}
