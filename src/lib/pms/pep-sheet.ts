import { normalizeReportKey } from "@/lib/pms/report-catalog";

/**
 * Hilton PEP "Housekeeping Sheet": the daily list of rooms to clean, with the
 * service type and the housekeeper each room is assigned to.
 */

export const PEP_SHEET_COLUMNS = [
  ["service", "Service Type"],
  ["room", "Room Number"],
  ["request", "Room Service Request"],
  ["roomType", "Room Type"],
  ["roomSize", "Room Size"],
  ["ratePlan", "Rate Plan"],
  ["zone", "Zone"],
  ["floor", "Floor"],
  ["occupancy", "OCC STATUS"],
  ["status", "Room Status"],
  ["team", "Housekeeping Team"],
  ["assignee", "Assigned To"],
  ["vip", "Upcoming VIP Guest"],
  ["value", "Cleaning Value"],
  ["arrival", "Arrival Date"],
] as const;

export type PepSheetField = (typeof PEP_SHEET_COLUMNS)[number][0];
export type PepSheetRow = Partial<Record<PepSheetField, string>>;

export const PEP_SHEET_ROOM = /^(?:[A-Za-z]-?)?\d{2,4}[A-Za-z]?$/;

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const DAY_MS = 86400000;

export function pepSheetField(header: string): PepSheetField | undefined {
  const key = normalizeReportKey(header);
  if (key === "occupancystatus") return "occupancy";
  if (key === "vipguest" || key === "vip") return "vip";
  if (key === "housekeeper") return "assignee";
  return PEP_SHEET_COLUMNS.find(([, title]) => normalizeReportKey(title) === key)?.[0];
}

export function isPepSheetText(raw: string) {
  if (/HSK STATUS/i.test(raw)) return false;
  const flat = raw.replace(/\s+/g, " ");
  return /Housekeeping Sheet/i.test(flat) && /\bOCC\b/i.test(flat) && /Cleaning|Assigned/i.test(flat);
}

function isoFromUtc(ms: number) {
  return new Date(ms).toISOString().slice(0, 10);
}

function utcDay(year: number, month: number, day: number) {
  if (month < 0 || month > 11 || day < 1 || day > 31) return null;
  const fullYear = year < 100 ? 2000 + year : year;
  return Date.UTC(fullYear, month, day);
}

function parseDay(value: string | undefined) {
  const text = (value || "").trim();
  if (!text) return null;
  let m = text.match(/^(\d{1,2})[-\s]([A-Za-z]{3})[a-z]*[-\s,]+(\d{4}|\d{2})$/);
  if (m) return utcDay(Number(m[3]), MONTHS.indexOf(m[2].toLowerCase()), Number(m[1]));
  m = text.match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m) return utcDay(Number(m[3]), MONTHS.indexOf(m[1].toLowerCase()), Number(m[2]));
  m = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (m) return utcDay(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  m = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})$/);
  if (m) return utcDay(Number(m[3]), Number(m[1]) - 1, Number(m[2]));
  return null;
}

export function pepSheetBusinessDay(raw: string) {
  const m = raw.match(/Current Business Day:?\s*([A-Za-z]{3,9}\.?\s+\d{1,2},?\s+\d{4})/i);
  const day = parseDay(m?.[1]);
  return day == null ? "" : isoFromUtc(day);
}

function todayUtc() {
  const now = new Date();
  return Date.UTC(now.getFullYear(), now.getMonth(), now.getDate());
}

/**
 * PEP can print the week-based year for the last days of December
 * (27-Dec-27 for a guest who arrived 27-Dec-26). Move those back a year.
 */
function arrivalDay(value: string | undefined, businessDay: number) {
  const day = parseDay(value);
  if (day == null || day <= businessDay) return day;
  const date = new Date(day);
  if (date.getUTCMonth() !== 11) return null;
  const earlier = Date.UTC(date.getUTCFullYear() - 1, 11, date.getUTCDate());
  const weekEnd = new Date(earlier + (6 - new Date(earlier).getUTCDay()) * DAY_MS);
  return weekEnd.getUTCFullYear() === date.getUTCFullYear() && earlier <= businessDay ? earlier : null;
}

type ServiceKind = "checkout" | "stayover" | "arrival" | "none";

function serviceKind(service: string): ServiceKind | null {
  const key = normalizeReportKey(service).replace(/(service|clean|cleaning)$/, "");
  if (!key) return "none";
  if (/^(checkout|checkedout|departure|departed|depart|dueout|turnover)/.test(key)) return "checkout";
  if (/^(stayover|full|light|lite|limited|refresh|express|touchup|linen|towel|midstay|extendedstay|occupied)/.test(key)) {
    return "stayover";
  }
  if (/^(arrival|prearrival|checkin)/.test(key)) return "arrival";
  if (/^(no|none)$/.test(key) || /^(dnd|donotdisturb|declined|refused|optout)/.test(key)) return "none";
  return null;
}

const SERVICE_LABELS = ["Full service", "Light service", "Lite service", "Limited service", "Refresh service", "Express service", "Touch up service", "Linen service", "Towel service"];

function serviceLabel(service: string) {
  const key = normalizeReportKey(service);
  return SERVICE_LABELS.find((label) => {
    const labelKey = normalizeReportKey(label);
    return key === labelKey || key === labelKey.replace(/service$/, "");
  });
}

/** Keep a note already on the room, but refresh the service label this sheet adds. */
export function mergePepSheetNotes(existing: string | null | undefined, label: string | undefined, request: string | undefined) {
  const kept = (existing || "")
    .split(" · ")
    .filter((part) => part.trim() && !SERVICE_LABELS.includes(part.trim()))
    .join(" · ");
  return [label, request?.trim() || kept].filter(Boolean).join(" · ");
}

export type PepSheetStay = {
  service: string;
  serviceLabel?: string;
  arrivalDate: string;
  /** undefined keeps the stored check-out when the same guest is still in the room. */
  departureDate?: string;
};

export function pepSheetStay(input: { service?: string; occupancy?: string; arrival?: string; businessDay?: string }): PepSheetStay {
  const service = (input.service || "").replace(/\s+/g, " ").trim();
  const occupancy = normalizeReportKey(input.occupancy || "");
  const businessDay = parseDay(input.businessDay) ?? todayUtc();
  const kind = serviceKind(service);
  const vacant = occupancy === "vacant" || occupancy === "vac";

  if (vacant) {
    return {
      service: kind === "checkout" ? "Checkout" : kind === "arrival" ? "Arrival" : "",
      arrivalDate: "",
      departureDate: "",
    };
  }

  const arrival = arrivalDay(input.arrival, businessDay);
  const arrivalDate = arrival == null ? "" : isoFromUtc(arrival);
  if (kind === "checkout") {
    return { service: "Checkout", arrivalDate, departureDate: isoFromUtc(businessDay) };
  }
  if (kind === "stayover") {
    return { service: "Stayover", serviceLabel: serviceLabel(service), arrivalDate };
  }
  // Unknown service words are passed on so the import can flag them.
  return { service: kind === null ? service : "", arrivalDate };
}

function cell(value: string | undefined) {
  const text = (value || "").replace(/\s+/g, " ").trim();
  return /[",]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function pepSheetRowsToCsv(rows: PepSheetRow[], businessDay: string) {
  if (!rows.length) return null;
  return [
    [...PEP_SHEET_COLUMNS.map(([, title]) => title), "Business Day"].join(","),
    ...rows.map((row) => [...PEP_SHEET_COLUMNS.map(([field]) => cell(row[field])), businessDay].join(",")),
  ].join("\n");
}

const TEXT_ROW =
  /^((?:[A-Za-z]-?)?\d{2,4}[A-Za-z]?)\s+(?:(.+?)\s+)?(\S+)\s+\d+\.\d+\s*(.*?)\s*\b(Occupied|Vacant)\s+(OUT\s*OF\s*(?:ORDER|SERVICE|INVENTORY)|CARRY\s*FORWARD|PICK\s*UP|\S+)\s*(.*?)\s*(?:\b(Yes|No)\s+)?\d+\.\d+(?:\s+(\d{1,2}-[A-Za-z]{3}-\d{2,4}))?$/i;

/** Fallback for Housekeeping Sheet text without column positions, such as pasted text. */
export function pepSheetTextToCsv(raw: string): string | null {
  if (!isPepSheetText(raw)) return null;
  const body = raw.split(/Summary by Service Type/i)[0];
  const lines = body.split(/\r?\n/).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
  const rows: PepSheetRow[] = [];
  let prefix: string[] = [];

  for (const line of lines) {
    const start = line.match(/^(.*?)\s*\b((?:[A-Za-z]-?)?\d{2,4}[A-Za-z]?\s+.*\b(?:Occupied|Vacant)\b.*)$/i);
    const m = start?.[2].match(TEXT_ROW);
    if (!start || !m) {
      // Service type wraps above the row in capitals, e.g. "CHECKOUT".
      prefix = /^[A-Z][A-Z /&-]*$/.test(line) && !/^(OCC|STATUS|OCC STATUS)$/.test(line) ? [...prefix.slice(-1), line] : [];
      continue;
    }
    rows.push({
      service: [...prefix, start[1]].join(" ").trim(),
      room: m[1],
      request: m[2] || "",
      roomType: m[3],
      floor: m[4].match(/FLOOR\s*(\d+)/i)?.[1] || "",
      occupancy: m[5],
      status: m[6],
      assignee: m[7],
      vip: m[8] || "",
      arrival: m[9] || "",
    });
    prefix = [];
  }
  return pepSheetRowsToCsv(rows, pepSheetBusinessDay(raw));
}

function nameTokens(name: string) {
  let text = name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
  const comma = text.indexOf(",");
  if (comma > 0) text = `${text.slice(comma + 1)} ${text.slice(0, comma)}`;
  return text.replace(/['’.]/g, "").split(/[^a-z-]+/).filter(Boolean);
}

/**
 * PEP prints "Chriscel D" while staff may be saved as "Delgado, Chriscel E".
 * Returns a match only when one person fits best.
 */
export function findPepAssignee<T extends { name: string }>(users: T[], assignee: string): T | null {
  const exact = users.find((user) => user.name.trim().toLowerCase() === assignee.trim().toLowerCase());
  if (exact) return exact;
  const [first, ...rest] = nameTokens(assignee);
  if (!first) return null;

  let best: T | null = null;
  let bestScore = 0;
  let tied = false;
  for (const user of users) {
    const [userFirst, ...userRest] = nameTokens(user.name);
    if (!userFirst) continue;
    let score = 0;
    if (userFirst === first) score = 10;
    else if (Math.min(first.length, userFirst.length) >= 3 && (userFirst.startsWith(first) || first.startsWith(userFirst))) score = 4;
    else continue;

    let fits = true;
    for (const token of rest) {
      if (userRest.includes(token)) score += 5;
      else if (userRest.some((part) => part.startsWith(token))) score += 3;
      else if (userRest.length || token.length > 1) fits = false;
    }
    if (!fits) continue;
    if (score > bestScore) {
      best = user;
      bestScore = score;
      tied = false;
    } else if (score === bestScore) {
      tied = true;
    }
  }
  return tied ? null : best;
}
