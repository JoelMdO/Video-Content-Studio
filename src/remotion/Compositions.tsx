import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from "react";
import { AbsoluteFill, useCurrentFrame, useVideoConfig } from "remotion";
import { gsap } from "gsap";
import type { TemplateName } from "./templates";

export type TemplateProps = { durationSec: number; fields: Record<string, string | string[]> };

const FONT = "Helvetica Neue, Arial, sans-serif";
const PANEL: CSSProperties = { background: "rgba(15, 15, 20, 0.82)", borderRadius: 28, padding: "56px 80px", color: "#fff", fontFamily: FONT };

/**
 * Builds a paused GSAP timeline once and seeks it to the current frame, so every frame is the same
 * on every render (no real-time playback). `build` adds tweens for elements marked with class names.
 */
function Animated({ durationSec, build, children, style }: { durationSec: number; build: (tl: gsap.core.Timeline) => void; children: ReactNode; style?: CSSProperties }) {
  const root = useRef<HTMLDivElement>(null);
  const tl = useRef<gsap.core.Timeline | null>(null);
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  useLayoutEffect(() => {
    const ctx = gsap.context(() => {
      const t = gsap.timeline({ paused: true });
      build(t);
      const out = Math.min(0.4, durationSec / 4);
      t.to(".panel", { opacity: 0, y: -20, duration: out, ease: "power2.in" }, Math.max(0, durationSec - out));
      tl.current = t;
    }, root);
    return () => ctx.revert();
    // the timeline is built once; the frame only moves its playhead
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    tl.current?.seek(frame / fps, false);
  }, [frame, fps]);

  return (
    <AbsoluteFill ref={root} style={{ alignItems: "center", justifyContent: "center", ...style }}>
      {children}
    </AbsoluteFill>
  );
}

const s = (v: string | string[] | undefined) => (Array.isArray(v) ? v.join(" ") : v ?? "");

export function TitleCard({ durationSec, fields }: TemplateProps) {
  return (
    <Animated durationSec={durationSec} build={(t) => {
      t.from(".panel", { opacity: 0, y: 40, duration: 0.6, ease: "power3.out" });
      t.from(".title", { opacity: 0, x: -60, duration: 0.6, ease: "power3.out" }, 0.2);
      t.from(".subtitle", { opacity: 0, y: 20, duration: 0.5, ease: "power2.out" }, 0.5);
    }}>
      <div className="panel" style={{ ...PANEL, textAlign: "center", maxWidth: 1500 }}>
        <div className="title" style={{ fontSize: 110, fontWeight: 800, lineHeight: 1.1 }}>{s(fields.title)}</div>
        {s(fields.subtitle) && <div className="subtitle" style={{ fontSize: 48, marginTop: 28, opacity: 0.85 }}>{s(fields.subtitle)}</div>}
      </div>
    </Animated>
  );
}

export function Quote({ durationSec, fields }: TemplateProps) {
  return (
    <Animated durationSec={durationSec} build={(t) => {
      t.from(".panel", { opacity: 0, scale: 0.94, duration: 0.6, ease: "power3.out" });
      t.from(".quote", { opacity: 0, y: 30, duration: 0.7, ease: "power2.out" }, 0.25);
      t.from(".attribution", { opacity: 0, duration: 0.5 }, 0.8);
    }}>
      <div className="panel" style={{ ...PANEL, maxWidth: 1400 }}>
        <div className="quote" style={{ fontSize: 76, fontStyle: "italic", lineHeight: 1.25 }}>&ldquo;{s(fields.quote)}&rdquo;</div>
        {s(fields.attribution) && <div className="attribution" style={{ fontSize: 40, marginTop: 32, opacity: 0.8 }}>&mdash; {s(fields.attribution)}</div>}
      </div>
    </Animated>
  );
}

export function List({ durationSec, fields }: TemplateProps) {
  const items = Array.isArray(fields.items) ? fields.items : s(fields.items).split("\n").filter(Boolean);
  return (
    <Animated durationSec={durationSec} build={(t) => {
      t.from(".panel", { opacity: 0, x: -80, duration: 0.5, ease: "power3.out" });
      t.from(".item", { opacity: 0, x: 60, duration: 0.45, stagger: 0.25, ease: "power2.out" }, 0.3);
    }}>
      <div className="panel" style={{ ...PANEL, minWidth: 1000, maxWidth: 1500 }}>
        {s(fields.heading) && <div style={{ fontSize: 64, fontWeight: 800, marginBottom: 36 }}>{s(fields.heading)}</div>}
        {items.map((it, i) => <div key={i} className="item" style={{ fontSize: 56, margin: "18px 0" }}>{i + 1}. {it}</div>)}
      </div>
    </Animated>
  );
}

export function Stat({ durationSec, fields }: TemplateProps) {
  return (
    <Animated durationSec={durationSec} build={(t) => {
      t.from(".panel", { opacity: 0, y: 50, duration: 0.5, ease: "power3.out" });
      t.from(".value", { scale: 0.5, opacity: 0, duration: 0.7, ease: "back.out(1.6)" }, 0.2);
      t.from(".label, .context", { opacity: 0, y: 20, duration: 0.5, stagger: 0.15 }, 0.6);
    }}>
      <div className="panel" style={{ ...PANEL, textAlign: "center", minWidth: 900 }}>
        <div className="value" style={{ fontSize: 220, fontWeight: 900, lineHeight: 1 }}>{s(fields.value)}</div>
        <div className="label" style={{ fontSize: 64, marginTop: 24 }}>{s(fields.label)}</div>
        {s(fields.context) && <div className="context" style={{ fontSize: 40, marginTop: 16, opacity: 0.75 }}>{s(fields.context)}</div>}
      </div>
    </Animated>
  );
}

export const TEMPLATE_COMPONENTS: Record<TemplateName, (p: TemplateProps) => ReactNode> = {
  "title-card": TitleCard, quote: Quote, list: List, stat: Stat,
};
