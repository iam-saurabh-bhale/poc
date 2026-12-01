import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json().catch(() => null);
  const status = body?.status as "active" | "revoked" | undefined;

  if (status !== "active" && status !== "revoked") {
    return NextResponse.json({ error: "status must be 'active' or 'revoked'" }, { status: 400 });
  }

  const accessKey = await prisma.accessKey
    .update({ where: { id }, data: { status }, select: { id: true, status: true } })
    .catch(() => null);

  if (!accessKey) {
    return NextResponse.json({ error: "No access key with that id" }, { status: 404 });
  }

  return NextResponse.json({ accessKey });
}
