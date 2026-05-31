import { useEffect, useState } from "react";
import { getConnections, type ConnectionStatus } from "./api";

let cache: ConnectionStatus | null = null;
let inFlight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

async function refresh(): Promise<void> {
  if (inFlight) return inFlight;
  inFlight = (async () => {
    try {
      cache = await getConnections();
      notify();
    } catch {
      // UI can fall back to simple-icons if fetching logos fails.
    } finally {
      inFlight = null;
    }
  })();
  return inFlight;
}

export function useToolkitLogo(toolkit: string | null | undefined): string | undefined {
  const normalized = toolkit?.trim().toLowerCase();
  const [logo, setLogo] = useState<string | undefined>(() => {
    if (!normalized || !cache) return undefined;
    return cache[normalized]?.logo;
  });

  useEffect(() => {
    if (!normalized) return;
    const update = () => setLogo(cache?.[normalized]?.logo);
    listeners.add(update);
    update();
    void refresh();
    const onConnectionsChanged = () => {
      void refresh();
    };
    window.addEventListener("mini-rube:connections-changed", onConnectionsChanged);
    return () => {
      listeners.delete(update);
      window.removeEventListener("mini-rube:connections-changed", onConnectionsChanged);
    };
  }, [normalized]);

  return logo;
}
