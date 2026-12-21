import { z } from "zod";
import { createEnv } from "@t3-oss/env-nextjs";

export const env = createEnv({
  server: {
    // ── Polar (billing) ───────────────────────────────────────────────────────
    POLAR_ACCESS_TOKEN: z.string().min(1),
    POLAR_SERVER: z.enum(["sandbox", "production"]).default("sandbox"),
    POLAR_PRODUCT_ID: z.string().min(1),
    POLAR_METER_VOICE_CREATION: z.string().min(1),
    POLAR_METER_TTS_GENERATION: z.string().min(1),
    POLAR_METER_VIDEO_MINUTES: z.string().min(1),
    POLAR_METER_IMAGE_GENERATION: z.string().min(1),
    POLAR_METER_TEXT_GENERATION: z.string().min(1),

    // ── Database ───────────────────────────────────────────────────────────────
    DATABASE_URL: z.string().min(1),
    APP_URL: z.string().min(1),

    // ── Cloudflare R2 ──────────────────────────────────────────────────────────
    R2_ACCOUNT_ID: z.string().min(1),
    R2_ACCESS_KEY_ID: z.string().min(1),
    R2_SECRET_ACCESS_KEY: z.string().min(1),
    R2_BUCKET_NAME: z.string().min(1),
    R2_ENDPOINT_URL: z.string().url(), // ← added
    FAL_KEY: z.string().min(1),
    SONG_WEBHOOK_SECRET: z.string().min(32),
    SONG_FAL_MODEL: z.string().min(1).default("fal-ai/ace-step-1.5"),
    CLIP_WEBHOOK_SECRET: z.string().min(32),
    CLIP_FAL_T2V_MODEL: z
      .string()
      .min(1)
      .default("fal-ai/wan/v2.2-a14b/text-to-video"),
    CLIP_FAL_I2V_MODEL: z
      .string()
      .min(1)
      .default("fal-ai/wan/v2.2-a14b/image-to-video"),
    CLIP_FAL_RESOLUTION: z.enum(["480p", "580p", "720p"]).default("480p"),
    CLIP_FAL_PRICE_PER_SECOND_480P: z.coerce.number().positive().default(0.04),
    CLIP_FAL_PRICE_PER_SECOND_580P: z.coerce.number().positive().default(0.06),
    CLIP_FAL_PRICE_PER_SECOND_720P: z.coerce.number().positive().default(0.08),
    STILL_FAL_MODEL: z.string().min(1).default("fal-ai/flux/schnell"),
    PRICING_USD_UGX: z.coerce.number().positive().default(5000),
    KES_PER_USD: z.coerce.number().positive().default(136.5),
    MPESA_ENABLED: z
      .enum(["true", "false"])
      .default("false")
      .transform((value) => value === "true"),
    PRICING_MOMO_PAYMENT_FEE: z.coerce.number().min(0).max(0.99).default(0.03),
    PRICING_POLAR_PAYMENT_FEE: z.coerce.number().min(0).max(0.99).default(0.04),
    PRICING_SONG_COST_PER_SECOND_USD: z.coerce.number().positive().default(0.0003),
    PRICING_IMAGE_COST_PER_MEGAPIXEL_USD: z.coerce.number().positive().default(0.003),
    PRICING_SONG_MULTIPLE: z.coerce.number().positive().default(3),
    PRICING_IMAGE_MULTIPLE: z.coerce.number().positive().default(3),
    PRICING_CLIP_MULTIPLE: z.coerce.number().positive().default(2),
    PRICING_POLAR_MIN_PURCHASE_USD: z.coerce.number().positive().default(10),

    // ── Chatterbox (TTS engine — existing) ────────────────────────────────────
    CHATTERBOX_API_URL: z.string().url(),
    CHATTERBOX_API_KEY: z.string().min(1),

    // ── TTS provider (separate from Chatterbox — confirm if duplicate) ────────
    TTS_API_URL: z.string().url(), // ← added
    TTS_API_KEY: z.string().min(1), // ← added
    TTS_VOICE_KEY: z.string().min(1), // ← added

    // ── Hugging Face ───────────────────────────────────────────────────────────
    H_FACE_TOKEN: z.string().min(1), // ← added

    // ── Platform / Instaskul integration ──────────────────────────────────────
    PLATFORM_API_URL: z.string().min(1),
    PLATFORM_API_KEY: z.string().min(1),
    INSTASKUL_URL: z.string().min(1),
    MAXINTEL_PRODUCT_SECRET: z.string().min(1).optional(),

    // ── Auth ───────────────────────────────────────────────────────────────────
    CLERK_SECRET_KEY: z.string().min(1),

    // ── MTN MoMo ───────────────────────────────────────────────────────────────
    MOMO_BASE_URL: z.string().url(),
    MOMO_SUBSCRIPTION_KEY: z.string().min(1),
    MOMO_API_USER: z.string().min(1),
    MOMO_API_KEY: z.string().min(1),

    // ── Safaricom Daraja (Kenya M-Pesa) ──────────────────────────────────────
    // DARAJA_* is canonical; credential and environment values may fall back to
    // the corresponding legacy MPESA_* settings.
    MPESA_CONSUMER_KEY: z.string().min(1).optional(),
    MPESA_CONSUMER_SECRET: z.string().min(1).optional(),
    MPESA_CALLBACK_URL: z.string().url().optional(),
    MPESA_ENVIRONMENT: z.enum(["sandbox", "production"]).default("sandbox"),
    MPESA_BUSINESS_SHORTCODE: z.string().min(1).optional(),
    MPESA_PASSKEY: z.string().min(1).optional(),
    DARAJA_CONSUMER_KEY: z.string().min(1).optional(),
    DARAJA_CONSUMER_SECRET: z.string().min(1).optional(),
    DARAJA_SHORTCODE: z.string().min(1).optional(),
    DARAJA_PASSKEY: z.string().min(1).optional(),
    DARAJA_CALLBACK_URL: z.string().url().optional(),
    DARAJA_CALLBACK_TOKEN: z.string().min(32).optional(),
    DARAJA_ENVIRONMENT: z.enum(["sandbox", "production"]).optional(),
    WALLET_RECONCILE_SECRET: z.string().min(32).optional(),
    CRON_SECRET: z.string().min(32).optional(),
  },

  // ── Client-exposed vars ─────────────────────────────────────────────────────
  // Anything prefixed NEXT_PUBLIC_ is inlined into the client bundle at build
  // time — Next.js cannot read these dynamically, so every one must be listed
  // here AND mapped explicitly in experimental__runtimeEnv below.
  client: {
    NEXT_PUBLIC_STUDIO_URL: z.string().url(), // ← added
    NEXT_PUBLIC_INSTASKUL_URL: z.string().url(), // ← added
    NEXT_PUBLIC_MAXNOVATE_URL: z.string().url(), // ← added
    NEXT_PUBLIC_VENDLY_URL: z.string().url(), // ← added
  },

  // ── Runtime env mapping ──────────────────────────────────────────────────────
  // REQUIRED for every var in `client` — Next.js can't auto-bind these like it
  // can for server vars. This was previously an empty object, meaning none of
  // the NEXT_PUBLIC_* vars were actually validated or accessible client-side.
  experimental__runtimeEnv: {
    NEXT_PUBLIC_STUDIO_URL: process.env.NEXT_PUBLIC_STUDIO_URL,
    NEXT_PUBLIC_INSTASKUL_URL: process.env.NEXT_PUBLIC_INSTASKUL_URL,
    NEXT_PUBLIC_MAXNOVATE_URL: process.env.NEXT_PUBLIC_MAXNOVATE_URL,
    NEXT_PUBLIC_VENDLY_URL: process.env.NEXT_PUBLIC_VENDLY_URL,
  },

  skipValidation: !!process.env.SKIP_ENV_VALIDATION,
});
