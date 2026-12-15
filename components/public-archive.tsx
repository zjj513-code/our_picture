"use client";

import { Fragment, useEffect, useState } from "react";
import { MomentSection } from "@/components/moment-section";
import { TimelineOverlay } from "@/components/timeline-overlay";
import type { Moment } from "@/lib/types";

export function PublicArchive() {
  const [moments, setMoments] = useState<Moment[] | null>(null);
  const [expandedMomentId, setExpandedMomentId] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    fetch(`/site-data.json?v=${Date.now()}`, { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status));
        return response.json() as Promise<{ moments: Moment[] }>;
      })
      .then(({ moments: next }) => {
        const linkedMomentId = window.location.hash.slice(1);
        setExpandedMomentId(
          linkedMomentId !== next[0]?.id &&
            next.some(({ id }) => id === linkedMomentId)
            ? linkedMomentId
            : null,
        );
        setMoments(next);
      })
      .catch(() => setFailed(true));
  }, []);

  const items = (moments ?? []).map(({ id, date, title, location }) => ({
    id,
    date,
    title: title || location || "Untitled",
  }));
  const photoTotal = (moments ?? []).reduce((sum, { photos }) => sum + photos.length, 0);
  return (
    <>
      {moments ? (
        <TimelineOverlay
          items={items}
          onSelectMoment={(id) =>
            setExpandedMomentId(id === moments[0]?.id ? null : id)
          }
        />
      ) : null}
      <main id="photography-archive" className="archive-shell">
        <header className="archive-masthead">
          <h1>Our Pictures<span>A photographic journal</span></h1>
          <p className="archive-edition">
            {moments ? (
              <>
                <strong>{String(moments.length).padStart(2, "0")}</strong>
                Moments · {photoTotal} photos
              </>
            ) : (
              "Archive"
            )}
          </p>
        </header>
        {failed ? (
          <p className="archive-empty">Unable to load the archive.</p>
        ) : moments === null ? (
          <p className="archive-empty">Loading…</p>
        ) : moments.length > 0 ? (
          <div className="moment-list">
            {moments.map((moment, index) => (
              <Fragment key={moment.id}>
              {index === 1 ? (
                <h2 className="archive-section-label">
                  Earlier moments<span>{String(moments.length - 1).padStart(2, "0")}</span>
                </h2>
              ) : null}
              <MomentSection
                moment={moment}
                priority={index === 0}
                expanded={index === 0 || expandedMomentId === moment.id}
                onToggle={
                  index === 0
                    ? undefined
                    : () =>
                        setExpandedMomentId((current) =>
                          current === moment.id ? null : moment.id,
                        )
                }
              />
              </Fragment>
            ))}
          </div>
        ) : (
          <p className="archive-empty">No moments have been published yet.</p>
        )}
        <footer className="archive-footer">
          <span>Our Pictures — collected moments, kept quietly.</span>
          <a href="#photography-archive">Back to top ↑</a>
        </footer>
      </main>
    </>
  );
}
