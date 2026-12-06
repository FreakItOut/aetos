import { useId, type ReactNode, type SVGProps } from 'react';

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'children'> {
  size?: number;
}

const BASE = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.8,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true,
  focusable: false,
};

function Svg({ size = 18, children, ...rest }: IconProps & { children: ReactNode }): ReactNode {
  return (
    <svg {...BASE} width={size} height={size} {...rest}>
      {children}
    </svg>
  );
}

/**
 * Aetos-Marke: Adlerkopf im Profil nach links auf schwarzem Hex-Tile.
 * Bewusst wenige, große Formen, damit die Silhouette ab 16 px lesbar bleibt.
 */
export function BrandMark({ size = 32, ...rest }: IconProps): ReactNode {
  const gradientId = useId();
  return (
    <svg
      viewBox="0 0 64 64"
      width={size}
      height={size}
      fill="none"
      aria-hidden
      focusable={false}
      {...rest}
    >
      <defs>
        <linearGradient id={gradientId} x1="0.1" y1="0.1" x2="0.95" y2="0.95">
          <stop offset="0" stopColor="#ff3344" />
          <stop offset="0.55" stopColor="#ef1b2c" />
          <stop offset="1" stopColor="#a70c18" />
        </linearGradient>
      </defs>
      <polygon points="32,3 58,18 58,46 32,61 6,46 6,18" fill="#08090c" />
      <polygon
        points="32,6 55,19 55,45 32,58 9,45 9,19"
        stroke="#ffffff"
        strokeOpacity="0.08"
        strokeWidth="1"
      />
      <path
        d="M35 16 L53 12 L47 24 L59 25 L48 32 L57 40 L46 41 L51 51 L39 47 L41 58 L34 49 L31 56 L28 47 Z"
        fill={`url(#${gradientId})`}
      />
      <path
        d="M22 34 C22 26 27 21 35 21 C44 21 48 26 49 33 C50 39 47 46 41 49 C35 52 28 50 25 45 C23 42 22 38 22 34 Z"
        fill="#1a1c24"
        stroke="#555b68"
        strokeWidth="1.5"
        strokeLinejoin="round"
      />
      <path d="M26 27 L8 33 L22 36 L26 35 Z" fill="#f4f5f7" />
      <path d="M26 37 L17 39 L25 45 L29 42 Z" fill="#d9dbe2" />
      <path d="M30 24 L41 26 L39 21 L31 21 Z" fill="#ef1b2c" />
      <circle cx="36" cy="31" r="4.6" fill="#f4f5f7" />
      <circle cx="35" cy="31" r="2" fill="#08090c" />
    </svg>
  );
}

export function SearchIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" />
    </Svg>
  );
}

export function PlusIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M12 5v14M5 12h14" />
    </Svg>
  );
}

export function CloseIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="m6 6 12 12M18 6 6 18" />
    </Svg>
  );
}

export function MenuIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </Svg>
  );
}

export function MessageIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M20 11.5a7.5 7.5 0 0 1-7.5 7.5H6l-2 2v-9.5A7.5 7.5 0 0 1 11.5 4h1A7.5 7.5 0 0 1 20 11.5Z" />
    </Svg>
  );
}

export function UsersIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <circle cx="9" cy="8" r="3.2" />
      <path d="M3.5 19a5.5 5.5 0 0 1 11 0" />
      <path d="M16 5.6a3 3 0 0 1 0 5.8M17.5 14.2A5 5 0 0 1 21 19" />
    </Svg>
  );
}

export function SettingsIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.36a1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 3.64 15a1.7 1.7 0 0 0-1.55-1H2a2 2 0 1 1 0-4h.09a1.7 1.7 0 0 0 1.55-1.1 1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 8 3.64h.09a1.7 1.7 0 0 0 1-1.55V2a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 20.36 8v.09a1.7 1.7 0 0 0 1.55 1H22a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1Z" />
    </Svg>
  );
}

export function MonitorIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <rect x="3" y="4" width="18" height="12" rx="2" />
      <path d="M8 20h8M12 16v4" />
    </Svg>
  );
}

export function PhoneIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M6.5 3.5h2.2l1.4 3.7-1.6 1.5a12.5 12.5 0 0 0 6.8 6.8l1.5-1.6 3.7 1.4v2.2a2 2 0 0 1-2 2A16.5 16.5 0 0 1 4.5 5.5a2 2 0 0 1 2-2Z" />
    </Svg>
  );
}

export function ShieldIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M12 3.5 19 6v5.2c0 4.3-2.8 7.6-7 9.3-4.2-1.7-7-5-7-9.3V6l7-2.5Z" />
    </Svg>
  );
}

export function ShieldCheckIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M12 3.5 19 6v5.2c0 4.3-2.8 7.6-7 9.3-4.2-1.7-7-5-7-9.3V6l7-2.5Z" />
      <path d="m9 12 2 2 4-4" />
    </Svg>
  );
}

export function PanelIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M15 4.5v15" />
    </Svg>
  );
}

export function PencilIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </Svg>
  );
}

export function PaperclipIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="m20 11.5-8.2 8.2a5 5 0 0 1-7.1-7.1L13 4.3a3.4 3.4 0 0 1 4.8 4.8l-8.2 8.2a1.8 1.8 0 0 1-2.6-2.6l7.7-7.7" />
    </Svg>
  );
}

export function SendIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="m4 4 16 8-16 8 2.8-8L4 4Z" />
      <path d="M6.8 12H20" />
    </Svg>
  );
}

export function LockIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <rect x="4.5" y="10" width="15" height="10.5" rx="2.5" />
      <path d="M8 10V7.5a4 4 0 0 1 8 0V10" />
      <path d="M12 14v3" />
    </Svg>
  );
}

export function BellIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M18 9a6 6 0 1 0-12 0c0 4-2 5-2 5h16s-2-1-2-5" />
      <path d="M10 19a2.2 2.2 0 0 0 4 0" />
    </Svg>
  );
}

export function PaletteIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M12 3a9 9 0 0 0 0 18c1.5 0 2.2-1 2.2-2 0-.8-.4-1.3-.9-1.8-.4-.4-.7-.8-.7-1.4 0-1.1.9-2 2-2h1.2A5.2 5.2 0 0 0 21 8.6C21 5.5 17 3 12 3Z" />
      <circle cx="7.5" cy="10" r=".8" fill="currentColor" stroke="none" />
      <circle cx="10" cy="6.8" r=".8" fill="currentColor" stroke="none" />
      <circle cx="14.5" cy="6.8" r=".8" fill="currentColor" stroke="none" />
      <circle cx="17" cy="10" r=".8" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function DatabaseIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <ellipse cx="12" cy="5.5" rx="7" ry="2.8" />
      <path d="M5 5.5v6c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8v-6" />
      <path d="M5 11.5v6c0 1.5 3.1 2.8 7 2.8s7-1.3 7-2.8v-6" />
    </Svg>
  );
}

export function InfoIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 11v5M12 8h.01" />
    </Svg>
  );
}

export function KeyIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <circle cx="8" cy="8" r="4" />
      <path d="m11 11 8 8M16 16l-2 2M18.5 18.5 16 21" />
    </Svg>
  );
}

export function UserIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <circle cx="12" cy="8" r="3.6" />
      <path d="M4.8 20a7.2 7.2 0 0 1 14.4 0" />
    </Svg>
  );
}

export function LogOutIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M14 4h4.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H14" />
      <path d="M10 8l-4 4 4 4M6 12h9" />
    </Svg>
  );
}

export function ChevronLeftIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="m14 6-6 6 6 6" />
    </Svg>
  );
}

export function ChevronDownIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="m6 9 6 6 6-6" />
    </Svg>
  );
}

export function ChevronUpIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="m6 15 6-6 6 6" />
    </Svg>
  );
}

export function MicIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <rect x="9" y="3.5" width="6" height="10" rx="3" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M9 21h6" />
    </Svg>
  );
}

export function MicOffIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M9 9v1.5a3 3 0 0 0 4.6 2.6M15 10.5V6.5a3 3 0 0 0-5.7-1.4" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 10 5.5M18.5 11.5v1M12 18v3M9 21h6M4 4l16 16" />
    </Svg>
  );
}

export function SquareIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none" />
    </Svg>
  );
}

export function WifiIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M4 9a12 12 0 0 1 16 0M7 12.5a7.5 7.5 0 0 1 10 0M9.8 16a3.5 3.5 0 0 1 4.4 0" />
      <path d="M12 19h.01" />
    </Svg>
  );
}

export function RefreshIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M20 7v5h-5" />
      <path d="M4 17v-5h5" />
      <path d="M6.4 8.6A7.5 7.5 0 0 1 20 12M4 12a7.5 7.5 0 0 0 13.6 3.4" />
    </Svg>
  );
}

export function ArrowUpIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M12 19V5M6 11l6-6 6 6" />
    </Svg>
  );
}

export function ArrowDownIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M12 5v14M6 13l6 6 6-6" />
    </Svg>
  );
}

export function ArrowUpRightIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M7 17 17 7M9 7h8v8" />
    </Svg>
  );
}

export function ArrowDownLeftIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M17 7 7 17M15 17H7V9" />
    </Svg>
  );
}

export function MoreHorizontalIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M5.5 12h.01M12 12h.01M18.5 12h.01" strokeWidth={2.6} />
    </Svg>
  );
}

export function PinIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M9 3.5h6l-.8 5.2 3.3 3.1v1.7H6.5v-1.7l3.3-3.1L9 3.5Z" />
      <path d="M12 13.5V21" />
    </Svg>
  );
}

export function StarIcon({
  filled = false,
  size = 18,
  ...props
}: IconProps & { filled?: boolean }): ReactNode {
  return (
    <svg
      {...BASE}
      width={size}
      height={size}
      {...props}
      fill={filled ? 'currentColor' : 'none'}
    >
      <path d="m12 3.6 2.6 5.3 5.9.9-4.3 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.3-4.1 5.9-.9L12 3.6Z" />
    </svg>
  );
}

export function ArchiveIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <rect x="3.5" y="4.5" width="17" height="4" rx="1.2" />
      <path d="M5 8.5V19a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19V8.5" />
      <path d="M9.5 12.5h5" />
    </Svg>
  );
}

export function ArchiveRestoreIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <rect x="3.5" y="4.5" width="17" height="4" rx="1.2" />
      <path d="M5 8.5V19a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19V8.5" />
      <path d="M12 17v-4M9.8 15l2.2-2.2L14.2 15" />
    </Svg>
  );
}

export function ReplyIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M9 7 4 12l5 5" />
      <path d="M4 12h9a6 6 0 0 1 6 6v1" />
    </Svg>
  );
}

export function SmileIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M8.5 14a4 4 0 0 0 7 0" />
      <path d="M9 9.5h.01M15 9.5h.01" />
    </Svg>
  );
}

export function TrashIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M4.5 7h15M9 7V5h6v2M6.5 7l.8 12.2A1.8 1.8 0 0 0 9.1 21h5.8a1.8 1.8 0 0 0 1.8-1.8L17.5 7" />
      <path d="M10 11v6M14 11v6" />
    </Svg>
  );
}

export function CheckIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="m5 12.5 4.5 4.5L19 7.5" />
    </Svg>
  );
}

export function BellOffIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M6 9a6 6 0 0 1 9.3-5M18 9c0 2.4.7 3.8 1.2 4.6M4.8 13.6C4.3 12.8 4 11.6 4 9" />
      <path d="M18 9c0 4-2 5-2 5H8M10 19a2.2 2.2 0 0 0 4 0M4 4l16 16" />
    </Svg>
  );
}

export function DownloadIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <path d="M12 4v11M7 11l5 5 5-5" />
      <path d="M5 20h14" />
    </Svg>
  );
}

export function CopyIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3" />
    </Svg>
  );
}

/** Uhr: Nachricht liegt in der Offline-Outbox und wartet auf Verbindung. */
export function ClockIcon(props: IconProps): ReactNode {
  return (
    <Svg {...props}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </Svg>
  );
}
