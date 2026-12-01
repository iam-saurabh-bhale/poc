import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { encryptSecret } from "@/lib/crypto";
import type { ProviderName } from "@/lib/providers";

export const dynamic = "force-dynamic";

export async function GET() {
  const credentials = await prisma.credential.findMany({
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      name: true,
      provider: true,
      last4: true,
      createdAt: true,
      _count: { select: { accessKeys: true } },
    },
  });
  return NextResponse.json({ credentials });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const name = body?.name?.trim();
  const provider = body?.provider as ProviderName | undefined;
  const token = body?.token?.trim();

  if (!name || !token || (provider !== "openai" && provider !== "gemini")) {
    return NextResponse.json(
      { error: "name, provider ('openai' | 'gemini'), and token are required" },
      { status: 400 }
    );
  }

  const { ciphertext, iv, authTag, last4 } = encryptSecret(token);

  const credential = await prisma.credential.create({
    data: { name, provider, ciphertext, iv, authTag, last4 },
    select: { id: true, name: true, provider: true, last4: true, createdAt: true },
  });

  // The plaintext token is never returned, not even on creation.
  return NextResponse.json({ credential }, { status: 201 });
}
