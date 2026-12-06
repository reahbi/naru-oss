import { useThemeIcon } from '@/shared/context/UiStyleContext';

type LogoProps = {
  className?: string;
};

/**
 * The older paper-boat mark, kept for a surface that needs a one-colour vector.
 */
const Boat = ({ ink = 'currentColor' }: { ink?: string }) => (
  <>
    <path d="M12 31h40l-8.5 13.5H20.5z" fill={ink} />
    <path d="M32 27.5 17 31h30z" fill={ink} fillOpacity={0.6} />
    <path
      d="M14 49c5.3-3.6 10.7-3.6 16 0s10.7 3.6 16 0"
      fill="none"
      stroke={ink}
      strokeOpacity={0.45}
      strokeWidth={3}
      strokeLinecap="round"
    />
  </>
);

/** The mark alone, in the current text colour, for a surface that brings its own background. */
export const NaruMark = ({ className = 'h-5 w-5' }: LogoProps) => (
  <svg viewBox="0 0 64 64" role="img" aria-label="Naru" className={className} xmlns="http://www.w3.org/2000/svg">
    <Boat />
  </svg>
);

/** The full app tile — wears the active theme's icon when it brings one (e.g. 냥이 코딩), else naru's 수묵 icon. */
export const NaruLogo = ({ className = 'h-7 w-7' }: LogoProps) => {
  const iconUrl = useThemeIcon();
  return <img src={iconUrl ?? '/logo-128.png'} alt="Naru" className={className} draggable={false} />;
};

export default NaruLogo;
