import type { SVGProps } from 'react';

/**
 * Íconos en SVG inline: cada estado se comunica con color + ícono + texto,
 * nunca solo con color (accesibilidad). Son decorativos porque el texto
 * siempre los acompaña, por eso llevan `aria-hidden`.
 */

type IconProps = SVGProps<SVGSVGElement>;

function Icon({ children, ...props }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      {children}
    </svg>
  );
}

export const IconClock = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="12" cy="12" r="9" />
    <path d="M12 7v5l3 2" />
  </Icon>
);

export const IconRecipe = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4 5a2 2 0 0 1 2-2h12v18H6a2 2 0 0 1-2-2z" />
    <path d="M9 7h6M9 11h6" />
  </Icon>
);

export const IconHourglass = (props: IconProps) => (
  <Icon {...props}>
    <path d="M7 3h10M7 21h10" />
    <path d="M8 3v3a4 4 0 0 0 4 4 4 4 0 0 0 4-4V3" />
    <path d="M8 21v-3a4 4 0 0 1 4-4 4 4 0 0 1 4 4v3" />
  </Icon>
);

export const IconCart = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="9" cy="20" r="1.5" />
    <circle cx="18" cy="20" r="1.5" />
    <path d="M2 3h2.5l2.2 11.2a2 2 0 0 0 2 1.6h7.8a2 2 0 0 0 2-1.55L21 7H5.5" />
  </Icon>
);

export const IconPot = (props: IconProps) => (
  <Icon {...props}>
    <path d="M4 10h16v5a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z" />
    <path d="M4 12H2M20 12h2" />
    <path d="M8 7V5M12 7V4M16 7V5" />
  </Icon>
);

export const IconCheck = (props: IconProps) => (
  <Icon {...props}>
    <circle cx="12" cy="12" r="9" />
    <path d="m8.5 12.5 2.2 2.2 4.8-5" />
  </Icon>
);

export const IconAlert = (props: IconProps) => (
  <Icon {...props}>
    <path d="M10.3 3.8 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.8a2 2 0 0 0-3.4 0z" />
    <path d="M12 9v4M12 17h.01" />
  </Icon>
);

export const IconBox = (props: IconProps) => (
  <Icon {...props}>
    <path d="M21 8 12 3 3 8v8l9 5 9-5z" />
    <path d="m3 8 9 5 9-5M12 13v8" />
  </Icon>
);

export const IconReceipt = (props: IconProps) => (
  <Icon {...props}>
    <path d="M5 3h14v18l-2.5-1.5L14 21l-2-1.5L10 21l-2.5-1.5L5 21z" />
    <path d="M9 8h6M9 12h6" />
  </Icon>
);

export const IconRefresh = (props: IconProps) => (
  <Icon {...props}>
    <path d="M21 12a9 9 0 1 1-2.6-6.4" />
    <path d="M21 4v5h-5" />
  </Icon>
);

export const IconSparkles = (props: IconProps) => (
  <Icon {...props}>
    <path d="m12 3 1.9 4.6L18.5 9.5 13.9 11.4 12 16l-1.9-4.6L5.5 9.5l4.6-1.9z" />
    <path d="M18.5 16.5 19.4 18.6 21.5 19.5 19.4 20.4 18.5 22.5 17.6 20.4 15.5 19.5 17.6 18.6z" />
  </Icon>
);

export const IconSend = (props: IconProps) => (
  <Icon {...props}>
    <path d="M21.5 2.5 10.5 13.5" />
    <path d="M21.5 2.5 15 21.5l-4.5-8L2.5 9z" />
  </Icon>
);

export const IconPlus = (props: IconProps) => (
  <Icon {...props}>
    <path d="M12 5v14M5 12h14" />
  </Icon>
);

export const IconMinus = (props: IconProps) => (
  <Icon {...props}>
    <path d="M5 12h14" />
  </Icon>
);

export const IconOffline = (props: IconProps) => (
  <Icon {...props}>
    <path d="m2 2 20 20" />
    <path d="M5 12.5a11 11 0 0 1 3.5-2.3M19 12.5a11 11 0 0 0-7.6-3.4" />
    <path d="M8.5 16a6 6 0 0 1 2-1.3M12 20h.01" />
  </Icon>
);

export const IconChef = (props: IconProps) => (
  <Icon {...props}>
    <path d="M7 14a4 4 0 1 1 1.2-7.8A4 4 0 0 1 16 6.2 4 4 0 1 1 17 14z" />
    <path d="M7 14v5a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2v-5" />
  </Icon>
);

export const IconInbox = (props: IconProps) => (
  <Icon {...props}>
    <path d="M3 13h5l1.5 3h5L16 13h5" />
    <path d="M5.5 5h13l2.5 8v5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-5z" />
  </Icon>
);
