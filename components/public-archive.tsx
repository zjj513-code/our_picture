"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import { MomentSection } from "@/components/moment-section";
import { TimelineOverlay } from "@/components/timeline-overlay";
import { displayLocation } from "@/lib/display";
import type { Moment } from "@/lib/types";

export function PublicArchive() {
  const [moments, setMoments] = useState<Moment[] | null>(null);
  const [expandedMomentId, setExpandedMomentId] = useState<string | null>(null);
  const [indexOpen, setIndexOpen] = useState(false);
  const [failed, setFailed] = useState(false);
  const closeIndex = useCallback(() => setIndexOpen(false), []);

  useEffect(() => {
    fetch(`/site-data.json?v=${Date.now()}`, { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error(String(response.status));
        return response.json() as Promise<{ moments: Moment[] }>;
      })
      .then(({ moments: next }) => {
        const linkedMomentId = linkedId();
        setExpandedMomentId(
          linkedMomentId && linkedMomentId !== next[0]?.id && next.some(({ id }) => id === linkedMomentId)
            ? linkedMomentId
            : null,
        );
        setMoments(next);
      })
      .catch(() => setFailed(true));
  }, []);

  // Anchors: the page renders after data loads, so scroll to a linked Moment
  // once, and keep following in-page hash changes (back/forward, shared links).
  useEffect(() => {
    if (!moments) return;
    const followHash = (initial: boolean) => {
      const id = linkedId();
      if (!id || !moments.some((moment) => moment.id === id)) return;
      if (id !== moments[0]?.id) setExpandedMomentId(id);
      window.setTimeout(() => {
        document.getElementById(id)?.scrollIntoView({ behavior: initial ? "auto" : "smooth" });
      }, 0);
    };
    followHash(true);
    const onHashChange = () => followHash(false);
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [moments]);

  const items = (moments ?? []).map(({ id, date, title, location }) => ({
    id,
    date,
    title: title?.trim() || displayLocation(location) || "Untitled",
  }));
  const indexButton = (className: string) =>
    moments && moments.length > 0 ? (
      <button
        type="button"
        className={className}
        aria-haspopup="dialog"
        aria-expanded={indexOpen}
        aria-controls="timeline-overlay"
        onClick={() => setIndexOpen(true)}
      >
        Index
      </button>
    ) : null;

  return (
    <>
      {moments ? (
        <TimelineOverlay
          items={items}
          open={indexOpen}
          onClose={closeIndex}
          onSelectMoment={(id) => setExpandedMomentId(id === moments[0]?.id ? null : id)}
        />
      ) : null}
      <main id="photography-archive" className="archive-shell">
        <header className="archive-masthead">
          <h1 className="archive-name">Our Pictures</h1>
          {indexButton("index-trigger")}
        </header>
        {failed ? (
          <p className="archive-empty">Unable to load the archive.</p>
        ) : moments === null ? (
          <p className="archive-empty" role="status">Loading…</p>
        ) : moments.length > 0 ? (
          <div className="moment-list">
            {moments.map((moment, index) => (
              <Fragment key={moment.id}>
                {index === 1 ? (
                  <h2 className="archive-section-label">
                    Earlier<span>{moments.length - 1}</span>
                  </h2>
                ) : null}
                <MomentSection
                  moment={moment}
                  priority={index === 0}
                  variant={
                    index === 0 ? "cover" : expandedMomentId === moment.id ? "open" : "collapsed"
                  }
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
          <span className="archive-footer-name">Our Pictures</span>
          <span className="archive-footer-links">
            {indexButton("index-trigger index-trigger--footer")}
            <a href="#photography-archive">Back to top</a>
          </span>
        </footer>
      </main>
    </>
  );
}

function linkedId() {
  try {
    return decodeURIComponent(window.location.hash.slice(1));
  } catch {
    return "";
  }
}
