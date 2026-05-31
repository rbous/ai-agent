export type Safety = "read" | "write" | "destructive";

export type CatalogTool = {
  slug: string;
  toolkit: string;
  description: string;
  inputParameters: unknown;
  searchText: string;
  safety: Safety;
};

export type IndexedTool = CatalogTool & {
  embedding: number[];
};

export type RouteSource = "embedding" | "lexical" | "prereq" | "expand";

export type RoutedTool = {
  slug: string;
  toolkit: string;
  description: string;
  inputParameters: unknown;
  score: number;
  source: RouteSource;
};

export type RouteResult = {
  selected: RoutedTool[];
  missingConnections: Array<{ toolkit: string; topToolSlug: string; score: number }>;
  capabilities: string[];
  prerequisiteCapabilities: Array<{ capability: string; matchedSlugs: string[] }>;
};
