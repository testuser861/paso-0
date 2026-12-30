import React from 'react';
import type { GamepadProfile } from '../game/gamepad';
import type { CaldasPlace, CustomWaypoint, LatLng, Vehicle, WantedState } from '../game/types';
import type { MapId } from '../world/aburraConfig';
import { CaldasrottenMenuMap } from './CaldasrottenMenuMap';
import { ValleMapModal } from './ValleMapModal';

interface MapPickerModalProps {
  open: boolean;
  mapId?: MapId;
  mode?: 'gps' | 'teleport';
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
  onTeleportDestination?: (dest: LatLng, label: string) => void;
}

export const MapPickerModal: React.FC<MapPickerModalProps> = ({
  open,
  mapId = 'caldas',
  mode = 'gps',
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
  onTeleportDestination,
}) => {
  if (mapId === 'aburra') {
    return (
      <ValleMapModal
        open={open}
        mode={mode}
        playerPos={playerPos}
        playerHeading={playerHeading}
        activeWaypoint={activeWaypoint}
        gamepadConnected={gamepadConnected}
        gamepadProfile={gamepadProfile}
        onClose={onClose}
        onSelectDestination={onSelectDestination}
        onClearDestination={onClearDestination}
        onTeleportDestination={onTeleportDestination}
      />
    );
  }

  return (
    <CaldasrottenMenuMap
      open={open}
      mode={mode}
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
      onTeleportDestination={onTeleportDestination}
    />
  );
};

function handleClearDestinationFallback(fn: () => void) {
  return fn;
}
