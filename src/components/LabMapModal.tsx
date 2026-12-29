import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  Pin,
  RenderingType,
  useMap,
  useMapsLibrary,
  type MapMouseEvent,
} from '@vis.gl/react-google-maps';
import {
  ArrowDown,
  ArrowUp,
  Box,
  Check,
  ChevronLeft,
  ChevronRight,
  Compass,
  Copy,
  Crosshair,
  ExternalLink,
  Grid,
  Loader2,
  MapPin,
  Minus,
  Navigation,
  Plus,
  RotateCcw,
  RotateCw,
  Ruler,
  Search,
  X,
} from 'lucide-react';
import type { AburraManifest } from '../world/streaming/types';
import { worldXZToLatLng } from '../world/streaming/labDiagnosticCapture';
import {
  LAB_PLACE_CATEGORIES,
  LAB_PLACE_CATEGORY_BY_ID,
  approxDistanceMeters,
  buildPlaceCacheKey,
  computeSearchCircleFromBounds,
  computeTileGridRects,
  inspectMapPoint,
  isQuotaOrAuthError,
  resolvePlaceCategory,
  type InspectedLabMapPoint,
  type LabDiscoveredPlace,
  type LabPlaceCategoryId,
} from '../world/streaming/labMapPlaces';
import {
  DEFAULT_25D_TILT_DEG,
  buildBuildingHeightCacheKey,
  clampVectorTilt,
  formatHeightComparison,
  normalizeRotationHeading,
  type BuildingHeightBounds,
  type BuildingHeightResult,
} from '../world/streaming/buildingHeights';
import type { LabHoveredAreaInfo } from '../world/streaming/labAreaLabels';
import { LabCoverageMap } from './LabCoverageMap';

export interface LabMapTeleportItem {
  id: string;
  nombre: string;
  lat: number;
  lng: number;
  tileKey: string | null;
}

interface LabMapModalProps {
  open: boolean;
  manifest: AburraManifest | null;
  activeTileKey: string;
  cameraX: number;
  cameraZ: number;
  editedTileSet: ReadonlySet<string>;
  loadingTile: boolean;
  regionTeleports: ReadonlyArray<LabMapTeleportItem>;
  tunnelDepressedTeleports: ReadonlyArray<LabMapTeleportItem>;
  onClose: () => void;
  onJumpToTile: (tileKey: string) => void;
  onJumpToLatLng: (lat: number, lng: number, label?: string) => void;
  getOsmAreaAtWorldXZ?: (wx: number, wz: number) => LabHoveredAreaInfo | null;
}

type LabMapTypeId = 'hybrid' | 'roadmap' | 'terrain';

interface AutocompleteItem {
  placeId: string;
  mainText: string;
  secondaryText: string;
  prediction: google.maps.places.PlacePrediction;
}

const DEFAULT_VALLE_CENTER = { lat: 6.175, lng: -75.606 };
const PLACE_FIELDS = [
  'id',
  'displayName',
  'location',
  'formattedAddress',
  'primaryType',
  'types',
  'googleMapsURI',
];

function formatDistanceCompact(meters: number): string {
  if (!Number.isFinite(meters) || meters < 0) return '0 m';
  if (meters >= 1000) {
    const km = meters / 1000;
    return `${km >= 10 ? Math.round(km) : km.toFixed(1)} km`;
  }
  return `${Math.round(meters)} m`;
}

function triggerQuotaBanner(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('gmp-quota-exceeded'));
  }
}

function toDiscoveredPlace(
  place: google.maps.places.Place,
  manifest: AburraManifest | null,
  editedTileSet: ReadonlySet<string>,
  activeTileKey: string,
  forcedCategory?: LabPlaceCategoryId
): LabDiscoveredPlace | null {
  const loc = place.location;
  if (!loc) return null;
  const lat = typeof loc.lat === 'function' ? loc.lat() : (loc as unknown as { lat: number }).lat;
  const lng = typeof loc.lng === 'function' ? loc.lng() : (loc as unknown as { lng: number }).lng;
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

  const primaryType = place.primaryType ?? '';
  const types = Array.isArray(place.types) ? place.types : [];
  const categoryId = forcedCategory ?? resolvePlaceCategory(primaryType, types);
  const inspected = inspectMapPoint(lat, lng, manifest, activeTileKey, editedTileSet);

  return {
    id: place.id || `${lat.toFixed(6)},${lng.toFixed(6)}`,
    name: place.displayName || 'Lugar sin nombre',
    address: place.formattedAddress || '',
    lat,
    lng,
    primaryType,
    types,
    categoryId,
    googleMapsURI: place.googleMapsURI ?? null,
    tileKey: inspected?.tileKey ?? null,
    existsInManifest: inspected?.existsInManifest ?? false,
    worldX: inspected?.worldX ?? null,
    worldZ: inspected?.worldZ ?? null,
  };
}

const MAX_REGULAR_GRID_RECTS = 160;

/**
 * Imperatively manages clickable Aburrá tile grid rectangles on the Google Map.
 * Uses viewport culling on `idle` so 2,000+ manifest tiles render smoothly while
 * always showing active and edited tiles.
 */
const TileGridOverlay: React.FC<{
  visible: boolean;
  manifest: AburraManifest | null;
  activeTileKey: string;
  editedTileSet: ReadonlySet<string>;
  onSelectLatLng: (lat: number, lng: number) => void;
}> = ({ visible, manifest, activeTileKey, editedTileSet, onSelectLatLng }) => {
  const map = useMap();
  const rectsRef = useRef<google.maps.Rectangle[]>([]);
  const onSelectRef = useRef(onSelectLatLng);
  onSelectRef.current = onSelectLatLng;

  const allRects = useMemo(() => {
    if (!manifest) return [];
    return computeTileGridRects(manifest, activeTileKey, editedTileSet);
  }, [manifest, activeTileKey, editedTileSet]);

  useEffect(() => {
    const clearRects = () => {
      for (let i = 0; i < rectsRef.current.length; i++) {
        google.maps.event.clearInstanceListeners(rectsRef.current[i]);
        rectsRef.current[i].setMap(null);
      }
      rectsRef.current = [];
    };

    if (!map || !visible || allRects.length === 0) {
      clearRects();
      return;
    }

    const syncVisibleRects = () => {
      clearRects();
      const bounds = map.getBounds();
      const north = bounds?.getNorthEast().lat() ?? 90;
      const south = bounds?.getSouthWest().lat() ?? -90;
      const east = bounds?.getNorthEast().lng() ?? 180;
      const west = bounds?.getSouthWest().lng() ?? -180;

      const regularInView: typeof allRects = [];
      const toDraw: typeof allRects = [];
      for (let i = 0; i < allRects.length; i++) {
        const r = allRects[i];
        if (r.isActive || r.isEdited) {
          toDraw.push(r);
          continue;
        }
        const overlaps = !(r.south > north || r.north < south || r.west > east || r.east < west);
        if (overlaps) {
          regularInView.push(r);
        }
      }

      if (regularInView.length <= MAX_REGULAR_GRID_RECTS) {
        for (let i = 0; i < regularInView.length; i++) toDraw.push(regularInView[i]);
      }

      const created: google.maps.Rectangle[] = [];
      for (let i = 0; i < toDraw.length; i++) {
        const r = toDraw[i];
        const strokeColor = r.isActive ? '#38bdf8' : r.isEdited ? '#fbbf24' : '#cbd5e1';
        const fillColor = r.isActive ? '#38bdf8' : r.isEdited ? '#f59e0b' : '#0f172a';
        const rect = new google.maps.Rectangle({
          map,
          bounds: {
            north: r.north,
            south: r.south,
            east: r.east,
            west: r.west,
          },
          strokeColor,
          strokeOpacity: r.isActive ? 0.95 : r.isEdited ? 0.85 : 0.34,
          strokeWeight: r.isActive ? 2.5 : r.isEdited ? 1.8 : 0.8,
          fillColor,
          fillOpacity: r.isActive ? 0.14 : r.isEdited ? 0.1 : 0.0,
          clickable: true,
          zIndex: r.isActive ? 4 : r.isEdited ? 3 : 1,
        });
        rect.addListener('click', (ev: google.maps.MapMouseEvent) => {
          if (!ev.latLng) return;
          onSelectRef.current(ev.latLng.lat(), ev.latLng.lng());
        });
        created.push(rect);
      }
      rectsRef.current = created;
    };

    syncVisibleRects();
    const idleListener = map.addListener('idle', syncVisibleRects);

    return () => {
      idleListener.remove();
      clearRects();
    };
  }, [map, visible, allRects]);

  return null;
};

/** Draws the exact roof bounding box returned by Google Solar API for the measured building. */
const BuildingBoundsOverlay: React.FC<{ bounds: BuildingHeightBounds | null }> = ({ bounds }) => {
  const map = useMap();
  const rectRef = useRef<google.maps.Rectangle | null>(null);

  useEffect(() => {
    if (rectRef.current) {
      rectRef.current.setMap(null);
      rectRef.current = null;
    }
    if (!map || !bounds) return;

    rectRef.current = new google.maps.Rectangle({
      map,
      bounds: {
        north: bounds.north,
        south: bounds.south,
        east: bounds.east,
        west: bounds.west,
      },
      strokeColor: '#22d3ee',
      strokeOpacity: 0.95,
      strokeWeight: 2.5,
      fillColor: '#22d3ee',
      fillOpacity: 0.16,
      clickable: false,
      zIndex: 10,
    });

    return () => {
      if (rectRef.current) {
        rectRef.current.setMap(null);
        rectRef.current = null;
      }
    };
  }, [map, bounds]);

  return null;
};

interface MapWorkspaceProps {
  manifest: AburraManifest | null;
  activeTileKey: string;
  cameraLatLng: { lat: number; lng: number };
  editedTileSet: ReadonlySet<string>;
  loadingTile: boolean;
  mapType: LabMapTypeId;
  showTileGrid: boolean;
  is25D: boolean;
  activeCategoryId: LabPlaceCategoryId | null;
  places: ReadonlyArray<LabDiscoveredPlace>;
  selectedPlace: LabDiscoveredPlace | null;
  inspectedPoint: InspectedLabMapPoint | null;
  buildingHeightResult: BuildingHeightResult | null;
  fetchingHeight: boolean;
  searchQuery: string;
  autocompleteOpen: boolean;
  searchingPlaces: boolean;
  onMapTypeChange: (t: LabMapTypeId) => void;
  onToggleTileGrid: () => void;
  onToggle25D: () => void;
  onSelectPlace: (place: LabDiscoveredPlace | null) => void;
  onInspectLatLng: (lat: number, lng: number, placed?: LabDiscoveredPlace | null) => void;
  onQueryBuildingHeight: (lat: number, lng: number) => void;
  onPlacesLoaded: (items: LabDiscoveredPlace[], categoryId: LabPlaceCategoryId) => void;
  onSearchingChange: (v: boolean) => void;
  onPlacesError: (msg: string | null) => void;
  onAutocompleteSuggestions: (items: AutocompleteItem[]) => void;
  onAutocompleteLoading: (v: boolean) => void;
  onJumpToLatLng: (lat: number, lng: number, label?: string) => void;
  onCopyCoords: (lat: number, lng: number) => void;
  copiedCoords: boolean;
  searchTriggerNonce: number;
  panTarget: { lat: number; lng: number; zoom?: number; nonce: number } | null;
  selectionHandlerRef: React.MutableRefObject<((item: AutocompleteItem) => void) | null>;
}

const MapWorkspace: React.FC<MapWorkspaceProps> = ({
  manifest,
  activeTileKey,
  cameraLatLng,
  editedTileSet,
  loadingTile,
  mapType,
  showTileGrid,
  is25D,
  activeCategoryId,
  places,
  selectedPlace,
  inspectedPoint,
  buildingHeightResult,
  fetchingHeight,
  searchQuery,
  autocompleteOpen,
  searchingPlaces,
  onMapTypeChange,
  onToggleTileGrid,
  onToggle25D,
  onSelectPlace,
  onInspectLatLng,
  onQueryBuildingHeight,
  onPlacesLoaded,
  onSearchingChange,
  onPlacesError,
  onAutocompleteSuggestions,
  onAutocompleteLoading,
  onJumpToLatLng,
  onCopyCoords,
  copiedCoords,
  searchTriggerNonce,
  panTarget,
  selectionHandlerRef,
}) => {
  const map = useMap();
  const placesLib = useMapsLibrary('places');

  const sessionTokenRef = useRef<google.maps.places.AutocompleteSessionToken | null>(null);
  const lastAutocompleteKeyRef = useRef<string>('');
  const placeCacheRef = useRef<Record<string, LabDiscoveredPlace[]>>({});
  const lastSearchNonceRef = useRef<number>(0);
  const [vectorSupported, setVectorSupported] = useState(true);

  useEffect(() => {
    if (!map) return;
    const checkVector = () => setVectorSupported(map.getRenderingType?.() === 'VECTOR');
    checkVector();
    const rtListener = map.addListener?.('renderingtype_changed', checkVector);
    return () => {
      rtListener?.remove?.();
    };
  }, [map]);

  // Sync vector 2.5D tilt/heading smoothly when toggling 2.5D mode (only when Vector WebGL map is active)
  useEffect(() => {
    if (!map) return;
    const isVector = map.getRenderingType?.() === 'VECTOR';
    if (is25D) {
      const targetZoom = Math.max(map.getZoom() ?? 16, 17.5);
      if (isVector && map.moveCamera) {
        map.moveCamera({
          zoom: targetZoom,
          tilt: clampVectorTilt(DEFAULT_25D_TILT_DEG, targetZoom),
        });
      } else {
        map.setZoom(targetZoom);
      }
    } else if (isVector && map.moveCamera) {
      map.moveCamera({
        tilt: 0,
        heading: 0,
      });
    }
  }, [map, is25D]);

  // Sync mapType imperatively in case controlled prop lags
  useEffect(() => {
    if (map && map.getMapTypeId() !== mapType) {
      map.setMapTypeId(mapType);
    }
  }, [map, mapType]);

  // Smooth pan/zoom when triggered from sidebar list, autocomplete, or recenter button
  useEffect(() => {
    if (!map || !panTarget) return;
    map.panTo({ lat: panTarget.lat, lng: panTarget.lng });
    if (typeof panTarget.zoom === 'number') {
      map.setZoom(panTarget.zoom);
    }
  }, [map, panTarget]);

  // Keep a single reusable AutocompleteSessionToken per search flow
  const ensureSessionToken = useCallback(() => {
    if (!placesLib) return null;
    if (!sessionTokenRef.current) {
      sessionTokenRef.current = new placesLib.AutocompleteSessionToken();
    }
    return sessionTokenRef.current;
  }, [placesLib]);

  // Debounced Places API (New) AutocompleteSuggestion — zero legacy AutocompleteService
  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!autocompleteOpen || trimmed.length < 2 || !placesLib) {
      if (trimmed.length < 2) {
        onAutocompleteSuggestions([]);
        lastAutocompleteKeyRef.current = '';
      }
      return;
    }

    const requestKey = `${trimmed.toLowerCase()}`;
    if (lastAutocompleteKeyRef.current === requestKey) return;

    const timer = window.setTimeout(() => {
      const token = ensureSessionToken();
      if (!token) return;
      onAutocompleteLoading(true);
      onPlacesError(null);
      const bounds = map?.getBounds();
      const center = map?.getCenter();
      const locationBias: google.maps.places.LocationBias | undefined = bounds
        ? bounds
        : center
          ? { center: { lat: center.lat(), lng: center.lng() }, radius: 15000 }
          : { center: cameraLatLng, radius: 15000 };

      placesLib.AutocompleteSuggestion.fetchAutocompleteSuggestions({
        input: trimmed,
        sessionToken: token,
        locationBias,
        includedRegionCodes: ['co'],
        language: 'es',
      })
        .then(({ suggestions }) => {
          lastAutocompleteKeyRef.current = requestKey;
          const mapped: AutocompleteItem[] = [];
          for (let i = 0; i < suggestions.length; i++) {
            const pred = suggestions[i].placePrediction;
            if (!pred) continue;
            mapped.push({
              placeId: pred.placeId,
              mainText: pred.mainText?.text || pred.text?.text || 'Lugar',
              secondaryText: pred.secondaryText?.text || '',
              prediction: pred,
            });
          }
          onAutocompleteSuggestions(mapped);
        })
        .catch((err) => {
          lastAutocompleteKeyRef.current = requestKey;
          onAutocompleteSuggestions([]);
          if (isQuotaOrAuthError(err)) {
            triggerQuotaBanner();
            onPlacesError('Se alcanzó la cuota de Google Maps Platform para búsquedas.');
          } else {
            onPlacesError('No se pudieron cargar sugerencias de lugares.');
          }
        })
        .finally(() => {
          onAutocompleteLoading(false);
        });
    }, 350);

    return () => window.clearTimeout(timer);
  }, [
    searchQuery,
    autocompleteOpen,
    placesLib,
    map,
    cameraLatLng,
    ensureSessionToken,
    onAutocompleteSuggestions,
    onAutocompleteLoading,
    onPlacesError,
  ]);

  // Register autocomplete selection handler (completes session with fetchFields & resets token)
  useEffect(() => {
    selectionHandlerRef.current = (item: AutocompleteItem) => {
      if (!placesLib) return;
      onSearchingChange(true);
      onPlacesError(null);
      const place = item.prediction.toPlace();
      place
        .fetchFields({ fields: PLACE_FIELDS })
        .then(({ place: fetched }) => {
          sessionTokenRef.current = null;
          lastAutocompleteKeyRef.current = '';
          const discovered = toDiscoveredPlace(fetched, manifest, editedTileSet, activeTileKey);
          if (discovered) {
            onSelectPlace(discovered);
            onInspectLatLng(discovered.lat, discovered.lng, discovered);
            if (map) {
              map.panTo({ lat: discovered.lat, lng: discovered.lng });
              map.setZoom(Math.max(map.getZoom() ?? 16, 18));
            }
          } else {
            onPlacesError('El lugar seleccionado no tiene coordenadas disponibles.');
          }
        })
        .catch((err) => {
          sessionTokenRef.current = null;
          if (isQuotaOrAuthError(err)) {
            triggerQuotaBanner();
            onPlacesError('Se alcanzó la cuota de Google Maps Platform.');
          } else {
            onPlacesError('No se pudo obtener el detalle de ese lugar.');
          }
        })
        .finally(() => {
          onSearchingChange(false);
        });
    };
    return () => {
      selectionHandlerRef.current = null;
    };
  }, [
    selectionHandlerRef,
    placesLib,
    manifest,
    editedTileSet,
    activeTileKey,
    map,
    onSelectPlace,
    onInspectLatLng,
    onSearchingChange,
    onPlacesError,
  ]);

  // Explicit-action Places API (New) searchNearby — ONLY fired when user clicks a category or "Buscar en esta vista"
  useEffect(() => {
    if (searchTriggerNonce === 0 || searchTriggerNonce === lastSearchNonceRef.current) return;
    if (!activeCategoryId || !placesLib || !map) return;
    lastSearchNonceRef.current = searchTriggerNonce;

    const category = LAB_PLACE_CATEGORY_BY_ID[activeCategoryId];
    const bounds = map.getBounds();
    const mapCenter = map.getCenter();
    const fallbackCenter = mapCenter
      ? { lat: mapCenter.lat(), lng: mapCenter.lng() }
      : cameraLatLng;
    const circle = bounds
      ? computeSearchCircleFromBounds({
          north: bounds.getNorthEast().lat(),
          east: bounds.getNorthEast().lng(),
          south: bounds.getSouthWest().lat(),
          west: bounds.getSouthWest().lng(),
        })
      : {
          center: fallbackCenter,
          radius: 1500,
        };

    const cacheKey = buildPlaceCacheKey(
      activeCategoryId,
      circle.center.lat,
      circle.center.lng,
      circle.radius
    );
    const cached = placeCacheRef.current[cacheKey];
    if (cached) {
      onPlacesError(null);
      onPlacesLoaded(cached, activeCategoryId);
      return;
    }

    onSearchingChange(true);
    onPlacesError(null);

    placesLib.Place.searchNearby({
      fields: PLACE_FIELDS,
      locationRestriction: {
        center: circle.center,
        radius: circle.radius,
      },
      includedTypes: [...category.includedTypes],
      maxResultCount: 20,
      language: 'es',
    })
      .then(({ places: found }) => {
        const list: LabDiscoveredPlace[] = [];
        for (let i = 0; i < (found?.length ?? 0); i++) {
          const item = toDiscoveredPlace(
            found[i],
            manifest,
            editedTileSet,
            activeTileKey,
            activeCategoryId
          );
          if (item) list.push(item);
        }
        list.sort(
          (a, b) =>
            approxDistanceMeters(circle.center.lat, circle.center.lng, a.lat, a.lng) -
            approxDistanceMeters(circle.center.lat, circle.center.lng, b.lat, b.lng)
        );
        placeCacheRef.current[cacheKey] = list;
        onPlacesLoaded(list, activeCategoryId);
      })
      .catch((err) => {
        if (isQuotaOrAuthError(err)) {
          triggerQuotaBanner();
          onPlacesError('Se alcanzó la cuota de Google Maps Platform para Places.');
        } else {
          onPlacesError('No se pudieron consultar lugares en esta vista.');
        }
        onPlacesLoaded([], activeCategoryId);
      })
      .finally(() => {
        onSearchingChange(false);
      });
  }, [
    searchTriggerNonce,
    activeCategoryId,
    placesLib,
    map,
    cameraLatLng,
    manifest,
    editedTileSet,
    activeTileKey,
    onPlacesLoaded,
    onSearchingChange,
    onPlacesError,
  ]);

  const handleMapClick = useCallback(
    (ev: MapMouseEvent) => {
      const latLng = ev.detail.latLng;
      if (!latLng) return;
      onInspectLatLng(latLng.lat, latLng.lng, null);

      const placeId = ev.detail.placeId;
      if (placeId && placesLib) {
        onSearchingChange(true);
        onPlacesError(null);
        const place = new placesLib.Place({ id: placeId });
        place
          .fetchFields({ fields: PLACE_FIELDS })
          .then(({ place: fetched }) => {
            const discovered = toDiscoveredPlace(fetched, manifest, editedTileSet, activeTileKey);
            if (discovered) {
              onSelectPlace(discovered);
              onInspectLatLng(discovered.lat, discovered.lng, discovered);
            }
          })
          .catch((err) => {
            if (isQuotaOrAuthError(err)) {
              triggerQuotaBanner();
              onPlacesError('Se alcanzó la cuota de Google Maps Platform.');
            }
          })
          .finally(() => {
            onSearchingChange(false);
          });
      }
    },
    [
      placesLib,
      manifest,
      editedTileSet,
      activeTileKey,
      onInspectLatLng,
      onSelectPlace,
      onSearchingChange,
      onPlacesError,
    ]
  );

  const handleZoom = (delta: number) => {
    if (!map) return;
    map.setZoom((map.getZoom() ?? 16) + delta);
  };

  const handleRotate = (deltaDeg: number) => {
    if (!map || map.getRenderingType?.() !== 'VECTOR') return;
    const current = map.getHeading() ?? 0;
    map.setHeading(normalizeRotationHeading(current + deltaDeg));
  };

  const handleResetNorth = () => {
    if (!map || map.getRenderingType?.() !== 'VECTOR') return;
    map.setHeading(0);
  };

  const handleTiltStep = (deltaDeg: number) => {
    if (!map || map.getRenderingType?.() !== 'VECTOR') return;
    const current = map.getTilt() ?? 0;
    const zoom = map.getZoom() ?? 17;
    map.setTilt(clampVectorTilt(current + deltaDeg, zoom));
  };

  const handleRecenter = () => {
    if (!map) return;
    map.panTo(cameraLatLng);
    map.setZoom(Math.max(map.getZoom() ?? 16, 17));
  };

  const selectedCategory = selectedPlace ? LAB_PLACE_CATEGORY_BY_ID[selectedPlace.categoryId] : null;
  const heightBounds =
    buildingHeightResult &&
    buildingHeightResult.boundingBox &&
    inspectedPoint &&
    buildBuildingHeightCacheKey(buildingHeightResult.lat, buildingHeightResult.lng) ===
      buildBuildingHeightCacheKey(inspectedPoint.lat, inspectedPoint.lng)
      ? buildingHeightResult.boundingBox
      : null;

  return (
    <div className="relative w-full h-full min-h-[300px]">
      <GoogleMap
        mapId="DEMO_MAP_ID"
        renderingType={RenderingType.VECTOR}
        internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
        defaultCenter={cameraLatLng}
        defaultZoom={16}
        mapTypeId={mapType}
        gestureHandling="greedy"
        tiltInteractionEnabled
        headingInteractionEnabled
        disableDefaultUI
        streetViewControl
        scaleControl
        onClick={handleMapClick}
        className="w-full h-full"
      >
        <TileGridOverlay
          visible={showTileGrid}
          manifest={manifest}
          activeTileKey={activeTileKey}
          editedTileSet={editedTileSet}
          onSelectLatLng={(lat, lng) => onInspectLatLng(lat, lng, null)}
        />

        <BuildingBoundsOverlay bounds={heightBounds} />

        {/* Current 3D Lab Camera Marker */}
        <AdvancedMarker position={cameraLatLng} title={`Cámara actual (Lab) · Tile ${activeTileKey}`} zIndex={50}>
          <div className="relative flex items-center justify-center">
            <span className="absolute w-7 h-7 rounded-full bg-cyan-400/25 border border-cyan-300/60" />
            <span className="relative w-3.5 h-3.5 rounded-full bg-cyan-400 border-2 border-white shadow-md" />
          </div>
        </AdvancedMarker>

        {/* Inspected point marker (when clicking empty map or choosing a place without category marker) */}
        {inspectedPoint && !selectedPlace && (
          <AdvancedMarker
            position={{ lat: inspectedPoint.lat, lng: inspectedPoint.lng }}
            title={`Punto seleccionado · Tile ${inspectedPoint.tileKey}`}
            zIndex={60}
          >
            <Pin background="#0ea5e9" borderColor="#e0f2fe" glyphColor="#ffffff" scale={1.05} />
          </AdvancedMarker>
        )}

        {/* Discovered place markers */}
        {places.map((place) => {
          const cat = LAB_PLACE_CATEGORY_BY_ID[place.categoryId];
          const isSelected = selectedPlace?.id === place.id;
          return (
            <AdvancedMarker
              key={place.id}
              position={{ lat: place.lat, lng: place.lng }}
              title={place.name}
              zIndex={isSelected ? 70 : 30}
              onClick={() => {
                onSelectPlace(place);
                onInspectLatLng(place.lat, place.lng, place);
              }}
            >
              <Pin
                background={cat.color}
                borderColor={isSelected ? '#ffffff' : cat.borderColor}
                glyphText={cat.glyph}
                scale={isSelected ? 1.2 : 0.96}
              />
            </AdvancedMarker>
          );
        })}

        {/* Selected place when picked via autocomplete or map POI click (not in current list) */}
        {selectedPlace && !places.some((p) => p.id === selectedPlace.id) && (
          <AdvancedMarker
            position={{ lat: selectedPlace.lat, lng: selectedPlace.lng }}
            title={selectedPlace.name}
            zIndex={70}
          >
            <Pin
              background={selectedCategory?.color ?? '#0ea5e9'}
              borderColor="#ffffff"
              glyphText={selectedCategory?.glyph ?? '📍'}
              scale={1.22}
            />
          </AdvancedMarker>
        )}

        {/* InfoWindow for selected place */}
        {selectedPlace && (
          <InfoWindow
            position={{ lat: selectedPlace.lat, lng: selectedPlace.lng }}
            pixelOffset={[0, -34]}
            onCloseClick={() => onSelectPlace(null)}
          >
            <div className="min-w-[210px] max-w-[260px] p-1 text-slate-900 font-sans">
              <div className="flex items-start justify-between gap-2">
                <div className="text-xs font-bold leading-snug">{selectedPlace.name}</div>
              </div>
              <div className="mt-0.5 text-[11px] font-semibold text-slate-600">
                {selectedCategory?.label ?? 'Lugar'}
                {selectedPlace.tileKey ? ` · Tile ${selectedPlace.tileKey}` : ''}
              </div>
              {selectedPlace.address && (
                <p className="mt-1 text-[11px] text-slate-600 leading-snug">{selectedPlace.address}</p>
              )}
              <div className="mt-2 flex flex-wrap gap-1.5">
                {selectedPlace.existsInManifest && (
                  <button
                    type="button"
                    disabled={loadingTile}
                    onClick={() => onJumpToLatLng(selectedPlace.lat, selectedPlace.lng, selectedPlace.name)}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-md bg-sky-600 hover:bg-sky-500 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <Navigation className="w-3 h-3" />
                    <span>Ir aquí en 3D</span>
                  </button>
                )}
                <button
                  type="button"
                  disabled={fetchingHeight}
                  onClick={() => onQueryBuildingHeight(selectedPlace.lat, selectedPlace.lng)}
                  className="flex items-center gap-1 px-2 py-1 rounded-md bg-cyan-600 hover:bg-cyan-500 text-white text-[11px] font-semibold cursor-pointer disabled:opacity-50"
                >
                  {fetchingHeight ? <Loader2 className="w-3 h-3 animate-spin" /> : <Ruler className="w-3 h-3" />}
                  <span>Altura</span>
                </button>
                <button
                  type="button"
                  onClick={() => onCopyCoords(selectedPlace.lat, selectedPlace.lng)}
                  className="flex items-center gap-1 px-2 py-1 rounded-md bg-slate-200 hover:bg-slate-300 text-slate-800 text-[11px] font-semibold cursor-pointer"
                >
                  {copiedCoords ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedCoords ? 'Copiado' : 'GPS'}</span>
                </button>
                {selectedPlace.googleMapsURI && (
                  <a
                    href={selectedPlace.googleMapsURI}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1 px-2 py-1 rounded-md bg-emerald-100 hover:bg-emerald-200 text-emerald-900 text-[11px] font-semibold"
                  >
                    <ExternalLink className="w-3 h-3" />
                    <span>Maps</span>
                  </a>
                )}
              </div>
            </div>
          </InfoWindow>
        )}
      </GoogleMap>

      {/* Top-right floating layer & grid controls */}
      <div className="pointer-events-auto absolute top-4 right-4 flex flex-wrap items-center justify-end gap-2">
        <div
          className="flex items-center p-1 rounded-xl bg-[#0a111d]/90 backdrop-blur-md border border-white/15 shadow-xl"
          role="group"
          aria-label="Estilo del mapa"
        >
          {(
            [
              { id: 'hybrid', label: 'Satélite' },
              { id: 'roadmap', label: 'Mapa' },
              { id: 'terrain', label: 'Relieve' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => onMapTypeChange(opt.id)}
              className={`px-2.5 py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                mapType === opt.id
                  ? 'bg-sky-500 text-white'
                  : 'text-slate-300 hover:text-white hover:bg-white/10'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <button
          type="button"
          data-testid="lab-map-toggle-25d"
          onClick={onToggle25D}
          aria-pressed={is25D}
          title="Vista 2.5D con edificios extruidos e inclinación (requiere WebGL)"
          className={`flex items-center gap-1.5 px-3 py-2 rounded-xl border backdrop-blur-md shadow-xl text-xs font-semibold transition-colors cursor-pointer ${
            is25D
              ? 'bg-cyan-500/30 border-cyan-300/70 text-cyan-100'
              : 'bg-[#0a111d]/90 border-white/15 text-slate-200 hover:bg-[#132036]'
          }`}
        >
          <Box className="w-3.5 h-3.5" />
          <span>2.5D</span>
        </button>

        <button
          type="button"
          onClick={onToggleTileGrid}
          aria-pressed={showTileGrid}
          className={`flex items-center gap-1.5 px-3 py-2 rounded-xl border backdrop-blur-md shadow-xl text-xs font-semibold transition-colors cursor-pointer ${
            showTileGrid
              ? 'bg-amber-500/25 border-amber-400/60 text-amber-100'
              : 'bg-[#0a111d]/90 border-white/15 text-slate-200 hover:bg-[#132036]'
          }`}
        >
          <Grid className="w-3.5 h-3.5" />
          <span>Cuadrícula</span>
        </button>
      </div>

      {/* Bottom-left subtle legend (compact, unobtrusive) */}
      <div className="pointer-events-none hidden sm:flex items-center gap-3 absolute bottom-7 left-4 px-3 py-1.5 rounded-xl bg-[#0a111d]/85 backdrop-blur-md border border-white/10 text-[11px] text-slate-300 shadow-lg">
        <span className="flex items-center gap-1.5">
          <span className="w-2.5 h-2.5 rounded-full bg-cyan-400 border border-white/80 inline-block" /> Cámara 3D
        </span>
        {showTileGrid && (
          <>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm border border-sky-400 bg-sky-400/25 inline-block" /> Actual
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-sm border border-amber-400 bg-amber-400/25 inline-block" /> Editada
            </span>
          </>
        )}
        {is25D && !vectorSupported && (
          <span className="text-amber-200 font-semibold">
            2.5D inclinado requiere WebGL
          </span>
        )}
        {searchingPlaces && (
          <span className="flex items-center gap-1 text-sky-300 font-semibold">
            <Loader2 className="w-3 h-3 animate-spin" /> Buscando…
          </span>
        )}
      </div>

      {/* Bottom-right custom 2.5D orbit + zoom + recenter controls */}
      <div className="pointer-events-auto absolute bottom-24 right-4 flex flex-col gap-1.5 items-end">
        {is25D && vectorSupported && (
          <div
            data-testid="lab-map-25d-controls"
            className="flex flex-col rounded-xl bg-[#0a111d]/90 border border-cyan-400/35 shadow-xl overflow-hidden"
          >
            <button
              type="button"
              onClick={() => handleRotate(-30)}
              title="Girar cámara a la izquierda"
              aria-label="Girar mapa 30° a la izquierda"
              className="w-9 h-8 flex items-center justify-center text-cyan-200 hover:bg-cyan-500/20 border-b border-white/10 cursor-pointer transition-colors"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => handleRotate(30)}
              title="Girar cámara a la derecha"
              aria-label="Girar mapa 30° a la derecha"
              className="w-9 h-8 flex items-center justify-center text-cyan-200 hover:bg-cyan-500/20 border-b border-white/10 cursor-pointer transition-colors"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={handleResetNorth}
              title="Orientar al norte"
              aria-label="Orientar mapa al norte"
              className="w-9 h-7 flex items-center justify-center text-[10px] font-bold text-slate-200 hover:bg-cyan-500/20 border-b border-white/10 cursor-pointer transition-colors"
            >
              N
            </button>
            <button
              type="button"
              onClick={() => handleTiltStep(10)}
              title="Aumentar inclinación 2.5D"
              aria-label="Aumentar inclinación"
              className="w-9 h-7 flex items-center justify-center text-slate-200 hover:bg-cyan-500/20 border-b border-white/10 cursor-pointer transition-colors"
            >
              <ArrowUp className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => handleTiltStep(-10)}
              title="Reducir inclinación 2.5D"
              aria-label="Reducir inclinación"
              className="w-9 h-7 flex items-center justify-center text-slate-200 hover:bg-cyan-500/20 cursor-pointer transition-colors"
            >
              <ArrowDown className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
        <button
          type="button"
          onClick={handleRecenter}
          title="Centrar en cámara actual del Laboratorio"
          aria-label="Centrar en cámara actual del Laboratorio"
          className="w-9 h-9 flex items-center justify-center rounded-xl bg-[#0a111d]/90 hover:bg-[#17253d] border border-white/15 text-cyan-300 shadow-xl cursor-pointer transition-colors"
        >
          <Crosshair className="w-4 h-4" />
        </button>
        <div className="flex flex-col rounded-xl bg-[#0a111d]/90 border border-white/15 shadow-xl overflow-hidden">
          <button
            type="button"
            onClick={() => handleZoom(1)}
            title="Acercar"
            aria-label="Acercar mapa"
            className="w-9 h-9 flex items-center justify-center text-slate-100 hover:bg-white/10 border-b border-white/10 cursor-pointer transition-colors"
          >
            <Plus className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => handleZoom(-1)}
            title="Alejar"
            aria-label="Alejar mapa"
            className="w-9 h-9 flex items-center justify-center text-slate-100 hover:bg-white/10 cursor-pointer transition-colors"
          >
            <Minus className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
};

export const LabMapModal: React.FC<LabMapModalProps> = ({
  open,
  manifest,
  activeTileKey,
  cameraX,
  cameraZ,
  editedTileSet,
  loadingTile,
  regionTeleports,
  tunnelDepressedTeleports,
  onClose,
  onJumpToTile,
  onJumpToLatLng,
  getOsmAreaAtWorldXZ,
}) => {
  const apiKey = (import.meta.env.VITE_GOOGLE_MAPS_API_KEY as string | undefined)?.trim() ?? '';

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<'explore' | 'coverage'>('explore');
  const [mapType, setMapType] = useState<LabMapTypeId>('hybrid');
  const [showTileGrid, setShowTileGrid] = useState(true);
  const [is25D, setIs25D] = useState(false);
  const [tileInput, setTileInput] = useState(activeTileKey);
  const [searchQuery, setSearchQuery] = useState('');
  const [autocompleteOpen, setAutocompleteOpen] = useState(false);
  const [autocompleteItems, setAutocompleteItems] = useState<AutocompleteItem[]>([]);
  const [autocompleteLoading, setAutocompleteLoading] = useState(false);
  const [activeCategoryId, setActiveCategoryId] = useState<LabPlaceCategoryId | null>(null);
  const [places, setPlaces] = useState<LabDiscoveredPlace[]>([]);
  const [selectedPlace, setSelectedPlace] = useState<LabDiscoveredPlace | null>(null);
  const [inspectedPoint, setInspectedPoint] = useState<InspectedLabMapPoint | null>(null);
  const [buildingHeightResult, setBuildingHeightResult] = useState<BuildingHeightResult | null>(null);
  const [fetchingHeight, setFetchingHeight] = useState(false);
  const [searchingPlaces, setSearchingPlaces] = useState(false);
  const [placesError, setPlacesError] = useState<string | null>(null);
  const [copiedCoords, setCopiedCoords] = useState(false);
  const [searchTriggerNonce, setSearchTriggerNonce] = useState(0);
  const [panTarget, setPanTarget] = useState<{ lat: number; lng: number; zoom?: number; nonce: number } | null>(null);

  const selectionHandlerRef = useRef<((item: AutocompleteItem) => void) | null>(null);
  const heightCacheRef = useRef<Record<string, BuildingHeightResult>>({});
  const tunnelTpIndexRef = useRef(0);

  useEffect(() => {
    setTileInput(activeTileKey);
  }, [activeTileKey]);

  const cameraLatLng = useMemo(() => {
    if (!manifest) return DEFAULT_VALLE_CENTER;
    return worldXZToLatLng(cameraX, cameraZ, manifest.origin);
  }, [manifest, cameraX, cameraZ]);

  // Reset transient dropdown state when modal closes
  useEffect(() => {
    if (!open) {
      setAutocompleteOpen(false);
    }
  }, [open]);

  // Capture Escape to close autocomplete first, then modal, without leaking to LabModeController
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (autocompleteOpen) {
          setAutocompleteOpen(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, autocompleteOpen, onClose]);

  const handleInspectLatLng = useCallback(
    (lat: number, lng: number, placed?: LabDiscoveredPlace | null) => {
      const point = inspectMapPoint(lat, lng, manifest, activeTileKey, editedTileSet);
      setInspectedPoint(point);
      const cacheKey = buildBuildingHeightCacheKey(lat, lng);
      setBuildingHeightResult(heightCacheRef.current[cacheKey] ?? null);
      if (placed === null) {
        setSelectedPlace(null);
      } else if (placed) {
        setSelectedPlace(placed);
      }
    },
    [manifest, activeTileKey, editedTileSet]
  );

  const handleToggle25D = useCallback(() => {
    setIs25D((prev) => {
      const next = !prev;
      if (next && mapType === 'hybrid') {
        setMapType('roadmap');
      }
      return next;
    });
  }, [mapType]);

  const handleQueryBuildingHeight = useCallback(async (lat: number, lng: number) => {
    const cacheKey = buildBuildingHeightCacheKey(lat, lng);
    const cached = heightCacheRef.current[cacheKey];
    if (cached) {
      setBuildingHeightResult({ ...cached, cached: true });
      return;
    }

    setFetchingHeight(true);
    try {
      const params = new URLSearchParams({
        lat: lat.toFixed(6),
        lng: lng.toFixed(6),
      });
      const res = await fetch(`/api/gmp/building-height?${params.toString()}`);
      const data = (await res.json()) as BuildingHeightResult;
      if (res.status === 429 || data.status === 'quota_exceeded') {
        triggerQuotaBanner();
      }
      if (data.status === 'ok' || data.status === 'no_coverage') {
        heightCacheRef.current[cacheKey] = data;
      }
      setBuildingHeightResult(data);
    } catch {
      setBuildingHeightResult({
        status: 'error',
        lat,
        lng,
        message: 'No se pudo consultar el servicio de altura del edificio.',
        groundElevationM: null,
        groundResolutionM: null,
        imageryQuality: null,
        imageryDate: null,
        buildingCenter: null,
        boundingBox: null,
        roofAreaM2: null,
        groundAreaM2: null,
        roofSegmentCount: 0,
        maxRoofElevationM: null,
        minRoofElevationM: null,
        avgRoofElevationM: null,
        heightAboveGroundM: null,
        eaveHeightAboveGroundM: null,
        avgHeightAboveGroundM: null,
        primaryPitchDegrees: null,
        estimatedFloors: null,
        confidence: null,
        segments: [],
      });
    } finally {
      setFetchingHeight(false);
    }
  }, []);

  const handleCopyCoords = useCallback(async (lat: number, lng: number) => {
    const text = `${lat.toFixed(6)}, ${lng.toFixed(6)}`;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCoords(true);
      window.setTimeout(() => setCopiedCoords(false), 1800);
    } catch {
      setCopiedCoords(false);
    }
  }, []);

  const handleCategoryClick = (catId: LabPlaceCategoryId) => {
    if (activeCategoryId === catId) {
      setActiveCategoryId(null);
      setPlaces([]);
      setSelectedPlace(null);
      setPlacesError(null);
      return;
    }
    setActiveCategoryId(catId);
    setSelectedPlace(null);
    setPlacesError(null);
    setSearchTriggerNonce((n) => n + 1);
  };

  const handleSearchInView = () => {
    if (!activeCategoryId) return;
    setPlacesError(null);
    setSearchTriggerNonce((n) => n + 1);
  };

  const handleJumpAndCloseTile = (tileKey: string) => {
    onJumpToTile(tileKey);
    onClose();
  };

  const handleJumpAndCloseLatLng = (lat: number, lng: number, label?: string) => {
    onJumpToLatLng(lat, lng, label);
    onClose();
  };

  const handleCycleTunnelTeleport = () => {
    if (tunnelDepressedTeleports.length === 0) return;
    const idx = tunnelTpIndexRef.current % tunnelDepressedTeleports.length;
    const chosen = tunnelDepressedTeleports[idx];
    tunnelTpIndexRef.current = (idx + 1) % tunnelDepressedTeleports.length;
    handleJumpAndCloseLatLng(chosen.lat, chosen.lng, chosen.nombre);
  };

  const stopProp = (e: React.SyntheticEvent) => {
    e.stopPropagation();
  };

  if (!open) return null;

  const activeCategory = activeCategoryId ? LAB_PLACE_CATEGORY_BY_ID[activeCategoryId] : null;

  return (
    <div
      data-testid="lab-map-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Mapa navegable del Laboratorio"
      className="fixed inset-0 z-[90] flex bg-[#060b14] text-slate-100 pointer-events-auto select-none font-sans overflow-hidden"
      onPointerDown={stopProp}
      onWheel={stopProp}
      onKeyDown={stopProp}
    >
      {/* Collapsible Left Sidebar */}
      <aside
        className={`relative z-20 flex flex-col bg-[#0a111d]/95 backdrop-blur-xl border-r border-white/10 shadow-2xl transition-all duration-200 shrink-0 ${
          sidebarOpen ? 'w-[330px] max-w-[88vw]' : 'w-0 overflow-hidden border-r-0'
        }`}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-white/10">
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-white truncate">Mapa del laboratorio</h2>
            <p className="text-[11px] text-slate-400 tabular-nums truncate">
              Zona actual: <span className="text-sky-300 font-semibold">{activeTileKey}</span>
            </p>
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={() => setSidebarOpen(false)}
              className="p-1.5 rounded-lg text-slate-300 hover:bg-white/10 hover:text-white cursor-pointer"
              title="Ocultar panel lateral"
              aria-label="Ocultar panel lateral"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-slate-300 hover:bg-rose-500/25 hover:text-rose-200 cursor-pointer"
              title="Cerrar mapa (Esc)"
              aria-label="Cerrar mapa"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Sidebar Tabs */}
        <div className="px-4 pt-3 pb-2 border-b border-white/10">
          <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-black/40 border border-white/10" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={sidebarTab === 'explore'}
              data-testid="lab-map-tab-zona"
              onClick={() => setSidebarTab('explore')}
              className={`py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                sidebarTab === 'explore'
                  ? 'bg-sky-500/30 text-sky-100 border border-sky-400/50'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              Explorar
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={sidebarTab === 'coverage'}
              data-testid="lab-map-tab-testeo"
              onClick={() => setSidebarTab('coverage')}
              className={`py-1.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                sidebarTab === 'coverage'
                  ? 'bg-emerald-500/30 text-emerald-100 border border-emerald-400/50'
                  : 'text-slate-400 hover:text-slate-200 border border-transparent'
              }`}
            >
              Testeo
            </button>
          </div>
        </div>

        {/* Sidebar Body */}
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-4">
          {sidebarTab === 'coverage' ? (
            <LabCoverageMap
              manifest={manifest}
              activeTileKey={activeTileKey}
              onJumpToTile={handleJumpAndCloseTile}
            />
          ) : (
            <>
              {/* Search Autocomplete */}
              <div className="space-y-1.5 relative">
                <label htmlFor="lab-map-place-search" className="text-[11px] font-semibold text-slate-300 block">
                  Buscar lugar, barrio o edificio
                </label>
                <div className="relative flex items-center">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 pointer-events-none" />
                  <input
                    id="lab-map-place-search"
                    type="text"
                    value={searchQuery}
                    disabled={!apiKey}
                    onFocus={() => {
                      if (searchQuery.trim().length >= 2) setAutocompleteOpen(true);
                    }}
                    onChange={(e) => {
                      setSearchQuery(e.target.value);
                      setAutocompleteOpen(true);
                    }}
                    placeholder="Ej. Estadio Atanasio, Unicentro…"
                    className="w-full pl-8 pr-8 py-2 rounded-xl bg-black/45 border border-white/15 text-xs text-white placeholder:text-slate-400 focus:border-sky-400 outline-none disabled:opacity-50"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchQuery('');
                        setAutocompleteItems([]);
                        setAutocompleteOpen(false);
                      }}
                      className="p-1 text-slate-400 hover:text-white absolute right-1.5 cursor-pointer"
                      aria-label="Limpiar búsqueda"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {autocompleteOpen && (autocompleteLoading || autocompleteItems.length > 0) && (
                  <div className="absolute left-0 right-0 top-full mt-1 z-30 rounded-xl bg-[#0f172a] border border-white/15 shadow-2xl overflow-hidden max-h-60 overflow-y-auto">
                    {autocompleteLoading && (
                      <div className="flex items-center gap-2 px-3 py-2 text-[11px] text-slate-300">
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-400" />
                        <span>Buscando en Google Maps…</span>
                      </div>
                    )}
                    {!autocompleteLoading &&
                      autocompleteItems.map((item) => (
                        <button
                          key={item.placeId}
                          type="button"
                          onClick={() => {
                            setSearchQuery(item.mainText);
                            setAutocompleteOpen(false);
                            setAutocompleteItems([]);
                            selectionHandlerRef.current?.(item);
                          }}
                          className="w-full text-left px-3 py-2 hover:bg-sky-500/20 border-b border-white/5 last:border-b-0 transition-colors cursor-pointer"
                        >
                          <div className="text-xs font-semibold text-white truncate">{item.mainText}</div>
                          {item.secondaryText && (
                            <div className="text-[11px] text-slate-400 truncate">{item.secondaryText}</div>
                          )}
                        </button>
                      ))}
                  </div>
                )}
              </div>

              {/* Place Categories */}
              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-slate-300">Categorías en vista</span>
                  {activeCategoryId && (
                    <button
                      type="button"
                      disabled={searchingPlaces || !apiKey}
                      onClick={handleSearchInView}
                      className="text-[11px] font-semibold text-sky-300 hover:text-sky-200 cursor-pointer disabled:opacity-50"
                    >
                      Buscar en esta vista
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  {LAB_PLACE_CATEGORIES.map((cat) => {
                    const active = activeCategoryId === cat.id;
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        disabled={!apiKey}
                        aria-pressed={active}
                        onClick={() => handleCategoryClick(cat.id)}
                        className={`flex items-center gap-1.5 px-2.5 py-2 rounded-xl border text-left text-[11px] font-semibold transition-colors cursor-pointer disabled:opacity-45 ${
                          active
                            ? 'bg-white/15 border-sky-400/70 text-white'
                            : 'bg-black/30 border-white/10 text-slate-300 hover:bg-white/10 hover:text-white'
                        }`}
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: cat.color }}
                        />
                        <span className="truncate">{cat.shortLabel}</span>
                      </button>
                    );
                  })}
                </div>
                {placesError && (
                  <div className="px-3 py-2 rounded-xl bg-rose-950/60 border border-rose-400/40 text-[11px] text-rose-100">
                    {placesError}
                  </div>
                )}
              </div>

              {/* Inspected / Selected Point Card */}
              {(selectedPlace || inspectedPoint) && (
                <div className="p-3 rounded-xl bg-sky-500/10 border border-sky-400/35 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-white leading-snug">
                        {selectedPlace ? selectedPlace.name : `Punto en tile ${inspectedPoint?.tileKey}`}
                      </div>
                      {selectedPlace && (
                        <div className="text-[11px] text-sky-200/90 mt-0.5">
                          {LAB_PLACE_CATEGORY_BY_ID[selectedPlace.categoryId].label}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPlace(null);
                        setInspectedPoint(null);
                        setBuildingHeightResult(null);
                      }}
                      className="p-1 text-slate-400 hover:text-white cursor-pointer"
                      aria-label="Limpiar punto seleccionado"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>

                  {selectedPlace?.address && (
                    <p className="text-[11px] text-slate-300 leading-snug">{selectedPlace.address}</p>
                  )}

                  {inspectedPoint && (
                    <div className="text-[11px] text-slate-300 tabular-nums space-y-0.5">
                      <div>
                        Tile: <span className="text-white font-semibold">{inspectedPoint.tileKey}</span>
                        {inspectedPoint.isActive && <span className="text-sky-300"> · Actual</span>}
                        {inspectedPoint.isEdited && <span className="text-amber-300"> · Editada</span>}
                        {!inspectedPoint.existsInManifest && (
                          <span className="text-rose-300"> · Fuera del mapa</span>
                        )}
                      </div>
                      <div>
                        GPS: {inspectedPoint.lat.toFixed(6)}, {inspectedPoint.lng.toFixed(6)}
                      </div>
                      <div>
                        Mundo: x={Math.round(inspectedPoint.worldX)} z={Math.round(inspectedPoint.worldZ)}
                      </div>
                    </div>
                  )}

                  {/* Current 3D world OSM building reference */}
                  {inspectedPoint && (() => {
                    const osmArea = getOsmAreaAtWorldXZ?.(inspectedPoint.worldX, inspectedPoint.worldZ) ?? null;
                    if (!osmArea || osmArea.kind !== 'building') return null;
                    const deltaLine = formatHeightComparison(
                      buildingHeightResult?.heightAboveGroundM ?? null,
                      osmArea.heightM,
                      osmArea.floors
                    );
                    return (
                      <div className="px-2.5 py-1.5 rounded-lg bg-black/35 border border-white/10 text-[11px] space-y-0.5">
                        <div className="text-slate-300">
                          Modelo 3D (OSM):{' '}
                          <span className="text-white font-semibold">
                            {osmArea.heightM ? `${Math.round(osmArea.heightM)} m` : 'Sin dato'}
                            {osmArea.floors ? ` · ${osmArea.floors}p` : ''}
                          </span>
                        </div>
                        {deltaLine && (
                          <div className="text-cyan-200 font-semibold tabular-nums">{deltaLine}</div>
                        )}
                      </div>
                    );
                  })()}

                  {/* Google Solar + Elevation Building Height Result */}
                  {buildingHeightResult && (
                    <div
                      data-testid="lab-map-building-height-card"
                      className={`px-2.5 py-2 rounded-lg border text-[11px] space-y-1 ${
                        buildingHeightResult.status === 'ok'
                          ? 'bg-cyan-950/55 border-cyan-400/45 text-cyan-50'
                          : 'bg-amber-950/45 border-amber-400/40 text-amber-100'
                      }`}
                    >
                      {buildingHeightResult.status === 'ok' ? (
                        <>
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-cyan-200">
                              {buildingHeightResult.heightAboveGroundM !== null
                                ? `Altura estimada: ${buildingHeightResult.heightAboveGroundM.toFixed(1)} m`
                                : `Cota techo: ${buildingHeightResult.maxRoofElevationM?.toFixed(1) ?? '—'} m`}
                            </span>
                            {buildingHeightResult.estimatedFloors !== null && (
                              <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-cyan-500/25 text-cyan-100 tabular-nums">
                                ~{buildingHeightResult.estimatedFloors} pisos
                              </span>
                            )}
                          </div>
                          <div className="text-[10px] text-slate-200 tabular-nums space-y-0.5">
                            <div>
                              Techo: {buildingHeightResult.minRoofElevationM?.toFixed(1) ?? '—'}–
                              {buildingHeightResult.maxRoofElevationM?.toFixed(1) ?? '—'} m s.n.m.
                              {buildingHeightResult.groundElevationM !== null
                                ? ` · Suelo: ${buildingHeightResult.groundElevationM.toFixed(1)} m`
                                : ''}
                            </div>
                            <div>
                              {buildingHeightResult.groundAreaM2 !== null
                                ? `Huella: ${Math.round(buildingHeightResult.groundAreaM2)} m²`
                                : ''}
                              {buildingHeightResult.roofAreaM2 !== null
                                ? ` · Techo: ${Math.round(buildingHeightResult.roofAreaM2)} m²`
                                : ''}
                              {buildingHeightResult.primaryPitchDegrees !== null
                                ? ` · Incl. ${buildingHeightResult.primaryPitchDegrees}°`
                                : ''}
                            </div>
                            <div className="text-slate-300">
                              Solar API ({buildingHeightResult.imageryQuality ?? 'BASE'}
                              {buildingHeightResult.imageryDate ? ` · ${buildingHeightResult.imageryDate}` : ''})
                              {buildingHeightResult.cached ? ' · caché' : ''}
                            </div>
                          </div>
                          {buildingHeightResult.message && (
                            <p className="text-[10px] text-amber-200 leading-snug">
                              {buildingHeightResult.message}
                            </p>
                          )}
                        </>
                      ) : (
                        <div className="space-y-0.5">
                          <div className="font-semibold">
                            {buildingHeightResult.groundElevationM !== null
                              ? `Terreno base: ${buildingHeightResult.groundElevationM.toFixed(1)} m s.n.m.`
                              : 'Altura de techo no disponible'}
                          </div>
                          {buildingHeightResult.message && (
                            <p className="text-[10px] text-amber-100/90 leading-snug">
                              {buildingHeightResult.message}
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {inspectedPoint && (
                      <button
                        type="button"
                        data-testid="lab-map-query-height-btn"
                        disabled={fetchingHeight}
                        onClick={() => void handleQueryBuildingHeight(inspectedPoint.lat, inspectedPoint.lng)}
                        className="w-full flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-cyan-600/90 hover:bg-cyan-500 text-xs font-semibold text-white transition-colors cursor-pointer disabled:opacity-50"
                      >
                        {fetchingHeight ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Ruler className="w-3.5 h-3.5" />
                        )}
                        <span>{fetchingHeight ? 'Consultando altura…' : 'Consultar altura (Google)'}</span>
                      </button>
                    )}
                    {inspectedPoint?.existsInManifest && (
                      <button
                        type="button"
                        disabled={loadingTile}
                        onClick={() =>
                          handleJumpAndCloseLatLng(
                            inspectedPoint.lat,
                            inspectedPoint.lng,
                            selectedPlace?.name ?? inspectedPoint.tileKey
                          )
                        }
                        className="flex-1 min-w-[120px] flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-400 text-xs font-semibold text-white transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <Navigation className="w-3.5 h-3.5" />
                        <span>{loadingTile ? 'Cargando…' : 'Ir aquí en 3D'}</span>
                      </button>
                    )}
                    {inspectedPoint && (
                      <button
                        type="button"
                        onClick={() => void handleCopyCoords(inspectedPoint.lat, inspectedPoint.lng)}
                        className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-[11px] font-semibold text-slate-100 cursor-pointer"
                      >
                        {copiedCoords ? <Check className="w-3.5 h-3.5 text-emerald-300" /> : <Copy className="w-3.5 h-3.5" />}
                        <span>{copiedCoords ? 'Copiado' : 'GPS'}</span>
                      </button>
                    )}
                    {selectedPlace?.googleMapsURI && (
                      <a
                        href={selectedPlace.googleMapsURI}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/35 border border-emerald-400/40 text-[11px] font-semibold text-emerald-100"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        <span>Maps</span>
                      </a>
                    )}
                  </div>
                </div>
              )}

              {/* Results List for Active Category */}
              {activeCategory && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="font-semibold text-slate-300">{activeCategory.label}</span>
                    <span className="text-slate-400 tabular-nums">
                      {searchingPlaces ? 'Buscando…' : `${places.length}`}
                    </span>
                  </div>
                  {!searchingPlaces && places.length === 0 && !placesError && (
                    <p className="text-[11px] text-slate-400 py-2">
                      No se encontraron resultados en esta vista. Mueve el mapa o pulsa «Buscar en esta vista».
                    </p>
                  )}
                  <div className="space-y-1 max-h-56 overflow-y-auto pr-0.5">
                    {places.map((p) => {
                      const isSelected = selectedPlace?.id === p.id;
                      const dist = approxDistanceMeters(cameraLatLng.lat, cameraLatLng.lng, p.lat, p.lng);
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onClick={() => {
                            setSelectedPlace(p);
                            handleInspectLatLng(p.lat, p.lng, p);
                            setPanTarget((prev) => ({
                              lat: p.lat,
                              lng: p.lng,
                              zoom: 18,
                              nonce: (prev?.nonce ?? 0) + 1,
                            }));
                          }}
                          className={`w-full text-left px-2.5 py-2 rounded-xl border transition-colors cursor-pointer ${
                            isSelected
                              ? 'bg-sky-500/20 border-sky-400/60 text-white'
                              : 'bg-black/25 border-white/5 hover:bg-white/10 text-slate-200'
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-xs font-semibold truncate">{p.name}</span>
                            <span className="text-[10px] text-slate-400 tabular-nums shrink-0">
                              {formatDistanceCompact(dist)}
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-400 truncate mt-0.5">
                            {p.tileKey ? `Tile ${p.tileKey}` : 'Sin tile'}
                            {p.address ? ` · ${p.address}` : ''}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Direct Tile Jump & Key Sectors */}
              <div className="pt-3 border-t border-white/10 space-y-3">
                <form
                  className="space-y-1.5"
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleJumpAndCloseTile(tileInput);
                  }}
                >
                  <label htmlFor="lab-tile-direct-input" className="text-[11px] font-semibold text-slate-300 block">
                    Ir por número de tile
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      id="lab-tile-direct-input"
                      type="text"
                      value={tileInput}
                      onChange={(e) => setTileInput(e.target.value)}
                      placeholder="Ej. 22_40"
                      className="flex-1 min-w-0 px-3 py-1.5 rounded-xl bg-black/45 border border-white/15 text-xs text-white placeholder:text-slate-400 tabular-nums focus:border-sky-400 outline-none"
                    />
                    <button
                      type="submit"
                      disabled={loadingTile}
                      className="px-3.5 py-1.5 rounded-xl bg-sky-500 hover:bg-sky-400 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
                    >
                      {loadingTile ? '…' : 'Ir'}
                    </button>
                  </div>
                </form>

                <div className="space-y-1.5">
                  <label htmlFor="lab-region-tp-select" className="text-[11px] font-semibold text-slate-300 block">
                    Áreas clave del mapa
                  </label>
                  <select
                    id="lab-region-tp-select"
                    data-testid="lab-region-tp-select"
                    value=""
                    disabled={loadingTile || regionTeleports.length === 0}
                    onChange={(e) => {
                      const chosen = regionTeleports.find((tp) => tp.id === e.target.value);
                      if (chosen) handleJumpAndCloseLatLng(chosen.lat, chosen.lng, chosen.nombre);
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-black/45 border border-white/15 text-xs text-white focus:border-sky-400 outline-none cursor-pointer disabled:opacity-50"
                  >
                    <option value="" disabled>
                      Elegir sector para hacer TP…
                    </option>
                    {regionTeleports.map((tp) => (
                      <option key={tp.id} value={tp.id}>
                        {tp.nombre}
                        {tp.tileKey ? ` (${tp.tileKey})` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="lab-tunnel-tp-select" className="text-[11px] font-semibold text-slate-300 block">
                    Túneles y deprimidos
                  </label>
                  <button
                    type="button"
                    data-testid="lab-tp-tunnels-btn"
                    disabled={loadingTile || tunnelDepressedTeleports.length === 0}
                    onClick={handleCycleTunnelTeleport}
                    className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-xl bg-indigo-500/25 hover:bg-indigo-500/40 border border-indigo-400/45 text-xs font-semibold text-indigo-100 transition-colors cursor-pointer disabled:opacity-50"
                  >
                    <Compass className="w-3.5 h-3.5 shrink-0" />
                    <span>Ir a túnel / deprimido</span>
                  </button>
                  <select
                    id="lab-tunnel-tp-select"
                    data-testid="lab-tunnel-tp-select"
                    value=""
                    disabled={loadingTile || tunnelDepressedTeleports.length === 0}
                    onChange={(e) => {
                      const idx = tunnelDepressedTeleports.findIndex((tp) => tp.id === e.target.value);
                      if (idx >= 0) {
                        const chosen = tunnelDepressedTeleports[idx];
                        tunnelTpIndexRef.current = (idx + 1) % tunnelDepressedTeleports.length;
                        handleJumpAndCloseLatLng(chosen.lat, chosen.lng, chosen.nombre);
                      }
                    }}
                    className="w-full px-3 py-2 rounded-xl bg-black/45 border border-white/15 text-xs text-white focus:border-indigo-400 outline-none cursor-pointer disabled:opacity-50"
                  >
                    <option value="" disabled>
                      Elegir túnel o deprimido…
                    </option>
                    {tunnelDepressedTeleports.map((tp) => (
                      <option key={tp.id} value={tp.id}>
                        {tp.nombre}
                        {tp.tileKey ? ` (${tp.tileKey})` : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </>
          )}
        </div>
      </aside>

      {/* Main Map Area */}
      <main className="relative flex-1 min-w-0 h-full min-h-[300px] bg-[#0b1320]">
        {/* Re-open sidebar & close buttons when collapsed */}
        {!sidebarOpen && (
          <div className="pointer-events-auto absolute top-4 left-4 z-20 flex items-center gap-2">
            <button
              type="button"
              onClick={() => setSidebarOpen(true)}
              className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#0a111d]/90 hover:bg-[#17253d] border border-white/15 text-xs font-semibold text-white shadow-xl cursor-pointer"
              aria-label="Mostrar panel lateral"
            >
              <ChevronRight className="w-4 h-4" />
              <span>Explorar</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-[#0a111d]/90 hover:bg-rose-600/80 border border-white/15 text-slate-100 shadow-xl cursor-pointer"
              aria-label="Cerrar mapa"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {apiKey ? (
          <APIProvider apiKey={apiKey} language="es" region="CO" libraries={['places', 'marker']}>
            <MapWorkspace
              manifest={manifest}
              activeTileKey={activeTileKey}
              cameraLatLng={cameraLatLng}
              editedTileSet={editedTileSet}
              loadingTile={loadingTile}
              mapType={mapType}
              showTileGrid={showTileGrid}
              is25D={is25D}
              activeCategoryId={activeCategoryId}
              places={places}
              selectedPlace={selectedPlace}
              inspectedPoint={inspectedPoint}
              buildingHeightResult={buildingHeightResult}
              fetchingHeight={fetchingHeight}
              searchQuery={searchQuery}
              autocompleteOpen={autocompleteOpen}
              searchingPlaces={searchingPlaces}
              onMapTypeChange={setMapType}
              onToggleTileGrid={() => setShowTileGrid((v) => !v)}
              onToggle25D={handleToggle25D}
              onSelectPlace={setSelectedPlace}
              onInspectLatLng={handleInspectLatLng}
              onQueryBuildingHeight={(lat, lng) => void handleQueryBuildingHeight(lat, lng)}
              onPlacesLoaded={(items) => setPlaces(items)}
              onSearchingChange={setSearchingPlaces}
              onPlacesError={setPlacesError}
              onAutocompleteSuggestions={setAutocompleteItems}
              onAutocompleteLoading={setAutocompleteLoading}
              onJumpToLatLng={handleJumpAndCloseLatLng}
              onCopyCoords={(lat, lng) => void handleCopyCoords(lat, lng)}
              copiedCoords={copiedCoords}
              searchTriggerNonce={searchTriggerNonce}
              panTarget={panTarget}
              selectionHandlerRef={selectionHandlerRef}
            />
          </APIProvider>
        ) : (
          <div className="w-full h-full flex flex-col items-center justify-center p-8 text-center gap-3">
            <MapPin className="w-10 h-10 text-amber-400" />
            <h3 className="text-base font-bold text-white">Google Maps no está configurado</h3>
            <p className="max-w-md text-xs text-slate-300 leading-relaxed">
              Falta la variable de entorno <code className="text-sky-300">VITE_GOOGLE_MAPS_API_KEY</code>.
              Puedes seguir usando el panel lateral para saltar por tile, sectores clave, túneles y el mapa de cobertura de testeo.
            </p>
          </div>
        )}
      </main>
    </div>
  );
};
