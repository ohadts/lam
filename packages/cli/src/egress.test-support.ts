import type { NestedDocker } from "./dind.test-support.js";

/** Only containers use this nameserver, so that their queries differ from those of Docker. */
export const CONTAINER_DNS = "10.99.0.53";
/** An address for documentation, which only the check of the instruments contacts. */
export const DOCKER_CONTROL = "192.0.2.2";
/** Notes every name it is asked for and never answers, like a cable that is unplugged. */
const DNS_SINK = `const { appendFileSync } = require("fs");
const socket = require("dgram").createSocket("udp4");
socket.on("message", (query) => {
  const labels = [];
  for (let at = 12; query[at]; at += query[at] + 1) labels.push(query.toString("latin1", at + 1, at + 1 + query[at]));
  appendFileSync("/dns.log", labels.join(".") + "\\n");
});
socket.bind(53, "${CONTAINER_DNS}", () => appendFileSync("/dns.log", ""));`;
/**
 * Drops everything that would leave the machine and notes who sent it: the user who runs lamctl, the
 * Docker daemon, or a container. Loopback, bridges and the socket of Docker stay usable.
 */
const RULES = `table inet lamtest {
  set lam { type ipv4_addr . inet_proto . inet_service; flags dynamic; size 1000; }
  set docker { type ipv4_addr . inet_proto . inet_service; flags dynamic; size 1000; }
  set containers { type ipv4_addr . ipv4_addr . inet_proto . inet_service; flags dynamic; size 1000; }
  chain output { type filter hook output priority -10;
    oifname != "eth0" accept
    ct state new meta l4proto { tcp, udp } meta skuid 1000 add @lam { ip daddr . meta l4proto . th dport }
    ct state new meta l4proto { tcp, udp } meta skuid != 1000 add @docker { ip daddr . meta l4proto . th dport }
    drop
  }
  chain forward { type filter hook forward priority -10;
    oifname != "eth0" accept
    ct state new meta l4proto { tcp, udp } add @containers { ip saddr . ip daddr . meta l4proto . th dport }
    drop
  }
}
`;

/** Unplug a machine whose Docker was started with `--dns` and CONTAINER_DNS. */
export async function blockTraffic(machine: NestedDocker): Promise<void> {
  await machine.write("/tmp/rules", RULES);
  await machine.write("/tmp/sink.cjs", DNS_SINK);
  await machine.root(`ip address add ${CONTAINER_DNS}/32 dev lo`);
  await machine.root(
    "nohup node /tmp/sink.cjs >/dev/null 2>&1 & until [ -e /dns.log ]; do sleep 0.1; done",
  );
  await machine.root("nft -f /tmp/rules");
}

/** Who tried to reach what since the last call. */
export async function attempts(machine: NestedDocker, controlled = false) {
  const { stdout } = await machine.root(
    "for set in lam docker containers; do nft -j list set inet lamtest $set; nft flush set inet lamtest $set; done; cat /dns.log; : > /dns.log",
  );
  const lines = stdout.split("\n");
  const [lam, daemon, containers] = lines.slice(0, 3).map((line) => {
    const { nftables } = JSON.parse(line) as {
      nftables: { set?: { elem?: { concat: (string | number)[] }[] } }[];
    };
    const elements = nftables.flatMap(({ set }) => set?.elem ?? []);
    return elements.map(({ concat }) => concat.join(" "));
  });
  const names = [...new Set(lines.slice(3).filter((line) => line !== ""))].sort();
  // Docker goes on trying after the client has left. Nothing else uses this address.
  const docker = daemon!.filter((target) => controlled || !target.startsWith(DOCKER_CONTROL));
  return { lam: lam!, docker, containers: containers!, names };
}
