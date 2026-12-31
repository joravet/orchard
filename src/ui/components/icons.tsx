/**
 * Icons: Lucide (crisp, consistent 24px line icons) with a slightly lighter
 * stroke, plus filled transport icons. Every icon keeps the same small API
 * (`size`, and `filled` / `level` / `one` where it makes sense).
 */
import type { SVGProps } from "react";
import {
  AudioLines,
  Check as LCheck,
  ChartColumn,
  ChevronDown as LChevronDown,
  ChevronLeft as LChevronLeft,
  ChevronRight as LChevronRight,
  CirclePlus,
  Clock as LClock,
  Disc3,
  Ellipsis,
  FolderOpen,
  Headphones,
  History as LHistory,
  House,
  Info,
  ListMusic,
  ListPlus,
  ListTodo,
  ListVideo,
  Maximize2,
  MessageSquareQuote,
  Moon,
  Minimize2,
  Music2,
  Palette,
  PanelLeft,
  PictureInPicture2,
  Plus as LPlus,
  RefreshCw,
  Repeat as LRepeat,
  Repeat1,
  Search as LSearch,
  Settings,
  Share as LShare,
  Shuffle as LShuffle,
  SlidersHorizontal,
  Sparkles,
  Speaker,
  Star as LStar,
  ThumbsDown,
  Trash2,
  UserRound,
  UsersRound,
  X,
  type LucideIcon,
} from "lucide-react";

type P = SVGProps<SVGSVGElement> & { size?: number };

const STROKE = 1.75;

/** Wrap a Lucide icon in our props. */
const wrap =
  (Icon: LucideIcon, defaults: { strokeWidth?: number } = {}) =>
  ({ size = 18, ...p }: P) => <Icon size={size} strokeWidth={defaults.strokeWidth ?? STROKE} aria-hidden {...(p as object)} />;

const filled = (size = 18): SVGProps<SVGSVGElement> => ({
  width: size,
  height: size,
  viewBox: "0 0 24 24",
  fill: "currentColor",
  "aria-hidden": true,
});

// --- transport (filled, rounded) --------------------------------------------
export const Play = ({ size, ...p }: P) => (
  <svg {...filled(size)} {...p}>
    <path d="M7.2 4.6v14.8c0 .9 1 1.4 1.7.9l11.2-7.4c.6-.4.6-1.4 0-1.8L8.9 3.7c-.7-.5-1.7 0-1.7.9z" />
  </svg>
);
export const Pause = ({ size, ...p }: P) => (
  <svg {...filled(size)} {...p}>
    <rect x="5.8" y="4" width="4.3" height="16" rx="1.4" />
    <rect x="13.9" y="4" width="4.3" height="16" rx="1.4" />
  </svg>
);
export const Next = ({ size, ...p }: P) => (
  <svg {...filled(size)} {...p}>
    <path d="M3 6.4v11.2c0 .8.9 1.3 1.6.8l7.6-5.6c.5-.4.5-1.2 0-1.6L4.6 5.6C3.9 5.1 3 5.6 3 6.4zM11.8 6.4v11.2c0 .8.9 1.3 1.6.8l7.6-5.6c.5-.4.5-1.2 0-1.6l-7.6-5.6c-.7-.5-1.6 0-1.6.8z" />
  </svg>
);
export const Prev = ({ size, ...p }: P) => (
  <svg {...filled(size)} {...p} style={{ transform: "scaleX(-1)" }}>
    <path d="M3 6.4v11.2c0 .8.9 1.3 1.6.8l7.6-5.6c.5-.4.5-1.2 0-1.6L4.6 5.6C3.9 5.1 3 5.6 3 6.4zM11.8 6.4v11.2c0 .8.9 1.3 1.6.8l7.6-5.6c.5-.4.5-1.2 0-1.6l-7.6-5.6c-.7-.5-1.6 0-1.6.8z" />
  </svg>
);

export const Shuffle = wrap(LShuffle, { strokeWidth: 2 });
export const Repeat = ({ size = 18, one, ...p }: P & { one?: boolean }) =>
  one ? <Repeat1 size={size} strokeWidth={2} aria-hidden {...(p as object)} /> : <LRepeat size={size} strokeWidth={2} aria-hidden {...(p as object)} />;

export const Volume = ({ size = 18, level = 1, ...p }: P & { level?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={STROKE + 0.15} strokeLinecap="round" strokeLinejoin="round" aria-hidden {...p}>
    <path d="M11 4.7 6.6 8.3H4a1 1 0 0 0-1 1v5.4a1 1 0 0 0 1 1h2.6l4.4 3.6c.4.3 1 0 1-.5V5.2c0-.5-.6-.8-1-.5z" fill="currentColor" />
    {level > 0 && <path d="M15.6 9a4.2 4.2 0 0 1 0 6" />}
    {level > 0.5 && <path d="M18.6 6.2a8.2 8.2 0 0 1 0 11.6" />}
    {level === 0 && <path d="m16 9.5 5 5m0-5-5 5" />}
  </svg>
);

// --- line icons -----------------------------------------------------------------
export const QueueIcon = wrap(ListVideo);
export const Search = wrap(LSearch);
export const ChevronLeft = wrap(LChevronLeft, { strokeWidth: 2 });
export const ChevronRight = wrap(LChevronRight, { strokeWidth: 2 });
export const Home = wrap(House);
export const Note = wrap(Music2);
export const Disc = wrap(Disc3);
export const Mic = wrap(UserRound);
export const ListIcon = wrap(ListMusic);
export const Gear = wrap(Settings);
export const Refresh = wrap(RefreshCw);
export const Close = wrap(X, { strokeWidth: 2 });
export const Check = wrap(LCheck, { strokeWidth: 2.25 });
export const ChevronDown = wrap(LChevronDown, { strokeWidth: 2 });
export const Share = wrap(LShare);
export const PlusCircle = wrap(CirclePlus);
export const Filter = wrap(LSearch);
export const More = wrap(Ellipsis, { strokeWidth: 2.2 });
export const History = wrap(LHistory);
export const Clock = wrap(LClock);
export const Trash = wrap(Trash2);
export const MiniPlayerIcon = wrap(PictureInPicture2);
export const Speakers = wrap(Speaker);
export const Expand = wrap(Maximize2);
export const Collapse = wrap(Minimize2);
export const PlaylistAdd = wrap(ListPlus);
export const Plus = wrap(LPlus, { strokeWidth: 2 });
export const SidebarIcon = wrap(PanelLeft);
export const LyricsIcon = wrap(MessageSquareQuote);
export const Sparkle = wrap(Sparkles);
export const AudioIcon = wrap(AudioLines);
export const HeadphonesIcon = wrap(Headphones);
export const EqIcon = wrap(SlidersHorizontal);
export const PaletteIcon = wrap(Palette);
export const InfoIcon = wrap(Info);
export const UserIcon = wrap(UserRound);
export const FriendsIcon = wrap(UsersRound);
export const StatsIcon = wrap(ChartColumn);
export const FolderIcon = wrap(FolderOpen);
export const MoonIcon = wrap(Moon);
export const ListTodoIcon = wrap(ListTodo);

export const Star = ({ size = 18, filled: on, ...p }: P & { filled?: boolean }) => (
  <LStar size={size} strokeWidth={STROKE} fill={on ? "currentColor" : "none"} aria-hidden {...(p as object)} />
);
export const ThumbDown = ({ size = 18, filled: on, ...p }: P & { filled?: boolean }) => (
  <ThumbsDown size={size} strokeWidth={STROKE} fill={on ? "currentColor" : "none"} aria-hidden {...(p as object)} />
);

export const Explicit = () => (
  <span className="explicit" title="Explicit">
    E
  </span>
);

export const CheckCircle = ({ size, ...p }: P) => (
  <svg {...filled(size)} {...p}>
    <circle cx="12" cy="12" r="9.5" />
    <path d="m7.8 12.3 2.9 2.9 5.6-5.8" fill="none" stroke="var(--bg, #000)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
export const MinusCircleFilled = ({ size, ...p }: P) => (
  <svg {...filled(size)} {...p}>
    <circle cx="12" cy="12" r="10" fill="#e5484d" />
    <path d="M7.5 12h9" stroke="#fff" strokeWidth="2.4" strokeLinecap="round" />
  </svg>
);
