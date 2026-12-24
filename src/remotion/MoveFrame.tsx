import type { ComponentType, CSSProperties } from "react";
import type { Layer, Move } from "./motion";

type ImgProps = { src: string; alt?: string; style?: CSSProperties };

type Props = {
  src: string;
  /** The depth mask (white = near, as alpha): only for depth moves. */
  maskSrc?: string;
  move: Move;
  /** Remotion's Img in renders (it waits for the image), a plain img in the preview. */
  Img?: ComponentType<ImgProps>;
};

// eslint-disable-next-line @next/next/no-img-element
const PlainImg = ({ src, alt, style }: ImgProps) => <img src={src} alt={alt ?? ""} style={style} />;

const FILL: CSSProperties = { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover" };

const place = (l: Layer, o: Move["origin"]): CSSProperties => ({
  ...FILL,
  transformOrigin: `${o.x * 100}% ${o.y * 100}%`,
  // scaled about the focus point first, then shifted (CSS applies the right-most transform first)
  transform: `translate(${l.x * 100}%, ${l.y * 100}%) scale(${l.scale})`,
});

/** One frame of a camera move: the still, and for depth moves its near part moving on top. Shared by preview and render. */
export function MoveFrame({ src, maskSrc, move, Img = PlainImg }: Props) {
  return (
    <div style={{ position: "absolute", inset: 0, overflow: "hidden", background: "#000" }}>
      <Img src={src} style={place(move.bg, move.origin)} />
      {move.fg && maskSrc && (
        <div
          // the mask is fetched in CORS mode: the render's file server allows it
          data-layer="near"
          style={{
            ...place(move.fg, move.origin),
            maskImage: `url("${maskSrc}")`, WebkitMaskImage: `url("${maskSrc}")`,
            maskSize: "cover", WebkitMaskSize: "cover", maskPosition: "center", WebkitMaskPosition: "center",
            maskRepeat: "no-repeat", WebkitMaskRepeat: "no-repeat",
          }}
        >
          <Img src={src} style={FILL} />
        </div>
      )}
    </div>
  );
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 006 Animate R6, R7: one frame of a camera move, the same in the browser preview and in the render.
// Impact     : New component; no Remotion import, so the board can use it.
