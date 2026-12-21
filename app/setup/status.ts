/** The status endpoint can close setup even if no admin row can be read. */
export function setupStatus(value: unknown): "open" | "complete" | "sealed" | "unknown" {
  if (!value || typeof value !== "object" || Array.isArray(value)) return "unknown";
  const data = value as Record<string, unknown>;
  if (data.setup_complete === true || data.admin_created === true || data.has_admin === true) return "complete";
  if (data.sealed === true) return "sealed";
  const fields = ["setup_complete", "admin_created", "has_admin", "sealed", "needs_setup"];
  if (fields.some(k => k in data && typeof data[k] !== "boolean")) return "unknown";
  return data.setup_complete === false && data.needs_setup !== false ? "open" : "unknown";
}
