import { PhotoSequence, PhotoSpread } from "@/components/photo-sequence";
import { displayLocation, formatMomentDate } from "@/lib/display";
import { createSpreads } from "@/lib/photo-layout";
import type { Moment } from "@/lib/types";

type MomentSectionProps = {
  moment: Moment;
  /** "cover": newest Moment, first photo is the page cover. */
  variant?: "cover" | "open" | "collapsed";
  priority?: boolean;
  onToggle?: () => void;
};

export function MomentSection({
  moment,
  variant = "open",
  priority = false,
  onToggle,
}: MomentSectionProps) {
  const photos = [...moment.photos].sort((first, second) => first.sortOrder - second.sortOrder);
  const headingId = `${moment.id}-title`;
  const photosId = `${moment.id}-photos`;
  const location = displayLocation(moment.location);
  const date = formatMomentDate(moment.date);
  const title = moment.title?.trim() || location;
  const metaLocation = moment.title?.trim() ? location : null;

  const toggle = () => {
    onToggle?.();
    if (variant === "open") {
      window.setTimeout(() => document.getElementById(moment.id)?.scrollIntoView(), 0);
    }
  };

  if (variant === "collapsed") {
    return (
      <section id={moment.id} className="moment moment--collapsed" aria-labelledby={headingId} data-moment-date={moment.date}>
        <h3 className="moment-row-heading">
          <button
            type="button"
            className="moment-row"
            aria-expanded="false"
            aria-controls={photosId}
            onClick={toggle}
          >
            <time className="moment-row-date" dateTime={moment.date}>{date}</time>
            <span id={headingId} className="moment-row-title">
              {title || "Untitled"}
              {metaLocation ? <span className="moment-row-location">{metaLocation}</span> : null}
            </span>
            <span className="moment-thumbs" aria-hidden="true">
              {photos.slice(0, 3).map((photo) => (
                // eslint-disable-next-line @next/next/no-img-element -- small contact-sheet thumbnails
                <img
                  key={photo.id}
                  src={photo.thumbnailUrl ?? photo.webUrl}
                  width={photo.width && photo.height ? Math.round((60 * photo.width) / photo.height) : 90}
                  height={60}
                  alt=""
                  loading="lazy"
                  decoding="async"
                />
              ))}
            </span>
            <span className="moment-row-mark" aria-hidden="true" />
          </button>
        </h3>
        <div id={photosId} hidden />
      </section>
    );
  }

  const spreads = createSpreads(photos, { cover: variant === "cover" });
  const coverSpread = spreads[0]?.kind === "cover" ? spreads[0] : null;
  const restSpreads = coverSpread ? spreads.slice(1) : spreads;
  const Heading = variant === "cover" ? "h2" : "h3";
  const heading = (
    <header className="moment-heading">
      <Heading id={headingId} className={title ? "moment-title" : "sr-only"}>
        {title || date}
      </Heading>
      <p className="moment-meta">
        {metaLocation ? <span className="moment-location">{metaLocation}</span> : null}
        <time className="moment-date" dateTime={moment.date}>{date}</time>
        {onToggle ? (
          <button
            type="button"
            className="moment-close moment-close--top"
            aria-expanded="true"
            aria-controls={photosId}
            onClick={toggle}
          >
            Close
          </button>
        ) : null}
      </p>
    </header>
  );

  return (
    <section
      id={moment.id}
      className={`moment moment--${variant}`}
      aria-labelledby={headingId}
      data-moment-date={moment.date}
    >
      {coverSpread ? <PhotoSpread spread={coverSpread} priority={priority} /> : null}
      {heading}
      {moment.caption?.trim() ? <p className="moment-caption">{moment.caption.trim()}</p> : null}
      <div id={photosId} className="moment-photos">
        <PhotoSequence spreads={restSpreads} priority={priority && !coverSpread} />
      </div>
      {onToggle ? (
        <button
          type="button"
          className="moment-close moment-close--bottom"
          aria-label={`Close ${title || date}`}
          aria-expanded="true"
          aria-controls={photosId}
          onClick={toggle}
        >
          Close
        </button>
      ) : null}
    </section>
  );
}
