import { useEffect, useState } from "react";
import { AbsoluteFill, Img, cancelRender, continueRender, delayRender, useCurrentFrame } from "remotion";
import { moveAt, type Focus, type MotionIntensity, type MotionPreset } from "./motion";
import { MoveFrame } from "./MoveFrame";

export type MoveProps = {
  durationSec: number;
  /** Frames of the shot's slot: the move ends here and holds for the rest of the clip (the handle). */
  slotFrames: number;
  src: string;
  maskSrc?: string;
  preset: MotionPreset;
  intensity: MotionIntensity;
  focus: Focus;
};

/** Remotion waits for the depth mask before the first frame: a CSS mask is not an <Img> it knows to wait for. */
function useMaskReady(maskSrc?: string) {
  const [handle] = useState(() => (maskSrc ? delayRender(`depth mask ${maskSrc}`) : null));
  useEffect(() => {
    if (!maskSrc || handle === null) return;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => continueRender(handle);
    img.onerror = () => cancelRender(new Error("the depth mask could not be loaded"));
    img.src = maskSrc;
  }, [maskSrc, handle]);
}

/** 006 Animate: the camera move over a still, one frame per video frame (t runs 0 to 1 over the slot, then holds). */
export function MoveComposition({ src, maskSrc, preset, intensity, focus, slotFrames }: MoveProps) {
  useMaskReady(maskSrc);
  const frame = useCurrentFrame();
  const t = slotFrames > 1 ? Math.min(1, frame / (slotFrames - 1)) : 1;
  return (
    <AbsoluteFill>
      <MoveFrame src={src} maskSrc={maskSrc} move={moveAt(preset, intensity, focus, t)} Img={Img} />
    </AbsoluteFill>
  );
}

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 006 Animate R7: the Remotion composition that renders a camera move.
//              Review F88, F89: waits for the depth mask before rendering; the move ends with the slot and holds in the handle.
// Impact     : New composition "move", registered in Root.tsx.
