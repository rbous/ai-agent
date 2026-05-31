import {
  composio,
  ensureAuthConfigForToolkit,
  getAuthConfigId,
  getRegisteredToolkits,
} from "./client";

export async function connectAccount(userId: string, toolkit: string) {
  const authConfigId = await ensureAuthConfigForToolkit(toolkit);
  return composio.connectedAccounts.link(userId, authConfigId);
}

export async function connectAllAccounts(userId: string) {
  const results: Array<{ toolkit: string; link: unknown }> = [];
  for (const toolkit of getRegisteredToolkits()) {
    const authConfigId = getAuthConfigId(toolkit)!;
    const link = await composio.connectedAccounts.link(userId, authConfigId);
    results.push({ toolkit, link });
  }
  return results;
}

export async function getConnectedAccounts(userId: string) {
  return composio.connectedAccounts.list({ userIds: [userId] });
}

export async function disconnectAccount(userId: string, toolkit: string): Promise<void> {
  const result = (await composio.connectedAccounts.list({ userIds: [userId] })) as {
    items?: Array<{ id: string; status: string; toolkit: { slug: string } }>;
  };
  const match = result.items?.find(
    (i) => i.toolkit?.slug === toolkit && i.status.toUpperCase() === "ACTIVE"
  );
  if (!match) return;
  await composio.connectedAccounts.delete(match.id);
}
