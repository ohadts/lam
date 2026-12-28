import { createSocket } from "node:dgram";
import { createServer } from "node:net";
import { errorCode } from "../util/atomic.js";

export type Protocol = "tcp" | "udp";
export type PortInterval = readonly [from: number, to: number];

/** What the planner needs to know about ports of the host. */
export interface PortProbe {
  isFree(port: number, address: string, protocol: Protocol): Promise<boolean>;
  /** Ranges the operating system reserves, as Windows does for Hyper-V. */
  excludedRanges(): Promise<readonly PortInterval[]>;
}

/** Finds free ports by binding them for a moment. */
export class SocketPortProbe implements PortProbe {
  readonly #readRanges: () => Promise<readonly PortInterval[]>;
  #ranges: Promise<readonly PortInterval[]> | undefined;

  /** Core starts no processes, so the caller supplies the reader for excluded ranges. */
  constructor(readRanges: () => Promise<readonly PortInterval[]> = () => Promise.resolve([])) {
    this.#readRanges = readRanges;
  }

  excludedRanges(): Promise<readonly PortInterval[]> {
    return (this.#ranges ??= this.#readRanges());
  }

  isFree(port: number, address: string, protocol: Protocol): Promise<boolean> {
    return new Promise((resolve, reject) => {
      const settle = (error: Error): void => {
        const code = errorCode(error);
        if (code === "EADDRINUSE" || code === "EACCES") resolve(false);
        else reject(error);
      };
      if (protocol === "udp") {
        const socket = createSocket(address.includes(":") ? "udp6" : "udp4");
        socket.once("error", settle);
        socket.bind({ port, address, exclusive: true }, () => socket.close(() => resolve(true)));
      } else {
        const server = createServer();
        server.once("error", settle);
        server.listen({ port, host: address, exclusive: true }, () =>
          server.close(() => resolve(true)),
        );
      }
    });
  }
}
