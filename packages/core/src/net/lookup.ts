import { Resolver, lookup as systemLookup } from "node:dns";
import { type LookupFunction, isIP } from "node:net";

/** The DNS server gave an answer, if only that it does not know the name or cannot tell. */
const ANSWERED = new Set(["ENODATA", "ENOTFOUND", "ESERVFAIL", "EREFUSED", "ENOTIMP"]);

/**
 * Like the lookup of Node.js, but it can be cancelled. A lookup of the operating system cannot, and
 * without a network it keeps the process alive for many seconds, even after `process.exit`. So the
 * operating system, which also knows the hosts file, is only asked while a DNS server answers.
 */
export function cancellableLookup(signal: AbortSignal): LookupFunction {
  return (host, options, callback) => {
    if (isIP(host) !== 0 || host === "localhost" || host.endsWith(".localhost")) {
      systemLookup(host, options, callback);
      return;
    }
    const resolver = new Resolver();
    const cancel = (): void => resolver.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    resolver.resolve4(host, (error) => {
      signal.removeEventListener("abort", cancel);
      if (signal.aborted || (error !== null && !ANSWERED.has(error.code ?? ""))) {
        callback(error ?? new Error("cancelled"), "", 0);
        return;
      }
      systemLookup(host, options, callback);
    });
    if (signal.aborted) cancel();
  };
}
