import assert from 'node:assert/strict';
import test from 'node:test';
import { computeSolarLightingState } from './solarLighting';
import type { WeatherState, WeatherType } from './types';
import {
  buildVoxelCloudMesh,
  computeCloudColumnBaseLayer,
  computeValleCloudBaseAltitudeMASL,
  computeValleCloudBaseAltitudeY,
  computeVoxelCloudLightingWeights,
  computeVoxelCloudWeatherParams,
  createVoxelCloudMeshBuffers,
  createVoxelCloudSpawnSeed,
  evaluateCloudVoxelDensity,
  evaluateCloudVoxelDensityAtWorld,
  VALLE_CLOUD_BASE_MASL,
  VALLE_CLOUD_DEFAULT_HEIGHT_BASE_M,
  VALLE_CLOUD_HORIZON_CELL_XZ,
  VALLE_CLOUD_HORIZON_GRID_SIZE,
  VALLE_CLOUD_HORIZON_INNER_SKIP_M,
  VALLE_CLOUD_HORIZON_MAX_QUADS,
  VALLE_CLOUD_MAX_MASL,
  VALLE_CLOUD_MIN_MASL,
  VALLE_CLOUD_WORLD_SCALE,
  VOXEL_CLOUD_CELL_XZ,
  VOXEL_CLOUD_CELL_Y,
  VOXEL_CLOUD_FAR_CELL_XZ,
  VOXEL_CLOUD_FAR_GRID_SIZE,
  VOXEL_CLOUD_FAR_INNER_SKIP_M,
  VOXEL_CLOUD_FAR_MAX_QUADS,
  VOXEL_CLOUD_MAX_QUADS,
  VOXEL_CLOUD_MIN_ALTITUDE_M,
} from './voxelClouds';

function makeWeather(current: WeatherType, next: WeatherType = current, blend = 1): WeatherState {
  return {
    current,
    next,
    blend,
    cycleTimer: 120,
    lightningFlash: 0,
    nextLightningDelay: 6,
  };
}

test('computeVoxelCloudWeatherParams scales shape, altitude, thickness, and speed by weather', () => {
  const clear = computeVoxelCloudWeatherParams(makeWeather('clear'));
  const fog = computeVoxelCloudWeatherParams(makeWeather('fog'));
  const rain = computeVoxelCloudWeatherParams(makeWeather('rain'));
  const storm = computeVoxelCloudWeatherParams(makeWeather('storm'));
  const night = computeVoxelCloudWeatherParams(makeWeather('night'), 1, 0);

  // Storm cumulonimbus are tallest, widest, lowest, fastest, and have the strongest anvil flare
  assert.ok(storm.maxLayers > rain.maxLayers && rain.maxLayers > fog.maxLayers);
  assert.ok(storm.coverage > rain.coverage && rain.coverage > clear.coverage);
  assert.ok(storm.anvilSpread > clear.anvilSpread && storm.anvilSpread > fog.anvilSpread);
  assert.ok(storm.baseAltitudeM < clear.baseAltitudeM && clear.baseAltitudeM < night.baseAltitudeM);
  assert.ok(storm.windSpeedX > rain.windSpeedX && rain.windSpeedX > clear.windSpeedX);
  assert.ok(storm.lightningScatter > 0.9 && clear.lightningScatter === 0);

  // Fog forms flat low mountain stratus decks
  assert.ok(fog.maxLayers <= 2);
  assert.ok(fog.baseAltitudeM < clear.baseAltitudeM);
  assert.ok(fog.windSpeedX < clear.windSpeedX);

  // Blend smoothly interpolates morphology between clear and storm
  const mid = computeVoxelCloudWeatherParams(makeWeather('clear', 'storm', 0.5));
  assert.ok(mid.coverage > clear.coverage && mid.coverage < storm.coverage);
  assert.ok(mid.baseAltitudeM < clear.baseAltitudeM && mid.baseAltitudeM > storm.baseAltitudeM);
  assert.ok(mid.morphRate > clear.morphRate && mid.morphRate < storm.morphRate);
});

test('evaluateCloudVoxelDensity evolves cloud silhouettes over morphTime and respects layer bounds', () => {
  const params = computeVoxelCloudWeatherParams(makeWeather('clear'));
  assert.equal(evaluateCloudVoxelDensity(0, -1, 0, params, 0), 0);
  assert.equal(evaluateCloudVoxelDensity(0, params.maxLayers, 0, params, 0), 0);

  let changedCount = 0;
  for (let x = -6; x <= 6; x++) {
    for (let z = -6; z <= 6; z++) {
      const d0 = evaluateCloudVoxelDensity(x, 1, z, params, 0);
      const d1 = evaluateCloudVoxelDensity(x, 1, z, params, 3.5);
      assert.ok(d0 >= 0 && d0 <= 1);
      assert.ok(d1 >= 0 && d1 <= 1);
      if (Math.abs(d1 - d0) > 0.02) changedCount++;
    }
  }
  assert.ok(changedCount > 20, `expected cloud densities to morph over time, changed=${changedCount}`);
});

test('buildVoxelCloudMesh emits watertight smooth Surface Nets mesh with shared vertices, outward winding, and rounded normals', () => {
  const buffers = createVoxelCloudMeshBuffers(VOXEL_CLOUD_MAX_QUADS);
  const clear = computeVoxelCloudWeatherParams(makeWeather('clear'));
  const storm = computeVoxelCloudWeatherParams(makeWeather('storm'));

  buildVoxelCloudMesh(
    {
      anchorCellX: 0,
      anchorCellZ: 0,
      params: clear,
      morphTime: 0,
      sunDirX: 0.6,
      sunDirY: 0.7,
      sunDirZ: 0.3,
    },
    buffers
  );
  const clearQuads = buffers.quadCount;
  assert.ok(clearQuads > 200 && clearQuads <= VOXEL_CLOUD_MAX_QUADS, `clear quads=${clearQuads}`);
  // Surface Nets must share vertices across adjacent quads (dramatically fewer than quadCount * 4)
  assert.ok(
    buffers.vertexCount > 100 && buffers.vertexCount < clearQuads * 4,
    `expected shared smooth vertices, verts=${buffers.vertexCount}, unshared=${clearQuads * 4}`
  );
  assert.equal(buffers.indexCount, clearQuads * 6);

  let nonAxisAlignedNormals = 0;
  for (let i = 0; i < buffers.vertexCount; i++) {
    const h01 = buffers.cloudData[i * 4 + 0];
    const ao = buffers.cloudData[i * 4 + 1];
    const tr = buffers.cloudData[i * 4 + 2];
    const sf = buffers.cloudData[i * 4 + 3];
    assert.ok(h01 >= 0 && h01 <= 1, `bad height01 ${h01}`);
    assert.ok(ao >= 0.60 && ao <= 1.0, `bad cavityAo ${ao}`);
    assert.ok(tr >= 0.20 && tr <= 1.0, `bad transmittance ${tr}`);
    assert.ok(sf >= 0 && sf <= 1.0, `bad softness ${sf}`);

    const nx = buffers.normals[i * 3 + 0];
    const ny = buffers.normals[i * 3 + 1];
    const nz = buffers.normals[i * 3 + 2];
    const len = Math.hypot(nx, ny, nz);
    assert.ok(Math.abs(len - 1) < 1e-3, `normal not unit length: ${len}`);
    const maxComp = Math.max(Math.abs(nx), Math.abs(ny), Math.abs(nz));
    if (maxComp < 0.96) nonAxisAlignedNormals++;
  }
  assert.ok(
    nonAxisAlignedNormals > buffers.vertexCount * 0.45,
    `expected smooth rounded normals, diagonal=${nonAxisAlignedNormals}/${buffers.vertexCount}`
  );

  // Verify triangle winding agrees with outward gradient normals
  let windingAgree = 0;
  let windingTotal = 0;
  for (let q = 0; q < clearQuads; q++) {
    const i0 = buffers.indices[q * 6 + 0];
    const i1 = buffers.indices[q * 6 + 1];
    const i2 = buffers.indices[q * 6 + 2];
    const ax = buffers.positions[i1 * 3 + 0] - buffers.positions[i0 * 3 + 0];
    const ay = buffers.positions[i1 * 3 + 1] - buffers.positions[i0 * 3 + 1];
    const az = buffers.positions[i1 * 3 + 2] - buffers.positions[i0 * 3 + 2];
    const bx = buffers.positions[i2 * 3 + 0] - buffers.positions[i0 * 3 + 0];
    const by = buffers.positions[i2 * 3 + 1] - buffers.positions[i0 * 3 + 1];
    const bz = buffers.positions[i2 * 3 + 2] - buffers.positions[i0 * 3 + 2];
    const fx = ay * bz - az * by;
    const fy = az * bx - ax * bz;
    const fz = ax * by - ay * bx;
    const flen = Math.hypot(fx, fy, fz);
    if (flen < 1e-4) continue;
    const nAvgX =
      buffers.normals[i0 * 3 + 0] + buffers.normals[i1 * 3 + 0] + buffers.normals[i2 * 3 + 0];
    const nAvgY =
      buffers.normals[i0 * 3 + 1] + buffers.normals[i1 * 3 + 1] + buffers.normals[i2 * 3 + 1];
    const nAvgZ =
      buffers.normals[i0 * 3 + 2] + buffers.normals[i1 * 3 + 2] + buffers.normals[i2 * 3 + 2];
    if (fx * nAvgX + fy * nAvgY + fz * nAvgZ > 0) windingAgree++;
    windingTotal++;
  }
  assert.ok(
    windingTotal > 0 && windingAgree / windingTotal > 0.92,
    `expected outward CCW winding to match gradient normals, agreed=${windingAgree}/${windingTotal}`
  );

  // Storm produces a significantly larger smooth cloud mass
  buildVoxelCloudMesh(
    {
      anchorCellX: 0,
      anchorCellZ: 0,
      params: storm,
      morphTime: 0,
      sunDirX: 0.6,
      sunDirY: 0.7,
      sunDirZ: 0.3,
    },
    buffers
  );
  assert.ok(buffers.solidVoxelCount > 0);
  assert.ok(buffers.quadCount > clearQuads, `expected storm (${buffers.quadCount}) > clear (${clearQuads})`);
  assert.ok(buffers.quadCount <= VOXEL_CLOUD_MAX_QUADS);
});

test('buildVoxelCloudMesh shifts lattice cleanly by exact cell step and responds to live sun direction', () => {
  const bufA = createVoxelCloudMeshBuffers(VOXEL_CLOUD_MAX_QUADS);
  const bufB = createVoxelCloudMeshBuffers(VOXEL_CLOUD_MAX_QUADS);
  const params = computeVoxelCloudWeatherParams(makeWeather('rain'));

  buildVoxelCloudMesh(
    {
      anchorCellX: 10,
      anchorCellZ: -4,
      params,
      morphTime: 1.2,
      sunDirX: 0.9,
      sunDirY: 0.35,
      sunDirZ: 0.1,
    },
    bufA
  );
  buildVoxelCloudMesh(
    {
      anchorCellX: 11,
      anchorCellZ: -4,
      params,
      morphTime: 1.2,
      sunDirX: 0.9,
      sunDirY: 0.35,
      sunDirZ: 0.1,
    },
    bufB
  );

  // Every surviving indexed vertex inside the un-faded interior core shifts identically with the world lattice
  const worldKey = (b: typeof bufA, q: number) => {
    const vi = b.indices[q * 6 + 0];
    const lx = b.positions[vi * 3 + 0] / VOXEL_CLOUD_CELL_XZ;
    const lz = b.positions[vi * 3 + 2] / VOXEL_CLOUD_CELL_XZ;
    if (Math.hypot(lx, lz) > 10.5) return null; // skip outer radial perimeter fade ring
    const wx = Math.round((b.positions[vi * 3 + 0] + b.anchorCellX * VOXEL_CLOUD_CELL_XZ) * 10);
    const wy = Math.round(b.positions[vi * 3 + 1] * 10);
    const wz = Math.round((b.positions[vi * 3 + 2] + b.anchorCellZ * VOXEL_CLOUD_CELL_XZ) * 10);
    const nx = Math.round(b.normals[vi * 3 + 0] * 10);
    const ny = Math.round(b.normals[vi * 3 + 1] * 10);
    const nz = Math.round(b.normals[vi * 3 + 2] * 10);
    return `${wx},${wy},${wz},${nx},${ny},${nz}`;
  };
  const setA = new Set<string>();
  let coreTotalA = 0;
  for (let q = 0; q < bufA.quadCount; q++) {
    const k = worldKey(bufA, q);
    if (k !== null) {
      setA.add(k);
      coreTotalA++;
    }
  }
  let matched = 0;
  for (let q = 0; q < bufB.quadCount; q++) {
    const k = worldKey(bufB, q);
    if (k !== null && setA.has(k)) matched++;
  }
  assert.ok(
    coreTotalA > 200 && matched > coreTotalA * 0.90,
    `expected exact interior world-lattice stability, matched=${matched}/${coreTotalA}`
  );

  // Flipping the sun from East (+X) to West (-X) must change sun transmittance shading
  buildVoxelCloudMesh(
    {
      anchorCellX: 10,
      anchorCellZ: -4,
      params,
      morphTime: 1.2,
      sunDirX: -0.9,
      sunDirY: 0.35,
      sunDirZ: 0.1,
    },
    bufB
  );
  let trDiffSum = 0;
  const n = Math.min(bufA.vertexCount, bufB.vertexCount);
  for (let i = 0; i < n; i++) {
    trDiffSum += Math.abs(bufA.cloudData[i * 4 + 2] - bufB.cloudData[i * 4 + 2]);
  }
  assert.ok(trDiffSum > 1.0, `expected sun transmittance to react to sun direction, diff=${trDiffSum}`);
});

test('clouds vary in altitude across the sky while staying strictly above VOXEL_CLOUD_MIN_ALTITUDE_M', () => {
  const kinds: WeatherType[] = ['clear', 'fog', 'rain', 'storm', 'night'];
  for (const kind of kinds) {
    const p = computeVoxelCloudWeatherParams(makeWeather(kind));
    assert.ok(
      p.baseAltitudeM >= VOXEL_CLOUD_MIN_ALTITUDE_M,
      `${kind} baseAltitudeM ${p.baseAltitudeM} dipped below floor ${VOXEL_CLOUD_MIN_ALTITUDE_M}`
    );
  }

  const clear = computeVoxelCloudWeatherParams(makeWeather('clear'));
  const distinctBaseLayers = new Set<number>();
  for (let x = -30; x <= 30; x += 4) {
    for (let z = -30; z <= 30; z += 4) {
      const ly = computeCloudColumnBaseLayer(x, z, clear, 0);
      distinctBaseLayers.add(ly);
      assert.ok(ly >= 0 && ly <= clear.altitudeLiftLayers);
      assert.ok(clear.baseAltitudeM + ly * VOXEL_CLOUD_CELL_Y >= VOXEL_CLOUD_MIN_ALTITUDE_M);
    }
  }
  assert.ok(
    distinctBaseLayers.size >= 3,
    `expected clear clouds to span >=3 distinct altitude bands, got ${distinctBaseLayers.size}`
  );
  // Confirm emitted mesh vertices never fall below the safe floor
  const buffers = createVoxelCloudMeshBuffers(VOXEL_CLOUD_MAX_QUADS);
  buildVoxelCloudMesh(
    {
      anchorCellX: 0,
      anchorCellZ: 0,
      params: clear,
      morphTime: 0,
      sunDirX: 0.5,
      sunDirY: 0.7,
      sunDirZ: 0.3,
    },
    buffers
  );
  let minLocalY = Infinity;
  let maxLocalY = -Infinity;
  for (let i = 0; i < buffers.vertexCount; i++) {
    const y = buffers.positions[i * 3 + 1];
    if (y < minLocalY) minLocalY = y;
    if (y > maxLocalY) maxLocalY = y;
    assert.ok(clear.baseAltitudeM + y >= VOXEL_CLOUD_MIN_ALTITUDE_M - 1e-6);
  }
  assert.ok(maxLocalY - minLocalY >= VOXEL_CLOUD_CELL_Y * 3, 'clouds should span varied vertical heights');
});

test('randomized spawn seeds produce distinct cloud shapes, quantities, and altitude bands above the safe floor', () => {
  const makeRng = (initial: number) => {
    let s = initial >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  };

  const seedA = createVoxelCloudSpawnSeed(makeRng(12345));
  const seedB = createVoxelCloudSpawnSeed(makeRng(987654));
  const weather = makeWeather('clear');

  const paramsA = computeVoxelCloudWeatherParams(weather, 0, 0, seedA);
  const paramsB = computeVoxelCloudWeatherParams(weather, 0, 0, seedB);
  assert.ok(paramsA.baseAltitudeM >= VOXEL_CLOUD_MIN_ALTITUDE_M);
  assert.ok(paramsB.baseAltitudeM >= VOXEL_CLOUD_MIN_ALTITUDE_M);
  assert.notEqual(paramsA.coverage, paramsB.coverage);
  assert.notEqual(paramsA.macroFreq, paramsB.macroFreq);

  // Even extreme storm bias must stay ominously dense and above minimum altitude floor
  const lowBiasSeed = { ...seedA, coverageBias: -0.5, altitudeShiftM: -50 };
  const stormLow = computeVoxelCloudWeatherParams(makeWeather('storm'), 0, 0, lowBiasSeed);
  assert.ok(stormLow.coverage >= 0.72, `expected storm min coverage >= 0.72, got ${stormLow.coverage}`);
  assert.ok(stormLow.baseAltitudeM >= VOXEL_CLOUD_MIN_ALTITUDE_M);

  const bufA = createVoxelCloudMeshBuffers(VOXEL_CLOUD_MAX_QUADS);
  const bufB = createVoxelCloudMeshBuffers(VOXEL_CLOUD_MAX_QUADS);
  buildVoxelCloudMesh(
    {
      anchorCellX: 0,
      anchorCellZ: 0,
      params: paramsA,
      morphTime: 0,
      sunDirX: 0.5,
      sunDirY: 0.7,
      sunDirZ: 0.3,
      seed: seedA,
    },
    bufA
  );
  buildVoxelCloudMesh(
    {
      anchorCellX: 0,
      anchorCellZ: 0,
      params: paramsB,
      morphTime: 0,
      sunDirX: 0.5,
      sunDirY: 0.7,
      sunDirZ: 0.3,
      seed: seedB,
    },
    bufB
  );
  assert.ok(bufA.solidVoxelCount > 0 && bufB.solidVoxelCount > 0);
  assert.notEqual(bufA.solidVoxelCount, bufB.solidVoxelCount);
  assert.notEqual(bufA.quadCount, bufB.quadCount);

  // Confirm world-lattice stability still holds identically under a randomized seed
  buildVoxelCloudMesh(
    {
      anchorCellX: 1,
      anchorCellZ: 0,
      params: paramsA,
      morphTime: 0,
      sunDirX: 0.5,
      sunDirY: 0.7,
      sunDirZ: 0.3,
      seed: seedA,
    },
    bufB
  );
  const key = (b: typeof bufA, q: number) => {
    const vi = b.indices[q * 6 + 0];
    const lx = b.positions[vi * 3 + 0] / VOXEL_CLOUD_CELL_XZ;
    const lz = b.positions[vi * 3 + 2] / VOXEL_CLOUD_CELL_XZ;
    if (Math.hypot(lx, lz) > 10.5) return null;
    const wx = Math.round((b.positions[vi * 3 + 0] + b.anchorCellX * VOXEL_CLOUD_CELL_XZ) * 10);
    const wy = Math.round(b.positions[vi * 3 + 1] * 10);
    const wz = Math.round((b.positions[vi * 3 + 2] + b.anchorCellZ * VOXEL_CLOUD_CELL_XZ) * 10);
    return `${wx},${wy},${wz}`;
  };
  const setA = new Set<string>();
  let totalA = 0;
  for (let q = 0; q < bufA.quadCount; q++) {
    const k = key(bufA, q);
    if (k !== null) {
      setA.add(k);
      totalA++;
    }
  }
  let matched = 0;
  for (let q = 0; q < bufB.quadCount; q++) {
    const k = key(bufB, q);
    if (k !== null && setA.has(k)) matched++;
  }
  assert.ok(
    totalA > 100 && matched > totalA * 0.90,
    `expected seeded cloud lattice stability, matched=${matched}/${totalA}`
  );
});

test('distant horizon LOD 1 shares the same world-space cloud field, skips LOD 0 core, and extends beyond the map', () => {
  const seed = createVoxelCloudSpawnSeed(() => 0.42);
  const weather = makeWeather('clear');
  const params = computeVoxelCloudWeatherParams(weather, 0, 0, seed);

  // World sampler agrees identically with near-grid sampler at matching physical coordinates
  assert.equal(
    evaluateCloudVoxelDensity(4, 1, -3, params, 0.5, seed),
    evaluateCloudVoxelDensityAtWorld(4 * VOXEL_CLOUD_CELL_XZ, 1, -3 * VOXEL_CLOUD_CELL_XZ, params, 0.5, seed)
  );

  const farBuf = createVoxelCloudMeshBuffers(VOXEL_CLOUD_FAR_MAX_QUADS, VOXEL_CLOUD_FAR_GRID_SIZE);
  buildVoxelCloudMesh(
    {
      anchorCellX: 0,
      anchorCellZ: 0,
      params,
      morphTime: 0,
      sunDirX: 0.6,
      sunDirY: 0.7,
      sunDirZ: 0.3,
      seed,
      cellXZ: VOXEL_CLOUD_FAR_CELL_XZ,
      innerSkipRadiusM: VOXEL_CLOUD_FAR_INNER_SKIP_M,
      smoothPasses: 1,
      sunRaySteps: 3,
      maxQuads: VOXEL_CLOUD_FAR_MAX_QUADS,
    },
    farBuf
  );

  assert.ok(farBuf.quadCount > 200 && farBuf.quadCount <= VOXEL_CLOUD_FAR_MAX_QUADS, `far quads=${farBuf.quadCount}`);

  let minR = Infinity;
  let maxR = 0;
  for (let i = 0; i < farBuf.vertexCount; i++) {
    const x = farBuf.positions[i * 3 + 0];
    const y = farBuf.positions[i * 3 + 1];
    const z = farBuf.positions[i * 3 + 2];
    const r = Math.hypot(x, z);
    if (r < minR) minR = r;
    if (r > maxR) maxR = r;
    assert.ok(params.baseAltitudeM + y >= VOXEL_CLOUD_MIN_ALTITUDE_M - 1e-6);
  }
  assert.ok(
    minR >= VOXEL_CLOUD_FAR_INNER_SKIP_M - VOXEL_CLOUD_FAR_CELL_XZ,
    `expected far ring to skip interior near core, minR=${minR}`
  );
  assert.ok(maxR > 1400, `expected distant horizon clouds past 1400m radius, maxR=${maxR}`);
});

function srgbToLin(c: number): number {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function luma(rgb: [number, number, number]): number {
  return rgb[0] * 0.2126 + rgb[1] * 0.7152 + rgb[2] * 0.0722;
}

function estimateCloudLinearLuminance(
  solarHours: number,
  weatherKind: WeatherType,
  skyUp: number
): number {
  const weather = makeWeather(weatherKind);
  const solar = computeSolarLightingState(solarHours, weather);
  const params = computeVoxelCloudWeatherParams(weather, solar.nightAmount, solar.twilight01);
  const w = computeVoxelCloudLightingWeights(solar.nightAmount, solar.twilight01);

  const keyLin = solar.keyLightRgb.map(srgbToLin) as [number, number, number];
  const hemiLin = solar.hemiSkyRgb.map(srgbToLin) as [number, number, number];
  const skyTopLin = solar.skyTopRgb.map(srgbToLin) as [number, number, number];
  const skyHorLin = solar.skyHorizonRgb.map(srgbToLin) as [number, number, number];
  const nightAmbLin = solar.nightBaseAmbientRgb.map(srgbToLin) as [number, number, number];

  const moisture = 1 - params.baseDarkness * (0.68 - 0.44 * skyUp);
  const albedo = w.albedoScale * moisture;

  const wrapBias = 0.72 + (0.56 - 0.72) * w.nightShadeBlend;
  const wrapDiff = Math.max(0, Math.min(1, (skyUp * 1.4 - 0.4 + wrapBias) / (1 + wrapBias)));
  const effKey = Math.min(1.65, solar.keyLightIntensity * w.directKeyScale);
  const direct: [number, number, number] = [
    keyLin[0] * effKey * wrapDiff,
    keyLin[1] * effKey * wrapDiff,
    keyLin[2] * effKey * wrapDiff,
  ];

  const skyRef: [number, number, number] = [
    skyHorLin[0] + (skyTopLin[0] - skyHorLin[0]) * skyUp,
    skyHorLin[1] + (skyTopLin[1] - skyHorLin[1]) * skyUp,
    skyHorLin[2] + (skyTopLin[2] - skyHorLin[2]) * skyUp,
  ];
  const cloudHemi: [number, number, number] = [
    hemiLin[0] + (skyRef[0] * 1.12 - hemiLin[0]) * w.nightShadeBlend * 0.62,
    hemiLin[1] + (skyRef[1] * 1.12 - hemiLin[1]) * w.nightShadeBlend * 0.62,
    hemiLin[2] + (skyRef[2] * 1.12 - hemiLin[2]) * w.nightShadeBlend * 0.62,
  ];
  const undersideBase: [number, number, number] = [
    cloudHemi[0] * 1.12 * (1 - w.dayUndersideMix) + 0.78 * w.dayUndersideMix,
    cloudHemi[1] * 1.12 * (1 - w.dayUndersideMix) + 0.85 * w.dayUndersideMix,
    cloudHemi[2] * 1.12 * (1 - w.dayUndersideMix) + 0.95 * w.dayUndersideMix,
  ];
  const zenithCol: [number, number, number] = [
    cloudHemi[0] * (1 - w.zenithWhiteMix) + 1.0 * w.zenithWhiteMix,
    cloudHemi[1] * (1 - w.zenithWhiteMix) + 1.0 * w.zenithWhiteMix,
    cloudHemi[2] * (1 - w.zenithWhiteMix) + 1.0 * w.zenithWhiteMix,
  ];
  const hemiScale =
    (w.hemiBaseFloor + solar.hemiIntensity * 0.72) *
    (0.76 + Math.min(1.2, solar.environmentIntensity) * 0.32);
  const hemi: [number, number, number] = [
    (undersideBase[0] + (zenithCol[0] - undersideBase[0]) * skyUp) * hemiScale,
    (undersideBase[1] + (zenithCol[1] - undersideBase[1]) * skyUp) * hemiScale,
    (undersideBase[2] + (zenithCol[2] - undersideBase[2]) * skyUp) * hemiScale,
  ];
  const nightFloorCol: [number, number, number] = [
    nightAmbLin[0] + (skyRef[0] * 1.35 + hemiLin[0] * 0.25 - nightAmbLin[0]) * 0.38,
    nightAmbLin[1] + (skyRef[1] * 1.35 + hemiLin[1] * 0.25 - nightAmbLin[1]) * 0.38,
    nightAmbLin[2] + (skyRef[2] * 1.35 + hemiLin[2] * 0.25 - nightAmbLin[2]) * 0.38,
  ];
  const nightFloor: [number, number, number] = [
    nightFloorCol[0] * solar.nightBaseAmbientIntensity * w.nightFloorScale,
    nightFloorCol[1] * solar.nightBaseAmbientIntensity * w.nightFloorScale,
    nightFloorCol[2] * solar.nightBaseAmbientIntensity * w.nightFloorScale,
  ];

  return luma([
    albedo * (direct[0] + hemi[0] + nightFloor[0]),
    albedo * (direct[1] + hemi[1] + nightFloor[1]),
    albedo * (direct[2] + hemi[2] + nightFloor[2]),
  ]);
}

test('computeVoxelCloudLightingWeights keeps day bright, transitions smoothly through dusk/dawn, and sets night to a balanced midpoint', () => {
  const day = computeVoxelCloudLightingWeights(0, 0);
  assert.equal(day.albedoScale, 1);
  assert.equal(day.dayUndersideMix, 0.38);
  assert.equal(day.zenithWhiteMix, 0.58);
  assert.equal(day.hemiBaseFloor, 0.32);
  assert.equal(day.directKeyScale, 0.34);
  assert.equal(day.silverLiningScale, 1);
  assert.equal(day.rimBaseFloor, 0.6);
  assert.equal(day.nightShadeBlend, 0);

  const night = computeVoxelCloudLightingWeights(1, 0);
  assert.ok(night.albedoScale > 0.45 && night.albedoScale < 0.7);
  assert.ok(night.dayUndersideMix > 0 && night.dayUndersideMix < 0.2);
  assert.ok(night.zenithWhiteMix > 0 && night.zenithWhiteMix < 0.25);
  assert.ok(night.hemiBaseFloor > 0.12 && night.hemiBaseFloor < 0.25);
  assert.ok(night.nightFloorScale > 0.3 && night.nightFloorScale < 0.65);
  assert.ok(night.silverLiningScale > 0.3 && night.silverLiningScale < 0.65);
  assert.ok(night.rimBaseFloor > 0.15 && night.rimBaseFloor < 0.4);
  assert.equal(night.nightShadeBlend, 1);

  // Sample every 15 minutes through dusk (16:00 -> 20:00) for continuous monotonic darkening
  let prevAlbedo = Infinity;
  let maxStep = 0;
  for (let h = 16; h <= 20; h += 0.25) {
    const s = computeSolarLightingState(h, makeWeather('clear'));
    const w = computeVoxelCloudLightingWeights(s.nightAmount, s.twilight01);
    assert.ok(w.albedoScale <= prevAlbedo + 1e-6, `albedo rose during dusk at ${h}h`);
    if (prevAlbedo !== Infinity) {
      maxStep = Math.max(maxStep, prevAlbedo - w.albedoScale);
    }
    prevAlbedo = w.albedoScale;
  }
  assert.ok(maxStep < 0.2, `expected gradual dusk transition without snap, maxStep=${maxStep}`);

  // Confirm night cloud luminance is clearly readable (not pitch-black) yet far dimmer than daytime clouds
  const noonLuma = estimateCloudLinearLuminance(12, 'clear', 0.5);
  const duskLuma = estimateCloudLinearLuminance(18.25, 'clear', 0.5);
  const clearNightMidLuma = estimateCloudLinearLuminance(22.5, 'clear', 0.5);
  const clearNightBottomLuma = estimateCloudLinearLuminance(22.5, 'clear', 0.0);
  const clearNightTopLuma = estimateCloudLinearLuminance(22.5, 'clear', 1.0);
  const presetNightMidLuma = estimateCloudLinearLuminance(22.5, 'night', 0.5);

  const nightSolar = computeSolarLightingState(22.5, makeWeather('clear'));
  const nightSkyHorLuma = luma(nightSolar.skyHorizonRgb.map(srgbToLin) as [number, number, number]);

  assert.ok(noonLuma > 0.35, `expected bright noon clouds, got ${noonLuma}`);
  assert.ok(duskLuma < noonLuma && duskLuma > clearNightMidLuma, `expected dusk ${duskLuma} between noon ${noonLuma} and night ${clearNightMidLuma}`);
  assert.ok(
    clearNightMidLuma > nightSkyHorLuma * 0.8 && clearNightMidLuma < noonLuma * 0.22,
    `expected midpoint clear night cloud luminance: night=${clearNightMidLuma}, horizon=${nightSkyHorLuma}, day=${noonLuma}`
  );
  assert.ok(
    clearNightBottomLuma > nightSkyHorLuma * 0.5,
    `expected readable night cloud undersides: bottom=${clearNightBottomLuma}, horizon=${nightSkyHorLuma}`
  );
  assert.ok(
    clearNightTopLuma < noonLuma * 0.30,
    `expected moonlit cloud tops restrained vs day: top=${clearNightTopLuma}, day=${noonLuma}`
  );
  assert.ok(
    presetNightMidLuma > nightSkyHorLuma * 0.6 && presetNightMidLuma < noonLuma * 0.18,
    `expected midpoint night weather clouds: presetNight=${presetNightMidLuma}, day=${noonLuma}`
  );
});

test('Valle de Aburrá cloud bases stay within 2400-3000 m s.n.m. (1100-1700 m game Y) and respond to weather and time of day', () => {
  const allWeathers = Object.keys(VALLE_CLOUD_BASE_MASL) as WeatherType[];
  const minY = VALLE_CLOUD_MIN_MASL - VALLE_CLOUD_DEFAULT_HEIGHT_BASE_M; // 1100
  const maxY = VALLE_CLOUD_MAX_MASL - VALLE_CLOUD_DEFAULT_HEIGHT_BASE_M; // 1700

  for (const kind of allWeathers) {
    const w = makeWeather(kind);
    for (let h = 0; h < 24; h += 2) {
      const masl = computeValleCloudBaseAltitudeMASL(w, h);
      const y = computeValleCloudBaseAltitudeY(w, h, VALLE_CLOUD_DEFAULT_HEIGHT_BASE_M);
      assert.ok(
        masl >= VALLE_CLOUD_MIN_MASL && masl <= VALLE_CLOUD_MAX_MASL,
        `${kind}@${h}h masl=${masl} out of [${VALLE_CLOUD_MIN_MASL}, ${VALLE_CLOUD_MAX_MASL}]`
      );
      assert.ok(
        y >= minY && y <= maxY,
        `${kind}@${h}h gameY=${y} out of [${minY}, ${maxY}]`
      );
    }
  }

  // Midday clear base > dawn/night clear base > storm/fog base
  const clearAfternoon = computeValleCloudBaseAltitudeMASL(makeWeather('clear'), 14);
  const clearDawn = computeValleCloudBaseAltitudeMASL(makeWeather('clear'), 5);
  const overcastMidday = computeValleCloudBaseAltitudeMASL(makeWeather('overcast'), 12);
  const stormMidday = computeValleCloudBaseAltitudeMASL(makeWeather('storm'), 12);
  const fogDawn = computeValleCloudBaseAltitudeMASL(makeWeather('night_fog'), 5);

  assert.ok(
    clearAfternoon > clearDawn,
    `expected solar heating to lift clear clouds (${clearAfternoon} > ${clearDawn})`
  );
  assert.ok(
    clearAfternoon > overcastMidday && overcastMidday > stormMidday,
    `expected clear (${clearAfternoon}) > overcast (${overcastMidday}) > storm (${stormMidday})`
  );
  assert.ok(fogDawn <= 2460, `expected low pre-dawn fog stratus near 2400-2460m, got ${fogDawn}`);

  // Transitions interpolate smoothly without jumps
  const transMid = computeValleCloudBaseAltitudeMASL(makeWeather('clear', 'storm', 0.5), 14);
  const stormAfternoon = computeValleCloudBaseAltitudeMASL(makeWeather('storm'), 14);
  assert.ok(
    transMid < clearAfternoon && transMid > stormAfternoon,
    `expected blended transition altitude (${transMid}) between storm (${stormAfternoon}) and clear (${clearAfternoon})`
  );

  // Even extreme spawn seed shifts stay clamped to [2400, 3000] m s.n.m.
  const lowSeed = { ...createVoxelCloudSpawnSeed(() => 0), altitudeShiftM: -100 };
  const highSeed = { ...createVoxelCloudSpawnSeed(() => 1), altitudeShiftM: 100 };
  assert.equal(
    computeValleCloudBaseAltitudeY(makeWeather('night_fog'), 3, VALLE_CLOUD_DEFAULT_HEIGHT_BASE_M, lowSeed),
    minY
  );
  assert.equal(
    computeValleCloudBaseAltitudeY(makeWeather('night_frost'), 14, VALLE_CLOUD_DEFAULT_HEIGHT_BASE_M, highSeed),
    maxY
  );
});

test('Valle de Aburrá horizon LOD 2 cloud ring extends past 14 km, skips interior LOD 0/1 core, and stays above 2400 m s.n.m.', () => {
  const seed = createVoxelCloudSpawnSeed(() => 0.42);
  const weather = makeWeather('partly_cloudy');
  const baseParams = computeVoxelCloudWeatherParams(weather, 0, 0, seed);
  const horizonParams = {
    ...baseParams,
    macroFreq: baseParams.macroFreq * 0.22,
    detailFreq: baseParams.detailFreq * 0.22,
  };
  const baseY = computeValleCloudBaseAltitudeY(weather, 12, VALLE_CLOUD_DEFAULT_HEIGHT_BASE_M, seed);

  const horizonBuf = createVoxelCloudMeshBuffers(
    VALLE_CLOUD_HORIZON_MAX_QUADS,
    VALLE_CLOUD_HORIZON_GRID_SIZE
  );
  buildVoxelCloudMesh(
    {
      anchorCellX: 0,
      anchorCellZ: 0,
      params: horizonParams,
      morphTime: 0,
      sunDirX: 0.6,
      sunDirY: 0.7,
      sunDirZ: 0.3,
      seed,
      cellXZ: VALLE_CLOUD_HORIZON_CELL_XZ,
      innerSkipRadiusM: VALLE_CLOUD_HORIZON_INNER_SKIP_M,
      smoothPasses: 1,
      sunRaySteps: 2,
      maxQuads: VALLE_CLOUD_HORIZON_MAX_QUADS,
    },
    horizonBuf
  );

  assert.ok(
    horizonBuf.quadCount > 300 && horizonBuf.quadCount <= VALLE_CLOUD_HORIZON_MAX_QUADS,
    `horizon quads=${horizonBuf.quadCount}`
  );

  let minWorldR = Infinity;
  let maxWorldR = 0;
  for (let i = 0; i < horizonBuf.vertexCount; i++) {
    const x = horizonBuf.positions[i * 3 + 0] * VALLE_CLOUD_WORLD_SCALE;
    const y = horizonBuf.positions[i * 3 + 1] * VALLE_CLOUD_WORLD_SCALE;
    const z = horizonBuf.positions[i * 3 + 2] * VALLE_CLOUD_WORLD_SCALE;
    const r = Math.hypot(x, z);
    if (r < minWorldR) minWorldR = r;
    if (r > maxWorldR) maxWorldR = r;
    assert.ok(
      baseY + y >= VALLE_CLOUD_MIN_MASL - VALLE_CLOUD_DEFAULT_HEIGHT_BASE_M - 1e-6,
      `horizon cloud dipped below 2400 m s.n.m.: gameY=${baseY + y}`
    );
  }
  assert.ok(
    minWorldR >= (VALLE_CLOUD_HORIZON_INNER_SKIP_M - VALLE_CLOUD_HORIZON_CELL_XZ) * VALLE_CLOUD_WORLD_SCALE,
    `expected horizon LOD 2 to skip interior core, minWorldR=${minWorldR}`
  );
  assert.ok(
    maxWorldR > 14000,
    `expected horizon LOD 2 clouds past 14 km world radius, maxWorldR=${maxWorldR}`
  );
});


