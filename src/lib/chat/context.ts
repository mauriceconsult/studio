import { prisma } from "@/lib/db";

const MAX_CONTEXT_BYTES = 16 * 1024;
const MAX_RECORDS_PER_SOURCE = 4;
const MAX_FIELD_CHARS = 600;

type ContextRecord = Record<string, string | number | null>;

function short(value: string | null | undefined): string | null {
  return value ? value.slice(0, MAX_FIELD_CHARS) : null;
}

function selectedSources(question: string): Set<string> {
  const text = question.toLowerCase();
  const selected = new Set<string>();

  if (/\b(article|headline|text|script|caption|writing|draft)\b/.test(text)) {
    selected.add("text");
  }
  if (/\b(song|lyrics|lyric|music)\b/.test(text)) {
    selected.add("songs");
    selected.add("lyrics");
  }
  if (/\b(image|picture|photo|illustration)\b/.test(text)) {
    selected.add("images");
  }
  if (/\b(video|clip|scene|render)\b/.test(text)) {
    selected.add("videos");
  }
  if (/\b(voice|audio|speech|spoken)\b/.test(text)) {
    selected.add("audio");
  }
  if (/\b(course|lesson|learning)\b/.test(text)) {
    selected.add("courses");
  }
  if (/\b(workspace|project|projects|content|data|organization)\b/.test(text)) {
    for (const source of [
      "text",
      "songs",
      "lyrics",
      "images",
      "videos",
      "audio",
      "courses",
    ]) {
      selected.add(source);
    }
  }

  return selected;
}

export async function getOrganizationChatContext(
  orgId: string,
  question: string,
): Promise<string> {
  const sources = selectedSources(question);
  const records: { source: string; items: ContextRecord[] }[] = [];

  const queries: Promise<void>[] = [];
  if (sources.has("text")) {
    queries.push(
      prisma.textGeneration
        .findMany({
          where: { orgId },
          orderBy: { createdAt: "desc" },
          take: MAX_RECORDS_PER_SOURCE,
          select: { type: true, prompt: true, output: true, status: true },
        })
        .then((items) => {
          records.push({
            source: "text generations",
            items: items.map((item) => ({
              type: item.type,
              prompt: short(item.prompt) ?? "",
              output: short(item.output),
              status: item.status,
            })),
          });
        }),
    );
  }
  if (sources.has("songs")) {
    queries.push(
      prisma.songGeneration
        .findMany({
          where: { orgId, deletedAt: null },
          orderBy: { createdAt: "desc" },
          take: MAX_RECORDS_PER_SOURCE,
          select: { lyrics: true, stylePrompt: true, status: true },
        })
        .then((items) => {
          records.push({
            source: "songs",
            items: items.map((item) => ({
              lyrics: short(item.lyrics) ?? "",
              style: short(item.stylePrompt),
              status: item.status,
            })),
          });
        }),
    );
  }
  if (sources.has("lyrics")) {
    queries.push(
      prisma.lyricsGeneration
        .findMany({
          where: { orgId, deletedAt: null },
          orderBy: { createdAt: "desc" },
          take: MAX_RECORDS_PER_SOURCE,
          select: { prompt: true, lyrics: true, genre: true, status: true },
        })
        .then((items) => {
          records.push({
            source: "lyrics generations",
            items: items.map((item) => ({
              prompt: short(item.prompt) ?? "",
              lyrics: short(item.lyrics),
              genre: short(item.genre),
              status: item.status,
            })),
          });
        }),
    );
  }
  if (sources.has("images")) {
    queries.push(
      prisma.imageGeneration
        .findMany({
          where: { orgId },
          orderBy: { createdAt: "desc" },
          take: MAX_RECORDS_PER_SOURCE,
          select: { prompt: true, style: true, status: true },
        })
        .then((items) => {
          records.push({
            source: "image generations",
            items: items.map((item) => ({
              prompt: short(item.prompt) ?? "",
              style: short(item.style),
              status: item.status,
            })),
          });
        }),
    );
  }
  if (sources.has("videos")) {
    queries.push(
      Promise.all([
        prisma.musicVideo.findMany({
          where: { orgId, deletedAt: null },
          orderBy: { createdAt: "desc" },
          take: MAX_RECORDS_PER_SOURCE,
          select: { title: true, lyrics: true, visualStyle: true, status: true },
        }),
        prisma.videoClipGeneration.findMany({
          where: { orgId },
          orderBy: { createdAt: "desc" },
          take: MAX_RECORDS_PER_SOURCE,
          select: { prompt: true, status: true, durationSeconds: true },
        }),
        prisma.video.findMany({
          where: { organizationId: orgId },
          orderBy: { createdAt: "desc" },
          take: MAX_RECORDS_PER_SOURCE,
          select: { title: true, script: true, status: true },
        }),
      ]).then(([musicVideos, clips, videos]) => {
        records.push(
          {
            source: "music videos",
            items: musicVideos.map((item) => ({
              title: short(item.title) ?? "",
              lyrics: short(item.lyrics),
              visualStyle: short(item.visualStyle),
              status: item.status,
            })),
          },
          {
            source: "video clips",
            items: clips.map((item) => ({
              prompt: short(item.prompt) ?? "",
              status: item.status,
              durationSeconds: item.durationSeconds,
            })),
          },
          {
            source: "videos",
            items: videos.map((item) => ({
              title: short(item.title) ?? "",
              script: short(item.script) ?? "",
              status: item.status,
            })),
          },
        );
      }),
    );
  }
  if (sources.has("audio")) {
    queries.push(
      prisma.generation
        .findMany({
          where: { orgId, deletedAt: null },
          orderBy: { createdAt: "desc" },
          take: MAX_RECORDS_PER_SOURCE,
          select: { text: true, voiceName: true, status: true },
        })
        .then((items) => {
          records.push({
            source: "text-to-speech generations",
            items: items.map((item) => ({
              text: short(item.text) ?? "",
              voice: short(item.voiceName),
              status: item.status,
            })),
          });
        }),
    );
  }
  if (sources.has("courses")) {
    queries.push(
      prisma.course
        .findMany({
          where: { organizationId: orgId },
          orderBy: { createdAt: "desc" },
          take: MAX_RECORDS_PER_SOURCE,
          select: { title: true, script: true, status: true },
        })
        .then((items) => {
          records.push({
            source: "courses",
            items: items.map((item) => ({
              title: short(item.title) ?? "",
              script: short(item.script) ?? "",
              status: item.status,
            })),
          });
        }),
    );
  }

  await Promise.all(queries);

  const bounded: typeof records = [];
  for (const record of records) {
    const candidate = [...bounded, record];
    if (new TextEncoder().encode(JSON.stringify(candidate)).byteLength > MAX_CONTEXT_BYTES) {
      break;
    }
    bounded.push(record);
  }

  return JSON.stringify(bounded);
}

