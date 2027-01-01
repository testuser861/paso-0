import type { TileStreamer } from './TileStreamer';

export interface RegionOrderEntry {
  id: string;
  nombre: string;
  horneada: unknown | null;
}

export interface PlayableAreaEvaluation {
  /** True if (x, z) falls inside a baked tile in manifest. */
  isInside: boolean;
  /** True if the tile under (x, z) has both JSON and height grid loaded in memory. */
  tileReady: boolean;
  /** True if the player must be frozen in place so they never fall into the void. */
  shouldFreezePlayer: boolean;
  /** Localized warning/status banner text, or null when playable and ready. */
  warningText: string | null;
  /** Name of the next unbaked region from regions.json, if known. */
  nextRegionName: string | null;
}

/**
 * Returns the display name of the next unbaked region in regions.json order.
 */
export function findNextUnbakedRegionName(
  regions: ReadonlyArray<RegionOrderEntry> | undefined,
  bakedRegionIds?: ReadonlySet<string>
): string | null {
  if (!regions) return null;
  for (let i = 0; i < regions.length; i++) {
    const r = regions[i];
    const isBaked = bakedRegionIds ? bakedRegionIds.has(r.id) : r.horneada !== null && r.horneada !== undefined;
    if (!isBaked) return r.nombre;
  }
  return null;
}

/**
 * Evaluates whether (x, z) is playable and ready.
 * - Unloaded baked tile -> freezes player + "Cargando zona…"
 * - Outside baked union -> "Zona aún no disponible" (+ "Próximamente: <nombre>" when available)
 */
export function evaluatePlayableArea(
  streamer: Pick<TileStreamer, 'isInsidePlayableArea' | 'isPositionReady' | 'getManifest'>,
  x: number,
  z: number,
  regions?: ReadonlyArray<RegionOrderEntry>
): PlayableAreaEvaluation {
  const manifest = streamer.getManifest();
  if (!manifest) {
    return {
      isInside: true,
      tileReady: false,
      shouldFreezePlayer: true,
      warningText: 'Cargando zona…',
      nextRegionName: findNextUnbakedRegionName(regions),
    };
  }
  const bakedIds = new Set(manifest.regions.map((r) => r.id));
  const nextRegionName = findNextUnbakedRegionName(regions, bakedIds);

  const isInside = streamer.isInsidePlayableArea(x, z);
  if (!isInside) {
    const warningText = nextRegionName
      ? `Zona aún no disponible · Próximamente: ${nextRegionName}`
      : 'Zona aún no disponible';
    return {
      isInside: false,
      tileReady: false,
      shouldFreezePlayer: false,
      warningText,
      nextRegionName,
    };
  }

  const tileReady = streamer.isPositionReady(x, z);
  if (!tileReady) {
    return {
      isInside: true,
      tileReady: false,
      shouldFreezePlayer: true,
      warningText: 'Cargando zona…',
      nextRegionName,
    };
  }

  return {
    isInside: true,
    tileReady: true,
    shouldFreezePlayer: false,
    warningText: null,
    nextRegionName,
  };
}

export interface BarrierClampResult {
  x: number;
  z: number;
  blocked: boolean;
}

/**
 * Smooth invisible sliding barrier keeping an entity inside the union of baked tiles.
 * Allows sliding along X or Z when pushing diagonally against a boundary edge.
 */
export function clampToPlayableArea(
  streamer: Pick<TileStreamer, 'isInsidePlayableArea'>,
  prevX: number,
  prevZ: number,
  nextX: number,
  nextZ: number,
  out?: BarrierClampResult
): BarrierClampResult {
  const target = out ?? { x: nextX, z: nextZ, blocked: false };

  if (streamer.isInsidePlayableArea(nextX, nextZ)) {
    target.x = nextX;
    target.z = nextZ;
    target.blocked = false;
    return target;
  }

  // Try sliding along X only, then Z only
  if (streamer.isInsidePlayableArea(nextX, prevZ)) {
    target.x = nextX;
    target.z = prevZ;
    target.blocked = true;
    return target;
  }
  if (streamer.isInsidePlayableArea(prevX, nextZ)) {
    target.x = prevX;
    target.z = nextZ;
    target.blocked = true;
    return target;
  }

  target.x = prevX;
  target.z = prevZ;
  target.blocked = true;
  return target;
}

export interface MountainCordilleraBoundsXZ {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  maxFlightGameY: number;
}

/**
 * Computes the outer mountain crest limits (world XZ meters + max flight gameY below
 * the cordillera peaks) from the loaded manifest and procedural mountain ring size.
 */
export function getMountainCordilleraBoundsXZ(
  manifest: {
    gridOriginXZ: { minX: number; minZ: number };
    cols: number;
    rows: number;
    tileSize: number;
    heightBase: number;
  },
  extendTiles = 3,
  maxFlightAltitudeMasl = 3750
): MountainCordilleraBoundsXZ {
  const padM = extendTiles * manifest.tileSize;
  return {
    minX: manifest.gridOriginXZ.minX - padM,
    maxX: manifest.gridOriginXZ.minX + manifest.cols * manifest.tileSize + padM,
    minZ: manifest.gridOriginXZ.minZ - padM,
    maxZ: manifest.gridOriginXZ.minZ + manifest.rows * manifest.tileSize + padM,
    maxFlightGameY: Math.max(1200, maxFlightAltitudeMasl - manifest.heightBase),
  };
}

/**
 * Clamps any entity (car, pedestrian, aircraft, or noclip fly camera) inside the
 * natural surrounding cordillera mountain crest horizontally and below its ceiling.
 */
export function clampToMountainCordillera(
  bounds: MountainCordilleraBoundsXZ,
  x: number,
  z: number,
  gameY: number
): { x: number; z: number; gameY: number; blocked: boolean } {
  const cx = x < bounds.minX ? bounds.minX : x > bounds.maxX ? bounds.maxX : x;
  const cz = z < bounds.minZ ? bounds.minZ : z > bounds.maxZ ? bounds.maxZ : z;
  const cy = gameY > bounds.maxFlightGameY ? bounds.maxFlightGameY : gameY;
  return {
    x: cx,
    z: cz,
    gameY: cy,
    blocked: cx !== x || cz !== z || cy !== gameY,
  };
}

