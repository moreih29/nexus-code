import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { AgentProfile } from "../../../shared/agent-profiles/profiles";
import { defaultProfileId } from "../../../shared/agent-profiles/profiles";
import type { RecordingSummarySettings } from "../../../shared/notes/summary";
import type { SetVoiceTermsArgs, VoiceTermList } from "../../../shared/remote/voice";
import type { VoiceCollectStatus } from "../../../shared/remote/voice-collect";
import { writeAtomic } from "../notes/store-support";
import type { RunClaude } from "../notes/summary-claude";
import {
  changed,
  collectArgs,
  collectInput,
  type Dictation,
  MAX_PAIRS,
  parseCollect,
} from "./analyze";
import { AUTO_TERM_DAYS, mergeCandidates, nextVoiceTerms } from "./merge";

const DAY_MS = 86_400_000;
const RUN_EVERY_MS = 20 * 60 * 60_000;
const CHECK_EVERY_MS = 60 * 60_000;
const FIRST_CHECK_MS = 5 * 60_000;
const MAX_ENTRIES = 1000;
const MAX_HEARD = 4000;
const MAX_SENT = 8000;

const EntrySchema = z.object({
  at: z.number().nonnegative(),
  heard: z.string(),
  sent: z.string(),
});
const CandidateSchema = z.object({
  term: z.string(),
  hits: z.number().int().nonnegative(),
  firstSeen: z.number().nonnegative(),
  lastSeen: z.number().nonnegative(),
});
const FileSchema = z.object({
  version: z.literal(1),
  entries: z.array(EntrySchema).catch([]),
  candidates: z.array(CandidateSchema).catch([]),
  lastRun: z
    .object({
      at: z.number().nonnegative(),
      added: z.number().int().nonnegative(),
      error: z.string().max(64).optional(),
    })
    .optional()
    .catch(undefined),
  analyzedUntil: z.number().nonnegative().catch(0),
});
type CollectFile = z.infer<typeof FileSchema>;

export interface VoiceCollectOptions {
  enabled: () => boolean;
  settings: () => RecordingSummarySettings;
  profile: (id: string) => AgentProfile | null;
  claude: RunClaude;
}

export interface VoiceCollectorDeps extends VoiceCollectOptions {
  userData: string;
  signedIn: () => boolean;
  list: () => Promise<VoiceTermList>;
  save: (list: SetVoiceTermsArgs) => Promise<VoiceTermList>;
  now?: () => number;
}

export class VoiceTermCollector {
  private readonly file: string;
  private data: CollectFile | null = null;
  private loading: Promise<CollectFile> | null = null;
  private writing: Promise<void> = Promise.resolve();
  private running: Promise<VoiceCollectStatus> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly abort = new AbortController();

  constructor(private readonly deps: VoiceCollectorDeps) {
    this.file = path.join(deps.userData, "voice-terms", "collect.json");
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  start(): void {
    const tick = (delay: number) => {
      this.timer = setTimeout(() => {
        void this.maybeRun().finally(() => {
          if (!this.abort.signal.aborted) tick(CHECK_EVERY_MS);
        });
      }, delay);
      this.timer.unref?.();
    };
    tick(FIRST_CHECK_MS);
  }

  dispose(): void {
    this.abort.abort();
    if (this.timer) clearTimeout(this.timer);
  }

  private async load(): Promise<CollectFile> {
    if (this.data) return this.data;
    this.loading ??= fs
      .readFile(this.file, "utf8")
      .then((text) => FileSchema.parse(JSON.parse(text)))
      .catch(() => FileSchema.parse({ version: 1, entries: [], candidates: [], analyzedUntil: 0 }))
      .then((data) => {
        this.data ??= data;
        return this.data;
      });
    return this.loading;
  }

  private persist(): Promise<void> {
    const data = this.data;
    if (!data) return this.writing;
    this.writing = this.writing
      .catch(() => {})
      .then(async () => {
        await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
        await writeAtomic(this.file, JSON.stringify(data));
      });
    return this.writing;
  }

  async record(heard: string, sent: string): Promise<void> {
    if (!this.deps.enabled() || !heard.trim() || !sent.trim()) return;
    const data = await this.load();
    const now = this.now();
    const oldest = now - AUTO_TERM_DAYS * DAY_MS;
    const at = Math.max(now, (data.entries.at(-1)?.at ?? 0) + 1, data.analyzedUntil + 1);
    data.entries = [
      ...data.entries.filter((entry) => entry.at >= oldest),
      { at, heard: heard.slice(0, MAX_HEARD), sent: sent.slice(0, MAX_SENT) },
    ].slice(-MAX_ENTRIES);
    await this.persist();
  }

  async status(): Promise<VoiceCollectStatus> {
    const data = await this.load();
    return {
      running: this.running !== null,
      pending: this.pending(data).length,
      ...(data.lastRun ? { lastRun: data.lastRun } : {}),
    };
  }

  private pending(data: CollectFile): Dictation[] {
    return data.entries.filter((entry) => entry.at > data.analyzedUntil && changed(entry));
  }

  async forget(): Promise<void> {
    const data = await this.load();
    if (!data.entries.length && !data.candidates.length) return;
    data.entries = [];
    data.candidates = [];
    await this.persist();
  }

  private async maybeRun(): Promise<void> {
    if (!this.deps.enabled()) return this.forget();
    if (!this.deps.signedIn()) return;
    const data = await this.load();
    if (data.lastRun && this.now() - data.lastRun.at < RUN_EVERY_MS) return;
    await this.run().catch(() => {});
  }

  run(): Promise<VoiceCollectStatus> {
    this.running ??= this.collect().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async collect(): Promise<VoiceCollectStatus> {
    const data = await this.load();
    const now = this.now();
    const finish = async (added: number, error?: string) => {
      data.lastRun = { at: now, added, ...(error ? { error } : {}) };
      await this.persist();
      return this.status().then((status) => ({ ...status, running: false }));
    };
    if (!this.deps.signedIn()) return finish(0, "account");
    const pairs = this.pending(data).slice(-MAX_PAIRS);
    let candidates = data.candidates;
    if (pairs.length) {
      const settings = this.deps.settings();
      const profile = this.deps.profile(settings.profileId ?? defaultProfileId("claude"));
      if (profile?.agent !== "claude") return finish(0, "missing");
      const result = await this.deps.claude({
        runId: randomUUID(),
        profile,
        args: (apiKey) => collectArgs(settings.model, apiKey),
        stdin: collectInput(pairs),
        signal: this.abort.signal,
      });
      const parsed = "error" in result ? result : parseCollect(result, pairs);
      if ("error" in parsed) return finish(0, parsed.error.kind);
      candidates = mergeCandidates(candidates, parsed.found, now);
      data.candidates = candidates;
      data.analyzedUntil = Math.max(...pairs.map((pair) => pair.at));
    }
    let list: VoiceTermList;
    try {
      list = await this.deps.list();
    } catch {
      return finish(0, "server");
    }
    const usedAt = (term: string) => {
      const folded = term.toLocaleLowerCase();
      let latest: number | undefined;
      for (const entry of data.entries) {
        if (entry.sent.toLocaleLowerCase().includes(folded))
          latest = Math.max(latest ?? 0, entry.at);
      }
      return latest;
    };
    const next = nextVoiceTerms(list, candidates, usedAt, now);
    if (!next) return finish(0);
    const { added, ...save } = next;
    try {
      await this.deps.save(save);
    } catch {
      return finish(0, "server");
    }
    data.candidates = candidates.filter(
      (c) => !added.some((term) => term.toLocaleLowerCase() === c.term.toLocaleLowerCase()),
    );
    return finish(added.length);
  }
}
