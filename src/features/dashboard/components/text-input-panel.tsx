"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTRPC } from "@/trpc/client";
import type { Currency } from "@/lib/pricing/quote";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  LyricsSettings,
  MusicVideoSettings,
  SongSettings,
  type LyricsDraft,
  type MusicVideoDraft,
  type SongDraft,
} from "./text-input-mode-settings";

type Mode =
  | "speech"
  | "course"
  | "video"
  | "text"
  | "image"
  | "lyrics"
  | "song"
  | "music-video";

type PaidQuote = {
  priceUgx: number;
  priceKes: number;
  priceUsd: number;
  currency: Currency;
  rail: "momo" | "mpesa" | "polar";
  reservedAmount: number;
};

const modeGroups: Array<{
  label: string;
  modes: Array<{ key: Mode; label: string }>;
}> = [
  {
    label: "Writing",
    modes: [
      { key: "text", label: "Text" },
      { key: "course", label: "Course" },
      { key: "lyrics", label: "Lyrics" },
    ],
  },
  {
    label: "Audio",
    modes: [
      { key: "speech", label: "Speech" },
      { key: "song", label: "Song" },
    ],
  },
  {
    label: "Visual",
    modes: [
      { key: "image", label: "Image" },
      { key: "video", label: "Video" },
      { key: "music-video", label: "Music video" },
    ],
  },
];

const placeholders: Record<Mode, string> = {
  speech: "Paste a script to convert to speech…",
  course: "Paste a course outline or tutorial script…",
  video: "Paste a script to render as a narrated video…",
  text: "Paste text to generate a new text item…",
  image: "Paste a description to generate a new image item…",
  lyrics: "Describe the song, story, theme, genre or chorus…",
  song: "Paste or write lyrics with [Verse], [Chorus], and [Bridge] sections…",
  "music-video": "Choose a completed song and configure the project…",
};

function deriveTitle(value: string): string {
  const first = value.trim().split("\n")[0].trim();
  return first.length > 60 ? `${first.slice(0, 57)}…` : first;
}

function formatPrice(quote: PaidQuote): string {
  return `${quote.priceUgx.toLocaleString()} UGX`;
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}

async function readJson<T>(response: Response): Promise<T> {
  const data = (await response.json().catch(() => null)) as
    | (T & { error?: unknown })
    | null;
  if (!response.ok) {
    const message =
      typeof data?.error === "string" ? data.error : "Request failed";
    throw new Error(message);
  }
  if (!data) throw new Error("The server returned an invalid response");
  return data;
}

export function TextInputPanel() {
  const router = useRouter();
  const trpc = useTRPC();
  const queryClient = useQueryClient();

  const [mode, setMode] = useState<Mode>("speech");
  const [drafts, setDrafts] = useState<Record<Mode, string>>({
    speech: "",
    course: "",
    video: "",
    text: "",
    image: "",
    lyrics: "",
    song: "",
    "music-video": "",
  });
  const [lyricsDraft, setLyricsDraft] = useState<LyricsDraft>({
    prompt: "",
    genre: "",
    mood: "",
    language: "English",
    tempo: "",
    duration: "",
  });
  const [songDraft, setSongDraft] = useState<SongDraft>({
    lyrics: "",
    style: "",
    language: "en",
    tempo: "",
    duration: "120",
    voiceId: "",
  });
  const [musicVideoDraft, setMusicVideoDraft] = useState<MusicVideoDraft>({
    title: "",
    songId: "",
    lyrics: "",
    aspectRatio: "16:9",
  });
  const [currency] = useState<Currency>("UGX");
  const [quote, setQuote] = useState<PaidQuote | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [songs, setSongs] = useState<Array<{ id: string; status: string; lyrics: string; assetId: string | null }>>([]);

  const createCourse = useMutation(trpc.courses.create.mutationOptions());
  const createVideo = useMutation(trpc.videos.create.mutationOptions());
  const createText = useMutation(trpc.textGenerations.create.mutationOptions());
  const createImage = useMutation(trpc.imageGenerations.create.mutationOptions());
  const createLyrics = useMutation(trpc.lyricsGenerations.create.mutationOptions());
  const voicesQuery = useQuery(trpc.voices.getAll.queryOptions());
  const lyricsQuery = useQuery(trpc.lyricsGenerations.getAll.queryOptions());

  const script = drafts[mode];
  const isPending =
    createCourse.isPending ||
    createVideo.isPending ||
    createText.isPending ||
    createImage.isPending ||
    createLyrics.isPending ||
    quoteLoading ||
    submitting;

  useEffect(() => {
    let active = true;
    void fetch("/api/songs", { cache: "no-store" })
      .then((response) => readJson<Array<{ id: string; status: string; lyrics: string; assetId: string | null }>>(response))
      .then((items) => {
        if (active) {
          setSongs(items.filter((item) => item.status === "COMPLETED" && item.assetId));
        }
      })
      .catch((loadError) => {
        if (active) setError(errorMessage(loadError, "Could not load completed songs"));
      });
    return () => {
      active = false;
    };
  }, []);

  async function quoteImage() {
    setQuoteLoading(true);
    setError(null);
    try {
      const result = await trpcClientQuote("image");
      setQuote(result);
      setConfirmOpen(true);
    } catch (quoteError) {
      setError(errorMessage(quoteError, "Could not get an image price"));
    } finally {
      setQuoteLoading(false);
    }
  }

  async function trpcClientQuote(kind: "image" | "song"): Promise<PaidQuote> {
    if (kind === "image") {
      return queryClient.fetchQuery(
        trpc.pricing.quoteImage.queryOptions({
          count: 1,
          width: 1920,
          height: 1080,
          currency,
        }),
      ) as Promise<PaidQuote>;
    }
    return queryClient.fetchQuery(
      trpc.pricing.quoteSong.queryOptions({
        seconds: Number(songDraft.duration),
        thinking: false,
        currency,
      }),
    ) as Promise<PaidQuote>;
  }

  async function quoteSong() {
    setQuoteLoading(true);
    setError(null);
    try {
      const result = await trpcClientQuote("song");
      setQuote(result);
      setConfirmOpen(true);
    } catch (quoteError) {
      setError(errorMessage(quoteError, "Could not get a song price"));
    } finally {
      setQuoteLoading(false);
    }
  }

  async function confirmPaid() {
    if (!quote) return;
    setConfirmOpen(false);
    setSubmitting(true);
    setError(null);
    try {
      if (mode === "image") {
        const image = await createImage.mutateAsync({
          prompt: script.trim(),
          currency,
        });
        router.push(`/image-generations/${image.id}`);
        return;
      }
      if (mode === "song") {
        const result = await readJson<{ id: string }>(
          await fetch("/api/songs", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              lyrics: songDraft.lyrics.trim(),
              stylePrompt: songDraft.style.trim() || undefined,
              language: songDraft.language.trim() || "en",
              tempoBpm: songDraft.tempo ? Number(songDraft.tempo) : undefined,
              durationSeconds: Number(songDraft.duration),
              voiceId: songDraft.voiceId || undefined,
              currency,
              sourceApp: "studio",
            }),
          }),
        );
        router.push(`/songs?title=${encodeURIComponent(deriveTitle(songDraft.lyrics))}&songId=${encodeURIComponent(result.id)}`);
      }
    } catch (createError) {
      setError(errorMessage(createError, "Could not start generation"));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleGenerate() {
    setError(null);
    if (mode === "speech") {
      if (!script.trim()) return;
      router.push(`/text-to-speech?${new URLSearchParams({ script }).toString()}`);
      return;
    }

    if (mode === "course") {
      if (!script.trim()) return;
      setSubmitting(true);
      try {
        const course = await createCourse.mutateAsync({ title: deriveTitle(script), script });
        router.push(`/courses/${course.id}`);
      } catch (generateError) {
        setError(errorMessage(generateError, "Could not create course"));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (mode === "video") {
      if (!script.trim()) return;
      setSubmitting(true);
      try {
        const video = await createVideo.mutateAsync({ title: deriveTitle(script), script });
        router.push(`/videos/${video.id}`);
      } catch (generateError) {
        setError(errorMessage(generateError, "Could not create video"));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (mode === "text") {
      if (!script.trim()) return;
      setSubmitting(true);
      try {
        const text = await createText.mutateAsync({ type: "body", prompt: script.trim() });
        router.push(`/text-generations/${text.id}`);
        return;
      } catch (generateError) {
        setError(errorMessage(generateError, "Could not generate text"));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (mode === "image") {
      if (!script.trim()) return;
      await quoteImage();
      return;
    }

    if (mode === "lyrics") {
      if (lyricsDraft.prompt.trim().length < 10) {
        setError("Describe your song in at least 10 characters.");
        return;
      }
      setSubmitting(true);
      try {
        const result = await createLyrics.mutateAsync({
          prompt: lyricsDraft.prompt.trim(),
          genre: lyricsDraft.genre.trim() || undefined,
          mood: lyricsDraft.mood.trim() || undefined,
          language: lyricsDraft.language.trim() || "English",
          tempoBpm: lyricsDraft.tempo ? Number(lyricsDraft.tempo) : undefined,
          targetDurationSeconds: lyricsDraft.duration ? Number(lyricsDraft.duration) : undefined,
          sourceApp: "studio",
        });
        router.push(`/lyrics-generations/${result.id}`);
      } catch (generateError) {
        setError(errorMessage(generateError, "Could not generate lyrics"));
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (mode === "song") {
      if (!songDraft.lyrics.trim() || !songDraft.duration) return;
      await quoteSong();
      return;
    }

    if (mode === "music-video") {
      if (!musicVideoDraft.title.trim() || !musicVideoDraft.songId) {
        setError("Choose a completed song and add a project title.");
        return;
      }
      setSubmitting(true);
      try {
        const project = await readJson<{ id: string }>(
          await fetch("/api/music-videos", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              title: musicVideoDraft.title.trim(),
              audioAssetId:
                songs.find((song) => song.id === musicVideoDraft.songId)?.assetId,
              lyrics: musicVideoDraft.lyrics.trim() || undefined,
              aspectRatio: musicVideoDraft.aspectRatio,
            }),
          }),
        );
        router.push(`/music-videos/${project.id}`);
      } catch (generateError) {
        setError(errorMessage(generateError, "Could not create music video"));
      } finally {
        setSubmitting(false);
      }
    }
  }

  function canGenerate(): boolean {
    if (isPending) return false;
    if (mode === "lyrics") return lyricsDraft.prompt.trim().length >= 10;
    if (mode === "song") return songDraft.lyrics.trim().length > 0 && Number(songDraft.duration) >= 10;
    if (mode === "music-video") return Boolean(musicVideoDraft.title.trim() && musicVideoDraft.songId);
    return script.trim().length > 0;
  }

  const voiceItems = [
    ...(voicesQuery.data?.system ?? []),
    ...(voicesQuery.data?.custom ?? []),
  ];

  return (
    <div className="space-y-2">
      <p className="text-xs font-medium uppercase tracking-widest text-muted-foreground">Create</p>
      <div className="rounded-xl border border-border bg-background p-4 space-y-3">
        {mode !== "music-video" && (
          <textarea
            value={mode === "song" ? songDraft.lyrics : mode === "lyrics" ? lyricsDraft.prompt : script}
            onChange={(event) => {
              const value = event.target.value;
              if (mode === "song") setSongDraft((draft) => ({ ...draft, lyrics: value }));
              else if (mode === "lyrics") setLyricsDraft((draft) => ({ ...draft, prompt: value }));
              else setDrafts((draft) => ({ ...draft, [mode]: value }));
            }}
            disabled={isPending}
            placeholder={placeholders[mode]}
            className="w-full min-h-20 resize-none border-none bg-transparent text-sm leading-relaxed outline-none placeholder:text-muted-foreground"
          />
        )}

        {mode === "lyrics" && (
          <LyricsSettings draft={lyricsDraft} setDraft={setLyricsDraft} />
        )}
        {mode === "song" && (
          <>
            {(lyricsQuery.data?.length ?? 0) > 0 && (
              <select
                value=""
                onChange={(event) => {
                  const selected = lyricsQuery.data?.find((item) => item.id === event.target.value);
                  if (selected?.lyrics) setSongDraft((draft) => ({ ...draft, lyrics: selected.lyrics ?? "" }));
                }}
                className="h-9 w-full rounded-md border bg-background px-3 text-sm"
              >
                <option value="">Start from a generated lyric…</option>
                {lyricsQuery.data?.filter((item) => item.lyrics).map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.lyrics?.replace(/\s+/g, " ").slice(0, 70)}
                  </option>
                ))}
              </select>
            )}
            <SongSettings draft={songDraft} setDraft={setSongDraft} voices={voiceItems} />
          </>
        )}
        {mode === "music-video" && (
          <>
            <MusicVideoSettings
              draft={musicVideoDraft}
              setDraft={setMusicVideoDraft}
              songs={songs}
            />
            <textarea
              value={musicVideoDraft.lyrics}
              onChange={(event) =>
                setMusicVideoDraft((draft) => ({ ...draft, lyrics: event.target.value }))
              }
              rows={4}
              maxLength={8000}
              placeholder="Lyrics for scene timing"
              className="w-full resize-y rounded-md border bg-background p-3 text-sm"
            />
          </>
        )}

        <div className="space-y-2">
          <div className="grid gap-2 sm:grid-cols-3">
            {modeGroups.map((group) => (
              <div key={group.label} className="flex flex-wrap items-center gap-1.5">
                <span className="mr-1 text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                  {group.label}
                </span>
                {group.modes.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => {
                      setMode(item.key);
                      setError(null);
                    }}
                    disabled={isPending}
                    className={[
                      "rounded-md border px-2.5 py-1.5 text-xs transition-colors",
                      mode === item.key
                        ? "border-foreground bg-foreground text-background"
                        : "border-border text-muted-foreground hover:bg-muted",
                    ].join(" ")}
                  >
                    {item.label}
                  </button>
                ))}
              </div>
            ))}
          </div>
          <div className="flex items-center justify-between gap-3">
            {(mode === "image" || mode === "song") && (
              <span className="text-xs text-muted-foreground">
                Price: UGX
              </span>
            )}
            <button
              type="button"
              onClick={handleGenerate}
              disabled={!canGenerate()}
              className="ml-auto h-9 rounded-md bg-foreground px-4 text-sm font-medium text-background disabled:cursor-not-allowed disabled:opacity-35"
            >
              {isPending ? "Working…" : "Generate"}
            </button>
          </div>
        </div>

        {error && (
          <p role="alert" className="text-xs text-red-600">
            {error}
          </p>
        )}
      </div>

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirm {mode === "song" ? "song" : "image"} generation</DialogTitle>
            <DialogDescription>
              The final charge is calculated by the server before creation.
            </DialogDescription>
          </DialogHeader>
          {quote && (
            <div className="space-y-2 rounded-lg border p-3">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground">Price</span>
                <strong>{formatPrice(quote)}</strong>
              </div>
              {mode === "song" && (
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Duration</span>
                  <span>{songDraft.duration} seconds</span>
                </div>
              )}
              {mode === "song" && songDraft.tempo && (
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Tempo</span>
                  <span>{songDraft.tempo} BPM</span>
                </div>
              )}
              {mode === "song" && songDraft.voiceId && (
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Vocal persona</span>
                  <span>{voiceItems.find((voice) => voice.id === songDraft.voiceId)?.name ?? "Selected voice"}</span>
                </div>
              )}
            </div>
          )}
          <DialogFooter>
            <button
              type="button"
              onClick={() => setConfirmOpen(false)}
              className="h-9 rounded-md border px-4 text-sm"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={confirmPaid}
              disabled={submitting}
              className="h-9 rounded-md bg-foreground px-4 text-sm font-medium text-background disabled:opacity-50"
            >
              {submitting ? "Creating…" : "Confirm and generate"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
