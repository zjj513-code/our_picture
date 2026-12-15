import type { PhotoLayout } from "@/lib/types";

/**
 * Shared layout rules for the public site and the admin preview.
 * The same function must be used everywhere so that what an administrator
 * previews is what visitors see.
 */

export const photoLayouts: readonly PhotoLayout[] = [
  "auto",
  "large",
  "small",
  "pair",
  "portrait",
  "series",
];

export const photoLayoutLabels: Record<PhotoLayout, string> = {
  auto: "自动",
  large: "单张大图",
  small: "单张小图",
  pair: "与下一张并排",
  portrait: "单张竖图",
  series: "连续组图",
};

export const photoLayoutHints: Record<PhotoLayout, string> = {
  auto: "沿用默认节奏：大图、并排、大图、并排、小图循环。",
  large: "占满版心宽度，完整显示。",
  small: "较窄居中，适合安静的过渡画面。",
  pair: "与下一张已就绪照片左右并排；手机上上下排列。",
  portrait: "窄栏居中并限制高度，适合竖幅。",
  series: "相邻的连续组图排在一起，间距更紧凑。",
};

export type SpreadKind =
  | "cover"
  | "single-large"
  | "single-narrow"
  | "single-portrait"
  | "pair"
  | "series";

export type LayoutPhoto = {
  id: string;
  layout?: PhotoLayout | string | null;
  width: number | null;
  height: number | null;
};

export type Spread<P extends LayoutPhoto = LayoutPhoto> = {
  kind: SpreadKind;
  photos: P[];
  /** Only for "series": photos split into rows. */
  rows?: P[][];
  /** Set when the requested layout could not be honoured. */
  fallback?: "lone-pair" | "lone-series";
};

const autoRhythm: SpreadKind[] = [
  "single-large",
  "pair",
  "single-large",
  "pair",
  "single-narrow",
];

export function normalizeLayout(value: unknown): PhotoLayout {
  return typeof value === "string" && (photoLayouts as readonly string[]).includes(value)
    ? (value as PhotoLayout)
    : "auto";
}

/**
 * Groups ordered, ready photos into spreads.
 * `cover` reserves the first photo as the page cover (newest Moment only).
 * Records whose photos have no stored layout produce exactly the legacy rhythm.
 */
export function createSpreads<P extends LayoutPhoto>(
  photos: P[],
  { cover = false }: { cover?: boolean } = {},
): Spread<P>[] {
  const spreads: Spread<P>[] = [];
  let index = 0;
  let rhythmIndex = 0;

  if (cover && photos.length > 0) {
    spreads.push({ kind: "cover", photos: [photos[0]] });
    index = 1;
    rhythmIndex = 1;
  }

  while (index < photos.length) {
    const layout = normalizeLayout(photos[index].layout);
    const next = photos[index + 1];

    if (layout === "series") {
      let end = index;
      while (end < photos.length && normalizeLayout(photos[end].layout) === "series") end += 1;
      const group = photos.slice(index, end);
      spreads.push(
        group.length === 1
          ? { kind: "single-large", photos: group, fallback: "lone-series" }
          : { kind: "series", photos: group, rows: seriesRows(group) },
      );
      index = end;
    } else if (layout === "pair") {
      if (next) {
        spreads.push({ kind: "pair", photos: [photos[index], next] });
        index += 2;
      } else {
        spreads.push({ kind: "single-narrow", photos: [photos[index]], fallback: "lone-pair" });
        index += 1;
      }
    } else if (layout === "large" || layout === "small" || layout === "portrait") {
      spreads.push({
        kind:
          layout === "large"
            ? "single-large"
            : layout === "small"
              ? "single-narrow"
              : "single-portrait",
        photos: [photos[index]],
      });
      index += 1;
    } else {
      const requested = autoRhythm[rhythmIndex % autoRhythm.length];
      if (requested === "pair") {
        // Automatic pairs never take a photo the editor has laid out explicitly.
        if (next && normalizeLayout(next.layout) === "auto") {
          spreads.push({ kind: "pair", photos: [photos[index], next] });
          index += 2;
        } else {
          spreads.push({ kind: "single-narrow", photos: [photos[index]] });
          index += 1;
        }
      } else {
        spreads.push({ kind: requested, photos: [photos[index]] });
        index += 1;
      }
    }
    rhythmIndex += 1;
  }

  return spreads;
}

/** Balanced rows of at most three photos: 4 → 2+2, 5 → 3+2, 7 → 3+2+2. */
export function seriesRows<P>(photos: P[]): P[][] {
  const rowCount = Math.ceil(photos.length / 3);
  const base = Math.floor(photos.length / rowCount);
  let extra = photos.length % rowCount;
  const rows: P[][] = [];
  let start = 0;
  for (let row = 0; row < rowCount; row += 1) {
    const size = base + (extra > 0 ? 1 : 0);
    if (extra > 0) extra -= 1;
    rows.push(photos.slice(start, start + size));
    start += size;
  }
  return rows;
}

export function aspectRatio(photo: Pick<LayoutPhoto, "width" | "height">): number {
  return photo.width && photo.height ? photo.width / photo.height : 1.5;
}

export function isPortrait(photo: Pick<LayoutPhoto, "width" | "height">): boolean {
  return photo.width !== null && photo.height !== null && photo.height > photo.width;
}

/** Plain-language description of where each photo ends up, for the admin editor. */
export function describePlacement(spreads: Spread[]): Map<string, string> {
  const notes = new Map<string, string>();
  for (const spread of spreads) {
    spread.photos.forEach((photo, position) => {
      let note: string;
      switch (spread.kind) {
        case "cover":
          note = "首页封面（最新一组的第一张）";
          break;
        case "pair":
          note = position === 0 ? "并排 · 左" : "并排 · 右";
          break;
        case "series":
          note = `连续组图 ${position + 1}/${spread.photos.length}`;
          break;
        case "single-narrow":
          note = spread.fallback === "lone-pair" ? "单张小图（后面没有可并排的照片）" : "单张小图";
          break;
        case "single-portrait":
          note = "单张竖图";
          break;
        default:
          note = spread.fallback === "lone-series" ? "单张大图（连续组图至少需要相邻两张）" : "单张大图";
      }
      notes.set(photo.id, note);
    });
  }
  return notes;
}
