export type Flow = {
  revisions: number[];
  restored_active?: number;
  bridge_host?: string;
  id: string;
  name: string;
  revision: number;
  blocks: number;
  edges: number;
  saved_at: string;
};
export const fileLimit = 4 * 1024 * 1024;
const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
const identifier = (s: string) => typeof s === 'string' && /^[a-zA-Z0-9_-]+$/.test(s);
export function validArchive(data: { flows: Flow[] }) {
  const list = data?.flows;
  return (
    Array.isArray(list) &&
    new Set(list.map((f) => f?.id)).size === list.length &&
    list.every(
      (f) =>
        identifier(f?.id) &&
        typeof f.name === 'string' &&
        f.name.trim() &&
        count(f.blocks) &&
        count(f.edges) &&
        count(f.revision) &&
        f.revision > 0 &&
        Array.isArray(f.revisions) &&
        f.revisions.includes(f.revision) &&
        f.revisions.every((v) => count(v) && v > 0 && v <= f.revision) &&
        new Set(f.revisions).size === f.revisions.length &&
        typeof f.saved_at === 'string' &&
        Number.isFinite(Date.parse(f.saved_at)),
    )
  );
}
export function archivedRevision(flow: Flow, choice?: string) {
  const selected = Number(choice);
  return flow.revisions.includes(selected) ? selected : flow.revision;
}
// An identical import is acknowledged with 200 and the existing revision.
// A new revision must advance the expected base exactly once.
export function confirmedImport(
  status: number,
  data: { id: string; revision: number },
  editing: Flow | null,
) {
  return (
    identifier(data?.id) &&
    (!editing || editing.id === data.id) &&
    count(data.revision) &&
    data.revision > 0 &&
    ((status === 201 && data.revision === (editing?.revision ?? 0) + 1) ||
      (status === 200 && data.revision >= (editing?.revision ?? 1)))
  );
}
// Use the same structural checks as the archive handler. Keep original
// bytes for upload and download, including unknown block settings.
export async function inspectCanvas(file: Blob) {
  if (!file.size || file.size > fileLimit) return 'size';
  try {
    const doc = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer()));
    if (!Array.isArray(doc?.blocks) || !Array.isArray(doc.edges)) return 'format';
    const blocks = new Set<string>(),
      edges = new Set<string>();
    for (const block of doc.blocks) {
      if (typeof block?.id !== 'string' || !block.id.trim() || blocks.has(block.id)) return 'blocks';
      blocks.add(block.id);
    }
    for (const edge of doc.edges) {
      if (
        typeof edge?.id !== 'string' ||
        !edge.id.trim() ||
        edges.has(edge.id) ||
        !blocks.has(edge.source_block_id) ||
        !blocks.has(edge.target_block_id)
      )
        return 'edges';
      edges.add(edge.id);
    }
    return null;
  } catch {
    return 'format';
  }
}
