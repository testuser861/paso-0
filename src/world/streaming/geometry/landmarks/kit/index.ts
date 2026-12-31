/**
 * Modular Architectural Landmark Kit
 *
 * Shared, reusable building parts consumed by every custom-remodeled landmark
 * (`basilicaMetropolitana`, `edificioColtejer`, `catedralLasMercedes`, and future additions).
 *
 * Organization:
 * - `core.ts`            : Frame transforms, winding-safe buffer emitters, boxes, panels, discs, drums
 * - `openings.ts`        : Doors, wooden arched portals, framed windows, louvers, ribbon glazing
 * - `roofs.ts`           : Pitched clay-tile gable roofs (U/W), lean-to aisle roofs
 * - `facade.ts`          : Balustrades, dentil courses, balconies, eaves, commercial storefront bands
 * - `props.ts`           : Crosses, urn finials, clock dials, stone benches, banners, flagpole masts
 * - `materials.ts`       : Wall texture presets (`aMatParams`) & facade details (downspouts, meters, plinths)
 * - `trafficSigns.ts`    : Colombian road signs (SR-*, SP-*, SI-*, street nomenclature)
 * - `sidewalkDetails.ts` : Bollards, planters, trash bins, grates, manholes, tactile strips, curb ramps
 * - `roadDetails.ts`     : Speed humps, zebra crossings, yellow grid boxes, road studs
 * - `buildingRules.ts`   : Building/house archetype & element placement rules (OSM + Google 2.5D)
 * - `catalog.ts`         : Unified placement catalog for future map-fill & bake algorithms
 * - `integrity.ts`       : Watertightness & half-edge integrity validator for landmark buffers
 */
export * from './core';
export * from './openings';
export * from './roofs';
export * from './facade';
export * from './props';
export * from './materials';
export * from './trafficSigns';
export * from './sidewalkDetails';
export * from './roadDetails';
export * from './buildingRules';
export * from './catalog';
export * from './integrity';
