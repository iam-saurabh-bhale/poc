import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const body = await req.json().catch(() => null);

  const data: { status?: "active" | "paused"; config?: object; webhookUrl?: string | null } = {};
  if (body?.status === "active" || body?.status === "paused") data.status = body.status;
  if (body?.config && typeof body.config === "object") data.config = body.config;
  if ("webhookUrl" in (body ?? {})) data.webhookUrl = body.webhookUrl ? String(body.webhookUrl).trim() : null;

  const rule = await prisma.rule.update({ where: { id }, data }).catch(() => null);
  if (!rule) return NextResponse.json({ error: "No rule with that id" }, { status: 404 });

  return NextResponse.json({ rule });
}

export async function DELETE(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  await prisma.rule.delete({ where: { id } }).catch(() => null);
  return NextResponse.json({ ok: true });
}
