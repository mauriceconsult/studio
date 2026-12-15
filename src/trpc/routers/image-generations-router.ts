// server/routers/image-generations.ts
// Add getAll to the router — it was missing, causing
// "Property 'getAll' does not exist" errors in the settings panel and toolbar.

import * as Sentry from "@sentry/nextjs";
import { z } from "zod";
import { polar } from "@/lib/polar";
import { env } from "@/lib/env";
import { TRPCError } from "@trpc/server";
import { prisma } from "@/lib/db";
import { assertActiveSubscription } from "@/lib/subscription-guard";
import { createTRPCRouter, orgProcedure } from "../init";
import { quoteImage, toPublicQuote } from "@/lib/pricing/quote";
import { pricingRailForOrg } from "@/lib/pricing/rail";
import {
  currencyForRail,
  railForCurrency,
} from "@/lib/pricing/currency";
import {
  refundWalletAmount,
  reserveWalletAmount,
} from "@/lib/billing/wallet";

const ALLOWED_STYLES = [
  "photojournalistic",
  "editorial",
  "documentary",
  "portrait",
] as const;

export type ImageStyle = (typeof ALLOWED_STYLES)[number];

const createImageSchema = z.object({
  prompt:         z.string().min(10).max(1000),
  style:          z.enum(ALLOWED_STYLES).default("photojournalistic"),
  width:          z.number().int().min(512).max(2048).optional(),
  height:         z.number().int().min(512).max(2048).optional(),
  aspectRatio:    z.enum(["16:9", "9:16", "1:1"]).default("16:9"),
  sourceApp:      z.string().default("studio"),
  sourceEntityId: z.string().optional(),
  platformUserId: z.string().optional(),
  currency: z.enum(["UGX", "KES"]).optional(),
});

// Shared omit — never expose orgId to the client
const CLIENT_OMIT = {
  orgId: true,
  costMicroUsd: true,
  costUgx: true,
  reservedAmount: true,
  reservedCurrency: true,
} as const;

export const imageGenerationsRouter = createTRPCRouter({

  // ── getAll (was missing — needed by settings panel and toolbar invalidation) ─
  getAll: orgProcedure
    .input(z.object({ query: z.string().optional() }))
    .query(async ({ ctx, input }) => {
      return prisma.imageGeneration.findMany({
        where: {
          orgId: ctx.orgId,
          ...(input.query
            ? { prompt: { contains: input.query, mode: "insensitive" } }
            : {}),
        },
        orderBy: { createdAt: "desc" },
        omit: CLIENT_OMIT,
      });
    }),

  getById: orgProcedure
    .input(z.object({ id: z.string() }))
    .query(async ({ input, ctx }) => {
      const record = await prisma.imageGeneration.findUnique({
        where: { id: input.id, orgId: ctx.orgId },
        omit:  CLIENT_OMIT,
      });
      if (!record) throw new TRPCError({ code: "NOT_FOUND" });
      return record;
    }),

  getBySourceEntity: orgProcedure
    .input(z.object({
      sourceEntityId: z.string(),
      sourceApp:      z.string().default("zuriah"),
    }))
    .query(async ({ input, ctx }) => {
      return prisma.imageGeneration.findMany({
        where: {
          orgId:          ctx.orgId,
          sourceEntityId: input.sourceEntityId,
          sourceApp:      input.sourceApp,
          status:         "COMPLETED",
        },
        orderBy: { createdAt: "desc" },
        take: 10,
        omit: CLIENT_OMIT,
      });
    }),

  create: orgProcedure
    .input(createImageSchema)
    .mutation(async ({ input, ctx }) => {
      // Single guard covering both Polar and MoMo users
      await assertActiveSubscription(ctx.orgId);
      const currentRail = await pricingRailForOrg(ctx.orgId);
      const currency = input.currency ?? currencyForRail(currentRail);
      const walletCurrency: "UGX" | "KES" =
        currency === "KES" ? "KES" : "UGX";
      const pricingRail = input.currency ? railForCurrency(currency) : currentRail;
      const defaultDimensions =
        input.aspectRatio === "9:16"
          ? { width: 1080, height: 1920 }
          : input.aspectRatio === "1:1"
            ? { width: 1080, height: 1080 }
            : { width: 1920, height: 1080 };
      const quote = quoteImage(
        1,
        pricingRail,
        input.width ?? defaultDimensions.width,
        input.height ?? defaultDimensions.height,
        walletCurrency,
      );

      const record = await prisma.$transaction(async (tx) => {
        if (pricingRail === "momo" || pricingRail === "mpesa") {
          const reserved = await reserveWalletAmount(
            tx,
            ctx.orgId,
            walletCurrency,
            quote.reservedAmount,
          );
          if (!reserved) {
            throw new TRPCError({
              code: "PAYMENT_REQUIRED",
              message: `Insufficient ${currency} wallet balance`,
            });
          }
        }
        const created = await tx.imageGeneration.create({
          data: {
            orgId: ctx.orgId,
            platformUserId: input.platformUserId ?? null,
            prompt: input.prompt,
            style: input.style,
            width: input.width ?? defaultDimensions.width,
            height: input.height ?? defaultDimensions.height,
            status: "PENDING",
            costMicroUsd: quote.costMicroUsd,
            costUgx: quote.costUgx,
            priceUgx: quote.priceUgx,
            priceKes: quote.priceKes,
            reservedAmount:
              pricingRail === "momo" || pricingRail === "mpesa"
                ? quote.reservedAmount
                : null,
            reservedCurrency:
              pricingRail === "momo" || pricingRail === "mpesa"
                ? walletCurrency
                : null,
            priceUsdCents: quote.priceUsdCents,
            pricingRail,
            sourceApp: input.sourceApp,
            sourceEntityId: input.sourceEntityId ?? null,
          },
          select: { id: true },
        });
        if (pricingRail === "momo" || pricingRail === "mpesa") {
          await tx.walletTransaction.create({
            data: {
              orgId: ctx.orgId,
              currency: walletCurrency,
              amount: quote.reservedAmount,
              kind: "generation_reserve",
              idempotencyKey: `image:${created.id}:reserve`,
            },
          });
        }
        return created;
      });

      Sentry.logger.info("Image generation started", {
        orgId: ctx.orgId,
        recordId: record.id,
        style: input.style,
      });

      try {
        await prisma.imageGeneration.update({
          where: { id: record.id },
          data:  { status: "PROCESSING" },
        });

        // TODO: call your image generation API here
        // const styledPrompt = buildStyledPrompt(input.prompt, input.style);
        // const result    = await imageClient.generate({ prompt: styledPrompt, ... });
        // const key       = `image-generations/orgs/${ctx.orgId}/${record.id}.jpg`;
        // await uploadImage({ buffer: result.buffer, key });
        // const outputUrl = `${env.R2_PUBLIC_URL}/${key}`;
        const outputUrl: string | null = null; // placeholder

        await prisma.imageGeneration.update({
          where: { id: record.id },
          data:  { status: "COMPLETED", outputUrl },
        });

        await prisma.usageRecord.create({
          data: {
            orgId:             ctx.orgId,
            imageGenerationId: record.id,
            imagesUsed:        1,
            costMicroUsd:      quote.costMicroUsd,
            currency:
              pricingRail === "momo" || pricingRail === "mpesa"
                ? walletCurrency
                : null,
            chargedAmount:
              pricingRail === "momo" || pricingRail === "mpesa"
                ? quote.reservedAmount
                : null,
            chargedUgx: walletCurrency === "UGX" ? quote.reservedAmount : null,
            chargedKes: walletCurrency === "KES" ? quote.reservedAmount : null,
            month:             new Date().getMonth() + 1,
            year:              new Date().getFullYear(),
          },
        });

        Sentry.logger.info("Image generation completed", {
          orgId: ctx.orgId, recordId: record.id,
        });

      } catch (err) {
        await prisma.$transaction(async (tx) => {
          await tx.imageGeneration.update({
            where: { id: record.id },
            data: {
              status: "FAILED",
              errorMessage: err instanceof Error ? err.message : "Unknown error",
            },
          });
          if (
            (pricingRail === "momo" || pricingRail === "mpesa") &&
            quote.reservedAmount > 0
          ) {
            await refundWalletAmount(
              tx,
              ctx.orgId,
              walletCurrency,
              quote.reservedAmount,
            );
            await tx.walletTransaction.create({
              data: {
                orgId: ctx.orgId,
                currency: walletCurrency,
                amount: quote.reservedAmount,
                kind: "generation_refund",
                idempotencyKey: `image:${record.id}:refund`,
              },
            });
          }
        });

        Sentry.logger.error("Image generation failed", {
          orgId: ctx.orgId, recordId: record.id,
        });

        throw new TRPCError({
          code:    "INTERNAL_SERVER_ERROR",
          message: "Failed to generate image",
        });
      }

      polar.events
        .ingest({
          events: [{
            name:               env.POLAR_METER_IMAGE_GENERATION,
            externalCustomerId: ctx.orgId,
            metadata:           { imageGenerationId: record.id, style: input.style },
            timestamp:          new Date(),
          }],
        })
        .catch(() => {});

      return { id: record.id, quote: toPublicQuote(quote) };
    }),

  delete: orgProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await prisma.imageGeneration.delete({
        where: { id: input.id, orgId: ctx.orgId },
      });
    }),
});

// ─── Prompt styling helper (exported for jobs.ts) ─────────────────────────────

export function buildStyledPrompt(prompt: string, style: ImageStyle): string {
  const modifiers: Record<ImageStyle, string> = {
    photojournalistic: "Documentary photography, natural light, candid, high contrast, photojournalistic.",
    editorial:         "Editorial photography, studio lighting, composed, magazine quality.",
    documentary:       "Long-form documentary photography, environmental context, authentic moment.",
    portrait:          "Portrait photography, shallow depth of field, subject-focused.",
  };
  return `${prompt} ${modifiers[style]}`;
}
