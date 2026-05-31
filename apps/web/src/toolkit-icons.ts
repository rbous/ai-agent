import * as icons from "simple-icons";

type SimpleIcon = { title: string; slug: string; svg: string; hex: string };

const iconCache = new Map<string, SimpleIcon | null>();
const TOOLKIT_ICON_ALIASES: Record<string, string> = {
  googlesuper: "google",
};

function lookupIcon(toolkit: string): SimpleIcon | null {
  const normalized = toolkit.trim().toLowerCase();
  if (iconCache.has(normalized)) return iconCache.get(normalized)!;

  const slug = TOOLKIT_ICON_ALIASES[normalized] ?? normalized;
  // simple-icons exports as siSlug with PascalCase
  const key = `si${slug.charAt(0).toUpperCase()}${slug.slice(1)}` as keyof typeof icons;
  const icon = (icons[key] as SimpleIcon | undefined) ?? null;
  iconCache.set(normalized, icon);
  return icon;
}

export function getToolkitIconSvg(toolkit: string): string | null {
  const icon = lookupIcon(toolkit);
  if (!icon) return null;
  return `<svg viewBox="0 0 24 24" fill="currentColor" xmlns="http://www.w3.org/2000/svg"><path d="${icon.svg}"/></svg>`;
}

export function getToolkitColor(toolkit: string): string {
  const icon = lookupIcon(toolkit);
  return icon ? `#${icon.hex}` : "var(--accent)";
}

export function getToolkitDisplayName(toolkit: string): string {
  const icon = lookupIcon(toolkit);
  return icon?.title ?? toolkit.charAt(0).toUpperCase() + toolkit.slice(1);
}
