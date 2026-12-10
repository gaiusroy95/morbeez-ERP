import { z } from 'zod';

// The process refuses to boot on an invalid environment rather than failing
// confusingly later inside a request handler — validated once, at startup,
// and the validated result is what the rest of the app reads (never
// process.env directly).
export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),

    // Owner-privileged — DDL, used only by node-pg-migrate and
    // database/seeds/ (both outside this process). The running
    // application itself never connects with this.
    // Optional here: the API never reads it, and in production its container
    // isn't given the owner's credentials at all — only the migration task
    // has them (least privilege, Constitution V.2).
    DATABASE_URL: z.string().url().optional(),

    // What DatabaseService actually connects with — the morbeez_app role,
    // DML-only, genuinely subject to Row-Level Security (Production
    // Database, Section 01; database/migrations,
    // create-app-runtime-role). Tenant isolation depends on this being a
    // different, weaker credential than DATABASE_URL, not the same one
    // reused.
    APP_DATABASE_URL: z.string().url(),

    REDIS_URL: z.string().url(),
    JWT_SECRET: z.string().min(16),
    EVENT_BUS_BROKERS: z.string().optional(),

    // Symmetric key for pgcrypto's pgp_sym_encrypt/pgp_sym_decrypt —
    // Farmers' bank_details column is encrypted at rest with it
    // (Constitution V.4). Passed as a query parameter at call time, never
    // interpolated into SQL. A real value comes from the secrets manager
    // in every environment but local dev, same as JWT_SECRET.
    FIELD_ENCRYPTION_KEY: z.string().min(16),

    // Logging (Constitution VII.6 — observability ships with the feature).
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),

    // CORS: comma-separated origin list. Optional in dev/test (defaults to
    // the owner-app's local port); required in production — see the
    // cross-field check below, so an empty/unset value there fails loud at
    // boot instead of silently allowing every origin.
    CORS_ORIGIN: z.string().optional(),

    // The owner web app's public address, for links the API hands out (a
    // staff member's password set-up link). Unset: the first CORS_ORIGIN,
    // which is that same app.
    PUBLIC_APP_URL: z.string().url().optional(),

    // API documentation (Constitution IV.1) — on unless production, where
    // the full API map shouldn't be public by default (Security Audit
    // SA-17); set it explicitly to override either way.
    API_DOCS_ENABLED: z
      .enum(['true', 'false'])
      .optional()
      .transform((v) => (v === undefined ? undefined : v === 'true')),

    // Sign-in attempts one network address may make a minute (Security Audit
    // SA-02). Generous on purpose: Indian mobile carriers put many phones
    // behind one shared address, and a fleet of drivers signs in at dispatch.
    // Per-account failure limits do the real work against guessing.
    LOGIN_ATTEMPTS_PER_IP_PER_MINUTE: z.coerce.number().int().positive().default(60),

    // Whether anyone may create a business through POST /tenants. Off in
    // production unless set: during the pilot the team provisions each
    // business itself (src/cli/provision-tenant.ts).
    SIGNUP_ENABLED: z
      .enum(['true', 'false'])
      .optional()
      .transform((v) => (v === undefined ? undefined : v === 'true')),

    // Per-tenant request budget on authenticated routes (Constitution IV.7).
    TENANT_RATE_LIMIT_PER_MINUTE: z.coerce.number().int().positive().default(1200),

    // Which hops in front of the API are trusted to report the client's IP
    // (Express `trust proxy`): the owner app's server and, in production,
    // the load balancer. Per-IP login and signup limits are only as good
    // as this — trusting too much lets a caller pick its own IP.
    TRUST_PROXY: z.string().default('loopback'),

    // Database pool sizing — conservative defaults for a single small
    // instance; production tunes this per the managed RDS instance class.
    DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),

    // Local disk storage for driver-app photo uploads (Trip stop photos,
    // proof-of-delivery images) — a dev-appropriate stand-in for the
    // S3-compatible object storage Technology Stack §04/05 specifies for
    // production; swapping the storage backend is a change to where
    // TripStopPhotosRepository writes bytes, not to its API contract.
    UPLOADS_DIR: z.string().default('./uploads'),

    // The Morbeez support team's sign-ins (E.164 numbers or emails, comma-
    // separated): never held to a business's free trial or subscription, and
    // shown as Morbeez support. Only the numbers listed here — no one else.
    SUPPORT_LOGINS: z.string().default('+916282873542'),

    // Production keeps uploads in S3 (the private, versioned uploads bucket);
    // unset, they go to UPLOADS_DIR on local disk. The task role supplies
    // credentials; AWS_REGION is set by ECS.
    UPLOADS_BUCKET: z.string().optional(),
    AWS_REGION: z.string().default('ap-south-1'),

    // ---- Outside services the AI talks to (all optional; unset, that
    // channel is off and Settings → Integrations says so). Where each comes
    // from: apps/backend/.env.example. ----

    // This API's own public address, for the webhooks Meta and Sarvam call
    // (https://api.example.com). Calls need it; WhatsApp's is pasted into Meta.
    PUBLIC_API_URL: z.string().url().optional(),

    // WhatsApp Cloud API (Meta): customers' order messages in, replies out.
    WHATSAPP_VERIFY_TOKEN: z.string().min(8).optional(),
    WHATSAPP_APP_SECRET: z.string().min(8).optional(),
    WHATSAPP_ACCESS_TOKEN: z.string().optional(),
    WHATSAPP_API_VERSION: z.string().regex(/^v\d+\.\d+$/).optional(),
    WHATSAPP_API_BASE: z.string().url().optional(), // tests only

    // Sarvam AI reads the order out of a message; unset, simple rules do.
    SARVAM_API_KEY: z.string().optional(),
    SARVAM_MODEL: z.string().optional(),
    SARVAM_API_BASE: z.string().url().optional(), // tests only

    // Sarvam Voice Agents: the AI agent that talks to customers on a call —
    // payment reminders, orders to ask for or confirm, follow-ups.
    SARVAM_VOICE_API_KEY: z.string().optional(),
    SARVAM_ORG_ID: z.string().optional(),
    SARVAM_WORKSPACE_ID: z.string().optional(),
    SARVAM_VOICE_APP_ID: z.string().optional(),
    SARVAM_VOICE_APP_VERSION: z.string().regex(/^\d+$/, 'the agent version number').optional(),
    SARVAM_VOICE_CONNECTION_ID: z.string().optional(),
    SARVAM_VOICE_FROM_NUMBER: z.string().regex(/^\+\d{8,15}$/, 'must be in +E.164 form, e.g. +918000000000').optional(),
    SARVAM_VOICE_API_BASE: z.string().url().optional(), // tests only
  })
  // Order matters: check the raw (pre-default) value first, so production's
  // requirement can't be satisfied by the default that's about to be
  // applied — then, and only for non-production, fill it in.
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && !env.CORS_ORIGIN?.trim()) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['CORS_ORIGIN'],
        message: 'CORS_ORIGIN is required in production — it must not fall back to a default.',
      });
    }
  })
  .transform((env) => ({
    ...env,
    CORS_ORIGIN: env.CORS_ORIGIN ?? 'http://localhost:3001',
    API_DOCS_ENABLED: env.API_DOCS_ENABLED ?? env.NODE_ENV !== 'production',
    SIGNUP_ENABLED: env.SIGNUP_ENABLED ?? env.NODE_ENV !== 'production',
  }));

export type Env = z.infer<typeof envSchema>;

export function validateEnv(config: Record<string, unknown>): Env {
  const result = envSchema.safeParse(config);
  if (!result.success) {
    throw new Error(
      `Invalid environment configuration:\n${result.error.issues
        .map((i) => `  - ${i.path.join('.')}: ${i.message}`)
        .join('\n')}`,
    );
  }
  return result.data;
}
