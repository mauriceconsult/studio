import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { prisma } from "@/lib/db";
import { resolveCaller } from "@/lib/auth";
import { env } from "@/lib/env";
import { clampClipSeconds } from "@/lib/clips/limits";
import { pricingRailForOrg } from "@/lib/pricing/rail";
import {
  quoteClip,
  quoteImage,
  quoteSong,
  toPublicQuote,
} from "@/lib/pricing/quote";
import {
  currencyForRail,
  parseCurrency,
  railForCurrency,
  WALLET_CURRENCY_COOKIE,
} from "@/lib/pricing/currency";

const resolutionSchema = z
  .enum(["480p", "580p", "720p"])
  .default(env.CLIP_FAL_RESOLUTION);

const schema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("song"),
    durationSeconds: z.number().int().min(10).max(600),
    thinking: z.boolean().optional(),
    currency: z.enum(["UGX", "KES"]).optional(),
  }),
  z.object({
    type: z.literal("image"),
    count: z.number().int().min(1).max(50).default(1),
    width: z.number().int().min(512).max(4096).default(1920),
    height: z.number().int().min(512).max(4096).default(1080),
    currency: z.enum(["UGX", "KES"]).optional(),
  }),
  z.object({
    type: z.literal("clip"),
    durationSeconds: z.number().int().min(3).max(10),
    resolution: resolutionSchema,
    currency: z.enum(["UGX", "KES"]).optional(),
  }),
  z.object({
    type: z.literal("project"),
    musicVideoId: z.string().min(1),
    resolution: resolutionSchema,
    currency: z.enum(["UGX", "KES"]).optional(),
  }),
]);

export async function POST(request: NextRequest) {
  const caller = await resolveCaller(request);
  if (!caller) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.flatten() },
      { status: 400 },
    );
  }

  const configuredRail = await pricingRailForOrg(caller.orgId);
  const input = parsed.data;
  const selectedCurrency =
    input.currency ??
    parseCurrency(request.cookies.get(WALLET_CURRENCY_COOKIE)?.value) ??
    null;
  const currency =
    selectedCurrency ?? currencyForRail(configuredRail);
  const rail = selectedCurrency
    ? railForCurrency(currency)
    : configuredRail;
  let responseBody:
    | { priceUgx: number; priceKes: number; priceUsd: number; currency: "UGX" | "KES"; reservedAmount: number }
    | {
        scenesReady: number;
        scenesToGenerate: number;
        lines: Array<{
          sceneId: string;
          position: number;
          kind: string;
          priceUgx: number;
          priceKes: number;
          priceUsd: number;
          currency: "UGX" | "KES";
          reservedAmount: number;
        }>;
        priceUgx: number;
        priceKes: number;
        priceUsd: number;
        currency: "UGX" | "KES";
        reservedAmount: number;
        renderIncluded: true;
      };
  let totalAmount: number;

  if (input.type === "song") {
    const quote = quoteSong(input.durationSeconds, rail, input.thinking, currency);
    responseBody = toPublicQuote(quote);
    totalAmount = quote.reservedAmount;
  } else if (input.type === "image") {
    const quote = quoteImage(
      input.count,
      rail,
      input.width,
      input.height,
      currency,
    );
    responseBody = toPublicQuote(quote);
    totalAmount = quote.reservedAmount;
  } else if (input.type === "clip") {
    const quote = quoteClip(
      input.durationSeconds,
      input.resolution,
      rail,
      currency,
    );
    responseBody = toPublicQuote(quote);
    totalAmount = quote.reservedAmount;
  } else {
    const project = await prisma.musicVideo.findFirst({
      where: {
        id: input.musicVideoId,
        orgId: caller.orgId,
        deletedAt: null,
      },
      include: { scenes: { orderBy: { position: "asc" } } },
    });
    if (!project) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    if (project.scenes.some((scene) => scene.endMs <= scene.startMs)) {
      return NextResponse.json(
        { error: "Project contains scenes with invalid timing" },
        { status: 400 },
      );
    }

    const lines = project.scenes
      .filter(
        (scene) => !scene.assetId || scene.status !== "COMPLETED",
      )
      .map((scene) => {
        const isClip = scene.source === "AI_VIDEO";
        const quote = isClip
          ? quoteClip(
              clampClipSeconds(scene.endMs - scene.startMs),
              input.resolution,
              rail,
              currency,
            )
          : quoteImage(
              1,
              rail,
              project.aspectRatio === "9:16"
                ? 720
                : project.aspectRatio === "1:1"
                  ? 1024
                  : 1280,
              project.aspectRatio === "9:16"
                ? 1280
                : project.aspectRatio === "1:1"
                  ? 1024
                  : 720,
              currency,
            );
        return {
          sceneId: scene.id,
          position: scene.position,
          kind: isClip ? "clip" : "image",
          priceUgx: quote.priceUgx,
          priceKes: quote.priceKes,
          priceUsd: quote.priceUsd,
          currency: quote.currency,
          reservedAmount: quote.reservedAmount,
        };
      });
    const totalUgx = lines.reduce((total, line) => total + line.priceUgx, 0);
    const totalKes = lines.reduce((total, line) => total + line.priceKes, 0);
    totalAmount = lines.reduce((total, line) => total + line.reservedAmount, 0);
    const totalUsdCents = lines.reduce(
      (total, line) => total + Math.round(line.priceUsd * 100),
      0,
    );
    responseBody = {
      scenesReady: project.scenes.length - lines.length,
      scenesToGenerate: lines.length,
      lines,
      priceUgx: totalUgx,
      priceKes: totalKes,
      priceUsd: totalUsdCents / 100,
      currency,
      reservedAmount: totalAmount,
      renderIncluded: true,
    };
  }

  let canAfford: boolean | undefined;
  let balance: number | undefined;
  if (currency === "UGX" && (rail === "momo" || rail === "polar")) {
    const credits = await prisma.momoCredits.findUnique({
      where: { orgId: caller.orgId },
      select: { topUpBalanceUgx: true },
    });
    balance = credits?.topUpBalanceUgx ?? 0;
    canAfford = rail === "polar" || balance >= totalAmount;
  } else if (currency === "KES") {
    const wallet = await prisma.kesWallet.findUnique({
      where: { orgId: caller.orgId },
      select: { balance: true },
    });
    balance = wallet?.balance ?? 0;
    canAfford = balance >= totalAmount;
  }

  return NextResponse.json({
    type: input.type,
    rail,
    ...responseBody,
    ...(currency === "UGX" ? { balanceUgx: balance, canAfford } : {}),
    ...(currency === "KES" ? { balanceKes: balance, canAfford } : {}),
  });
}
