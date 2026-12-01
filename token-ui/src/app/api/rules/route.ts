import { NextRequest, NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { defaultConfig, RULE_TYPES, type RuleType } from "@/lib/ruleTypes";

export const dynamic = "force-dynamic";

export async function GET() {
  const rules = await prisma.rule.findMany({
    orderBy: { createdAt: "desc" },
    include: {
      accessKey: { select: { id: true, owner: true } },
      alerts: { where: { status: "open" }, select: { id: true, message: true, value: true, triggeredAt: true } },
    },
  });
  return NextResponse.json({ rules, defaultWebhookConfigured: Boolean(process.env.SLACK_WEBHOOK_URL?.trim()) });
}

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null);
  const type = body?.type as RuleType | undefined;
  const accessKeyId = body?.accessKeyId ? String(body.accessKeyId) : null;
  // An org-wide default (e.g. a Slack incoming webhook, set via the
  // SLACK_WEBHOOK_URL secret) is used unless this rule overrides it.
  const webhookUrl = body?.webhookUrl
    ? String(body.webhookUrl).trim()
    : (process.env.SLACK_WEBHOOK_URL?.trim() || null);

  if (!type || !RULE_TYPES.some((t) => t.type === type)) {
    return NextResponse.json({ error: "Unknown rule type" }, { status: 400 });
  }

  const config = { ...defaultConfig(type), ...(body?.config ?? {}) };

  if (accessKeyId) {
    const exists = await prisma.accessKey.findUnique({ where: { id: accessKeyId } });
    if (!exists) return NextResponse.json({ error: "No access key with that id" }, { status: 404 });
  }

  const rule = await prisma.rule.create({
    data: { type, accessKeyId, config, webhookUrl },
  });

  return NextResponse.json({ rule }, { status: 201 });
}
