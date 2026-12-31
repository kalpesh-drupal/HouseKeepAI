export const ALL_DESKTOP_MENU_ROLES = [
  "OWNER",
  "GENERAL_MANAGER",
  "HEAD_HOUSEKEEPER",
  "HOUSEKEEPING_MANAGER",
  "EXECUTIVE_HOUSEKEEPER",
] as const;

export const FRONT_DESK_DESKTOP_MENUS = [
  "/dashboard",
  "/housekeeping",
  "/inspection",
  "/maintenance",
  "/front-desk",
  "/guest-requests",
  "/lost-found",
  "/reports",
  "/upload",
  "/m",
] as const;

const DESKTOP_NAV = [
  { href: "/dashboard", roles: "all" as const },
  { href: "/map", roles: "all" as const },
  { href: "/housekeeping", roles: ["HOUSEKEEPER", "EXECUTIVE_HOUSEKEEPER", "INSPECTOR", "GENERAL_MANAGER", "OWNER", "FRONT_DESK"] },
  { href: "/inspection", roles: ["INSPECTOR", "EXECUTIVE_HOUSEKEEPER", "HEAD_HOUSEKEEPER", "HOUSEKEEPING_MANAGER", "GENERAL_MANAGER", "OWNER", "FRONT_DESK"] },
  { href: "/maintenance", roles: ["MAINTENANCE", "GENERAL_MANAGER", "OWNER", "FRONT_DESK"] },
  { href: "/front-desk", roles: ["FRONT_DESK", "GENERAL_MANAGER", "OWNER"] },
  { href: "/guest-requests", roles: ["HOUSEKEEPER", "EXECUTIVE_HOUSEKEEPER", "FRONT_DESK", "GENERAL_MANAGER", "OWNER"] },
  { href: "/inventory", roles: ["EXECUTIVE_HOUSEKEEPER", "GENERAL_MANAGER", "OWNER"] },
  { href: "/laundry", roles: ["EXECUTIVE_HOUSEKEEPER", "HOUSEKEEPER", "GENERAL_MANAGER", "OWNER"] },
  { href: "/lost-found", roles: ["HOUSEKEEPER", "FRONT_DESK", "EXECUTIVE_HOUSEKEEPER", "GENERAL_MANAGER", "OWNER"] },
  { href: "/reports", roles: ["OWNER", "GENERAL_MANAGER", "EXECUTIVE_HOUSEKEEPER", "HEAD_HOUSEKEEPER", "HOUSEKEEPING_MANAGER", "FRONT_DESK"] },
  { href: "/ai", roles: ["OWNER", "GENERAL_MANAGER", "EXECUTIVE_HOUSEKEEPER", "HEAD_HOUSEKEEPER", "HOUSEKEEPING_MANAGER"] },
  { href: "/upload", roles: ["OWNER", "GENERAL_MANAGER", "EXECUTIVE_HOUSEKEEPER", "HEAD_HOUSEKEEPER", "HOUSEKEEPING_MANAGER", "FRONT_DESK"] },
  { href: "/pms", roles: ["OWNER", "GENERAL_MANAGER", "EXECUTIVE_HOUSEKEEPER", "HEAD_HOUSEKEEPER", "HOUSEKEEPING_MANAGER"] },
  { href: "/pms-log", roles: ["OWNER", "GENERAL_MANAGER", "EXECUTIVE_HOUSEKEEPER", "HEAD_HOUSEKEEPER", "HOUSEKEEPING_MANAGER"] },
  { href: "/m", roles: "all" as const },
  { href: "/messages", roles: "all" as const },
  { href: "/account", roles: "all" as const },
  { href: "/staff", roles: ["OWNER", "GENERAL_MANAGER", "EXECUTIVE_HOUSEKEEPER", "HEAD_HOUSEKEEPER", "HOUSEKEEPING_MANAGER"] },
  { href: "/settings", roles: ["OWNER", "GENERAL_MANAGER", "EXECUTIVE_HOUSEKEEPER", "HEAD_HOUSEKEEPER", "HOUSEKEEPING_MANAGER"] },
];

export function hasAllDesktopMenus(role: string) {
  return (ALL_DESKTOP_MENU_ROLES as readonly string[]).includes(role);
}

export function canAccessDesktopMenu(role: string, href: string, navRoles?: "all" | readonly string[]) {
  if (hasAllDesktopMenus(role)) return true;
  if (role === "FRONT_DESK") {
    return (FRONT_DESK_DESKTOP_MENUS as readonly string[]).includes(href);
  }
  const item = DESKTOP_NAV.find((entry) => entry.href === href);
  const roles = navRoles ?? item?.roles;
  if (!roles) return false;
  if (roles === "all") return true;
  return roles.includes(role);
}

function pathMatches(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function canAccessDesktopPath(role: string, pathname: string) {
  if (
    pathname === "/m" ||
    pathname.startsWith("/m/") ||
    pathname.startsWith("/login") ||
    pathname.startsWith("/set-password") ||
    pathname.startsWith("/onboarding") ||
    pathname.startsWith("/api")
  ) {
    return true;
  }

  if (hasAllDesktopMenus(role)) return true;

  // Password changes stay available even when Account is hidden from the menu.
  if (pathMatches(pathname, "/account")) return true;

  if (pathname.startsWith("/rooms/")) {
    return (
      canAccessDesktopMenu(role, "/housekeeping") ||
      canAccessDesktopMenu(role, "/inspection") ||
      canAccessDesktopMenu(role, "/front-desk") ||
      canAccessDesktopMenu(role, "/map")
    );
  }

  const item = DESKTOP_NAV.find((entry) => pathMatches(pathname, entry.href));
  if (!item) return true;
  return canAccessDesktopMenu(role, item.href, item.roles);
}
