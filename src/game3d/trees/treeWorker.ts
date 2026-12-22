import { generateTreeModel, type GeneratedTreeModel } from './treeGenerator';
import type { ImpostorAtlasLayout } from './treeImpostorBaker';
import { TREE_MODEL_COUNT, TREE_SPECIES_LIST, TREE_VARIANTS_PER_SPECIES } from './treeSpecies';
import {
  FOLIAGE_ATLAS_SIZE,
  buildCoveragePreservedMipmaps,
  buildFoliageAtlasMipmapsSync,
  dilateRgbaColorRegion,
  type MipLevelData,
} from './treeTextures';

export type TreeWorkerRequest =
  | { id: number; type: 'generateModels' }
  | { id: number; type: 'buildFoliageAtlas' }
  | {
      id: number;
      type: 'postProcessImpostor';
      combinedData: Uint8Array;
      layout: ImpostorAtlasLayout;
    };

export type TreeWorkerResponse =
  | { id: number; type: 'generateModels'; ok: true; models: GeneratedTreeModel[] }
  | { id: number; type: 'buildFoliageAtlas'; ok: true; mipmaps: MipLevelData[] }
  | { id: number; type: 'postProcessImpostor'; ok: true; mipmaps: MipLevelData[] }
  | { id: number; type: 'error'; ok: false; error: string };

function collectModelTransfers(models: ReadonlyArray<GeneratedTreeModel>): Transferable[] {
  const buffers = new Set<ArrayBufferLike>();
  for (let i = 0; i < models.length; i++) {
    const m = models[i];
    for (const raw of [m.lod0, m.lod1]) {
      buffers.add(raw.positions.buffer);
      buffers.add(raw.normals.buffer);
      buffers.add(raw.uvs.buffer);
      buffers.add(raw.colors.buffer);
      buffers.add(raw.windWeights.buffer);
      buffers.add(raw.isLeaf.buffer);
      buffers.add(raw.indices.buffer);
    }
  }
  return Array.from(buffers) as Transferable[];
}

function collectMipTransfers(mipmaps: ReadonlyArray<MipLevelData>): Transferable[] {
  const buffers = new Set<ArrayBufferLike>();
  for (let i = 0; i < mipmaps.length; i++) {
    buffers.add(mipmaps[i].data.buffer);
  }
  return Array.from(buffers) as Transferable[];
}

const workerScope = self as unknown as {
  onmessage: ((ev: MessageEvent<TreeWorkerRequest>) => void) | null;
  postMessage: (msg: TreeWorkerResponse, transfer?: Transferable[]) => void;
};

workerScope.onmessage = (ev: MessageEvent<TreeWorkerRequest>) => {
  const msg = ev.data;
  try {
    if (msg.type === 'generateModels') {
      const models: GeneratedTreeModel[] = [];
      for (let s = 0; s < TREE_SPECIES_LIST.length; s++) {
        for (let v = 0; v < TREE_VARIANTS_PER_SPECIES; v++) {
          const mIdx = s * TREE_VARIANTS_PER_SPECIES + v;
          if (mIdx < TREE_MODEL_COUNT) {
            models.push(generateTreeModel(mIdx));
          }
        }
      }
      workerScope.postMessage(
        { id: msg.id, type: 'generateModels', ok: true, models },
        collectModelTransfers(models)
      );
      return;
    }

    if (msg.type === 'buildFoliageAtlas') {
      if (typeof OffscreenCanvas !== 'function') {
        throw new Error('OffscreenCanvas unavailable in worker');
      }
      const canvas = new OffscreenCanvas(FOLIAGE_ATLAS_SIZE, FOLIAGE_ATLAS_SIZE);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('2D OffscreenCanvas context unavailable');
      }
      const mipmaps = buildFoliageAtlasMipmapsSync(ctx);
      workerScope.postMessage(
        { id: msg.id, type: 'buildFoliageAtlas', ok: true, mipmaps },
        collectMipTransfers(mipmaps)
      );
      return;
    }

    if (msg.type === 'postProcessImpostor') {
      const { combinedData, layout } = msg;
      dilateRgbaColorRegion(
        combinedData,
        layout.atlasW,
        0,
        layout.colorH,
        layout.tileSizePx,
        layout.tileSizePx,
        8,
        128,
        false
      );
      dilateRgbaColorRegion(
        combinedData,
        layout.atlasW,
        layout.colorH,
        layout.normalH,
        layout.normalTileSizePx,
        layout.normalTileSizePx,
        6,
        128,
        true
      );
      const mipmaps = buildCoveragePreservedMipmaps(combinedData, layout.atlasW, layout.atlasH, {
        colorH: layout.colorH,
        colorCols: layout.colorCols,
        colorRows: layout.colorRows,
        normalH: layout.normalH,
        alphaThreshold: 128,
      });
      workerScope.postMessage(
        { id: msg.id, type: 'postProcessImpostor', ok: true, mipmaps },
        collectMipTransfers(mipmaps)
      );
    }
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    workerScope.postMessage({ id: msg.id, type: 'error', ok: false, error });
  }
};
