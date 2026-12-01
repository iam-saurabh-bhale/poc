import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const status = req.nextUrl.searchParams.get("status");

  const alerts = await prisma.alert.findMany({
    where: status === "open" || status === "resolved" ? { status } : undefined,
    orderBy: { triggeredAt: "desc" },
    take: 100,
    include: {
      rule: { include: { accessKey: { select: { id: true, owner: true } } } },
    },
  });

  return NextResponse.json({ alerts });
}
