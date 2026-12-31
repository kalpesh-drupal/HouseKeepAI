import { getDocumentProxy } from "unpdf";
import {
  PEP_SHEET_ROOM,
  isPepSheetText,
  pepSheetBusinessDay,
  pepSheetField,
  pepSheetRowsToCsv,
  pepSheetTextToCsv,
  type PepSheetField,
  type PepSheetRow,
} from "@/lib/pms/pep-sheet";

type Item = { text: string; x: number; y: number; width: number; height: number; center: number };
type Column = { left: number; right: number; center: number; items: Item[]; field?: PepSheetField };

function joinItems(items: Item[]) {
  return [...items]
    .sort((a, b) => (Math.abs(a.y - b.y) > 2 ? b.y - a.y : a.x - b.x))
    .map((item) => item.text)
    .join(" ");
}

/** Group the wrapped header words into columns. */
function readHeader(items: Item[]) {
  const anchor = items.find((item) => /^(room\s*)?number$/i.test(item.text));
  if (!anchor) return null;
  // Header lines sit close together; the first data row is further away.
  const step = Math.max(anchor.height, 6) * 1.6;
  const headerWords = items.filter((item) => !/\d/.test(item.text) && !/^housekeeping sheet$/i.test(item.text));
  const firstRoom = Math.max(
    -Infinity,
    ...items
      .filter((item) => item.y < anchor.y && PEP_SHEET_ROOM.test(item.text) && Math.abs(item.center - anchor.center) < 20)
      .map((item) => item.y)
  );
  let top = anchor.y;
  let bottom = anchor.y;
  for (const item of [...headerWords].sort((a, b) => a.y - b.y)) {
    if (item.y > top && item.y - top <= step && item.y - anchor.y <= step * 2) top = item.y;
  }
  for (const item of [...headerWords].sort((a, b) => b.y - a.y)) {
    if (item.y < bottom && bottom - item.y <= step && item.y - firstRoom > step) bottom = item.y;
  }
  const band = headerWords.filter((item) => item.y >= bottom && item.y <= top).sort((a, b) => a.center - b.center);

  const columns: Column[] = [];
  for (const item of band) {
    const column = columns.find((col) => Math.abs(col.center - item.center) < Math.max(item.height, 6) * 1.8);
    if (column) {
      column.items.push(item);
      column.left = Math.min(column.left, item.x);
      column.right = Math.max(column.right, item.x + item.width);
      column.center = (column.left + column.right) / 2;
    } else {
      columns.push({ left: item.x, right: item.x + item.width, center: item.center, items: [item] });
    }
  }
  for (const column of columns) column.field = pepSheetField(joinItems(column.items));
  columns.sort((a, b) => a.center - b.center);

  const has = (field: PepSheetField) => columns.some((column) => column.field === field);
  // The assignment sheet has occupancy. The compact sheet has a departure date instead.
  if (!has("room") || !has("status") || (!has("occupancy") && !has("departure"))) return null;
  return { columns, bottom: Math.min(...band.map((item) => item.y)) };
}

function columnFor(columns: Column[], item: Item) {
  return columns.reduce((best, column) =>
    Math.abs(column.center - item.center) < Math.abs(best.center - item.center) ? column : best
  );
}

function readPageRows(items: Item[], columns: Column[], top: number) {
  const summary = items.find((item) => item.y < top && /^summary\b/i.test(item.text));
  const body = items.filter(
    (item) => item.y < top - 2 && (!summary || item.y > summary.y) && !/^housekeeping sheet$/i.test(item.text)
  );
  const placed = body.map((item) => ({ item, field: columnFor(columns, item).field }));
  const anchors = placed
    .filter(({ item, field }) => field === "room" && PEP_SHEET_ROOM.test(item.text))
    .map(({ item }) => item)
    .sort((a, b) => b.y - a.y);
  if (!anchors.length) return [];

  const lineHeight = Math.max(anchors[0].height, 6);
  const gaps = anchors.slice(1).map((anchor, i) => anchors[i].y - anchor.y).sort((a, b) => a - b);
  const pitch = gaps.length ? gaps[Math.floor(gaps.length / 2)] : lineHeight * 3.5;
  const edge = Math.max(pitch / 2, lineHeight * 2);

  const cells = anchors.map(() => new Map<PepSheetField, Item[]>());
  for (const { item, field } of placed) {
    if (!field) continue;
    let index = 0;
    anchors.forEach((anchor, i) => {
      if (Math.abs(anchor.y - item.y) < Math.abs(anchors[index].y - item.y)) index = i;
    });
    const distance = Math.abs(anchors[index].y - item.y);
    const outside = item.y > anchors[0].y || item.y < anchors[anchors.length - 1].y;
    if (distance > (outside ? edge : Math.max(edge, lineHeight * 4))) continue;
    const list = cells[index].get(field) || [];
    list.push(item);
    cells[index].set(field, list);
  }

  return cells.map((row) => {
    const out: PepSheetRow = {};
    for (const [field, list] of row) out[field] = joinItems(list);
    return out;
  });
}

async function readLayout(buffer: Buffer) {
  const pdf = await getDocumentProxy(new Uint8Array(buffer));
  const rows: PepSheetRow[] = [];
  let columns: Column[] | null = null;
  for (let n = 1; n <= pdf.numPages; n++) {
    const page = await pdf.getPage(n);
    const content = await page.getTextContent();
    const items: Item[] = [];
    for (const raw of content.items) {
      if (!("str" in raw) || !raw.str.trim()) continue;
      const x = raw.transform[4];
      items.push({ text: raw.str.trim(), x, y: raw.transform[5], width: raw.width, height: raw.height, center: x + raw.width / 2 });
    }
    const header = readHeader(items);
    if (header) columns = header.columns;
    if (!columns) continue;
    rows.push(...readPageRows(items, columns, header ? header.bottom : Infinity));
  }
  return rows;
}

/**
 * Read a PEP Housekeeping Sheet PDF by column position, so blank cells
 * (no request, no team, no assignee) do not shift the other values.
 */
export async function pepSheetPdfToCsv(buffer: Buffer, text: string): Promise<string | null> {
  if (!isPepSheetText(text)) return null;
  const fallback = pepSheetTextToCsv(text);
  try {
    const rows = await readLayout(buffer);
    const fallbackCount = fallback ? fallback.split("\n").length - 1 : 0;
    if (rows.length && rows.length >= fallbackCount) return pepSheetRowsToCsv(rows, pepSheetBusinessDay(text));
  } catch {
    // Use the plain-text reading below.
  }
  return fallback;
}
