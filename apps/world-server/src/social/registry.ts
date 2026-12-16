/**
 * Registry mapping `(platform, mode)` pairs across all 6 social connectors.
 *
 * Registry pattern adapted from Mixpost (`SocialProviderManager`),
 * MIT License — Copyright (c) 2022-present, Dima Botezatu, Inovector <ask@inovector.com>.
 */

import {
  SOCIAL_PLATFORMS,
  type AdapterMode,
  type SocialPlatform,
} from '@botworld/shared';
import {
  BlueskyAtprotoAdapter,
  DiscordLiveAdapter,
  InstagramLiveAdapter,
  LinkedInLiveAdapter,
  SandboxSocialAdapter,
  ThreadsLiveAdapter,
  XLiveAdapter,
} from './adapters.js';
import {
  SocialConnectorError,
  type SocialConnectorAdapter,
} from './connector-base.js';

export interface CreateDefaultSocialRegistryDeps {
  fetchImpl?: typeof fetch;
}

/**
 * Holds paired `LIVE` and `SANDBOX` adapters for each supported social destination.
 */
export class SocialConnectorRegistry {
  private readonly adapters = new Map<string, SocialConnectorAdapter>();

  private key(platform: SocialPlatform, mode: AdapterMode): string {
    return `${platform}:${mode}`;
  }

  register(adapter: SocialConnectorAdapter): void {
    this.adapters.set(this.key(adapter.platform, adapter.mode), adapter);
  }

  get(platform: SocialPlatform, mode: AdapterMode): SocialConnectorAdapter {
    const found = this.adapters.get(this.key(platform, mode));
    if (!found) {
      throw new SocialConnectorError(
        'ADAPTER_NOT_FOUND',
        404,
        `No social adapter registered for ${platform} (${mode})`,
      );
    }
    return found;
  }

  listAll(): SocialConnectorAdapter[] {
    return Array.from(this.adapters.values());
  }
}

/**
 * Creates the canonical 6-platform registry (`x`, `bluesky`, `linkedin`, `instagram`,
 * `threads`, `discord`) with both `SANDBOX` and `LIVE` adapters registered.
 */
export function createDefaultSocialRegistry(
  deps: CreateDefaultSocialRegistryDeps = {},
): SocialConnectorRegistry {
  const fetchImpl = deps.fetchImpl ?? globalThis.fetch;
  const registry = new SocialConnectorRegistry();

  for (const platform of SOCIAL_PLATFORMS) {
    registry.register(new SandboxSocialAdapter(platform));
  }

  registry.register(new XLiveAdapter(fetchImpl));
  registry.register(new BlueskyAtprotoAdapter(fetchImpl));
  registry.register(new LinkedInLiveAdapter(fetchImpl));
  registry.register(new InstagramLiveAdapter(fetchImpl));
  registry.register(new ThreadsLiveAdapter(fetchImpl));
  registry.register(new DiscordLiveAdapter(fetchImpl));

  return registry;
}
