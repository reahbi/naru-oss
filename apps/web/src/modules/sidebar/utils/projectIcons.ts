import {
  BookOpen,
  Bot,
  Briefcase,
  Code2,
  FlaskConical,
  Folder,
  Gamepad2,
  Globe,
  Home,
  Music,
  Rocket,
  Server,
  Smartphone,
  Wrench,
  type LucideIcon,
} from 'lucide-react';

/** naru (M3): icons a project can carry in the sidebar, by stored name. */
export const PROJECT_ICONS: Record<string, LucideIcon> = {
  folder: Folder,
  code: Code2,
  rocket: Rocket,
  bot: Bot,
  book: BookOpen,
  briefcase: Briefcase,
  globe: Globe,
  server: Server,
  smartphone: Smartphone,
  flask: FlaskConical,
  wrench: Wrench,
  home: Home,
  music: Music,
  game: Gamepad2,
};

/** Tailwind text colours a project icon can take, by stored name. */
export const PROJECT_COLORS: Record<string, string> = {
  blue: 'text-blue-600 dark:text-blue-400',
  green: 'text-green-600 dark:text-green-400',
  amber: 'text-amber-600 dark:text-amber-400',
  red: 'text-red-600 dark:text-red-400',
  purple: 'text-purple-600 dark:text-purple-400',
  pink: 'text-pink-600 dark:text-pink-400',
};

export const projectIconFor = (name: unknown): LucideIcon | null =>
  (typeof name === 'string' && PROJECT_ICONS[name]) || null;

export const projectColorClass = (name: unknown): string =>
  (typeof name === 'string' && PROJECT_COLORS[name]) || 'text-muted-foreground';
