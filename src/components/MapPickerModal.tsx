import React from 'react';
import type { GamepadProfile } from '../game/gamepad';
import type { CaldasPlace, CustomWaypoint, LatLng, Vehicle, WantedState } from '../game/types';
import type { MapId } from '../world/aburraConfig';
import { CaldasrottenMenuMap } from './CaldasrottenMenuMap';
import { ValleMapModal } from './ValleMapModal';

interface MapPickerModalProps {
  open: boolean;
  mapId?: MapId;
  playerPos: LatLng;
  playerHeading?: number;
  vehicles?: Vehicle[];
  places: CaldasPlace[];
  activeWaypoint: CustomWaypoint | null;
  wantedLevel?: number;
  wantedState?: WantedState;
  crimeArea?: { lat: number; lng: number; radiusM: number } | null;
  gamepadConnected?: boolean;
  gamepadProfile?: GamepadProfile;
  onClose: () => void;
  onSelectDestination: (dest: LatLng, label: string) => void;
  onClearDestination: () => void;
}

export const MapPickerModal: React.FC<MapPickerModalProps> = ({
  open,
  mapId = 'caldas',
  playerPos,
  playerHeading = -Math.PI / 2,
  vehicles = [],
  places,
  activeWaypoint,
  wantedLevel = 0,
  wantedState = 'none',
  crimeArea = null,
  gamepadConnected = false,
  gamepadProfile = 'xbox',
  onClose,
  onSelectDestination,
  onClearDestination,
}) => {
  if (mapId === 'aburra') {
    return (
      <ValleMapModal
        open={open}
        playerPos={playerPos}
        playerHeading={playerHeading}
        activeWaypoint={activeWaypoint}
        onClose={onClose}
        onSelectDestination={onSelectDestination}
        onClearDestination={onClearDestination}
      />
    );
  }

  return (
    <CaldasrottenMenuMap
      open={open}
      playerPos={playerPos}
      playerHeading={playerHeading}
      vehicles={vehicles}
      places={places}
      activeWaypoint={activeWaypoint}
      wantedLevel={wantedLevel}
      wantedState={wantedState}
      crimeArea={crimeArea}
      gamepadConnected={gamepadConnected}
      gamepadProfile={gamepadProfile}
      onClose={onClose}
      onSelectDestination={onSelectDestination}
      onClearDestination={handleClearDestinationFallback(onClearDestination)}
    />
  );
};

function handleClearDestinationFallback(fn: () => void) {
  return fn;
}
