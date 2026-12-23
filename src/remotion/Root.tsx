import type { ComponentType } from "react";
import { Composition } from "remotion";
import { FPS, HEIGHT, TEMPLATE_NAMES, WIDTH, framesFor, type TemplateName } from "./templates";
import { TEMPLATE_COMPONENTS, type TemplateProps } from "./Compositions";

const DEFAULTS: Record<TemplateName, TemplateProps> = {
  "title-card": { durationSec: 3, fields: { title: "Title", subtitle: "Subtitle" } },
  quote: { durationSec: 3, fields: { quote: "A quote", attribution: "Someone" } },
  list: { durationSec: 3, fields: { heading: "Heading", items: ["One", "Two", "Three"] } },
  stat: { durationSec: 3, fields: { value: "42%", label: "Label", context: "Context" } },
};

/** Four 1920x1080, 30 fps compositions with a transparent background. Their length is the shot's duration. */
export function RemotionRoot() {
  return (
    <>
      {TEMPLATE_NAMES.map((name) => (
        <Composition
          key={name}
          id={name}
          component={TEMPLATE_COMPONENTS[name] as ComponentType<Record<string, unknown>>}
          width={WIDTH}
          height={HEIGHT}
          fps={FPS}
          durationInFrames={framesFor(DEFAULTS[name].durationSec)}
          defaultProps={DEFAULTS[name] as unknown as Record<string, unknown>}
          calculateMetadata={({ props }) => ({ durationInFrames: framesFor((props as unknown as TemplateProps).durationSec) })}
        />
      ))}
    </>
  );
}
