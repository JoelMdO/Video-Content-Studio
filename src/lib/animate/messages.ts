/** 007: messages the Animate board acts on, shared by the service and the board (no server code here). */

/** R3: the board asks Joel before an AI draft replaces his own motion prompt. */
export const CONFIRM_REPLACE = "The motion prompt has your own edits: confirm to replace it with a new draft.";

/** R8: the board offers to stop the voice engine. */
export const VOICE_BUSY = "The voice engine is running: AI motion needs its memory. Stop the voice engine first.";

// CHANGE LOG
// Changed by : Claude
// Date       : 2026-12-24
// Reason     : 007 AI motion R3, R8: one copy of the messages the board reacts to.
// Impact     : New module, imported by src/lib/animate/index.ts and src/components/AnimateBoard.tsx.
