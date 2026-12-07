// 16px stroke icons for the layer rows. Decorative: the buttons carry the names.
const common = {
  width: 16,
  height: 16,
  viewBox: '0 0 16 16',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round',
  strokeLinejoin: 'round',
  'aria-hidden': true,
  focusable: false,
} as const;

export const ChevronIcon = ({ open }: { open: boolean }) => (
  <svg {...common} style={{ transform: open ? 'rotate(90deg)' : undefined }}>
    <path d="M6 4l4 4-4 4" />
  </svg>
);

export const EyeIcon = ({ off }: { off: boolean }) => (
  <svg {...common}>
    <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z" />
    <circle cx="8" cy="8" r="2" />
    {off ? <path d="M2.5 2.5l11 11" /> : null}
  </svg>
);

/** Four diamonds: an instance of a local component. */
export const ComponentIcon = () => (
  <svg {...common}>
    <path d="M8 1.5l2 2-2 2-2-2zM12.5 6l2 2-2 2-2-2zM8 10.5l2 2-2 2-2-2zM3.5 6l2 2-2 2-2-2z" />
  </svg>
);

export const LockIcon = ({ open }: { open: boolean }) => (
  <svg {...common}>
    <rect x="3.5" y="7" width="9" height="6.5" rx="1" />
    <path d={open ? 'M5.5 7V5a2.5 2.5 0 0 1 4.9-.7' : 'M5.5 7V5a2.5 2.5 0 0 1 5 0v2'} />
  </svg>
);
