import { DockerRuntime } from "@lam/runtime-docker";
import { type ConformanceOptions, describeConformance, rememberDigests } from "@lam/testkit";

export type { Started } from "@lam/testkit";

/** The conformance suite of the asset next to the test (specs/05 §3). */
export function describeAsset(url: string, options: Omit<ConformanceOptions, "url" | "runtime">) {
  describeConformance({
    ...options,
    url,
    runtime: ({ imageCacheDir, labels }) => {
      const { env, platform } = process;
      const runtime = new DockerRuntime({ env, platform, imageCacheDir, labels });
      rememberDigests(runtime.images);
      return runtime;
    },
  });
}

/** Retry something that becomes true shortly after the asset is ready. */
export async function eventually(check: () => Promise<void>, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      return await check();
    } catch (error) {
      if (Date.now() > deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
}
