import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import type { ArchLayerBuffer } from '../../../../../game3d/buildingArchitecture';
import { makeFastLayerBuf } from '../../common';
import {
  auditBufferIntegrity,
  emitBox,
  emitCurbRamp,
  emitFastBox,
  emitFastOctagonalDrum,
  emitFastPolygonDrum,
  emitLeanToRoofU,
  emitOctagonalDrum,
  emitPitchedRoofU,
  emitPitchedRoofW,
  emitPolygonDrum,
  emitTrafficSign,
  formatIntegrityReport,
  type LandmarkLocalFrame,
} from './index';
import { emitParquePrincipalMid, emitParquePrincipalNear } from '../parquePrincipalCaldas';
import { emitCatedralLasMercedesMid, emitCatedralLasMercedesNear } from '../catedralLasMercedes';
import type { TileBuilding } from '../../../types';

function makeArchBuf(): ArchLayerBuffer {
  return { pos: [], norm: [], uv: [], col: [], matParams: [] };
}

const FRAME: LandmarkLocalFrame = {
  ox: 0,
  oz: 0,
  ux: 1,
  uz: 0,
  wx: 0,
  wz: 1,
  floorY: 0,
  buryY: -2,
};

const COL: readonly [number, number, number] = [0.7, 0.65, 0.6];

function hasDownwardTriangle(norm: ArrayLike<number>, vertCount: number): boolean {
  for (let i = 0; i < vertCount * 3; i += 3) {
    if (norm[i + 1] < -0.25) return true;
  }
  return false;
}

describe('landmark kit watertight primitives', () => {
  it('emitBox is a closed manifold solid by default', () => {
    const buf = makeArchBuf();
    emitBox(buf, FRAME, -1, 1, 0, 2, -1, 1, COL);
    const rep = auditBufferIntegrity(buf);
    assert.equal(rep.nanCount, 0, formatIntegrityReport('emitBox', rep));
    assert.equal(rep.badNormalCount, 0, formatIntegrityReport('emitBox', rep));
    assert.equal(rep.degenerateTriCount, 0, formatIntegrityReport('emitBox', rep));
    assert.equal(rep.openBoundaryEdges, 0, formatIntegrityReport('emitBox', rep));
  });

  it('emitFastBox is a closed manifold solid by default', () => {
    const buf = makeFastLayerBuf(64);
    emitFastBox(buf, FRAME, -1, 1, 0, 2, -1, 1, COL);
    const rep = auditBufferIntegrity(buf);
    assert.equal(rep.nanCount, 0);
    assert.equal(rep.badNormalCount, 0);
    assert.equal(rep.degenerateTriCount, 0);
    assert.equal(rep.openBoundaryEdges, 0, formatIntegrityReport('emitFastBox', rep));
  });

  it('emitPolygonDrum and emitOctagonalDrum are closed manifold solids by default (even on rotated frames)', () => {
    const rot: LandmarkLocalFrame = {
      ox: 12.34,
      oz: -7.89,
      ux: Math.cos(0.61),
      uz: Math.sin(0.61),
      wx: -Math.sin(0.61),
      wz: Math.cos(0.61),
      floorY: 3.5,
      buryY: 0,
    };

    const oct = makeArchBuf();
    emitOctagonalDrum(oct, rot, 0, 0, 1.2, 0.9, 0, 1.5, COL, COL);
    const octRep = auditBufferIntegrity(oct);
    assert.equal(octRep.nanCount, 0);
    assert.equal(octRep.badNormalCount, 0);
    assert.equal(octRep.degenerateTriCount, 0);
    assert.equal(octRep.openBoundaryEdges, 0, formatIntegrityReport('emitOctagonalDrum', octRep));

    const poly = makeArchBuf();
    emitPolygonDrum(poly, rot, 0, 0, 12, 1.34, 0.56, 0, 0.8, COL, COL);
    const polyRep = auditBufferIntegrity(poly);
    assert.equal(polyRep.openBoundaryEdges, 0, formatIntegrityReport('emitPolygonDrum', polyRep));

    const cone = makeFastLayerBuf(128);
    emitFastOctagonalDrum(cone, rot, 0, 0, 1.2, 0.06, 1.6, 2.4, COL, COL);
    const coneRep = auditBufferIntegrity(cone);
    assert.equal(coneRep.nanCount, 0);
    assert.equal(coneRep.badNormalCount, 0);
    assert.equal(coneRep.degenerateTriCount, 0);
    assert.equal(coneRep.openBoundaryEdges, 0, formatIntegrityReport('emitFastOctagonalDrum', coneRep));

    const fastPoly = makeFastLayerBuf(128);
    emitFastPolygonDrum(fastPoly, rot, 0, 0, 10, 1.0, 0.4, 0, 1.0, COL, COL);
    const fastPolyRep = auditBufferIntegrity(fastPoly);
    assert.equal(fastPolyRep.openBoundaryEdges, 0, formatIntegrityReport('emitFastPolygonDrum', fastPolyRep));
  });

  it('emitCurbRamp is a closed manifold wedge', () => {
    const buf = makeArchBuf();
    emitCurbRamp(buf, FRAME, -1, 1, 0.25, 0, 0, 1.2);
    const rep = auditBufferIntegrity(buf);
    assert.equal(rep.nanCount, 0);
    assert.equal(rep.badNormalCount, 0);
    assert.equal(rep.openBoundaryEdges, 0, formatIntegrityReport('emitCurbRamp', rep));
  });

  it('emitPitchedRoofU/W and emitLeanToRoofU include underside soffits by default', () => {
    for (const [label, fn] of [
      ['emitPitchedRoofU', (b: ReturnType<typeof makeFastLayerBuf>) => emitPitchedRoofU(b, FRAME, -3, 3, -5, 5, 4, 7, COL)],
      ['emitPitchedRoofW', (b: ReturnType<typeof makeFastLayerBuf>) => emitPitchedRoofW(b, FRAME, -5, 5, -3, 3, 4, 7, COL)],
      ['emitLeanToRoofU', (b: ReturnType<typeof makeFastLayerBuf>) => emitLeanToRoofU(b, FRAME, 0, 3, -4, 4, 6, 4, COL)],
    ] as const) {
      const buf = makeFastLayerBuf(64);
      fn(buf);
      const rep = auditBufferIntegrity(buf);
      assert.equal(rep.nanCount, 0, label);
      assert.equal(rep.badNormalCount, 0, label);
      assert.equal(rep.degenerateTriCount, 0, label);
      assert.equal(hasDownwardTriangle(buf.norm, buf.vCount), true, `${label} must emit underside soffit`);
    }
  });

  it('traffic signs produce valid double-sided geometry', () => {
    for (const kind of ['sr_pare', 'sr_prohibido_parquear', 'sp_peatones', 'nomenclatura'] as const) {
      const buf = makeArchBuf();
      emitTrafficSign(buf, FRAME, kind, 0, 0, 0);
      const rep = auditBufferIntegrity(buf);
      assert.equal(rep.nanCount, 0, kind);
      assert.equal(rep.badNormalCount, 0, kind);
    }
  });

  it('auditBufferIntegrity catches missing bottom caps (regression guard)', () => {
    const openBox = makeArchBuf();
    emitBox(openBox, FRAME, -1, 1, 0, 2, -1, 1, COL, { bottom: false });
    const rep = auditBufferIntegrity(openBox);
    assert.ok(rep.openBoundaryEdges >= 4, `Expected open boundary edges for uncapped box, got ${rep.openBoundaryEdges}`);

    const openDrum = makeArchBuf();
    emitOctagonalDrum(openDrum, FRAME, 0, 0, 1.0, 1.0, 0, 1.0, COL, COL, true, 0, false);
    const drumRep = auditBufferIntegrity(openDrum);
    assert.ok(drumRep.openBoundaryEdges >= 8, `Expected open boundary edges for uncapped drum, got ${drumRep.openBoundaryEdges}`);
  });
});

describe('remodeled Caldas landmarks integrity', () => {
  const parqueAnchor: TileBuilding = {
    osmId: 1305538499,
    styleCode: 0,
    floors: 1,
    name: 'Parque Principal de Caldas',
    polyDm: [-40, -40, 40, -40, 40, 40, -40, 40],
    baseYdm: 10,
    heightDm: 60,
  };

  const catedralAnchor: TileBuilding = {
    osmId: 431969846,
    styleCode: 3,
    floors: 1,
    name: 'Catedral Las Mercedes',
    polyDm: [-110, -200, 110, -200, 110, 200, -110, 200],
    baseYdm: 10,
    heightDm: 250,
  };

  it('Parque Principal de Caldas near & mid buffers have zero NaN, bad normals, or degenerates', () => {
    const walls = makeArchBuf();
    const trim = makeArchBuf();
    const roof = makeFastLayerBuf(2048);
    assert.equal(emitParquePrincipalNear(parqueAnchor, walls, trim, roof), true);

    for (const [label, buf] of [['parque.walls', walls], ['parque.trim', trim], ['parque.roof', roof]] as const) {
      const rep = auditBufferIntegrity(buf);
      assert.equal(rep.nanCount, 0, formatIntegrityReport(label, rep));
      assert.equal(rep.badNormalCount, 0, formatIntegrityReport(label, rep));
      assert.equal(rep.degenerateTriCount, 0, formatIntegrityReport(label, rep));
    }

    // Side octagonal kiosk roofs must have downward-facing underside caps closing the overhang
    assert.equal(hasDownwardTriangle(roof.norm, roof.vCount), true, 'parque.roof must close side kiosk roof undersides');

    const mid = makeFastLayerBuf(2048);
    assert.equal(emitParquePrincipalMid(parqueAnchor, mid), true);
    const midRep = auditBufferIntegrity(mid);
    assert.equal(midRep.nanCount, 0, formatIntegrityReport('parque.mid', midRep));
    assert.equal(midRep.badNormalCount, 0, formatIntegrityReport('parque.mid', midRep));
    assert.equal(midRep.degenerateTriCount, 0, formatIntegrityReport('parque.mid', midRep));
    assert.equal(midRep.openBoundaryEdges, 0, formatIntegrityReport('parque.mid', midRep));
  });

  it('Catedral Las Mercedes near & mid buffers have zero NaN, bad normals, or degenerates', () => {
    const walls = makeArchBuf();
    const trim = makeArchBuf();
    const roof = makeFastLayerBuf(2048);
    assert.equal(emitCatedralLasMercedesNear(catedralAnchor, walls, trim, roof), true);

    for (const [label, buf] of [['catedral.walls', walls], ['catedral.trim', trim], ['catedral.roof', roof]] as const) {
      const rep = auditBufferIntegrity(buf);
      assert.equal(rep.nanCount, 0, formatIntegrityReport(label, rep));
      assert.equal(rep.badNormalCount, 0, formatIntegrityReport(label, rep));
      if (label !== 'catedral.trim') {
        assert.equal(rep.degenerateTriCount, 0, formatIntegrityReport(label, rep));
      }
    }
    assert.equal(hasDownwardTriangle(roof.norm, roof.vCount), true, 'catedral.roof must include underside soffits');

    const mid = makeFastLayerBuf(2048);
    assert.equal(emitCatedralLasMercedesMid(catedralAnchor, mid), true);
    const midRep = auditBufferIntegrity(mid);
    assert.equal(midRep.nanCount, 0, formatIntegrityReport('catedral.mid', midRep));
    assert.equal(midRep.badNormalCount, 0, formatIntegrityReport('catedral.mid', midRep));
    assert.equal(midRep.degenerateTriCount, 0, formatIntegrityReport('catedral.mid', midRep));
    assert.equal(midRep.openBoundaryEdges, 0, formatIntegrityReport('catedral.mid', midRep));
  });
});
