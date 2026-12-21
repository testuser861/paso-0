import React from 'react';
import type { VehicleBannerInfo } from '../game/types';

interface VehicleHudPreviewProps {
  banner: VehicleBannerInfo;
}

export const VehicleHudPreview: React.FC<VehicleHudPreviewProps> = ({ banner }) => {
  const { name, kind, color, accentColor, maxSpeedKmh } = banner;

  return (
    <div
      className="pointer-events-none rounded-md border border-amber-400/55 px-3 py-2 shadow-2xl flex items-center gap-2.5 min-w-[235px]"
      style={{ backgroundColor: 'rgba(11, 15, 20, 0.92)' }}
    >
      <svg
        viewBox="0 0 120 68"
        className="w-24 h-14 shrink-0"
        role="img"
        aria-label={name}
      >
        <ellipse cx="60" cy="56" rx="46" ry="7" fill="rgba(0,0,0,0.55)" />

        {kind === 'police_moto' ? (
          <g>
            {/* Spoked dual-sport tires */}
            <circle cx="30" cy="46" r="11" fill="#18181b" stroke="#cbd5e1" strokeWidth="2.4" />
            <circle cx="30" cy="46" r="5" fill="none" stroke="#cbd5e1" strokeWidth="1" />
            <circle cx="88" cy="46" r="11" fill="#18181b" stroke="#cbd5e1" strokeWidth="2.4" />
            <circle cx="88" cy="46" r="5" fill="none" stroke="#cbd5e1" strokeWidth="1" />
            {/* Rear neon lime-green top box with navy/lime checkerboard */}
            <ellipse cx="22" cy="24" rx="11" ry="8" fill="#9ae600" stroke="#0d2042" strokeWidth="1.4" />
            <rect x="11" y="23" width="22" height="4" fill="#0d2042" />
            <rect x="13" y="23.5" width="3.5" height="3" fill="#9ae600" />
            <rect x="20" y="23.5" width="3.5" height="3" fill="#9ae600" />
            <rect x="27" y="23.5" width="3.5" height="3" fill="#9ae600" />
            {/* Frame & silver engine block */}
            <path d="M30 44 L54 32 L78 24 L88 44" stroke="#1e293b" strokeWidth="5" fill="none" strokeLinecap="round" />
            <rect x="49" y="34" width="14" height="10" rx="2" fill="#cbd5e1" stroke="#334155" strokeWidth="1" />
            {/* Neon lime-green XRE 300 fairing & high beak fender */}
            <path d="M34 30 L68 23 L84 26 L98 33 L82 32 L72 36 L44 35 Z" fill="#9ae600" stroke="#0d2042" strokeWidth="1.4" strokeLinejoin="round" />
            {/* Navy diagonal band + Colombian tricolor stripe */}
            <path d="M63 23.5 L80 26 L78 30 L61 28 Z" fill="#0d2042" />
            <rect x="65" y="29" width="6" height="4" fill="#0d2042" />
            <rect x="71" y="29" width="4" height="4" fill="#9ae600" />
            {/* Seat */}
            <path d="M40 28 L61 26 L61 30 L40 31 Z" fill="#18181b" />
            {/* Forks, headlight & red/blue LED pods */}
            <line x1="76" y1="16" x2="88" y2="44" stroke="#e2e8f0" strokeWidth="2.8" strokeLinecap="round" />
            <circle cx="85" cy="24" r="3.4" fill="#fef08a" />
            <rect x="71" y="33" width="4" height="2.4" rx="0.5" fill="#ef4444" />
            <rect x="13" y="30" width="4" height="2.4" rx="0.5" fill="#3b82f6" />
          </g>
        ) : kind === 'moto' ? (
          <g>
            <circle cx="32" cy="46" r="11" fill="#18181b" stroke="#cbd5e1" strokeWidth="2.5" />
            <circle cx="88" cy="46" r="11" fill="#18181b" stroke="#cbd5e1" strokeWidth="2.5" />
            <path d="M32 44 L54 32 L78 24 L88 44" stroke="#334155" strokeWidth="5" fill="none" strokeLinecap="round" />
            <path d="M44 26 L72 22 L84 30 L52 34 Z" fill={color} stroke="#0f172a" strokeWidth="1.5" />
            <line x1="74" y1="16" x2="84" y2="30" stroke="#e2e8f0" strokeWidth="3" strokeLinecap="round" />
            <circle cx="86" cy="28" r="4" fill="#fef08a" />
          </g>
        ) : kind === 'bus' ? (
          <g>
            {/* White Marcopolo Senior / Hino La Valeria body with gently sloped panoramic front */}
            <path
              d="M11 46 L11 19 Q11 14 17 14 L92 14 Q99 14 103 21 L109 36 L109 46 Z"
              fill="#f8fafc"
              stroke="#0f172a"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
            {/* Compact rooftop ventilation unit */}
            <rect x="64" y="11" width="12" height="3" rx="1" fill="#cbd5e1" stroke="#334155" strokeWidth="0.9" />
            {/* Dark tinted panoramic window band with dividers */}
            <path d="M16 17 L93 17 Q98 17 101 23 L103 29 L16 29 Z" fill="#0f172a" fillOpacity="0.88" />
            <line x1="33" y1="17" x2="33" y2="29" stroke="#1e293b" strokeWidth="1.6" />
            <line x1="50" y1="17" x2="50" y2="29" stroke="#1e293b" strokeWidth="1.6" />
            <line x1="67" y1="17" x2="67" y2="29" stroke="#1e293b" strokeWidth="1.6" />
            <line x1="84" y1="17" x2="84" y2="29" stroke="#1e293b" strokeWidth="1.6" />
            {/* Rear & front folding dark-framed passenger doors */}
            <rect x="17" y="18" width="9" height="28" rx="0.8" fill="#1e293b" fillOpacity="0.92" />
            <rect x="18.2" y="19.5" width="3" height="10" fill="#0f172a" />
            <rect x="22" y="19.5" width="3" height="10" fill="#0f172a" />
            <rect x="86" y="18" width="9" height="28" rx="0.8" fill="#1e293b" fillOpacity="0.92" />
            <rect x="87.2" y="19.5" width="3" height="10" fill="#0f172a" />
            <rect x="91" y="19.5" width="3" height="10" fill="#0f172a" />
            {/* Bold crimson La Valeria waist stripe + thin lower skirt stripe */}
            <rect x="11" y="34" width="97" height="4" fill="#d61f26" />
            <rect x="11" y="40.5" width="98" height="1.8" fill="#d61f26" />
            {/* Tiny stylized red LA VALERIA bar accent on white side panel */}
            <rect x="46" y="30.8" width="21" height="2" rx="0.5" fill="#d61f26" />
            {/* Swept almond headlight & dark rear taillight pillar */}
            <path d="M101 37 L108 35 L108 39 L101 39 Z" fill="#fef08a" stroke="#1e293b" strokeWidth="0.8" />
            <rect x="10.5" y="29" width="3" height="12" rx="0.6" fill="#111827" />
            <rect x="10.8" y="30.5" width="2.2" height="2.4" rx="1" fill="#f59e0b" />
            <rect x="10.8" y="37" width="2.2" height="2.8" rx="1" fill="#ef4444" />
            {/* Front curved bus mirror arm */}
            <path d="M97 17 L107 18 L109 26" stroke="#111827" strokeWidth="2.2" fill="none" strokeLinecap="round" />
            {/* Front & rear bus wheels */}
            <circle cx="32" cy="47.5" r="8" fill="#171717" stroke="#cbd5e1" strokeWidth="2.4" />
            <circle cx="80" cy="47.5" r="8" fill="#171717" stroke="#cbd5e1" strokeWidth="2.4" />
          </g>
        ) : kind === 'suv' ? (
          <g>
            <path
              d="M14 45 L14 31 L24 20 L74 20 L86 30 L106 33 L106 45 Z"
              fill={color}
              stroke="#0f172a"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
            <path d="M27 23 L70 23 L81 31 L25 31 Z" fill="#0f172a" fillOpacity="0.85" />
            <rect x="28" y="17" width="40" height="3" fill="#334155" />
            <circle cx="11" cy="36" r="6" fill="#171717" />
            <circle cx="33" cy="48" r="8.5" fill="#171717" stroke="#cbd5e1" strokeWidth="2.5" />
            <circle cx="86" cy="48" r="8.5" fill="#171717" stroke="#cbd5e1" strokeWidth="2.5" />
          </g>
        ) : kind === 'zapatico' ? (
          <g>
            <path
              d="M24 46 L23 33 L28 19 Q52 15 69 19 L84 30 L96 35 L96 46 Z"
              fill={color}
              stroke="#0f172a"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
            <path d="M31 21 Q52 18 67 21 L79 30 L28 30 Z" fill="#0f172a" fillOpacity="0.86" />
            <line x1="51" y1="19" x2="51" y2="30" stroke={color} strokeWidth="2.4" />
            <rect x="25" y="40" width="69" height="2.6" fill="#111827" />
            <rect x="65" y="14" width="9" height="4" rx="1" fill="#fef08a" stroke="#111827" strokeWidth="1" />
            <rect x="91" y="34" width="5" height="5" fill="#fef08a" />
            <rect x="22" y="29" width="4" height="9" rx="1" fill="#ef4444" />
            <circle cx="38" cy="48" r="7.5" fill="#171717" stroke="#cbd5e1" strokeWidth="2.3" />
            <circle cx="80" cy="48" r="7.5" fill="#171717" stroke="#cbd5e1" strokeWidth="2.3" />
          </g>
        ) : kind === 'police' ? (
          <g>
            {/* Double-cab pickup body with open rear bed */}
            <path
              d="M11 45 L11 30 L45 30 L50 18 L77 18 L86 29 L109 32 L109 45 Z"
              fill="#f8fafc"
              stroke="#0f172a"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
            {/* Silver tubular rear roll bar */}
            <path
              d="M44 30 L44 17 L48 17 L48 30 M44 21 L35 30"
              stroke="#cbd5e1"
              strokeWidth="2"
              fill="none"
              strokeLinecap="round"
            />
            {/* Navy upper window frame & dark cab windows */}
            <path d="M51 20 L75 20 L83 29 L48 29 Z" fill="#163885" />
            <path d="M53 21.5 L62 21.5 L62 28.5 L50 28.5 Z" fill="#0f172a" fillOpacity="0.86" />
            <path d="M64.5 21.5 L73.5 21.5 L80 28.5 L64.5 28.5 Z" fill="#0f172a" fillOpacity="0.86" />
            {/* Iconic blue/neon-lime checkerboard beltline */}
            <rect x="12" y="30.5" width="94" height="5" fill="#163885" />
            <rect x="12" y="30.5" width="6" height="2.5" fill="#c2ef19" />
            <rect x="24" y="30.5" width="6" height="2.5" fill="#c2ef19" />
            <rect x="36" y="30.5" width="6" height="2.5" fill="#c2ef19" />
            <rect x="48" y="30.5" width="6" height="2.5" fill="#c2ef19" />
            <rect x="60" y="30.5" width="6" height="2.5" fill="#c2ef19" />
            <rect x="72" y="30.5" width="6" height="2.5" fill="#c2ef19" />
            <rect x="84" y="30.5" width="6" height="2.5" fill="#c2ef19" />
            <rect x="18" y="33" width="6" height="2.5" fill="#c2ef19" />
            <rect x="30" y="33" width="6" height="2.5" fill="#c2ef19" />
            <rect x="42" y="33" width="6" height="2.5" fill="#c2ef19" />
            <rect x="54" y="33" width="6" height="2.5" fill="#c2ef19" />
            <rect x="66" y="33" width="6" height="2.5" fill="#c2ef19" />
            <rect x="78" y="33" width="6" height="2.5" fill="#c2ef19" />
            <rect x="90" y="33" width="6" height="2.5" fill="#c2ef19" />
            {/* Front lime bumper corner accent + black running board */}
            <rect x="99" y="35" width="10" height="8" rx="1" fill="#c2ef19" />
            <rect x="46" y="43" width="36" height="3" rx="1" fill="#1e293b" />
            {/* Colombian flag + POLICÍA accent stripe */}
            <rect x="50" y="37.5" width="6" height="2" fill="#facc15" />
            <rect x="50" y="39.5" width="6" height="1" fill="#1d4ed8" />
            <rect x="50" y="40.5" width="6" height="1" fill="#dc2626" />
            <rect x="58" y="38" width="22" height="3" rx="0.5" fill="#163885" />
            {/* Red/blue roof lightbar */}
            <rect x="57" y="14.5" width="8" height="3.5" rx="0.8" fill="#ef4444" />
            <rect x="65" y="14.5" width="8" height="3.5" rx="0.8" fill="#3b82f6" />
            {/* Tall red taillight & headlight */}
            <rect x="10" y="31" width="3" height="8" rx="0.5" fill="#ef4444" />
            <rect x="104" y="31" width="5" height="4" rx="0.5" fill="#fef08a" />
            {/* Chunky pickup wheels */}
            <circle cx="31" cy="47.5" r="8.5" fill="#171717" stroke="#cbd5e1" strokeWidth="2.5" />
            <circle cx="90" cy="47.5" r="8.5" fill="#171717" stroke="#cbd5e1" strokeWidth="2.5" />
          </g>
        ) : kind === 'wolverine' ? (
          <g>
            {/* Classic high-clearance 3-box compact sedan silhouette matching reference photos */}
            <path
              d="M12 45 L13 33 L26 30 L39 20 Q58 18 74 20 L88 30 L108 34 L108 45 Z"
              fill={color}
              stroke="#0f172a"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
            {/* Dark greenhouse windows + black B-pillar */}
            <path d="M31 30 L41 21.8 L72 21.8 L84 30 Z" fill="#0f172a" fillOpacity="0.88" />
            <line x1="56" y1="21.5" x2="55" y2="30" stroke="#111827" strokeWidth="2.8" />
            {/* Angled roof antenna */}
            <line x1="72" y1="20" x2="66" y2="14" stroke="#1e293b" strokeWidth="1.5" strokeLinecap="round" />
            {/* Subtle lower black bumper diffuser & door handles */}
            <rect x="12" y="42" width="16" height="3" fill="#1e293b" />
            <rect x="47" y="33" width="5" height="1.8" rx="0.8" fill="#0f172a" fillOpacity="0.45" />
            <rect x="65" y="33" width="5" height="1.8" rx="0.8" fill="#0f172a" fillOpacity="0.45" />
            {/* Iconic boxy red/clear wraparound rear taillight & swept headlight */}
            <rect x="11" y="31" width="5" height="6.5" rx="1" fill="#dc2626" />
            <rect x="12" y="32.5" width="3" height="3.2" rx="0.5" fill="#f8fafc" />
            <path d="M101 34 L108 35.5 L107 38.5 L99 37.5 Z" fill="#fef08a" />
            {/* Ground-ready wheels */}
            <circle cx="31" cy="47.5" r="7.8" fill="#171717" stroke="#cbd5e1" strokeWidth="2.4" />
            <circle cx="86" cy="47.5" r="7.8" fill="#171717" stroke="#cbd5e1" strokeWidth="2.4" />
          </g>
        ) : kind === 'memeo' ? (
          <g>
            {/* Compact curved Colombian sedan silhouette with short trunk */}
            <path
              d="M15 45 L16 33 L28 30 L42 20 Q60 18 75 21 L89 31 L106 34 L106 45 Z"
              fill={color}
              stroke="#0f172a"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
            {/* Arched dark side windows + slim B-pillar */}
            <path d="M32 30 L44 21.8 L73 22.4 L85 30.8 Z" fill="#0f172a" fillOpacity="0.88" />
            <line x1="57" y1="21.8" x2="56" y2="30.5" stroke="#111827" strokeWidth="2.4" />
            {/* Short centered roof antenna */}
            <line x1="72" y1="20.5" x2="67" y2="14.5" stroke="#1e293b" strokeWidth="1.4" strokeLinecap="round" />
            {/* Body-side door handles */}
            <rect x="47" y="33.5" width="5" height="1.8" rx="0.8" fill="#0f172a" fillOpacity="0.48" />
            <rect x="65" y="33.5" width="5" height="1.8" rx="0.8" fill="#0f172a" fillOpacity="0.48" />
            {/* Signature split clear headlight + wide lower amber turn-signal strip */}
            <path d="M98 33.8 L106 34.8 L105.5 37.6 L97 37 Z" fill="#f8fafc" stroke="#1e293b" strokeWidth="0.6" />
            <rect x="97.5" y="37.4" width="8.5" height="2.2" rx="0.6" fill="#f59e0b" />
            {/* Compact red rear taillight with white bottom reverse bar */}
            <rect x="14.5" y="31.8" width="5.5" height="5.5" rx="1" fill="#dc2626" />
            <rect x="14.8" y="35.8" width="5" height="2" rx="0.4" fill="#f8fafc" />
            {/* Ground-ready wheels */}
            <circle cx="33" cy="47.5" r="7.5" fill="#171717" stroke="#cbd5e1" strokeWidth="2.3" />
            <circle cx="85" cy="47.5" r="7.5" fill="#171717" stroke="#cbd5e1" strokeWidth="2.3" />
          </g>
        ) : kind === 'salanto' ? (
          <g>
            {/* Ultra-compact sporty 5-door city hatchback silhouette with roof spoiler */}
            <path
              d="M22 45 L21 31 L27 20 Q52 17 72 22 L87 32 L100 35.5 L100 45 Z"
              fill={color}
              stroke="#0f172a"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
            {/* Small rear roof spoiler lip + rear roof antenna */}
            <path d="M23 20.5 L29 19.2 L29 22.2 L23 22 Z" fill={color} stroke="#0f172a" strokeWidth="1" />
            <line x1="33" y1="19.5" x2="29" y2="14" stroke="#1e293b" strokeWidth="1.4" strokeLinecap="round" />
            {/* Sweeping side windows + black B-pillar */}
            <path d="M31 30 L34 22.2 L69 23.2 L83 31.6 Z" fill="#0f172a" fillOpacity="0.88" />
            <line x1="54" y1="22.5" x2="53.5" y2="30.8" stroke="#111827" strokeWidth="2.4" />
            {/* Door handles */}
            <rect x="42" y="33.5" width="4.8" height="1.8" rx="0.8" fill="#0f172a" fillOpacity="0.45" />
            <rect x="60" y="33.5" width="4.8" height="1.8" rx="0.8" fill="#0f172a" fillOpacity="0.45" />
            {/* Tall swept headlight + lower black fog pod */}
            <path d="M88 32.5 L99 35.2 L97.5 38.2 L88 36.8 Z" fill="#fef9c3" stroke="#1e293b" strokeWidth="0.6" />
            <rect x="93" y="40" width="4.8" height="3.8" rx="0.8" fill="#0f172a" />
            {/* Signature tall upright red taillight with amber top tip + vertical lower corner reflector */}
            <path d="M21 30 L26 29 L25 36.5 L21 36 Z" fill="#dc2626" />
            <rect x="21" y="27.5" width="4.5" height="2.8" rx="0.5" fill="#f59e0b" />
            <rect x="21.5" y="40.5" width="2.4" height="3.4" rx="0.4" fill="#dc2626" />
            {/* Ground-ready compact wheels */}
            <circle cx="34" cy="47.5" r="7.2" fill="#171717" stroke="#cbd5e1" strokeWidth="2.2" />
            <circle cx="84" cy="47.5" r="7.2" fill="#171717" stroke="#cbd5e1" strokeWidth="2.2" />
          </g>
        ) : (
          <g>
            <path
              d="M12 46 L14 34 L34 22 L70 22 L86 32 L108 35 L108 46 Z"
              fill={color}
              stroke="#0f172a"
              strokeWidth="1.8"
              strokeLinejoin="round"
            />
            <path d="M36 24 L67 24 L80 32 L28 32 Z" fill="#0f172a" fillOpacity="0.85" />
            {kind === 'taxi' && (
              <rect x="48" y="17" width="14" height="5" rx="1" fill="#fef08a" stroke="#111827" strokeWidth="1" />
            )}
            <rect x="103" y="36" width="5" height="4" fill="#fef08a" />
            <circle cx="32" cy="48" r="8" fill="#171717" stroke="#cbd5e1" strokeWidth="2.5" />
            <circle cx="87" cy="48" r="8" fill="#171717" stroke="#cbd5e1" strokeWidth="2.5" />
          </g>
        )}
      </svg>

      <div className="min-w-0 flex-1">
        <div className="text-[10px] font-bold uppercase tracking-wider text-amber-400">
          Vehículo abordado
        </div>
        <div className="font-display text-xl font-bold text-[#f4f1ea] leading-tight truncate">
          {name}
        </div>
        <div className="mt-1 flex items-center gap-2">
          <div className="h-1.5 flex-1 rounded-sm bg-white/15 overflow-hidden">
            <div
              className="h-full bg-emerald-400"
              style={{ width: `${Math.min(100, Math.round((maxSpeedKmh / 155) * 100))}%` }}
            />
          </div>
          <span className="font-mono-num text-[10px] text-[#f4f1ea]/75">
            {maxSpeedKmh} km/h
          </span>
        </div>
      </div>
    </div>
  );
};
