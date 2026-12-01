import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { generateAccessSecret, hashSecret, last4Of } from "@/lib/crypto";
import { buildIssuedPath, type ProviderName } from "@/lib/providers";

export async function POST(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const existing = await prisma.accessKey.findUnique({ where: { id }, include: { credential: true } });
  if (!existing) {
    return NextResponse.json({ error: "No access key with that id" }, { status: 404 });
  }

  const secret = generateAccessSecret();
  const accessKey = await prisma.accessKey.update({
    where: { id },
    data: { secretHash: hashSecret(secret), last4: last4Of(secret), status: "active" },
    select: { id: true, owner: true },
  });

  // The old secret stops working the moment this one is issued.
  return NextResponse.json({
    accessKey: {
      ...accessKey,
      issuedUrl: buildIssuedPath(accessKey.id, existing.credential.provider as ProviderName),
      secret,
    },
  });
}
