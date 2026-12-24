import { redirect } from "next/navigation";
import { requireAuth } from "@/lib/session";
import { prisma } from "@/lib/prisma";

export default async function SetPasswordLayout({ children }: { children: React.ReactNode }) {
  const session = await requireAuth(undefined, "/login", { allowPasswordSetup: true });
  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { mustChangePassword: true },
  });
  if (!user?.mustChangePassword) {
    redirect("/dashboard");
  }
  return children;
}
