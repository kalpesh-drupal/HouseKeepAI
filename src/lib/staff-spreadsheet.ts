import { UserRole } from "@prisma/client";
import { ROLE_LABELS } from "@/lib/utils";

export const STAFF_IMPORT_MAX_ROWS = 200;
export const STAFF_DEFAULT_PASSWORD = "password123";
export const STAFF_IMPORT_ROLE = UserRole.HOUSEKEEPER;

export type StaffSpreadsheetRow = {
  row: number;
  firstName: string;
  lastName: string;
  name: string;
  email: string;
};

const HEADER_MAP: Record<string, "firstName" | "lastName" | "name" | "email"> = {
  "first name": "firstName",
  firstname: "firstName",
  first: "firstName",
  "given name": "firstName",
  "last name": "lastName",
  lastname: "lastName",
  last: "lastName",
  surname: "lastName",
  "family name": "lastName",
  name: "name",
  "full name": "name",
  email: "email",
  "email address": "email",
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

export function splitStaffName(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  return {
    firstName: parts[0] || "",
    lastName: parts.slice(1).join(" "),
  };
}

export function staffDisplayName(firstName: string, lastName: string) {
  return [firstName.trim(), lastName.trim()].filter(Boolean).join(" ");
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
  const hasFirstLast = mapped.includes("firstName") && mapped.includes("lastName");
  const hasFullName = mapped.includes("name");
  if ((!hasFirstLast && !hasFullName) || !mapped.includes("email")) {
    throw new Error("Use columns: First Name, Last Name, Email.");
  }

  const rows: StaffSpreadsheetRow[] = [];
  for (let index = 1; index < lines.length; index += 1) {
    const cells = splitCsvLine(lines[index]);
    const record = { firstName: "", lastName: "", name: "", email: "" };
    mapped.forEach((field, cellIndex) => {
      if (!field) return;
      record[field] = cellToString(cells[cellIndex]);
    });
    if (!record.firstName && !record.lastName && record.name) {
      const split = splitStaffName(record.name);
      record.firstName = split.firstName;
      record.lastName = split.lastName;
    }
    if (!record.firstName && !record.lastName && !record.email) {
      continue;
    }
    rows.push({
      row: index + 1,
      firstName: record.firstName,
      lastName: record.lastName,
      name: staffDisplayName(record.firstName, record.lastName),
      email: record.email.toLowerCase(),
    });
  }

  if (!rows.length) {
    throw new Error("No staff rows found. Use columns: First Name, Last Name, Email.");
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
  return users.map((user) => {
    const split = splitStaffName(user.name);
    return {
      "First Name": split.firstName,
      "Last Name": split.lastName,
      Email: user.email,
      Role: ROLE_LABELS[user.role],
      Status: user.active ? "Active" : "Inactive",
    };
  });
}

export function staffTemplateCsv() {
  return [
    "First Name,Last Name,Email",
    "Jane,Housekeeper,jane.housekeeper@example.com",
    "Sam,Inspector,sam.inspector@example.com",
  ].join("\n");
}
