import { NextRequest, NextResponse } from "next/server";
import { getServerSession } from "next-auth";
import { CleaningStyle, CleaningWorkflow, UserRole } from "@prisma/client";
import { authOptions } from "@/lib/auth";
import { prisma } from "@/lib/prisma";

const MANAGE_ROLES: UserRole[] = [
  UserRole.OWNER,
  UserRole.GENERAL_MANAGER,
  UserRole.EXECUTIVE_HOUSEKEEPER,
  UserRole.HEAD_HOUSEKEEPER,
  UserRole.HOUSEKEEPING_MANAGER,
];

export async function GET() {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const hotel = await prisma.hotel.findUnique({
    where: { id: session.user.hotelId },
    select: {
      cleaningWorkflow: true,
      cleaningStyle: true,
      protectCleanThroughCheckout: true,
    },
  });
  return NextResponse.json({
    success: true,
    cleaningWorkflow: hotel?.cleaningWorkflow ?? CleaningWorkflow.DIRECT,
    cleaningStyle: hotel?.cleaningStyle ?? CleaningStyle.SOLO,
    protectCleanThroughCheckout: hotel?.protectCleanThroughCheckout !== false,
  });
}

export async function PUT(req: NextRequest) {
  const session = await getServerSession(authOptions);
  if (!session?.user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!MANAGE_ROLES.includes(session.user.role)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const body = await req.json().catch(() => ({}));
  const data: {
    cleaningWorkflow?: CleaningWorkflow;
    cleaningStyle?: CleaningStyle;
    protectCleanThroughCheckout?: boolean;
  } = {};

  if (body.cleaningWorkflow != null) {
    const workflow = String(body.cleaningWorkflow || "");
    if (workflow !== CleaningWorkflow.DIRECT && workflow !== CleaningWorkflow.INSPECT) {
      return NextResponse.json({ error: "Choose Direct to PMS or Inspect before PMS" }, { status: 400 });
    }
    data.cleaningWorkflow = workflow;
  }

  if (body.cleaningStyle != null) {
    const style = String(body.cleaningStyle || "");
    if (style !== CleaningStyle.SOLO && style !== CleaningStyle.TEAM) {
      return NextResponse.json(
        { error: "Choose One person per room or Team (beds + rest)" },
        { status: 400 }
      );
    }
    data.cleaningStyle = style;
  }

  if (body.protectCleanThroughCheckout != null) {
    data.protectCleanThroughCheckout = Boolean(body.protectCleanThroughCheckout);
  }

  if (!Object.keys(data).length) {
    return NextResponse.json({ error: "Nothing to update" }, { status: 400 });
  }

  const hotel = await prisma.hotel.update({
    where: { id: session.user.hotelId },
    data,
    select: {
      cleaningWorkflow: true,
      cleaningStyle: true,
      protectCleanThroughCheckout: true,
    },
  });

  return NextResponse.json({
    success: true,
    cleaningWorkflow: hotel.cleaningWorkflow,
    cleaningStyle: hotel.cleaningStyle,
    protectCleanThroughCheckout: hotel.protectCleanThroughCheckout,
  });
}
