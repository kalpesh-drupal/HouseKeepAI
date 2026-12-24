import { getServerSession } from "next-auth";
import { redirect } from "next/navigation";
import { authOptions } from "./auth";
import { prisma } from "./prisma";
import { UserRole } from "@prisma/client";

export async function getSession() {
  return getServerSession(authOptions);
}

export async function requireAuth(
  allowedRoles?: UserRole[],
  loginPath = "/login",
  options?: { allowPasswordSetup?: boolean },
) {
  const session = await getSession();
  if (!session?.user) {
    redirect(loginPath);
  }
  if (!options?.allowPasswordSetup) {
    const user = await prisma.user.findUnique({
      where: { id: session.user.id },
      select: { mustChangePassword: true },
    });
    if (user?.mustChangePassword) {
      redirect(loginPath.startsWith("/login?mobile") ? "/set-password?mobile=1" : "/set-password");
    }
  }
  if (allowedRoles && !allowedRoles.includes(session.user.role)) {
    redirect("/dashboard");
  }
  return session;
}
