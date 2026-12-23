import { UserRole } from "@prisma/client";
import { ROLE_LABELS } from "@/lib/utils";

export const STAFF_IMPORT_MAX_ROWS = 200;
export const STAFF_DEFAULT_PASSWORD = "password123";

export type StaffSpreadsheetRow = {
  row: number;
  name: string;
  email: string;
  role: UserRole | null;
  roleRaw: string;
  active: boolean | null;
  statusRaw: string;
  password: string;
};

const HEADER_MAP: Record<string, keyof Omit<StaffSpreadsheetRow, "row" | "role" | "active">> = {
  name: "name",
  "full name": "name",
  employee: "name",
  "employee name": "name",
  staff: "name",
  "staff name": "name",
  email: "email",
  "email address": "email",
  role: "roleRaw",
  "job title": "roleRaw",
  title: "roleRaw",
  status: "statusRaw",
  active: "statusRaw",
  password: "password",
  "temp password": "password",
  "temporary password": "password",
};

const ROLE_ALIASES: Record<string, UserRole> = {
  owner: UserRole.OWNER,
  gm: UserRole.GENERAL_MANAGER,
  "general manager": UserRole.GENERAL_MANAGER,
  generalmanager: UserRole.GENERAL_MANAGER,
  "front desk": UserRole.FRONT_DESK,
  frontdesk: UserRole.FRONT_DESK,
  "executive housekeeper": UserRole.EXECUTIVE_HOUSEKEEPER,
  executivehousekeeper: UserRole.EXECUTIVE_HOUSEKEEPER,
  ehk: UserRole.EXECUTIVE_HOUSEKEEPER,
  housekeeper: UserRole.HOUSEKEEPER,
  hk: UserRole.HOUSEKEEPER,
  maintenance: UserRole.MAINTENANCE,
  inspector: UserRole.INSPECTOR,
};

function normalizeHeader(value: string) {
  return value
    .replace(/^\uFEFF/, "")
    .trim()
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/\s+/g, " ");
}

function cellToString(value: unknown) {
  if (value == null) return "";
  return String(value).trim();
}

export function parseStaffRole(raw: string): UserRole | null {
  const key = normalizeHeader(raw).replace(/\s+/g, " ");
  if (!key) return null;
  const compact = key.replace(/\s+/g, "");
  if (ROLE_ALIASES[key]) return ROLE_ALIASES[key];
  if (ROLE_ALIASES[compact]) return ROLE_ALIASES[compact];
  const enumKey = raw.trim().toUpperCase().replace(/[\s-]+/g, "_");
  if ((Object.values(UserRole) as string[]).includes(enumKey)) {
    return enumKey as UserRole;
  }
  const labeled = (Object.entries(ROLE_LABELS) as [UserRole, string][]).find(
    ([, label]) => normalizeHeader(label) === key,
  );
  return labeled?.[0] ?? null;
}

export function parseStaffStatus(raw: string): boolean | null {
  const key = normalizeHeader(raw);
  if (!key) return null;
  if (["active", "yes", "true", "1", "enabled"].includes(key)) return true;
  if (["inactive", "no", "false", "0", "disabled"].includes(key)) return false;
  return null;
}

function splitCsvLine(line: string) {
  const cells: string[] = [];
  let current = "";
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (quoted) {
      if (char === '"') {
        if (line[i + 1] === '"') {
          current += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      cells.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells.map((cell) => cell.trim());
}

export function parseStaffCsv(text: string): StaffSpreadsheetRow[] {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) {
    throw new Error("The staff file is empty.");
  }
  const headers = splitCsvLine(lines[0]).map(normalizeHeader);
  const mapped = headers.map((header) => HEADER_MAP[header] ?? null);
  if (!mapped.includes("name") || !mapped.includes("email") || !mapped.includes("roleRaw")) {
    throw new Error("Use columns: Name, Email, Role. Status and Password are optional.");
  }

  const rows: StaffSpreadsheetRow[] = [];
  for (let index = 1; index < lines.length; index += 1) {
    const cells = splitCsvLine(lines[index]);
    const record = {
      name: "",
      email: "",
      roleRaw: "",
      statusRaw: "",
      password: "",
    };
    mapped.forEach((field, cellIndex) => {
      if (!field) return;
      record[field] = cellToString(cells[cellIndex]);
    });
    if (!record.name && !record.email && !record.roleRaw && !record.statusRaw && !record.password) {
      continue;
    }
    rows.push({
      row: index + 1,
      name: record.name,
      email: record.email.toLowerCase(),
      role: parseStaffRole(record.roleRaw),
      roleRaw: record.roleRaw,
      active: parseStaffStatus(record.statusRaw),
      statusRaw: record.statusRaw,
      password: record.password,
    });
  }

  if (!rows.length) {
    throw new Error("No staff rows found. Use columns: Name, Email, Role.");
  }
  if (rows.length > STAFF_IMPORT_MAX_ROWS) {
    throw new Error(`You can import up to ${STAFF_IMPORT_MAX_ROWS} staff at a time.`);
  }
  return rows;
}

export async function parseStaffSpreadsheet(buffer: Buffer, filename: string) {
  const name = filename.toLowerCase();
  if (name.endsWith(".xlsx") || name.endsWith(".xls")) {
    const XLSX = await import("xlsx");
    const workbook = XLSX.read(buffer, { type: "buffer" });
    const sheetName = workbook.SheetNames[0];
    if (!sheetName) throw new Error("The spreadsheet has no sheets.");
    const csv = XLSX.utils.sheet_to_csv(workbook.Sheets[sheetName]);
    return parseStaffCsv(csv);
  }
  if (name.endsWith(".csv") || name.endsWith(".txt") || !name.includes(".")) {
    return parseStaffCsv(buffer.toString("utf-8"));
  }
  throw new Error("Upload a CSV or Excel file.");
}

export function staffExportRows(
  users: Array<{ name: string; email: string; role: UserRole; active: boolean }>,
) {
  return users.map((user) => ({
    Name: user.name,
    Email: user.email,
    Role: ROLE_LABELS[user.role],
    Status: user.active ? "Active" : "Inactive",
  }));
}

export function staffTemplateCsv() {
  return [
    "Name,Email,Role,Status,Password",
    "Jane Housekeeper,jane.housekeeper@example.com,Housekeeper,Active,password123",
    "Sam Inspector,sam.inspector@example.com,Inspector,Active,",
  ].join("\n");
}
