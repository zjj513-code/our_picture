import type { CSSProperties } from "react";
import { aspectRatio, isPortrait, type Spread } from "@/lib/photo-layout";
import type { Photo } from "@/lib/types";

type PhotoSequenceProps = {
  spreads: Spread<Photo>[];
  /** Load the first image eagerly (only when it is near the top of the page). */
  priority?: boolean;
};

const mobile = "(max-width: 820px) calc(100vw - 40px)";
const spreadSizes: Record<Spread["kind"], string> = {
  cover: `${mobile}, 1090px`,
  "single-large": `${mobile}, 1090px`,
  "single-narrow": `${mobile}, 780px`,
  "single-portrait": `${mobile}, 520px`,
  pair: `${mobile}, 540px`,
  series: `${mobile}, 400px`,
};

export function PhotoSequence({ spreads, priority = false }: PhotoSequenceProps) {
  if (spreads.length === 0) return null;
  return (
    <div className="photo-sequence">
      {spreads.map((spread, spreadIndex) => (
        <PhotoSpread
          key={spread.photos.map((photo) => photo.id).join("-")}
          spread={spread}
          priority={priority && spreadIndex === 0}
        />
      ))}
    </div>
  );
}

export function PhotoSpread({ spread, priority = false }: { spread: Spread<Photo>; priority?: boolean }) {
  if (spread.kind === "series" && spread.rows) {
    return (
      <div className="photo-spread photo-spread--series" data-spread="series">
        {spread.rows.map((row, rowIndex) => (
          <div key={row.map(({ id }) => id).join("-")} className="photo-series-row">
            {row.map((photo, photoIndex) => (
              <PhotoFigure
                key={photo.id}
                photo={photo}
                sizes={`${mobile}, ${Math.round(1090 / row.length)}px`}
                eager={priority && rowIndex === 0 && photoIndex === 0}
                style={{ flexGrow: aspectRatio(photo), flexBasis: 0 }}
              />
            ))}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div className={`photo-spread photo-spread--${spread.kind}`} data-spread={spread.kind}>
      {spread.photos.map((photo, photoIndex) => (
        <PhotoFigure
          key={photo.id}
          photo={photo}
          sizes={spreadSizes[spread.kind]}
          eager={priority && photoIndex === 0}
        />
      ))}
    </div>
  );
}

function PhotoFigure({
  photo,
  sizes,
  eager,
  style,
}: {
  photo: Photo;
  sizes: string;
  eager: boolean;
  style?: CSSProperties;
}) {
  return (
    <figure
      className={`photo-frame${isPortrait(photo) ? " photo-frame--portrait" : ""}`}
      style={style}
    >
      {/* eslint-disable-next-line @next/next/no-img-element -- static export; derivatives are pre-sized */}
      <img
        src={photo.webUrl}
        srcSet={photo.thumbnailUrl ? `${photo.thumbnailUrl} 768w, ${photo.webUrl} 1536w` : undefined}
        sizes={photo.thumbnailUrl ? sizes : undefined}
        width={photo.width ?? 1536}
        height={photo.height ?? 1024}
        alt={photo.altText ?? ""}
        loading={eager ? "eager" : "lazy"}
        fetchPriority={eager ? "high" : "auto"}
        decoding="async"
      />
    </figure>
  );
}
