/** 008: messages the Assets board acts on, shared by the service and the board (no server code here). */

/** R2: the board asks Joel before a sketch replaces a final file or rendered clip. */
export const CONFIRM_SKETCH_FINAL = "This shot already has a final: confirm to replace it with the sketch.";

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-25
// Reason     : 008 R2: one copy of the message the board reacts to.
// Impact     : New module, imported by src/lib/assets/index.ts and src/components/AssetsBoard.tsx.
