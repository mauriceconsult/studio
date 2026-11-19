import { z } from "zod";
import { createTRPCRouter, orgProcedure } from "@/trpc/init";
import { env } from "@/lib/env";
import { pricingRailForOrg } from "@/lib/pricing/rail";
import {
  quoteClip,
  quoteImage,
  quoteSong,
  toPublicQuote,
} from "@/lib/pricing/quote";
import {
  currencyForRail,
  railForCurrency,
} from "@/lib/pricing/currency";

export const pricingRouter = createTRPCRouter({
  quoteSong: orgProcedure
    .input(
      z.object({
        seconds: z.number().int().min(10).max(600),
        thinking: z.boolean().default(false),
        currency: z.enum(["UGX", "KES"]).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const currentRail = await pricingRailForOrg(ctx.orgId);
      const currency = input.currency ?? currencyForRail(currentRail);
      return toPublicQuote(
        quoteSong(
          input.seconds,
          input.currency ? railForCurrency(currency) : currentRail,
          input.thinking,
          currency,
        ),
      );
    }),
  quoteImage: orgProcedure
    .input(
      z.object({
        count: z.number().int().min(1).max(100).default(1),
        width: z.number().int().positive().max(4096).default(1920),
        height: z.number().int().positive().max(4096).default(1080),
        currency: z.enum(["UGX", "KES"]).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const currentRail = await pricingRailForOrg(ctx.orgId);
      const currency = input.currency ?? currencyForRail(currentRail);
      return toPublicQuote(
        quoteImage(
          input.count,
          input.currency ? railForCurrency(currency) : currentRail,
          input.width,
          input.height,
          currency,
        ),
      );
    }),
  quoteClip: orgProcedure
    .input(
      z.object({
        seconds: z.number().int().min(3).max(10),
        resolution: z.enum(["480p", "580p", "720p"]).default(env.CLIP_FAL_RESOLUTION),
        currency: z.enum(["UGX", "KES"]).optional(),
      }),
    )
    .query(async ({ ctx, input }) => {
      const currentRail = await pricingRailForOrg(ctx.orgId);
      const currency = input.currency ?? currencyForRail(currentRail);
      return toPublicQuote(
        quoteClip(
          input.seconds,
          input.resolution,
          input.currency ? railForCurrency(currency) : currentRail,
          currency,
        ),
      );
    }),
});
