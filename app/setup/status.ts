// Reject explicit application errors even if the transport returned HTTP 200.
export function validResponse(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const data = value as Record<string, unknown>;
  return (
    !data.error &&
    !data.error_message &&
    data.success !== false &&
    (data.ok === undefined || typeof data.ok === "boolean")
  );
}

/** The status endpoint can close setup even if no admin row can be read. */
export function setupStatus(value: unknown): "open" | "complete" | "sealed" | "unknown" {
  if (!validResponse(value) || value.ok === false) return "unknown";
  const data = value;
  const fields = ["setup_complete", "admin_created", "has_admin", "sealed", "needs_setup"];
  if (fields.some((k) => k in data && typeof data[k] !== "boolean")) return "unknown";
  if (data.setup_complete === true || data.admin_created === true || data.has_admin === true)
    return "complete";
  if (data.sealed === true) return "sealed";
  return data.setup_complete === false && data.needs_setup !== false ? "open" : "unknown";
}
