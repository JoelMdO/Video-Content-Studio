import { AbsoluteFill, Img, useCurrentFrame, useVideoConfig } from "remotion";
import { moveAt, type Focus, type MotionIntensity, type MotionPreset } from "./motion";
import { MoveFrame } from "./MoveFrame";

export type MoveProps = {
  durationSec: number;
  src: string;
  maskSrc?: string;
  preset: MotionPreset;
  intensity: MotionIntensity;
  focus: Focus;
};

/** 006 Animate: the camera move over a still, one frame per video frame (t runs 0 to 1 over the clip). */
export function MoveComposition({ src, maskSrc, preset, intensity, focus }: MoveProps) {
  const frame = useCurrentFrame();
  const { durationInFrames } = useVideoConfig();
  const t = durationInFrames > 1 ? frame / (durationInFrames - 1) : 0;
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
// Impact     : New composition "move", registered in Root.tsx.
