import { readFile } from "node:fs/promises";

import { PrismaPg } from "@prisma/adapter-pg";

import { Prisma, PrismaClient } from "@/generated/prisma/client";
import { importChatIdentities } from "@/lib/chat/identity-mapping";

type Options = { file: string; apply: boolean; reviewedBy?: string };

function parseOptions(args: string[]): Options {
  let file: string | undefined;
  let reviewedBy: string | undefined;
  let apply = false;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === "--apply" && !apply) {
      apply = true;
    } else if (arg === "--file" && !file && args[index + 1] && !args[index + 1].startsWith("--")) {
      file = args[++index];
    } else if (arg === "--reviewed-by" && !reviewedBy && args[index + 1] && !args[index + 1].startsWith("--")) {
      reviewedBy = args[++index];
    } else {
      throw new Error("Invalid arguments");
    }
  }
  if (!file) throw new Error("Missing file");
  return { file, apply, reviewedBy };
}

async function main(): Promise<void> {
  let options: Options;
  try {
    options = parseOptions(process.argv.slice(2));
  } catch {
    console.error("Usage: tsx scripts/import-chat-identities.ts --file <reviewed.json> [--reviewed-by <clerk-user-id>] [--apply]");
    process.exitCode = 1;
    return;
  }

  let input: unknown;
  try {
    input = JSON.parse(await readFile(options.file, "utf8"));
  } catch {
    console.error("Could not read reviewed input as JSON.");
    process.exitCode = 1;
    return;
  }

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error("DATABASE_URL is required.");
    process.exitCode = 1;
    return;
  }

  const prisma = new PrismaClient({ adapter: new PrismaPg({ connectionString }) });
  try {
    const result = await importChatIdentities(prisma, input, {
      apply: options.apply,
      reviewedBy: options.reviewedBy,
    });
    console.log(JSON.stringify(result));
    if (result.status === "unresolved") process.exitCode = 1;
  } catch (error) {
    const code = error instanceof Prisma.PrismaClientKnownRequestError
      ? error.code
      : error instanceof Error ? error.name : "UnknownError";
    console.error(`Identity import failed (${code}); verify database state before retrying.`);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  const name = error instanceof Error ? error.name : "UnknownError";
  console.error(`Identity import could not finish (${name}).`);
  process.exitCode = 1;
});
