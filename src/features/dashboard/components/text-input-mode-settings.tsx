"use client";

import type { Dispatch, SetStateAction } from "react";

export type LyricsDraft = {
  prompt: string;
  genre: string;
  mood: string;
  language: string;
  tempo: string;
  duration: string;
};

export type SongDraft = {
  lyrics: string;
  style: string;
  language: string;
  tempo: string;
  duration: string;
  voiceId: string;
};

export type MusicVideoDraft = {
  title: string;
  songId: string;
  lyrics: string;
  aspectRatio: "16:9" | "9:16" | "1:1";
};

export function LyricsSettings({
  draft,
  setDraft,
}: {
  draft: LyricsDraft;
  setDraft: Dispatch<SetStateAction<LyricsDraft>>;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <input
        value={draft.genre}
        onChange={(event) => setDraft((value) => ({ ...value, genre: event.target.value }))}
        maxLength={80}
        placeholder="Genre"
        className="h-9 rounded-md border bg-background px-3 text-sm"
      />
      <input
        value={draft.mood}
        onChange={(event) => setDraft((value) => ({ ...value, mood: event.target.value }))}
        maxLength={80}
        placeholder="Mood"
        className="h-9 rounded-md border bg-background px-3 text-sm"
      />
      <input
        value={draft.language}
        onChange={(event) => setDraft((value) => ({ ...value, language: event.target.value }))}
        maxLength={40}
        placeholder="Language"
        className="h-9 rounded-md border bg-background px-3 text-sm"
      />
      <input
        type="number"
        min={40}
        max={240}
        value={draft.tempo}
        onChange={(event) => setDraft((value) => ({ ...value, tempo: event.target.value }))}
        placeholder="Tempo (BPM)"
        className="h-9 rounded-md border bg-background px-3 text-sm"
      />
      <input
        type="number"
        min={30}
        max={600}
        value={draft.duration}
        onChange={(event) => setDraft((value) => ({ ...value, duration: event.target.value }))}
        placeholder="Duration (seconds)"
        className="h-9 rounded-md border bg-background px-3 text-sm sm:col-span-2"
      />
    </div>
  );
}

export function SongSettings({
  draft,
  setDraft,
  voices,
}: {
  draft: SongDraft;
  setDraft: Dispatch<SetStateAction<SongDraft>>;
  voices: Array<{ id: string; name: string; description: string | null }>;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <input
        value={draft.style}
        onChange={(event) => setDraft((value) => ({ ...value, style: event.target.value }))}
        maxLength={300}
        placeholder="Style"
        className="h-9 rounded-md border bg-background px-3 text-sm"
      />
      <input
        value={draft.language}
        onChange={(event) => setDraft((value) => ({ ...value, language: event.target.value }))}
        maxLength={40}
        placeholder="Language"
        className="h-9 rounded-md border bg-background px-3 text-sm"
      />
      <input
        type="number"
        min={30}
        max={300}
        value={draft.tempo}
        onChange={(event) => setDraft((value) => ({ ...value, tempo: event.target.value }))}
        placeholder="Tempo (BPM)"
        className="h-9 rounded-md border bg-background px-3 text-sm"
      />
      <input
        type="number"
        min={10}
        max={600}
        value={draft.duration}
        onChange={(event) => setDraft((value) => ({ ...value, duration: event.target.value }))}
        placeholder="Duration (seconds)"
        className="h-9 rounded-md border bg-background px-3 text-sm"
      />
      <select
        value={draft.voiceId}
        onChange={(event) => setDraft((value) => ({ ...value, voiceId: event.target.value }))}
        className="h-9 rounded-md border bg-background px-3 text-sm sm:col-span-2"
      >
        <option value="">Automatic vocal persona</option>
        {voices.map((voice) => (
          <option key={voice.id} value={voice.id}>
            {voice.name}
          </option>
        ))}
      </select>
    </div>
  );
}

export function MusicVideoSettings({
  draft,
  setDraft,
  songs,
}: {
  draft: MusicVideoDraft;
  setDraft: Dispatch<SetStateAction<MusicVideoDraft>>;
  songs: Array<{ id: string; lyrics: string }>;
}) {
  function setValue(value: string) {
    setDraft((current) => {
      const selected = songs.find((song) => song.id === value);
      return {
        ...current,
        songId: value,
        lyrics: selected?.lyrics ?? current.lyrics,
      };
    });
  }

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <input
        value={draft.title}
        onChange={(event) => setDraft((value) => ({ ...value, title: event.target.value }))}
        maxLength={120}
        placeholder="Project title"
        className="h-9 rounded-md border bg-background px-3 text-sm"
      />
      <select
        value={draft.songId}
        onChange={(event) => setValue(event.target.value)}
        className="h-9 rounded-md border bg-background px-3 text-sm"
      >
        <option value="">Select a completed song</option>
        {songs.map((song) => (
          <option key={song.id} value={song.id}>
            {song.lyrics.replace(/\s+/g, " ").slice(0, 60) || song.id}
          </option>
        ))}
      </select>
      <select
        value={draft.aspectRatio}
        onChange={(event) =>
          setDraft((value) => ({
            ...value,
            aspectRatio: event.target.value as "16:9" | "9:16" | "1:1",
          }))
        }
        className="h-9 rounded-md border bg-background px-3 text-sm"
      >
        <option value="16:9">Landscape (16:9)</option>
        <option value="9:16">Portrait (9:16)</option>
        <option value="1:1">Square (1:1)</option>
      </select>
    </div>
  );
}
