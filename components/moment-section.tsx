import { PhotoSequence } from "@/components/photo-sequence";
import type { Moment } from "@/lib/types";

type MomentSectionProps = {
  moment: Moment;
  priority?: boolean;
  expanded?: boolean;
  onToggle?: () => void;
};

const fullDateFormatter = new Intl.DateTimeFormat("en-GB", {
  day: "2-digit",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

export function MomentSection({
  moment,
  priority = false,
  expanded = true,
  onToggle,
}: MomentSectionProps) {
  const orderedPhotos = [...moment.photos].sort(
    (first, second) => first.sortOrder - second.sortOrder,
  );
  const headingId = `${moment.id}-date`;
  const photosId = `${moment.id}-photos`;
  const collapsible = Boolean(onToggle);
  const collapsed = collapsible && !expanded;
  const formattedDate = formatMomentDate(moment.date);
  const summaryTitle = moment.title || moment.location;
  const summaryLocation = moment.title ? moment.location : null;
  const photoCount = `${orderedPhotos.length} ${orderedPhotos.length === 1 ? "PHOTO" : "PHOTOS"}`;

  const toggle = () => {
    onToggle?.();
    if (expanded) {
      window.setTimeout(() => {
        document.getElementById(moment.id)?.scrollIntoView();
      }, 0);
    }
  };

  return (
    <section
      id={moment.id}
      className={`moment${collapsed ? " moment--collapsed" : ""}`}
      aria-labelledby={headingId}
      data-moment-date={moment.date}
    >
      <header className={`moment-header${collapsed ? " moment-header--collapsed" : ""}`}>
        {collapsed ? (
          <button
            type="button"
            className="moment-date-toggle"
            aria-expanded="false"
            aria-controls={photosId}
            onClick={toggle}
          >
            <span className="moment-summary-meta">
              <time id={headingId} className="moment-date" dateTime={moment.date}>
                {formattedDate}
              </time>
              <span className="moment-summary-count">{photoCount}</span>
            </span>
            <span className="moment-summary-title">
              {summaryTitle || "Untitled"}
              {summaryLocation ? (
                <span className="moment-summary-location">{summaryLocation}</span>
              ) : null}
            </span>
            <span className="moment-thumbs" aria-hidden="true">
              {orderedPhotos.slice(0, 3).map((photo) => (
                // eslint-disable-next-line @next/next/no-img-element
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
            <span className="moment-date-toggle-mark" aria-hidden="true" />
          </button>
        ) : (
          <>
            <div className="moment-aside">
              <p id={headingId} className="moment-date">
                <time dateTime={moment.date}>{formattedDate}</time>
              </p>
              {moment.location ? (
                <p className="moment-location">{moment.location}</p>
              ) : null}
              <p className="moment-meta">{photoCount}</p>
              {collapsible ? (
                <button
                  type="button"
                  className="moment-toggle moment-toggle--inline"
                  aria-expanded="true"
                  aria-controls={photosId}
                  onClick={toggle}
                >
                  Close
                </button>
              ) : null}
            </div>
            <div className="moment-body">
              {moment.title ? <h2 className="moment-title">{moment.title}</h2> : null}
              {moment.caption ? (
                <p className="moment-caption">{moment.caption}</p>
              ) : null}
            </div>
          </>
        )}
      </header>

      <div id={photosId} hidden={collapsed}>
        {collapsed ? null : (
          <PhotoSequence photos={orderedPhotos} priority={priority} />
        )}
      </div>

      {collapsible && expanded ? (
        <button
          type="button"
          className="moment-toggle"
          aria-expanded="true"
          aria-controls={photosId}
          onClick={toggle}
        >
          Close moment
        </button>
      ) : null}
    </section>
  );
}

function formatMomentDate(date: string) {
  return fullDateFormatter.format(new Date(`${date}T00:00:00Z`)).toUpperCase();
}
