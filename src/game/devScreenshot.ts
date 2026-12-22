export interface DebugScreenshotTileInfo {
  tileId: string;
  tx: number;
  tz: number;
  /** Local X relative to tile center (meters, [-tileSize/2, +tileSize/2]). */
  lx: number;
  /** Local Z relative to tile center (meters, [-tileSize/2, +tileSize/2]). */
  lz: number;
}

export interface DebugScreenshotPointInfo {
  x: number;
  y: number;
  z: number;
  altM: number;
  lat: number;
  lng: number;
  sector: string;
  tile: DebugScreenshotTileInfo | null;
}

export interface DebugScreenshotHitInfo extends DebugScreenshotPointInfo {
  distanceFromCamM: number;
  distanceFromPlayerM: number;
  meshName: string;
  parentName: string;
  nx: number;
  ny: number;
  nz: number;
  slopePct: number;
}

export interface DebugScreenshotData {
  timestampIso: string;
  mapId: string;
  cameraPreset: string;
  headingDeg: number;
  cardinal: string;
  pitchDeg: number;
  inVehicle: boolean;
  vehicleName: string | null;
  player: DebugScreenshotPointInfo;
  camPos: { x: number; y: number; z: number };
  camDir: { x: number; y: number; z: number };
  target: DebugScreenshotHitInfo | null;
}

export interface DebugScreenshotResult {
  saved: boolean;
  filename: string | null;
  summary: string;
  data: DebugScreenshotData | null;
}

const COMPASS_LABELS = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO'] as const;

/**
 * Converts a horizontal forward vector in game world coords (+X = East, +Z = South)
 * into compass degrees [0, 360) clockwise from North (0=N, 90=E, 180=S, 270=O)
 * and a Spanish 8-point cardinal label.
 */
export function formatCardinalBearing(
  fwdX: number,
  fwdZ: number
): { deg: number; cardinal: string } {
  const len = Math.hypot(fwdX, fwdZ);
  if (len < 1e-6) return { deg: 0, cardinal: 'N' };
  // North is (0, -1), East is (1, 0), South is (0, 1), West is (-1, 0)
  const rawDeg = (Math.atan2(fwdX, -fwdZ) * 180) / Math.PI;
  const deg = ((rawDeg % 360) + 360) % 360;
  const idx = Math.round(deg / 45) % 8;
  return { deg, cardinal: COMPASS_LABELS[idx] };
}

/**
 * Maps world (x, z) meters to a streaming tile ID (tx_tz) and local coords relative
 * to the tile center. Returns null if gridOriginXZ or tileSize are unavailable.
 */
export function worldXZToTileInfo(
  x: number,
  z: number,
  gridOriginXZ: { minX: number; minZ: number } | null | undefined,
  tileSize: number | null | undefined
): DebugScreenshotTileInfo | null {
  if (!gridOriginXZ || !tileSize || !Number.isFinite(tileSize) || tileSize <= 0) {
    return null;
  }
  const tx = Math.floor((x - gridOriginXZ.minX) / tileSize);
  const tz = Math.floor((z - gridOriginXZ.minZ) / tileSize);
  const centerX = gridOriginXZ.minX + (tx + 0.5) * tileSize;
  const centerZ = gridOriginXZ.minZ + (tz + 0.5) * tileSize;
  return {
    tileId: `${tx}_${tz}`,
    tx,
    tz,
    lx: x - centerX,
    lz: z - centerZ,
  };
}

function fmtSignedInt(n: number): string {
  return String(Math.round(n));
}

function fmtClockTag(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '000000';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}${mm}${ss}`;
}

function fmtPointShort(p: DebugScreenshotPointInfo): string {
  const xyz = `(${p.x.toFixed(1)}, ${p.y.toFixed(2)}, ${p.z.toFixed(1)})`;
  const tilePart = p.tile
    ? `tile ${p.tile.tileId} local=(${p.tile.lx.toFixed(1)}, ${p.tile.lz.toFixed(1)})`
    : 'sin tile';
  return `${xyz}  alt=${p.altM.toFixed(1)}m  ${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}  ${tilePart}`;
}

/**
 * Generates a descriptive PNG filename encoding map, player position/tile,
 * and aimed target coordinates so screenshots are self-identifying on disk.
 */
export function buildDebugScreenshotFilename(data: DebugScreenshotData): string {
  const mapTag = data.mapId === 'aburra' ? 'valle' : 'caldas';
  const pTile = data.player.tile ? `${data.player.tile.tileId}_` : '';
  const pPart = `${pTile}x${fmtSignedInt(data.player.x)}_z${fmtSignedInt(data.player.z)}`;
  const aimPart = data.target
    ? `aim_${data.target.tile ? `${data.target.tile.tileId}_` : ''}x${fmtSignedInt(data.target.x)}_z${fmtSignedInt(data.target.z)}`
    : `dir_${Math.round(data.headingDeg)}deg`;
  return `shot-${mapTag}-${pPart}__${aimPart}_${fmtClockTag(data.timestampIso)}.png`;
}

/**
 * Formats crisp human- and vision-readable diagnostic overlay lines stamped
 * onto the exported PNG image.
 */
export function formatDebugScreenshotLines(data: DebugScreenshotData): string[] {
  const mapLabel = data.mapId === 'aburra' ? 'VALLE DE ABURRÁ' : 'CALDAS CLÁSICO';
  const sector = data.player.sector || '—';
  const veh = data.inVehicle && data.vehicleName ? ` · [${data.vehicleName}]` : ' · [A pie]';
  const header = `${mapLabel} · ${sector}${veh} · Cám: ${data.cameraPreset} · ${data.timestampIso.replace('T', ' ').slice(0, 19)}`;
  const playerLine = `JUGADOR : ${fmtPointShort(data.player)}  rumbo=${data.headingDeg.toFixed(0)}°(${data.cardinal}) pitch=${data.pitchDeg.toFixed(1)}°`;
  const camLine = `CÁMARA  : (${data.camPos.x.toFixed(1)}, ${data.camPos.y.toFixed(2)}, ${data.camPos.z.toFixed(1)})  dir=(${data.camDir.x.toFixed(3)}, ${data.camDir.y.toFixed(3)}, ${data.camDir.z.toFixed(3)})`;

  let aimLine1: string;
  let aimLine2: string;
  if (data.target) {
    const t = data.target;
    const objLabel = t.parentName && t.parentName !== t.meshName
      ? `${t.meshName} (${t.parentName})`
      : t.meshName || 'geometría';
    aimLine1 = `APUNTA A: ${fmtPointShort(t)}`;
    aimLine2 = `IMPACTO : ${objLabel}  sector=${t.sector || '—'}  dist=${t.distanceFromCamM.toFixed(1)}m (jug ${t.distanceFromPlayerM.toFixed(1)}m)  pend=${t.slopePct.toFixed(1)}%  norm=(${t.nx.toFixed(2)},${t.ny.toFixed(2)},${t.nz.toFixed(2)})`;
  } else {
    aimLine1 = 'APUNTA A: SIN IMPACTO (cielo / horizonte)';
    aimLine2 = `IMPACTO : dirección rumbo=${data.headingDeg.toFixed(0)}°(${data.cardinal}) pitch=${data.pitchDeg.toFixed(1)}°`;
  }

  return [header, playerLine, camLine, aimLine1, aimLine2];
}

/**
 * Composites the rendered WebGL frame with a subtle center crosshair at the exact
 * raycasted pixel and a crisp diagnostic coordinate panel at the bottom, then
 * triggers a PNG file download in the browser.
 */
export async function compositeAndDownloadDebugScreenshot(
  sourceCanvas: HTMLCanvasElement,
  data: DebugScreenshotData
): Promise<{ saved: boolean; filename: string | null }> {
  const filename = buildDebugScreenshotFilename(data);
  if (typeof document === 'undefined' || typeof URL === 'undefined') {
    return { saved: false, filename: null };
  }
  const srcW = sourceCanvas.width;
  const srcH = sourceCanvas.height;
  if (srcW <= 0 || srcH <= 0) {
    return { saved: false, filename: null };
  }

  // Ensure readable resolution even on smaller viewports
  const outW = Math.max(960, Math.min(1920, srcW));
  const outH = Math.max(540, Math.round((outW * srcH) / srcW));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const ctx = outCanvas.getContext('2d');
  if (!ctx) {
    return { saved: false, filename: null };
  }

  ctx.drawImage(sourceCanvas, 0, 0, srcW, srcH, 0, 0, outW, outH);

  // Subtle precision crosshair at exact center (NDC 0,0 used for raycast)
  const cx = outW * 0.5;
  const cy = outH * 0.5;
  const armOuter = Math.max(12, Math.round(outH * 0.022));
  const armGap = Math.max(4, Math.round(outH * 0.007));

  ctx.save();
  ctx.lineWidth = Math.max(3, Math.round(outH * 0.004));
  ctx.strokeStyle = 'rgba(0, 0, 0, 0.75)';
  ctx.beginPath();
  ctx.moveTo(cx - armOuter, cy);
  ctx.lineTo(cx - armGap, cy);
  ctx.moveTo(cx + armGap, cy);
  ctx.lineTo(cx + armOuter, cy);
  ctx.moveTo(cx, cy - armOuter);
  ctx.lineTo(cx, cy - armGap);
  ctx.moveTo(cx, cy + armGap);
  ctx.lineTo(cx, cy + armOuter);
  ctx.stroke();

  ctx.lineWidth = Math.max(1.5, Math.round(outH * 0.002));
  ctx.strokeStyle = '#fbbf24';
  ctx.stroke();

  ctx.fillStyle = '#fbbf24';
  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(2, outH * 0.003), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Bottom semi-transparent diagnostic coordinate band
  const lines = formatDebugScreenshotLines(data);
  const padX = Math.max(14, Math.round(outW * 0.014));
  const padY = Math.max(10, Math.round(outH * 0.013));
  let fontSize = Math.max(12, Math.round(outW * 0.0112));
  ctx.font = `700 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;

  const maxLineTextW = Math.max(...lines.map((l) => ctx.measureText(l).width));
  const availW = outW - padX * 2;
  if (maxLineTextW > availW && maxLineTextW > 0) {
    fontSize = Math.max(9, Math.floor(fontSize * (availW / maxLineTextW)));
  }

  const lineH = Math.round(fontSize * 1.48);
  const barH = padY * 2 + lineH * lines.length;
  const barY = outH - barH;

  ctx.save();
  ctx.fillStyle = 'rgba(8, 12, 18, 0.88)';
  ctx.fillRect(0, barY, outW, barH);
  ctx.fillStyle = 'rgba(251, 191, 36, 0.85)';
  ctx.fillRect(0, barY, outW, 2);

  ctx.font = `700 ${fontSize}px ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace`;
  ctx.textBaseline = 'top';
  for (let i = 0; i < lines.length; i++) {
    ctx.fillStyle =
      i === 0 ? '#fcd34d' : i === 3 || i === 4 ? '#7dd3fc' : '#f4f1ea';
    ctx.fillText(lines[i], padX, barY + padY + i * lineH);
  }
  ctx.restore();

  const blob = await new Promise<Blob | null>((resolve) => {
    try {
      outCanvas.toBlob((b) => resolve(b), 'image/png');
    } catch {
      resolve(null);
    }
  });
  if (!blob || blob.size <= 0) {
    return { saved: false, filename: null };
  }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);

  return { saved: true, filename };
}
