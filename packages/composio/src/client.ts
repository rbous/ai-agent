import { Composio } from "@composio/core";

export const composio = new Composio();

/**
 * Registry of toolkit slug -> auth config ID. It is hydrated from Composio
 * at runtime; registerToolkit remains for tests or explicit one-off overrides.
 */
const registry = new Map<string, string>();
const metadata = new Map<string, { name?: string; logo?: string }>();

export function registerToolkit(toolkit: string, authConfigId: string): void {
  if (!authConfigId) {
    throw new Error(`registerToolkit("${toolkit}"): authConfigId is empty`);
  }
  registry.set(toolkit, authConfigId);
}

export function getAuthConfigId(toolkit: string): string | undefined {
  return registry.get(toolkit);
}

export function getRegisteredToolkits(): string[] {
  return [...registry.keys()];
}

export function listAuthConfigs(): Record<string, string> {
  return Object.fromEntries(registry);
}

type AuthConfigListItem = {
  id: string;
  status: string;
  toolkit: { slug: string; name?: string; logo?: string };
};

type AuthConfigCreateResponse = {
  id?: string;
  authConfig?: { id: string };
  auth_config?: { id: string };
};

export async function syncAuthConfigsFromComposio(): Promise<void> {
  const result = (await composio.authConfigs.list({
    limit: 1000,
  })) as { items?: AuthConfigListItem[] };

  for (const item of result.items ?? []) {
    if (item.status?.toUpperCase() !== "ENABLED") continue;
    if (!item.toolkit?.slug || !item.id) continue;
    registry.set(item.toolkit.slug, item.id);
    metadata.set(item.toolkit.slug, {
      name: item.toolkit.name,
      logo: item.toolkit.logo,
    });
  }
}

export function getToolkitMetadata(toolkit: string): { name?: string; logo?: string } | undefined {
  return metadata.get(toolkit);
}

export async function ensureAuthConfigForToolkit(toolkit: string): Promise<string> {
  const normalized = toolkit.trim().toLowerCase();
  if (!normalized) throw new Error("Toolkit slug is required.");

  const existing = registry.get(normalized);
  if (existing) return existing;

  await syncAuthConfigsFromComposio();
  const synced = registry.get(normalized);
  if (synced) return synced;

  await composio.toolkits.get(normalized);
  const created = (await composio.authConfigs.create(normalized, {
    type: "use_composio_managed_auth",
    name: `${normalized} managed auth`,
  })) as AuthConfigCreateResponse;
  const id = created.id ?? created.authConfig?.id ?? created.auth_config?.id;
  if (!id) {
    throw new Error(`Composio did not return an auth config id for toolkit "${normalized}".`);
  }
  registry.set(normalized, id);
  return id;
}

/** @deprecated Kept for diff-friendliness; new code should use `getAuthConfigId()`. */
export const AUTH_CONFIGS: Record<string, string> = new Proxy({} as Record<string, string>, {
  get: (_, key) => (typeof key === "string" ? registry.get(key) : undefined),
  ownKeys: () => [...registry.keys()],
  getOwnPropertyDescriptor: (_, key) =>
    typeof key === "string" && registry.has(key)
      ? { enumerable: true, configurable: true, value: registry.get(key) }
      : undefined,
});
