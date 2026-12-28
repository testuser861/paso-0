import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  getClipperEngineName,
  initClipperWasm,
  isClipperWasmReady,
} from '../../src/world/streaming/experimental/clipperWasm';

const require = createRequire(import.meta.url);

function resolveClipperWasmPath(): string {
  try {
    const pkgJson = require.resolve('clipper2-wasm/package.json');
    const candidate = path.join(path.dirname(pkgJson), 'dist', 'es', 'clipper2z.wasm');
    if (fs.existsSync(candidate)) return candidate;
  } catch {
    // Fallback below for non-standard module layouts
  }
  return path.resolve(process.cwd(), 'node_modules/clipper2-wasm/dist/es/clipper2z.wasm');
}

/**
 * Ensures Clipper2 WASM is loaded in Node audits/tests so measurements match the browser engine.
 * Throws if WASM fails to initialize rather than silently auditing the JS fallback.
 */
export async function ensureClipperWasmNode(): Promise<'clipper2-wasm'> {
  if (isClipperWasmReady()) return 'clipper2-wasm';
  const wasmPath = resolveClipperWasmPath();
  if (!fs.existsSync(wasmPath)) {
    throw new Error(`[clipperWasmNode] No se encontró el binario WASM en: ${wasmPath}`);
  }
  const wasmBinary = fs.readFileSync(wasmPath);
  const ok = await initClipperWasm({ wasmBinary });
  if (!ok || !isClipperWasmReady()) {
    throw new Error(
      `[clipperWasmNode] Falló la inicialización de Clipper2 WASM (motor activo: ${getClipperEngineName()}).`
    );
  }
  return 'clipper2-wasm';
}
