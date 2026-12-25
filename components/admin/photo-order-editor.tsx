"use client";

import { useMemo, useState } from "react";
import Image from "next/image";
import { photoProcessingErrorLabel, photoStatusLabel } from "@/lib/admin-labels";
import {
  aspectRatio,
  createSpreads,
  describePlacement,
  normalizeLayout,
  photoLayoutHints,
  photoLayoutLabels,
  photoLayouts,
  type Spread,
} from "@/lib/photo-layout";
import type { PhotoLayout, PhotoStatus } from "@/lib/types";

type AdminPhotoItem = {
  id: string;
  thumbnailUrl: string | null;
  webKey: string;
  webUrl: string;
  originalFilename: string | null;
  status: PhotoStatus;
  processingError: string | null;
  width: number | null;
  height: number | null;
  layout?: PhotoLayout | null;
};

type EditorPhoto = AdminPhotoItem & { layout: PhotoLayout };

export function PhotoOrderEditor({
  momentId,
  version,
  pendingRemoval,
  initialPhotos,
  cover,
  onChanged,
}: {
  momentId: string;
  version: number;
  pendingRemoval?: string;
  initialPhotos: AdminPhotoItem[];
  /** Whether this Moment is (or would be) the newest one, i.e. its first photo is the page cover. */
  cover: boolean;
  onChanged: () => void | Promise<void>;
}) {
  const initial = useMemo(
    () => initialPhotos.map((photo) => ({ ...photo, layout: normalizeLayout(photo.layout) })),
    [initialPhotos],
  );
  // Only order and layout are editable. Always use fresh upload status and URLs.
  const [draft, setDraft] = useState<{ version: number; rows: Pick<EditorPhoto, "id" | "layout">[] } | null>(null);
  const current = new Map(initial.map(photo => [photo.id, photo]));
  const photos = draft ? draft.rows.flatMap(({ id, layout }) => {
    const photo = current.get(id);
    if (!photo) return [];
    current.delete(id);
    return [{ ...photo, layout }];
  }).concat([...current.values()]) : initial;
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);

  const ready = photos.filter(({ status }) => status === "ready");
  const spreads = createSpreads(ready, { cover });
  const placement = describePlacement(spreads);
  const ignored = ignoredLayouts(spreads);
  const dirty =
    photos.length !== initial.length ||
    photos.some((photo, index) => photo.id !== initial[index]?.id || photo.layout !== initial[index]?.layout);

  const edit = (next: EditorPhoto[]) => {
    if (saving) return;
    setMessage("");
    const rows = next.map(({ id, layout }) => ({ id, layout }));
    setDraft(rows.every((row, i) => row.id === initial[i]?.id && row.layout === initial[i]?.layout)
      ? null : { rows, version: draft?.version ?? version });
  };
  const move = (from: number, to: number) => {
    if (to < 0 || to >= photos.length) return;
    const next = [...photos];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    edit(next);
  };

  const setLayout = (id: string, layout: PhotoLayout) =>
    edit(photos.map(photo => photo.id === id ? { ...photo, layout } : photo));

  const save = async () => {
    setSaving(true);
    setMessage("保存中…");
    try {
      await request(`/api/admin/moments/${momentId}/photos/arrangement`, "PUT", {
        version: draft?.version ?? version,
        order: photos.map(({ id }) => id),
        layouts: Object.fromEntries(photos.map(({ id, layout }) => [id, layout])),
      });
      await onChanged();
      setDraft(null);
      setMessage("已保存");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "保存失败。");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (photoId: string) => {
    if (!window.confirm("永久移除这张照片？")) return;
    setSaving(true);
    setMessage("移除中…");
    try {
      await request(`/api/admin/moments/${momentId}/photos/${photoId}`, "DELETE");
      await onChanged();
      setMessage("");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "移除失败。");
    } finally { setSaving(false); }
  };

  return (
    <div className="admin-arrangement">
      <div>
        <ol className="admin-photo-list">
          {photos.map((photo, index) => (
            <li
              key={photo.id}
              className="admin-photo-row"
              draggable
              data-dragging={draggedId === photo.id}
              onDragStart={() => setDraggedId(photo.id)}
              onDragEnd={() => setDraggedId(null)}
              onDragOver={(event) => event.preventDefault()}
              onDrop={() => {
                const from = photos.findIndex(({ id }) => id === draggedId);
                if (from >= 0) move(from, index);
                setDraggedId(null);
              }}
            >
              {photo.status === "ready" ? (
                <Image className="admin-photo-thumb" src={photo.thumbnailUrl ?? photo.webUrl} width={112} height={75} alt="" unoptimized />
              ) : (
                <div className="admin-photo-placeholder" aria-hidden="true">{photoStatusLabel(photo.status)}</div>
              )}
              <div className="admin-photo-meta">
                <strong>{photo.originalFilename ?? photo.webKey}</strong>
                顺序 {index + 1} · {photoStatusLabel(photo.status)}
                {photo.processingError ? <span className="admin-photo-error">{photoProcessingErrorLabel(photo.processingError)}</span> : null}
                <label className="admin-layout-field">
                  <span className="admin-layout-label">排版</span>
                  <select
                    className="admin-layout-select"
                    disabled={saving}
                    value={photo.layout}
                    aria-describedby={`${photo.id}-placement`}
                    onChange={(event) => setLayout(photo.id, normalizeLayout(event.target.value))}
                  >
                    {photoLayouts.map((layout) => (
                      <option key={layout} value={layout}>{photoLayoutLabels[layout]}</option>
                    ))}
                  </select>
                </label>
                <span id={`${photo.id}-placement`} className="admin-layout-placement" data-warning={ignored.has(photo.id) || undefined}>
                  {photo.status !== "ready"
                    ? "未就绪，暂不参与排版"
                    : `${placement.get(photo.id) ?? ""}${ignored.has(photo.id) ? "（本张的排版设置不生效）" : ""}`}
                </span>
              </div>
              <div className="admin-photo-controls">
                <button className="admin-button" type="button" disabled={index === 0} onClick={() => move(index, index - 1)}>上移</button>
                <button className="admin-button" type="button" disabled={index === photos.length - 1} onClick={() => move(index, index + 1)}>下移</button>
                <button className="admin-button admin-button--danger" type="button" disabled={saving} onClick={() => remove(photo.id)}>{pendingRemoval === photo.id ? "重试移除" : "移除"}</button>
              </div>
            </li>
          ))}
        </ol>
        <div className="admin-form-actions">
          <button className="admin-button admin-button--primary" type="button" disabled={saving} onClick={save}>保存顺序与排版</button>
          {message ? (
            <span className="admin-status-message" role="status">{message}</span>
          ) : dirty ? (
            <span className="admin-status-message">有未保存的修改</span>
          ) : null}
        </div>
        <details className="admin-layout-help">
          <summary>排版说明</summary>
          <dl>
            {photoLayouts.map((layout) => (
              <div key={layout}><dt>{photoLayoutLabels[layout]}</dt><dd>{photoLayoutHints[layout]}</dd></div>
            ))}
          </dl>
          <p>照片始终按原比例完整显示，不会裁切。{cover ? "这一组目前是最新一组，第一张已就绪的照片固定作为首页封面。" : "若这一组成为最新一组，第一张已就绪的照片会作为首页封面。"}</p>
        </details>
      </div>
      <aside className="admin-layout-sketch" aria-label="版面示意">
        <p className="admin-layout-sketch-title">版面示意{dirty ? " · 未保存" : ""}</p>
        {spreads.length ? (
          <div className="admin-sketch-page">
            {spreads.map((spread) => (
              <SketchSpread key={spread.photos.map(({ id }) => id).join("-")} spread={spread} />
            ))}
          </div>
        ) : (
          <p className="admin-copy">还没有已就绪的照片。</p>
        )}
      </aside>
    </div>
  );
}

function SketchSpread({ spread }: { spread: Spread<EditorPhoto> }) {
  const rows = spread.kind === "series" && spread.rows ? spread.rows : [spread.photos];
  const width =
    spread.kind === "single-narrow" ? "72%" : spread.kind === "single-portrait" ? "48%" : "100%";
  return (
    <div className={`admin-sketch-spread admin-sketch-spread--${spread.kind}`} style={{ width }}>
      {rows.map((row) => (
        <div key={row.map(({ id }) => id).join("-")} className="admin-sketch-row">
          {row.map((photo) => (
            <span
              key={photo.id}
              className="admin-sketch-photo"
              style={spread.kind === "pair" ? { flex: "1 1 0" } : { flex: `${aspectRatio(photo)} 1 0` }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- tiny sketch thumbnail */}
              <img
                src={photo.thumbnailUrl ?? photo.webUrl}
                alt=""
                width={photo.width ?? 3}
                height={photo.height ?? 2}
                loading="lazy"
                style={
                  spread.kind === "single-portrait" || (spread.kind !== "series" && (photo.height ?? 0) > (photo.width ?? 0))
                    ? { maxHeight: 120, width: "auto", maxWidth: "100%" }
                    : undefined
                }
              />
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Photos whose own non-automatic setting is overridden by placement. */
function ignoredLayouts(spreads: Spread<EditorPhoto>[]): Set<string> {
  const ignored = new Set<string>();
  for (const spread of spreads) {
    if (spread.kind === "cover" && spread.photos[0].layout !== "auto") ignored.add(spread.photos[0].id);
    if (spread.kind === "pair" && spread.photos[1].layout !== "auto") ignored.add(spread.photos[1].id);
  }
  return ignored;
}

async function request(url: string, method: string, body?: unknown) {
  const response = await fetch(url, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(payload.error ?? `请求失败（${response.status}）。`);
  return payload;
}
