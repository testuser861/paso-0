/**
 * Uniform visual and collision hull scale applied to vehicles, motorcycles,
 * and characters so roads feel wider without modifying road geometry,
 * building footprints, or map data.
 */
export const ENTITY_SCALE = 0.85;

/**
 * Slightly tighter follow-camera framing scale paired with ENTITY_SCALE so
 * vehicles and characters keep balanced screen presence while streets feel
 * noticeably wider.
 */
export const CAMERA_ENTITY_SCALE = 0.88;
