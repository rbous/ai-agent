import {
  composio,
  getAuthConfigId,
  getToolkitMetadata,
  listAuthConfigs,
  syncAuthConfigsFromComposio,
} from "@mini-rube/composio";

type ConnectedAccountItem = {
  id: string;
  authConfig: { id: string };
  status: string;
  toolkit: { slug: string; name?: string; logo?: string };
  createdAt: string;
};

async function listAccounts(userId: string): Promise<ConnectedAccountItem[]> {
  const result = (await composio.connectedAccounts.list({ userIds: [userId] })) as {
    items?: ConnectedAccountItem[];
  };
  return result.items ?? [];
}

/** Per-toolkit connection status, used by the GET /api/connections route. */
export async function getConnectionStatus(
  userId: string
): Promise<Record<string, { connected: boolean; connectedAt: string | null; name?: string; logo?: string }>> {
  await syncAuthConfigsFromComposio();
  const items = await listAccounts(userId);
  const out: Record<string, { connected: boolean; connectedAt: string | null; name?: string; logo?: string }> = {};
  for (const [toolkit, authConfigId] of Object.entries(listAuthConfigs())) {
    const match = items.find(
      (i) => i.authConfig.id === authConfigId && i.status.toUpperCase() === "ACTIVE"
    );
    if (!match) continue;
    out[toolkit] = connectionShape(match, getToolkitMetadata(toolkit));
  }
  for (const item of items) {
    if (item.status.toUpperCase() !== "ACTIVE" || !item.toolkit?.slug) continue;
    out[item.toolkit.slug] ??= connectionShape(item, getToolkitMetadata(item.toolkit.slug));
  }
  return out;
}

/** Toolkit slugs the user currently has an ACTIVE connection for. */
export async function getConnectedToolkits(userId: string): Promise<string[]> {
  try {
    await syncAuthConfigsFromComposio();
    const items = await listAccounts(userId);
    return Object.entries(listAuthConfigs())
      .filter(([, authConfigId]) =>
        items.some(
          (i) => i.authConfig?.id === authConfigId && i.status.toUpperCase() === "ACTIVE"
        )
      )
      .map(([t]) => t);
  } catch (err) {
    console.error("[connections] failed to list connections, defaulting to []:", err);
    return [];
  }
}

export async function disconnectToolkit(userId: string, toolkit: string): Promise<void> {
  const items = await listAccounts(userId);
  const match = items.find(
    (i) => i.toolkit?.slug === toolkit && i.status.toUpperCase() === "ACTIVE"
  );
  if (!match) return;
  await composio.connectedAccounts.delete(match.id);
}

// Re-export so routes don't need to dip into the composio package directly.
export { getAuthConfigId };

function connectionShape(item: ConnectedAccountItem, fallback?: { name?: string; logo?: string }): {
  connected: true;
  connectedAt: string | null;
  name?: string;
  logo?: string;
} {
  return {
    connected: true,
    connectedAt: item.createdAt ?? null,
    name: item.toolkit.name ?? fallback?.name,
    logo: item.toolkit.logo ?? fallback?.logo,
  };
}
