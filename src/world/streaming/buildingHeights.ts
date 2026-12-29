export type BuildingHeightConfidence = 'high' | 'medium' | 'low';

export interface BuildingHeightRoofSegment {
  pitchDegrees: number;
  azimuthDegrees: number;
  groundAreaM2: number;
  surfaceAreaM2: number;
  planeHeightAtCenterM: number;
  heightAboveGroundM: number | null;
}

export interface BuildingHeightBounds {
  south: number;
  west: number;
  north: number;
  east: number;
}

export interface BuildingHeightResult {
  status:
    | 'ok'
    | 'no_coverage'
    | 'api_disabled'
    | 'elevation_only'
    | 'no_api_key'
    | 'quota_exceeded'
    | 'error';
  lat: number;
  lng: number;
  cached?: boolean;
  /** Error or explanatory message in Spanish for non-ok or partial results. */
  message?: string;
  /** Ground elevation in meters above mean sea level (from Elevation API). */
  groundElevationM: number | null;
  groundResolutionM: number | null;
  /** Solar API building insights fields when available. */
  imageryQuality: 'HIGH' | 'MEDIUM' | 'BASE' | null;
  imageryDate: string | null;
  buildingCenter: { lat: number; lng: number } | null;
  boundingBox: BuildingHeightBounds | null;
  roofAreaM2: number | null;
  groundAreaM2: number | null;
  roofSegmentCount: number;
  /** Highest roof plane center elevation (m above EGM96 sea level). */
  maxRoofElevationM: number | null;
  /** Lowest roof plane center elevation (m above EGM96 sea level). */
  minRoofElevationM: number | null;
  /** Area-weighted average roof plane center elevation (m above EGM96 sea level). */
  avgRoofElevationM: number | null;
  /** Estimated building height above ground (max roof - ground elevation). */
  heightAboveGroundM: number | null;
  /** Estimated eave/lower roof height above ground (min roof - ground elevation). */
  eaveHeightAboveGroundM: number | null;
  /** Area-weighted average roof height above ground. */
  avgHeightAboveGroundM: number | null;
  /** Dominant roof slope angle in degrees. */
  primaryPitchDegrees: number | null;
  /** Rough estimated floors assuming ~3.0 m per floor. */
  estimatedFloors: number | null;
  confidence: BuildingHeightConfidence | null;
  segments: BuildingHeightRoofSegment[];
  solarErrorCode?: number;
  solarErrorStatus?: string;
}

export interface RawSolarDate {
  year?: number;
  month?: number;
  day?: number;
}

export interface RawSolarLatLng {
  latitude?: number;
  longitude?: number;
}

export interface RawSolarRoofSegment {
  pitchDegrees?: number;
  azimuthDegrees?: number;
  planeHeightAtCenterMeters?: number;
  stats?: {
    areaMeters2?: number;
    groundAreaMeters2?: number;
  };
}

export interface RawSolarBuildingInsights {
  center?: RawSolarLatLng;
  boundingBox?: {
    sw?: RawSolarLatLng;
    ne?: RawSolarLatLng;
  };
  imageryDate?: RawSolarDate;
  imageryQuality?: 'HIGH' | 'MEDIUM' | 'BASE' | string;
  solarPotential?: {
    wholeRoofStats?: {
      areaMeters2?: number;
      groundAreaMeters2?: number;
    };
    buildingStats?: {
      areaMeters2?: number;
      groundAreaMeters2?: number;
    };
    roofSegmentStats?: RawSolarRoofSegment[];
  };
}

export const TYPICAL_FLOOR_HEIGHT_M = 3.0;
export const DEFAULT_25D_TILT_DEG = 50;

export function validateBuildingHeightCoords(lat: unknown, lng: unknown): { lat: number; lng: number } | null {
  const nLat = typeof lat === 'number' ? lat : Number(lat);
  const nLng = typeof lng === 'number' ? lng : Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng)) return null;
  if (nLat < -90 || nLat > 90 || nLng < -180 || nLng > 180) return null;
  return { lat: nLat, lng: nLng };
}

/** Rounds coordinates to ~1.1 m grid so repeated clicks on the same building share a cache entry. */
export function buildBuildingHeightCacheKey(lat: number, lng: number): string {
  return `${lat.toFixed(5)},${lng.toFixed(5)}`;
}

export function formatSolarImageryDate(date?: RawSolarDate): string | null {
  if (!date || !Number.isFinite(date.year) || !Number.isFinite(date.month) || !Number.isFinite(date.day)) {
    return null;
  }
  const y = String(date.year).padStart(4, '0');
  const m = String(date.month).padStart(2, '0');
  const d = String(date.day).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function normalizeRotationHeading(headingDeg: number): number {
  if (!Number.isFinite(headingDeg)) return 0;
  const mod = headingDeg % 360;
  return mod < 0 ? mod + 360 : mod;
}

/** Clamps vector map tilt smoothly according to zoom level (Google Maps restricts steep tilt at low zooms). */
export function clampVectorTilt(tiltDeg: number, zoom = 17): number {
  if (!Number.isFinite(tiltDeg)) return 0;
  const maxTilt = zoom >= 16 ? 67.5 : zoom >= 14 ? 55 : zoom >= 10 ? 45 : 30;
  return Math.max(0, Math.min(maxTilt, tiltDeg));
}

export function roundToOneDecimal(value: number): number {
  return Math.round(value * 10) / 10;
}

function classifyHeightConfidence(
  imageryQuality: 'HIGH' | 'MEDIUM' | 'BASE' | null,
  heightAboveGroundM: number | null,
  groundResolutionM: number | null
): BuildingHeightConfidence | null {
  if (heightAboveGroundM === null) return null;
  if (heightAboveGroundM < 1.5 || heightAboveGroundM > 320) return 'low';
  if (imageryQuality === 'HIGH' && (groundResolutionM === null || groundResolutionM <= 30)) {
    return 'high';
  }
  return 'medium';
}

/**
 * Converts a Solar API `buildingInsights:findClosest` response and an optional
 * Elevation API ground altitude into a normalized building height report.
 *
 * NOTE: `planeHeightAtCenterMeters` in Solar API is referenced to EGM96 sea level,
 * so subtracting `groundElevationM` estimates height above local ground.
 */
export function parseSolarBuildingHeight(
  lat: number,
  lng: number,
  solar: RawSolarBuildingInsights,
  groundElevationM: number | null,
  groundResolutionM: number | null = null
): BuildingHeightResult {
  const qualityRaw = solar.imageryQuality;
  const imageryQuality: 'HIGH' | 'MEDIUM' | 'BASE' | null =
    qualityRaw === 'HIGH' || qualityRaw === 'MEDIUM' || qualityRaw === 'BASE' ? qualityRaw : null;

  const rawSegments = Array.isArray(solar.solarPotential?.roofSegmentStats)
    ? solar.solarPotential!.roofSegmentStats!
    : [];

  const segments: BuildingHeightRoofSegment[] = [];
  let maxRoofElevationM: number | null = null;
  let minRoofElevationM: number | null = null;
  let weightedSum = 0;
  let totalWeight = 0;
  let primaryPitchDegrees: number | null = null;
  let largestSegmentArea = -1;

  for (let i = 0; i < rawSegments.length; i++) {
    const seg = rawSegments[i];
    const h = seg.planeHeightAtCenterMeters;
    if (typeof h !== 'number' || !Number.isFinite(h)) continue;
    const gArea = typeof seg.stats?.groundAreaMeters2 === 'number' && Number.isFinite(seg.stats.groundAreaMeters2)
      ? Math.max(0, seg.stats.groundAreaMeters2)
      : 0;
    const sArea = typeof seg.stats?.areaMeters2 === 'number' && Number.isFinite(seg.stats.areaMeters2)
      ? Math.max(0, seg.stats.areaMeters2)
      : gArea;
    const pitch = typeof seg.pitchDegrees === 'number' && Number.isFinite(seg.pitchDegrees) ? seg.pitchDegrees : 0;
    const azimuth = typeof seg.azimuthDegrees === 'number' && Number.isFinite(seg.azimuthDegrees) ? seg.azimuthDegrees : 0;

    if (maxRoofElevationM === null || h > maxRoofElevationM) maxRoofElevationM = h;
    if (minRoofElevationM === null || h < minRoofElevationM) minRoofElevationM = h;
    const weight = gArea > 0 ? gArea : sArea > 0 ? sArea : 1;
    weightedSum += h * weight;
    totalWeight += weight;

    if (sArea > largestSegmentArea) {
      largestSegmentArea = sArea;
      primaryPitchDegrees = roundToOneDecimal(pitch);
    }

    segments.push({
      pitchDegrees: roundToOneDecimal(pitch),
      azimuthDegrees: Math.round(normalizeRotationHeading(azimuth)),
      groundAreaM2: roundToOneDecimal(gArea),
      surfaceAreaM2: roundToOneDecimal(sArea),
      planeHeightAtCenterM: roundToOneDecimal(h),
      heightAboveGroundM:
        groundElevationM !== null && Number.isFinite(groundElevationM)
          ? roundToOneDecimal(h - groundElevationM)
          : null,
    });
  }

  segments.sort((a, b) => b.surfaceAreaM2 - a.surfaceAreaM2);

  const avgRoofElevationM = totalWeight > 0 ? weightedSum / totalWeight : null;
  const hasGround = groundElevationM !== null && Number.isFinite(groundElevationM);

  const heightAboveGroundM =
    hasGround && maxRoofElevationM !== null ? roundToOneDecimal(maxRoofElevationM - groundElevationM!) : null;
  const eaveHeightAboveGroundM =
    hasGround && minRoofElevationM !== null ? roundToOneDecimal(minRoofElevationM - groundElevationM!) : null;
  const avgHeightAboveGroundM =
    hasGround && avgRoofElevationM !== null ? roundToOneDecimal(avgRoofElevationM - groundElevationM!) : null;

  const estimatedFloors =
    heightAboveGroundM !== null && heightAboveGroundM >= 1.5
      ? Math.max(1, Math.round(heightAboveGroundM / TYPICAL_FLOOR_HEIGHT_M))
      : null;

  const wholeRoof = solar.solarPotential?.wholeRoofStats;
  const buildingStats = solar.solarPotential?.buildingStats;
  const roofAreaM2 =
    typeof wholeRoof?.areaMeters2 === 'number' && Number.isFinite(wholeRoof.areaMeters2)
      ? roundToOneDecimal(wholeRoof.areaMeters2)
      : null;
  const groundAreaM2 =
    typeof buildingStats?.groundAreaMeters2 === 'number' && Number.isFinite(buildingStats.groundAreaMeters2)
      ? roundToOneDecimal(buildingStats.groundAreaMeters2)
      : typeof wholeRoof?.groundAreaMeters2 === 'number' && Number.isFinite(wholeRoof.groundAreaMeters2)
        ? roundToOneDecimal(wholeRoof.groundAreaMeters2)
        : null;

  const sw = solar.boundingBox?.sw;
  const ne = solar.boundingBox?.ne;
  const boundingBox: BuildingHeightBounds | null =
    sw &&
    ne &&
    typeof sw.latitude === 'number' &&
    typeof sw.longitude === 'number' &&
    typeof ne.latitude === 'number' &&
    typeof ne.longitude === 'number'
      ? {
          south: sw.latitude,
          west: sw.longitude,
          north: ne.latitude,
          east: ne.longitude,
        }
      : null;

  const centerLat = solar.center?.latitude;
  const centerLng = solar.center?.longitude;
  const buildingCenter =
    typeof centerLat === 'number' &&
    Number.isFinite(centerLat) &&
    typeof centerLng === 'number' &&
    Number.isFinite(centerLng)
      ? { lat: centerLat, lng: centerLng }
      : null;

  const confidence = classifyHeightConfidence(imageryQuality, heightAboveGroundM, groundResolutionM);

  let message: string | undefined;
  if (heightAboveGroundM !== null && heightAboveGroundM < 1.5) {
    message =
      'Diferencia baja respecto al terreno base; en laderas empinadas el modelo digital de suelo (SRTM) puede diferir unos metros del techo real.';
  } else if (heightAboveGroundM === null && maxRoofElevationM !== null) {
    message = 'Se obtuvo la cota del techo (m s.n.m.), pero no la cota base del terreno para restar la altura.';
  }

  return {
    status: maxRoofElevationM !== null ? 'ok' : 'no_coverage',
    lat,
    lng,
    message,
    groundElevationM: hasGround ? roundToOneDecimal(groundElevationM!) : null,
    groundResolutionM:
      groundResolutionM !== null && Number.isFinite(groundResolutionM)
        ? roundToOneDecimal(groundResolutionM)
        : null,
    imageryQuality,
    imageryDate: formatSolarImageryDate(solar.imageryDate),
    buildingCenter,
    boundingBox,
    roofAreaM2,
    groundAreaM2,
    roofSegmentCount: segments.length,
    maxRoofElevationM: maxRoofElevationM !== null ? roundToOneDecimal(maxRoofElevationM) : null,
    minRoofElevationM: minRoofElevationM !== null ? roundToOneDecimal(minRoofElevationM) : null,
    avgRoofElevationM: avgRoofElevationM !== null ? roundToOneDecimal(avgRoofElevationM) : null,
    heightAboveGroundM,
    eaveHeightAboveGroundM,
    avgHeightAboveGroundM,
    primaryPitchDegrees,
    estimatedFloors,
    confidence,
    segments: segments.slice(0, 6),
  };
}

/**
 * Formats a concise comparison string between Google's estimated building height
 * and the current OSM building height stored in the 3D world tile.
 */
export function formatHeightComparison(
  googleHeightM: number | null,
  osmHeightM: number | undefined,
  osmFloors?: number
): string | null {
  if (googleHeightM === null || !Number.isFinite(googleHeightM)) return null;
  if (typeof osmHeightM !== 'number' || !Number.isFinite(osmHeightM) || osmHeightM <= 0) {
    return null;
  }
  const delta = roundToOneDecimal(googleHeightM - osmHeightM);
  const absDelta = Math.abs(delta);
  const floorPart = osmFloors && osmFloors > 0 ? ` (${osmFloors}p)` : '';
  if (absDelta <= 0.75) {
    return `Coincide con el modelo 3D actual: ${roundToOneDecimal(osmHeightM)} m${floorPart}`;
  }
  const sign = delta > 0 ? '+' : '';
  return `Vs modelo 3D (${roundToOneDecimal(osmHeightM)} m${floorPart}): ${sign}${delta} m`;
}
