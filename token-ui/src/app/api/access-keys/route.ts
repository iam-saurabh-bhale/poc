import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { generateAccessSecret, hashSecret, last4Of } from "@/lib/crypto";
import { buildIssuedPath, type ProviderName } from "@/lib/providers";

export const dynamic = "force-dynamic";

export async function GET() {
  const accessKeys = await prisma.accessKey.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      owner: true,
      last4: true,
      status: true,
      dailyCapUsd: true,
      rpmCap: true,
      createdAt: true,
      credential: { select: { id: true, name: true, provider: true } },
    },
  });
  return NextResponse.json({ accessKeys });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const credentialId = body?.credentialId as string | undefined;
  const owner = body?.owner?.trim();
  const dailyCapUsd = body?.dailyCapUsd != null ? Number(body.dailyCapUsd) : null;
  const rpmCap = body?.rpmCap != null ? Number(body.rpmCap) : null;

  if (!credentialId || !owner) {
    return NextResponse.json({ error: "credentialId and owner are required" }, { status: 400 });
  }

  const credential = await prisma.credential.findUnique({ where: { id: credentialId } });
  if (!credential) {
    return NextResponse.json({ error: "No credential with that id" }, { status: 404 });
  }

  const secret = generateAccessSecret();
  const accessKey = await prisma.accessKey.create({
    data: {
      credentialId,
      owner,
      secretHash: hashSecret(secret),
      last4: last4Of(secret),
      dailyCapUsd,
      rpmCap,
    },
    select: { id: true, owner: true, createdAt: true },
  });

  const issuedUrl = buildIssuedPath(accessKey.id, credential.provider as ProviderName);

  // The secret is returned in full here, exactly once. It is never
  // retrievable again — a lost secret is regenerated, not revealed.
  return NextResponse.json(
    { accessKey: { ...accessKey, issuedUrl, secret } },
    { status: 201 }
  );
}
