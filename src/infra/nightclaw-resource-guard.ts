import fs from "node:fs";

export type NightclawHeavyJobKind =
  | "model-download"
  | "model-load"
  | "heretic"
  | "browser"
  | "build"
  | "scheduled-work"
  | "full-build"
  | "cua-heavy";

export type NightclawJobPriority = "owner" | "scheduled";

export type NightclawMemoryBudget = {
  peakMiB: number;
  reduced: boolean;
  warning?: string;
};

export function parseLinuxMemInfo(text: string): { totalMemMiB: number; swapTotalMiB: number } {
  const readKiB = (field: string): number => {
    const match = new RegExp(`^${field}:\\s+(\\d+)\\s+kB`, "mu").exec(text);
    return match ? Number(match[1]) : 0;
  };
  return {
    totalMemMiB: Math.round(readKiB("MemTotal") / 1024),
    swapTotalMiB: Math.round(readKiB("SwapTotal") / 1024),
  };
}

export function resolveNightclawMemoryBudget(input: {
  platform?: NodeJS.Platform;
  totalMemMiB?: number;
  swapTotalMiB?: number;
  configuredPeakMiB?: number;
}): NightclawMemoryBudget {
  const platform = input.platform ?? process.platform;
  const totalMemMiB = input.totalMemMiB ?? 0;
  const swapTotalMiB = input.swapTotalMiB ?? 0;
  const configured = input.configuredPeakMiB ?? 3072;
  if (platform !== "linux") {
    return { peakMiB: configured, reduced: false };
  }
  const isLowMemoryHost = totalMemMiB > 0 && totalMemMiB <= 4_608;
  if (!isLowMemoryHost) {
    return { peakMiB: configured, reduced: false };
  }
  if (swapTotalMiB >= 2_048) {
    return { peakMiB: configured, reduced: false };
  }
  const peakMiB = Math.min(configured, 2_400);
  return {
    peakMiB,
    reduced: configured > peakMiB,
    warning:
      "This 4 GB Linux host has under 2 GB of swap or ZRAM. NightClaw lowers the local model peak memory budget to 2.4 GiB to avoid the OOM killer. Add swap or ZRAM for the full budget.",
  };
}

export function readHostNightclawMemoryBudget(input: {
  platform?: NodeJS.Platform;
  meminfoText?: string;
  configuredPeakMiB?: number;
} = {}): NightclawMemoryBudget {
  const platform = input.platform ?? process.platform;
  if (platform !== "linux") {
    return resolveNightclawMemoryBudget({
      platform,
      ...(input.configuredPeakMiB !== undefined ? { configuredPeakMiB: input.configuredPeakMiB } : {}),
    });
  }
  let meminfoText = input.meminfoText;
  if (meminfoText === undefined) {
    try {
      meminfoText = fs.readFileSync("/proc/meminfo", "utf8");
    } catch {
      meminfoText = "";
    }
  }
  const meminfo = parseLinuxMemInfo(meminfoText);
  return resolveNightclawMemoryBudget({
    platform,
    totalMemMiB: meminfo.totalMemMiB,
    swapTotalMiB: meminfo.swapTotalMiB,
    ...(input.configuredPeakMiB !== undefined ? { configuredPeakMiB: input.configuredPeakMiB } : {}),
  });
}

export type ResourceGuardWaitReason = "guard-busy" | "owner-active" | "low-memory";

export type ResourceGuardJob = {
  id: string;
  kind: NightclawHeavyJobKind;
  priority: NightclawJobPriority;
};

export type NightclawResourceGuardOptions = {
  isOwnerActive?: () => boolean | Promise<boolean>;
  now?: () => number;
  memoryBudget?: NightclawMemoryBudget;
};

type Waiter = {
  job: ResourceGuardJob;
  run: () => Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
};

export class NightclawResourceGuard {
  private activeJob: ResourceGuardJob | undefined;
  private readonly queue: Waiter[] = [];
  private readonly isOwnerActive: () => boolean | Promise<boolean>;
  private readonly now: () => number;
  private readonly memoryBudget: NightclawMemoryBudget;
  private drainScheduled = true;

  constructor(options: NightclawResourceGuardOptions = {}) {
    this.isOwnerActive = options.isOwnerActive ?? (() => false);
    this.now = options.now ?? Date.now;
    this.memoryBudget = options.memoryBudget ?? readHostNightclawMemoryBudget();
  }

  current(): ResourceGuardJob | undefined {
    return this.activeJob;
  }

  budget(): NightclawMemoryBudget {
    return this.memoryBudget;
  }

  admissionPolicy(): {
    maxConcurrentHeavyJobs: number;
    scheduledHeavyJobsAllowed: boolean;
    memoryBudget: NightclawMemoryBudget;
  } {
    return {
      maxConcurrentHeavyJobs: 1,
      scheduledHeavyJobsAllowed: !this.memoryBudget.reduced,
      memoryBudget: this.memoryBudget,
    };
  }

  pending(): number {
    return this.queue.length;
  }

  async runHeavyJob<T>(
    job: Omit<ResourceGuardJob, "id"> & { id?: string },
    run: () => Promise<T>,
  ): Promise<T> {
    const fullJob: ResourceGuardJob = {
      ...job,
      id: job.id ?? `${job.kind}:${this.now()}`,
    };
    if (fullJob.priority === "scheduled") {
      if (this.memoryBudget.reduced) {
        throw new Error(
          "nightclaw resource guard: low-memory mode defers scheduled heavy work" +
            (this.memoryBudget.warning ? ` (${this.memoryBudget.warning})` : ""),
        );
      }
      let active = false;
      try {
        active = await this.isOwnerActive();
      } catch {
        active = false;
      }
      if (active) {
        throw new Error("nightclaw resource guard: scheduled heavy job yields to owner activity");
      }
    }
    return (await new Promise<T>((resolve, reject) => {
      const waiter: Waiter = {
        job: fullJob,
        run: run as () => Promise<unknown>,
        resolve: resolve as (value: unknown) => void,
        reject,
      };
      if (fullJob.priority === "owner") {
        const firstScheduled = this.queue.findIndex((entry) => entry.job.priority === "scheduled");
        if (firstScheduled >= 0) {
          this.queue.splice(firstScheduled, 0, waiter);
        } else {
          this.queue.push(waiter);
        }
      } else {
        this.queue.push(waiter);
      }
      void this.drain();
    })) as T;
  }

  private async drain(): Promise<void> {
    if (this.activeJob) {
      return;
    }
    while (this.queue.length > 0) {
      const next = this.queue[0]!;
      if (next.job.priority === "scheduled" && this.memoryBudget.reduced) {
        this.queue.shift();
        next.reject(new Error("nightclaw resource guard: low-memory mode defers scheduled heavy work"));
        continue;
      }
      if (next.job.priority === "scheduled" && !this.drainScheduled) {
        return;
      }
      if (next.job.priority === "scheduled") {
        let active = false;
        try {
          active = await this.isOwnerActive();
        } catch {
          active = false;
        }
        if (active) {
          this.drainScheduled = false;
          return;
        }
      }
      this.queue.shift();
      this.activeJob = next.job;
      try {
        next.resolve(await next.run());
      } catch (error) {
        next.reject(error);
      } finally {
        this.activeJob = undefined;
        this.drainScheduled = true;
      }
    }
  }

  notifyOwnerActivity(): void {
    this.drainScheduled = false;
  }
}

const globalKey = Symbol.for("nightclaw.resourceGuard");
type GlobalWithGuard = typeof globalThis & { [globalKey]?: NightclawResourceGuard };

export function getNightclawResourceGuard(
  options?: NightclawResourceGuardOptions,
): NightclawResourceGuard {
  const holder = globalThis as GlobalWithGuard;
  holder[globalKey] ??= new NightclawResourceGuard(options);
  return holder[globalKey];
}
