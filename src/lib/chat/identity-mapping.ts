import { createHash } from "node:crypto";

import { Prisma, type PrismaClient } from "@/generated/prisma/client";
import { z } from "zod";

const clerkId = z.string().trim().max(255).regex(/^user_[A-Za-z0-9]+$/);
const rowSchema = z.strictObject({
  clerkUserId: clerkId,
  managerUserId: z.uuid(),
  email: z.string().trim().min(1).max(320),
});

export type IdentityImportIssue = {
  row: number;
  reason:
    | "expected_nonempty_array"
    | "invalid_row"
    | "invalid_email"
    | "duplicate_clerk_user"
    | "duplicate_manager_user"
    | "existing_clerk_user"
    | "existing_manager_user"
    | "reviewer_required";
};

type ImportRow = {
  row: number;
  clerkUserId: string;
  managerUserId: string;
  emailHash: string;
};

export type IdentityImportResult =
  | { status: "unresolved"; issues: IdentityImportIssue[] }
  | { status: "ready" | "imported"; count: number };

export function normalizeIdentityEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function hashIdentityEmail(email: string): string {
  return createHash("sha256").update(normalizeIdentityEmail(email), "utf8").digest("hex");
}

function validateRows(input: unknown): { rows: ImportRow[]; issues: IdentityImportIssue[] } {
  if (!Array.isArray(input) || input.length === 0) {
    return { rows: [], issues: [{ row: 0, reason: "expected_nonempty_array" }] };
  }

  const rows: ImportRow[] = [];
  const issues: IdentityImportIssue[] = [];
  const clerkIds = new Set<string>();
  const managerIds = new Set<string>();

  input.forEach((value, index) => {
    const row = index + 1;
    const parsed = rowSchema.safeParse(value);
    if (!parsed.success) {
      issues.push({ row, reason: "invalid_row" });
      return;
    }

    const email = normalizeIdentityEmail(parsed.data.email);
    if (!z.email().safeParse(email).success) {
      issues.push({ row, reason: "invalid_email" });
      return;
    }

    const clerkUserId = parsed.data.clerkUserId;
    const managerUserId = parsed.data.managerUserId.toLowerCase();
    if (clerkIds.has(clerkUserId)) issues.push({ row, reason: "duplicate_clerk_user" });
    if (managerIds.has(managerUserId)) issues.push({ row, reason: "duplicate_manager_user" });
    clerkIds.add(clerkUserId);
    managerIds.add(managerUserId);
    rows.push({ row, clerkUserId, managerUserId, emailHash: hashIdentityEmail(email) });
  });

  return { rows, issues };
}

async function findConflicts(
  client: Pick<Prisma.TransactionClient, "chatIdentityMapping">,
  rows: ImportRow[],
): Promise<IdentityImportIssue[]> {
  const existing = await client.chatIdentityMapping.findMany({
    where: {
      OR: [
        { clerkUserId: { in: rows.map((row) => row.clerkUserId) } },
        { managerUserId: { in: rows.map((row) => row.managerUserId) } },
      ],
    },
    select: { clerkUserId: true, managerUserId: true },
  });
  const clerkIds = new Set(existing.map((item) => item.clerkUserId));
  const managerIds = new Set(existing.map((item) => item.managerUserId));
  const issues: IdentityImportIssue[] = [];
  for (const row of rows) {
    if (clerkIds.has(row.clerkUserId)) issues.push({ row: row.row, reason: "existing_clerk_user" });
    if (managerIds.has(row.managerUserId)) issues.push({ row: row.row, reason: "existing_manager_user" });
  }
  return issues;
}

export async function importChatIdentities(
  client: PrismaClient,
  input: unknown,
  options: { apply: boolean; reviewedBy?: string },
): Promise<IdentityImportResult> {
  const { rows, issues } = validateRows(input);
  if (options.apply && !clerkId.safeParse(options.reviewedBy).success) {
    issues.push({ row: 0, reason: "reviewer_required" });
  }
  if (issues.length > 0) return { status: "unresolved", issues };

  if (!options.apply) {
    const conflicts = await findConflicts(client, rows);
    return conflicts.length > 0
      ? { status: "unresolved", issues: conflicts }
      : { status: "ready", count: rows.length };
  }

  const reviewedBy = options.reviewedBy?.trim();
  if (!reviewedBy) throw new Error("Reviewer validation failed");
  return client.$transaction(async (transaction): Promise<IdentityImportResult> => {
    const conflicts = await findConflicts(transaction, rows);
    if (conflicts.length > 0) return { status: "unresolved", issues: conflicts };

    for (const row of rows) {
      await transaction.chatIdentityMapping.create({
        data: {
          clerkUserId: row.clerkUserId,
          managerUserId: row.managerUserId,
          emailHash: row.emailHash,
        },
      });
      await transaction.chatIdentityAudit.create({
        data: {
          clerkUserId: row.clerkUserId,
          managerUserId: row.managerUserId,
          actorClerkUserId: reviewedBy,
          action: "reviewed_import",
        },
      });
    }
    return { status: "imported", count: rows.length };
  }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
}

export async function readChatIdentity(client: PrismaClient, clerkUserId: string) {
  const mapping = await client.chatIdentityMapping.findUnique({
    where: { clerkUserId },
    select: { managerUserId: true, needsReview: true },
  });
  if (!mapping) return { status: "missing" } as const;
  if (mapping.needsReview) return { status: "needs_review" } as const;
  return { status: "ok", managerUserId: mapping.managerUserId } as const;
}
