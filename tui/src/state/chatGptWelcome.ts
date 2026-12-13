/**
 * The one-time "Your ChatGPT plan is connected" welcome (web ChatGptWelcomeCoordinator.tsx): every
 * connected environment's provider that shares the ChatGPT plan gets one welcome, remembered per
 * environment, instance and account.
 */
import { T3Shared, type ServerProvider } from "../t3-bridge/index.ts";

export interface ChatGptWelcomeProfile {
  readonly key: string;
  readonly environmentLabel: string;
  readonly providerName: string;
}

export interface ChatGptWelcomeEnvironment {
  readonly environmentId: string;
  readonly label: string;
  readonly connected: boolean;
  readonly providers: readonly ServerProvider[];
}

export function chatGptWelcomeProfiles(environments: readonly ChatGptWelcomeEnvironment[]): ChatGptWelcomeProfile[] {
  return environments.flatMap((environment) =>
    !environment.connected
      ? []
      : environment.providers
          .filter((provider) => T3Shared.UsageLimits.usesChatGptSharing(provider))
          .map((provider) => ({
            key: JSON.stringify([environment.environmentId, provider.instanceId, provider.auth.profileId ?? provider.auth.email ?? "default"]),
            environmentLabel: environment.label,
            providerName: provider.displayName ?? "Codex",
          })),
  );
}

export function nextChatGptWelcome(
  profiles: readonly ChatGptWelcomeProfile[],
  acknowledged: readonly string[],
): ChatGptWelcomeProfile | undefined {
  return profiles.find((profile) => !acknowledged.includes(profile.key));
}
