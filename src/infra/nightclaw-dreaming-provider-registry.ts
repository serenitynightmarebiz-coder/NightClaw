export type NightclawDreamingProviderReaders = {
  readFacts?: () => Promise<readonly unknown[]> | readonly unknown[];
  readCompletedCards?: () => Promise<readonly unknown[]> | readonly unknown[];
  readUrgentGoals?: () => Promise<readonly { id: string; text: string }[]> | readonly { id: string; text: string }[];
};

let readers: NightclawDreamingProviderReaders = {};

export function registerNightclawDreamingProvider(input: NightclawDreamingProviderReaders): void {
  readers = { ...readers, ...input };
}

export function getNightclawDreamingProviders(): NightclawDreamingProviderReaders {
  return readers;
}

export function resetNightclawDreamingProviderRegistryForTests(): void {
  readers = {};
}
