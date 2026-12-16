export function errorResponse(e: unknown, status = 400) {
  const message = e instanceof Error ? e.message : String(e);
  console.error("[studio]", message);
  return Response.json({ error: message }, { status });
}
