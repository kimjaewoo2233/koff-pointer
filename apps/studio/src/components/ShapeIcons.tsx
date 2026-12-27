import type { CursorShape } from '@koff-pointer/core/browser';

interface ShapeIconProps {
  shape: CursorShape;
  primaryColor?: string;
  secondaryColor?: string;
  size?: number;
  className?: string;
}

export function CursorShapeIcon({
  shape,
  primaryColor = 'currentColor',
  secondaryColor,
  size = 15,
  className,
}: ShapeIconProps) {
  const stroke = secondaryColor ? 'rgba(15, 23, 42, 0.48)' : 'currentColor';
  const fill = secondaryColor ? primaryColor : 'currentColor';

  if (shape === 'arrow') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 20 20"
        fill="none"
        className={className}
        aria-hidden="true"
      >
        <path
          d="M3.5 2.5L3.5 16L7.4 12.6L10.3 18L12.6 16.8L9.7 11.4L14.8 11.1L3.5 2.5Z"
          fill={fill}
          fillOpacity={secondaryColor ? 0.94 : 0.14}
          stroke={stroke}
          strokeWidth="1.35"
          strokeLinejoin="miter"
        />
      </svg>
    );
  }

  if (shape === 'glass') {
    const gradId = `cg-${(primaryColor + (secondaryColor ?? '')).replace(/[^a-zA-Z0-9]/g, '')}`;
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 20 20"
        fill="none"
        className={className}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id={gradId} x1="3" y1="2" x2="15" y2="18" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.92" />
            <stop offset="48%" stopColor={primaryColor} stopOpacity="0.62" />
            <stop offset="100%" stopColor={secondaryColor ?? '#94A3B8'} stopOpacity="0.88" />
          </linearGradient>
        </defs>
        <path
          d="M3.5 2.5L3.5 16L7.4 12.6L10.3 18L12.6 16.8L9.7 11.4L14.8 11.1L3.5 2.5Z"
          fill={`url(#${gradId})`}
          stroke={secondaryColor ? 'rgba(15, 23, 42, 0.5)' : 'currentColor'}
          strokeWidth="1.25"
          strokeLinejoin="miter"
        />
        <path d="M5 4.9L5 12.1" stroke="#FFFFFF" strokeOpacity="0.85" strokeWidth="1" />
      </svg>
    );
  }

  if (shape === 'ring') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 20 20"
        fill="none"
        className={className}
        aria-hidden="true"
      >
        <circle
          cx="10"
          cy="10"
          r="6.2"
          fill={fill}
          fillOpacity={secondaryColor ? 0.2 : 0.08}
          stroke={secondaryColor ? primaryColor : 'currentColor'}
          strokeWidth="1.9"
        />
        <circle cx="10" cy="10" r="2.1" fill={secondaryColor ?? 'currentColor'} />
      </svg>
    );
  }

  if (shape === 'dot') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 20 20"
        fill="none"
        className={className}
        aria-hidden="true"
      >
        <circle
          cx="10"
          cy="10"
          r="4.8"
          fill={fill}
          stroke={stroke}
          strokeWidth="1.35"
        />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      className={className}
      aria-hidden="true"
    >
      <path
        d="M10 2L12.2 7.8L18 10L12.2 12.2L10 18L7.8 12.2L2 10L7.8 7.8L10 2Z"
        fill={fill}
        fillOpacity={secondaryColor ? 0.9 : 0.14}
        stroke={stroke}
        strokeWidth="1.25"
        strokeLinejoin="miter"
      />
    </svg>
  );
}

export function AxInspectIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2.5 5.5V2.5H5.5M10.5 2.5H13.5V5.5M13.5 10.5V13.5H10.5M5.5 13.5H2.5V10.5"
        stroke="currentColor"
        strokeWidth="1.3"
      />
      <rect x="6.5" y="6.5" width="3" height="3" fill="currentColor" fillOpacity="0.65" />
    </svg>
  );
}

export function PlusSharpIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M8 3.2V12.8M3.2 8H12.8" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

export function EyeOffSharpIcon({ size = 14 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M2 8C3.3 5.5 5.5 4.2 8 4.2C10.5 4.2 12.7 5.5 14 8C12.7 10.5 10.5 11.8 8 11.8C5.5 11.8 3.3 10.5 2 8Z"
        stroke="currentColor"
        strokeWidth="1.25"
      />
      <path d="M2.8 13.2L13.2 2.8" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

export function RefreshSharpIcon({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M12.8 8A4.8 4.8 0 1 1 11.3 4.5" stroke="currentColor" strokeWidth="1.3" />
      <path d="M11.5 2V4.7H8.8" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

export function ChevronSharpIcon({ size = 13, open }: { size?: number; open: boolean }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      className={`control-segment ${open ? 'rotate-180' : ''}`}
      aria-hidden="true"
    >
      <path d="M4.2 6.2L8 10L11.8 6.2" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}
