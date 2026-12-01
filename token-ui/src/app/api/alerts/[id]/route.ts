import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json().catch(() => null);

  if (body?.status !== "resolved") {
    return NextResponse.json({ error: "status must be 'resolved'" }, { status: 400 });
  }

  // A manual resolve: the rule may fire again next tick if the
  // condition is still breaching — this just clears the current one.
  const alert = await prisma.alert
    .update({ where: { id }, data: { status: "resolved", resolvedAt: new Date() } })
    .catch(() => null);

  if (!alert) return NextResponse.json({ error: "No alert with that id" }, { status: 404 });
  return NextResponse.json({ alert });
}
