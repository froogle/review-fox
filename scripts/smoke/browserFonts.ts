export interface PlatformFont {
  familyName: string;
}

const CI_FONTS = new Set(['DejaVu Sans', 'DejaVu Sans Mono']);

export function fontProblems(fonts: readonly PlatformFont[]): string[] {
  if (fonts.length === 0) return ['no text was measured, so the fonts it renders in are unknown'];
  const others = new Set(fonts.map((f) => f.familyName).filter((name) => !CI_FONTS.has(name)));
  return [...others].map((name) => `renders in ${name}, not CI's DejaVu fonts`);
}
