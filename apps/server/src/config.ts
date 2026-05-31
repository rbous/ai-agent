/**
 * Resolved app configuration, set once at boot from `bootstrap()` and read by
 * route handlers. State lives in the app, not in packages — packages take this
 * as explicit parameters (see chat route passing bulkMaxItems into the turn).
 */
export type AppConfig = {
  bulkMaxItems: number;
  chatModel: string;
  chatReasoningEffort: "low" | "medium" | "high" | null;
};

let current: AppConfig | null = null;

export function setAppConfig(config: AppConfig): void {
  current = config;
}

export function getAppConfig(): AppConfig {
  if (!current) throw new Error("App config read before bootstrap()");
  return current;
}
