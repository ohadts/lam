import { describeDocker } from "@lam/testkit";
import { execa } from "execa";
import { expect, it } from "vitest";
import { dockerProject, statusOf } from "./docker-sandbox.test-support.js";

/** Writes a number to its first volume and then to its second, a hundred times a second. */
const WRITER = `apiVersion: lam.dev/v1
kind: Asset
metadata: { name: writer, version: 1.0.0 }
spec:
  services:
    main:
      image: busybox:1.37
      command:
        - sh
        - -c
        - |
          trap 'exit 0' TERM
          touch /a/log /b/log
          echo "found $(wc -l < /a/log) $(wc -l < /b/log)"
          n=$(wc -l < /b/log)
          touch /tmp/ready
          while :; do n=$((n + 1)); echo $n >> /a/log; echo $n >> /b/log; sleep 0.01; done
      volumes: [{ name: a, path: /a }, { name: b, path: /b }]
      readiness: { exec: [test, -e, /tmp/ready], interval: 200ms, timeout: 2s, retries: 50 }
`;

describeDocker("data of busy instances", () => {
  it("AC-06.12: copies several volumes of a busy instance as of one moment", async () => {
    const box = await dockerProject(
      "assets:\n  one: { use: ./writer.lam.yaml }\n  two: { use: ./writer.lam.yaml }\n  plain: { use: mailpit, ports: { smtp: 18305, http: 18306 } }\n",
    );
    await box.write("writer.lam.yaml", WRITER);
    await box.ok("up");
    const { stderr } = await box.ok("snapshot", "--all", "nightly");
    expect(stderr).toContain("skipped plain: it keeps no data");
    const list = JSON.parse((await box.ok("snapshots", "--json")).stdout) as {
      snapshots: { instance: string; name: string }[];
    };
    expect(list.snapshots.map(({ instance, name }) => `${instance} ${name}`).sort()).toEqual([
      "one nightly",
      "two nightly",
    ]);
    const before = await statusOf(box);
    for (const name of ["one", "two"]) {
      const id = before[`${name}/main`]!.containerId!;
      await execa("docker", ["exec", id, "sh", "-c", "> /a/log"]);
    }
    await box.ok("restore", "--all", "nightly", "-y");
    for (const name of ["one", "two"]) {
      // It stops between two writes at most, so the first volume can only be one ahead.
      const log = (await box.ok("logs", name)).stdout;
      const [, first, second] = /found (\d+) (\d+)/.exec(log)!.map(Number);
      expect(second).toBeGreaterThan(0);
      expect([0, 1]).toContain(first! - second!);
    }
  });
});
