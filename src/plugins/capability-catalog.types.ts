import type {
  SpeechProviderPlugin,
} from "./capability-provider.types.js";

export type PluginCapabilityCatalog = {
  speechProviders?: readonly SpeechProviderPlugin[];
};
