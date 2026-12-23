"use client";
import { useEffect, useRef, useState } from "react";

const ZOOMS = [
  { key: "fit", label: "Fit" },
  { key: 1, label: "100%" },
  { key: 2, label: "200%" },
  { key: 4, label: "400%" },
] as const;
type Zoom = (typeof ZOOMS)[number]["key"];

type Props = { src: string; alt: string; onClose: () => void };

/**
 * Full-screen view of one image: Fit, or 100/200/400% of its real pixels. Scroll or drag to move around a zoomed image;
 * click the image to switch between Fit and 200%. Esc or the backdrop closes it.
 */
export function ImageViewer({ src, alt, onClose }: Props) {
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; });

  // on open: focus Close, lock page scroll; Esc closes, Tab stays inside; on close: focus goes back to the opener
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onCloseRef.current();
      if (e.key !== "Tab" || !dialog.current) return;
      const items = [...dialog.current.querySelectorAll<HTMLElement>("button, a[href]")];
      if (items.length === 0) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
      opener?.focus();
    };
  }, []);

  const style = zoom === "fit" || !size
    ? { maxWidth: "100%", maxHeight: "100%", objectFit: "contain" as const }
    : { width: size.w * zoom, height: size.h * zoom, maxWidth: "none", maxHeight: "none", imageRendering: zoom >= 2 ? ("pixelated" as const) : undefined };

  return (
    <div ref={dialog} className="fixed inset-0 z-50 flex flex-col bg-black/85" role="dialog" aria-modal="true" aria-label={alt} data-testid="image-viewer" onClick={onClose}>
      <div className="flex items-center gap-2 p-3 text-sm text-white" onClick={(e) => e.stopPropagation()}>
        <span className="mr-auto truncate">{alt}{size ? ` · ${size.w}×${size.h}` : ""}</span>
        {ZOOMS.map((z) => (
          <button
            key={z.label} className={`rounded px-2 py-1 ${zoom === z.key ? "bg-white text-black" : "bg-white/15 hover:bg-white/25"}`}
            aria-pressed={zoom === z.key} onClick={() => setZoom(z.key)}
          >
            {z.label}
          </button>
        ))}
        <a className="rounded bg-white/15 px-2 py-1 hover:bg-white/25" href={src} target="_blank" rel="noreferrer">Open original</a>
        <button ref={closeRef} className="rounded bg-white/15 px-2 py-1 hover:bg-white/25" onClick={onClose}>Close</button>
      </div>
      <div
        ref={box}
        className={`flex flex-1 overflow-auto p-3 ${zoom === "fit" ? "items-center justify-center" : "cursor-grab"}`}
        onClick={(e) => {
          e.stopPropagation();
          if (e.target === e.currentTarget && !drag.current?.moved) onClose(); // the dark area around the image
        }}
        onPointerDown={(e) => {
          if (zoom === "fit" || !box.current) return;
          drag.current = { x: e.clientX, y: e.clientY, left: box.current.scrollLeft, top: box.current.scrollTop, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d || !box.current) return;
          if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 3) d.moved = true;
          box.current.scrollLeft = d.left - (e.clientX - d.x);
          box.current.scrollTop = d.top - (e.clientY - d.y);
        }}
        onPointerUp={() => { setTimeout(() => { drag.current = null; }, 0); }}
        onPointerLeave={() => { drag.current = null; }}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={src} alt={alt} draggable={false} className={zoom === "fit" ? "m-auto" : "m-auto shrink-0"} style={style}
          onLoad={(e) => setSize({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          onClick={() => { if (!drag.current?.moved) setZoom(zoom === "fit" ? 2 : "fit"); }}
        />
      </div>
    </div>
  );
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-23
// Reason     : Joel wants to open a sketch large and zoom in to check it.
//              Review F39: focus Close once on open, trap Tab, lock page scroll, return focus to the opener on close.
// Impact     : New presentational component used by AssetsBoard; no server change.
