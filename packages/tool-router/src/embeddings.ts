import { pipeline } from "@xenova/transformers";

type Pipe = Awaited<ReturnType<typeof pipeline>>;
type Extractor = (
  text: string,
  options: { pooling: "mean"; normalize: boolean }
) => Promise<{ data: Float32Array | number[] }>;

// Lazy-init once; the model is ~22MB and we don't want to pay that twice.
let pipePromise: Promise<Pipe> | null = null;

function getPipe(): Promise<Pipe> {
  if (!pipePromise) pipePromise = pipeline("feature-extraction", "Xenova/all-MiniLM-L6-v2");
  return pipePromise;
}

export async function embed(text: string): Promise<number[]> {
  const ex = (await getPipe()) as Extractor;
  const out = await ex(text, { pooling: "mean", normalize: true });
  return Array.from(out.data);
}

export async function embedBatch(texts: string[]): Promise<number[][]> {
  const ex = (await getPipe()) as Extractor;
  const out: number[][] = [];
  for (const text of texts) {
    const v = await ex(text, { pooling: "mean", normalize: true });
    out.push(Array.from(v.data));
  }
  return out;
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    dot += av * bv;
    na += av * av;
    nb += bv * bv;
  }
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}
