import React from 'react';
import { binocularZoom01ToMagnification } from '../game/weapons';

interface BinocularsOverlayProps {
  zoom01: number;
  zoomHint: string;
}

export const BinocularsOverlay: React.FC<BinocularsOverlayProps> = React.memo(
  ({ zoom01, zoomHint }) => {
    const clampedZoom = Number.isFinite(zoom01) ? Math.max(0, Math.min(1, zoom01)) : 0;
    const magnification = binocularZoom01ToMagnification(clampedZoom);
    const pct = Math.round(clampedZoom * 100);

    return (
      <div
        data-testid="binoculars-overlay"
        className="fixed inset-0 z-10 pointer-events-none select-none overflow-hidden"
        aria-hidden="true"
      >
        {/* Dual-lens optical mask (seamless merged union, no inner dividing lines) */}
        <svg
          className="absolute inset-0 w-full h-full"
          viewBox="0 0 1600 900"
          preserveAspectRatio="xMidYMid slice"
        >
          <defs>
            <path
              id="bino-union"
              d="M 800 148.34 A 395 395 0 1 0 800 751.66 A 395 395 0 1 0 800 148.34 Z"
            />
            <mask id="bino-cutout">
              <rect x="0" y="0" width="1600" height="900" fill="white" />
              <use href="#bino-union" fill="black" />
            </mask>
            <clipPath id="bino-clip">
              <use href="#bino-union" />
            </clipPath>
          </defs>
          <rect
            x="0"
            y="0"
            width="1600"
            height="900"
            fill="rgba(4, 7, 11, 0.96)"
            mask="url(#bino-cutout)"
          />
          {/* Soft vignette strictly along the outer merged rim */}
          <use
            href="#bino-union"
            fill="none"
            stroke="rgba(0, 0, 0, 0.52)"
            strokeWidth="36"
            clipPath="url(#bino-clip)"
          />
          <use
            href="#bino-union"
            fill="none"
            stroke="rgba(0, 0, 0, 0.3)"
            strokeWidth="76"
            clipPath="url(#bino-clip)"
          />
          {/* Subtle glass rim only around the merged silhouette */}
          <use
            href="#bino-union"
            fill="none"
            stroke="rgba(186, 230, 253, 0.16)"
            strokeWidth="3"
          />
        </svg>

        {/* Fine center optical reticle */}
        <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center justify-center">
          <div className="relative w-44 h-28">
            <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full border border-sky-200/80" />
            <div className="absolute left-0 right-1/2 top-1/2 mr-4 h-[1px] bg-sky-200/45" />
            <div className="absolute left-1/2 right-0 top-1/2 ml-4 h-[1px] bg-sky-200/45" />
            <div className="absolute left-1/2 -translate-x-1/2 top-4 w-[1px] h-5 bg-sky-200/40" />
            <div className="absolute left-1/2 -translate-x-1/2 bottom-4 w-[1px] h-5 bg-sky-200/40" />
            {/* Rangefinder hash marks */}
            <div className="absolute left-[22%] top-1/2 -translate-y-1/2 w-[1px] h-3 bg-sky-200/45" />
            <div className="absolute right-[22%] top-1/2 -translate-y-1/2 w-[1px] h-3 bg-sky-200/45" />
            <div className="absolute left-[36%] top-1/2 -translate-y-1/2 w-[1px] h-2 bg-sky-200/35" />
            <div className="absolute right-[36%] top-1/2 -translate-y-1/2 w-[1px] h-2 bg-sky-200/35" />
          </div>
        </div>

        {/* Magnification readout & compact zoom bar */}
        <div className="absolute left-1/2 bottom-[14%] -translate-x-1/2 flex flex-col items-center gap-1.5">
          <div
            className="flex items-center gap-3 px-3 py-1 rounded-sm border border-sky-300/30 shadow-lg"
            style={{ backgroundColor: 'rgba(6, 10, 16, 0.78)' }}
          >
            <span
              data-testid="binoculars-zoom-readout"
              className="font-mono-num text-sm font-extrabold tracking-wider text-sky-200 leading-none"
            >
              {magnification.toFixed(1)}×
            </span>
            <div className="w-28 h-1.5 bg-white/15 overflow-hidden rounded-full">
              <div
                className="h-full bg-sky-300 transition-[width] duration-75"
                style={{ width: `${pct}%` }}
              />
            </div>
            <span className="text-[10px] font-bold uppercase tracking-wider text-sky-100/80 leading-none">
              {zoomHint}
            </span>
          </div>
        </div>
      </div>
    );
  }
);
