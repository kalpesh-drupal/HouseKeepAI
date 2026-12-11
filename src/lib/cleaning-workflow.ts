import { CleaningStyle, CleaningWorkflow } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export const CLEANING_WORKFLOW_OPTIONS = [
  {
    value: CleaningWorkflow.DIRECT,
    label: "Direct to PMS",
    description:
      "Housekeeper marks the room clean, and HouseKeepAI writes Clean/Ready to the PMS right away.",
  },
  {
    value: CleaningWorkflow.INSPECT,
    label: "Inspect before PMS",
    description:
      "Housekeeper sends the room for inspection. When the executive housekeeper or inspector marks it clean, then it writes to the PMS.",
  },
] as const;

export async function getHotelCleaningWorkflow(hotelId: string): Promise<CleaningWorkflow> {
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: { cleaningWorkflow: true },
  });
  return hotel?.cleaningWorkflow ?? CleaningWorkflow.DIRECT;
}

export async function getHotelHousekeepingSettings(hotelId: string) {
  const hotel = await prisma.hotel.findUnique({
    where: { id: hotelId },
    select: {
      cleaningWorkflow: true,
      cleaningStyle: true,
      protectCleanThroughCheckout: true,
    },
  });
  return {
    cleaningWorkflow: hotel?.cleaningWorkflow ?? CleaningWorkflow.DIRECT,
    cleaningStyle: hotel?.cleaningStyle ?? CleaningStyle.SOLO,
    protectCleanThroughCheckout: hotel?.protectCleanThroughCheckout !== false,
  };
}

export function housekeeperFinishAction(workflow: CleaningWorkflow): "mark_clean" | "ready_to_inspect" {
  return workflow === CleaningWorkflow.INSPECT ? "ready_to_inspect" : "mark_clean";
}
