import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { BBoxLatLng, OsmResponse } from './types';

/**
 * Servidores Overpass, en orden de preferencia. Se rota al siguiente en cada fallo.
 * - overpass.osm.lat: instancia AC3 Colombia, gratuita para proyectos comunitarios en Colombia.
 * - overpass.private.coffee: antes overpass.kumi.systems.
 * - overpass-api.de: instancia principal (FOSSGIS), suele estar saturada.
 */
export const OVERPASS_ENDPOINTS = [
  'https://overpass.osm.lat/api/interpreter',
  'https://overpass.private.coffee/api/interpreter',
  'https://overpass-api.de/api/interpreter',
] as const;

export const MAX_CONCURRENT_REQUESTS = 2;
export const MIN_REQUEST_INTERVAL_MS = 2000;
export const PRIMARY_FAILURE_SWITCH_THRESHOLD = 3;

export function formatOverpassBbox(bbox: BBoxLatLng): string {
  return `${bbox.south.toFixed(6)},${bbox.west.toFixed(6)},${bbox.north.toFixed(6)},${bbox.east.toFixed(6)}`;
}

export function buildCellOverpassQuery(bbox: BBoxLatLng): string {
  const b = formatOverpassBbox(bbox);
  return `[out:json][timeout:120];
(
  way["highway"](${b});
  way["building"](${b});
  relation["building"](${b});
  way["waterway"~"^(river|stream|canal)$"](${b});
  way["natural"="water"](${b});
  relation["natural"="water"](${b});
  way["railway"~"^(subway|light_rail|tram|rail)$"](${b});
  relation["route"~"^(subway|light_rail|tram)$"](${b});
  way["aerialway"~"^(gondola|cable_car)$"](${b});
  way["leisure"~"^(park|pitch|playground|garden)$"](${b});
  way["landuse"~"^(grass|forest|meadow|residential|industrial|commercial|cemetery)$"](${b});
  node["amenity"](${b});
  node["railway"="station"](${b});
  node["railway"="halt"](${b});
  way["railway"="station"](${b});
  node["public_transport"="station"](${b});
  way["public_transport"="station"](${b});
  relation["public_transport"="stop_area"](${b});
  node["place"](${b});
  node["natural"="tree"](${b});
  way["natural"="tree_row"](${b});
  node["highway"~"^(street_lamp|traffic_signals|crossing|stop)$"](${b});
  way["place"="square"](${b});
  way["area:highway"](${b});
  way["highway"="pedestrian"]["area"="yes"](${b});
);
out body;
>;
out skel qt;`;
}

export function buildBoundariesOverpassQuery(): string {
  return `[out:json][timeout:180];
relation["boundary"="administrative"]["admin_level"~"^(6|7|8|9|10)$"](6.0550,-75.6800,6.3800,-75.5000);
out geom;`;
}

/** Resume la respuesta de Overpass para los logs (extrae el mensaje de error de las páginas XML/HTML). */
export function describeOverpassBody(text: string): string {
  const trimmed = text.trim();
  if (trimmed.startsWith('{')) return trimmed.slice(0, 300);
  const messages: string[] = [];
  const re = /<p>\s*<strong[^>]*>\s*Error\s*<\/strong>\s*:?\s*([\s\S]*?)<\/p>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(trimmed)) !== null) {
    messages.push(m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
  }
  if (messages.length > 0) return messages.join(' | ').slice(0, 600);
  return trimmed.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class OverpassClient {
  private readonly cacheDir: string;
  private endpointIdx = 0;
  private consecutivePrimaryFailures = 0;
  private inFlight = 0;
  private lastDispatchMs = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(cacheDir: string) {
    this.cacheDir = cacheDir;
  }

  private async acquireSlot(): Promise<void> {
    if (this.inFlight >= MAX_CONCURRENT_REQUESTS) {
      await new Promise<void>((resolve) => this.waiters.push(resolve));
    }
    this.inFlight++;
    const now = Date.now();
    const waitMs = Math.max(0, this.lastDispatchMs + MIN_REQUEST_INTERVAL_MS - now);
    this.lastDispatchMs = now + waitMs;
    if (waitMs > 0) {
      await sleep(waitMs);
    }
  }

  private releaseSlot(): void {
    this.inFlight--;
    const next = this.waiters.shift();
    if (next) next();
  }

  private async readCache(cacheFile: string): Promise<OsmResponse | null> {
    try {
      const raw = await fs.readFile(cacheFile, 'utf8');
      return JSON.parse(raw) as OsmResponse;
    } catch {
      return null;
    }
  }

  private async writeCache(cacheFile: string, data: OsmResponse): Promise<void> {
    await fs.mkdir(path.dirname(cacheFile), { recursive: true });
    await fs.writeFile(cacheFile, JSON.stringify(data), 'utf8');
  }

  private async executeQuery(cacheKey: string, query: string): Promise<OsmResponse> {
    const cacheFile = path.join(this.cacheDir, 'osm', `${cacheKey}.json`);
    const cached = await this.readCache(cacheFile);
    if (cached) return cached;

    const maxAttempts = 9;
    let lastError: unknown;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      await this.acquireSlot();
      const endpoint = OVERPASS_ENDPOINTS[this.endpointIdx];
      try {
        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
            Accept: 'application/json',
            'User-Agent': 'caldas-zona-sur-aburra-baker/1.0 (+https://github.com)',
          },
          body: new URLSearchParams({ data: query }).toString(),
        });

        const text = await res.text();
        const detail = describeOverpassBody(text);

        if (!res.ok) {
          throw new Error(`Overpass HTTP ${res.status} at ${endpoint}: ${detail}`);
        }

        let data: OsmResponse & { remark?: string };
        try {
          data = JSON.parse(text) as OsmResponse & { remark?: string };
        } catch {
          throw new Error(`Overpass devolvió algo que no es JSON en ${endpoint}: ${detail}`);
        }
        if (typeof data.remark === 'string' && /error/i.test(data.remark)) {
          throw new Error(`Overpass remark en ${endpoint}: ${data.remark}`);
        }

        this.consecutivePrimaryFailures = 0;
        await this.writeCache(cacheFile, data);
        return data;
      } catch (err) {
        lastError = err;
        console.warn(`[bake:aburra] Intento ${attempt}/${maxAttempts} fallido para "${cacheKey}": ${String(err)}`);
        this.endpointIdx = (this.endpointIdx + 1) % OVERPASS_ENDPOINTS.length;
        if (attempt < maxAttempts) {
          const backoffMs = Math.min(120000, 5000 * Math.pow(2, attempt - 1));
          await sleep(backoffMs);
        }
      } finally {
        this.releaseSlot();
      }
    }

    throw new Error(`Failed Overpass query "${cacheKey}": ${String(lastError)}`);
  }

  fetchBoundaries(): Promise<OsmResponse> {
    return this.executeQuery('boundaries_aburra', buildBoundariesOverpassQuery());
  }

  fetchCell(bbox: BBoxLatLng, cellKey: string): Promise<OsmResponse> {
    const query = buildCellOverpassQuery(bbox);
    const hash = crypto.createHash('sha1').update(query).digest('hex').slice(0, 10);
    return this.executeQuery(`cell_${cellKey}_q${hash}`, query);
  }
}
