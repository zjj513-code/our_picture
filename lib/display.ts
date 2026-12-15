/**
 * Presentation-only text normalisation. Stored records are never rewritten.
 */

const knownPlaces: Record<string, string> = {
  tianjin: "Tianjin",
  kamakura: "Kamakura",
  "xi’an": "Xi’an",
  "xi'an": "Xi’an",
};

const placeholderPlaces = new Set(["development only"]);

export function displayLocation(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  const key = trimmed.toLowerCase();
  if (placeholderPlaces.has(key)) return null;
  return knownPlaces[key] ?? trimmed;
}

const dateFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

export function formatMomentDate(date: string): string {
  const parsed = new Date(`${date}T00:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? date : dateFormatter.format(parsed).toUpperCase();
}
