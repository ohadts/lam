import { cycleError, outputGraph } from "../interpolation/outputs.js";
import type { Issue } from "../issues.js";
import { checkParameterDefinitions } from "../params/parameters.js";
import {
  type Action,
  type AssetManifest,
  type AssetSpec,
  ENV_BLOCKS,
} from "../schema/asset-manifest.js";
import { issueFrom } from "../schema/parse.js";
import { type DataPath, formatPath, getIn, keysIn } from "../util/data.js";
import { findCycles } from "../util/graph.js";
import { suggestionHint } from "../util/suggest.js";
import { checkManifestDefaults, evaluateDefaults } from "./defaults.js";
import { checkManifestReferences } from "./references.js";

/**
 * Semantic checks on a manifest that passed its schema (specs/04 §3). Runs no generator.
 *
 * `raw` is the data as written. Pass it when `manifest` is what remained of an invalid file.
 */
export function checkManifest(manifest: AssetManifest, raw: unknown = manifest): Issue[] {
  const { spec } = manifest;
  const issues = [
    ...checkParameterDefinitions(spec.parameters, ["spec", "parameters"]),
    ...checkStructure(spec, raw),
    ...checkManifestReferences(spec, raw),
  ];
  const broken = new Set(issues.map((issue) => formatPath(issue.path)));
  const evaluation = evaluateDefaults(spec, broken);
  issues.push(...evaluation.issues, ...checkManifestDefaults(spec, evaluation));
  return issues;
}

/** Names, graphs and links between the parts of a manifest. */
function checkStructure(spec: AssetSpec, raw: unknown): Issue[] {
  const issues: Issue[] = [];
  const add = (code: Issue["code"], message: string, path: DataPath, hint?: string): void => {
    issues.push({ code, severity: "error", message, path, ...(hint ? { hint } : {}) });
  };
  const serviceNames = keysIn(raw, ["spec", "services"]);

  /** Report a service that does not exist, and optionally a port it does not have. */
  const checkTarget = (service: string, base: DataPath, port?: string): void => {
    if (!serviceNames.includes(service)) {
      add(
        "LAM_E_REFERENCE_UNKNOWN",
        `service \`${service}\` is not declared`,
        [...base, "service"],
        suggestionHint(service, serviceNames, "services"),
      );
    } else if (port !== undefined) checkPort(service, port, [...base, "port"]);
  };
  const checkPort = (service: string, port: string, path: DataPath): void => {
    const names = spec.services[service]?.ports.map((item) => item.name);
    // The ports are unknown when they had errors of their own.
    if (!names || names.includes(port) || portsAreBroken(spec, raw, service)) return;
    add(
      "LAM_E_REFERENCE_UNKNOWN",
      `service \`${service}\` has no port named \`${port}\``,
      path,
      suggestionHint(port, names, "ports"),
    );
  };
  const checkActions = (actions: readonly Action[], base: DataPath): void => {
    actions.forEach(({ exec, copyTo, http }, index) => {
      if (exec) checkTarget(exec.service, [...base, index, "exec"]);
      if (copyTo) checkTarget(copyTo.service, [...base, index, "copyTo"]);
      if (http) checkTarget(http.service, [...base, index, "http"], http.port);
    });
  };

  if (
    spec.versionParam !== undefined &&
    !keysIn(raw, ["spec", "parameters"]).includes(spec.versionParam)
  ) {
    add("LAM_E_REFERENCE_UNKNOWN", `parameter \`${spec.versionParam}\` is not declared`, [
      "spec",
      "versionParam",
    ]);
  }

  const seenAliases = new Set<string>();
  spec.requires.forEach(({ as }, index) => {
    if (seenAliases.has(as)) {
      add("LAM_E_NAME_DUPLICATE", `duplicate alias \`${as}\``, ["spec", "requires", index, "as"]);
    }
    seenAliases.add(as);
  });

  // Port names are the keys of `ports:` in lam.yaml, so they identify a port within the asset.
  const seenPorts = new Set<string>();
  const seenHostPorts = new Set<string>();
  for (const [name, service] of Object.entries(spec.services)) {
    const base = ["spec", "services", name];
    const seenContainerPorts = new Set<string>();
    service.ports.forEach((port, index) => {
      const path = [...base, "ports", index];
      const once = (seen: Set<string>, key: string, what: string, field: string): void => {
        if (seen.has(key)) add("LAM_E_NAME_DUPLICATE", `duplicate ${what}`, [...path, field]);
        seen.add(key);
      };
      const { container, preferredHost, protocol } = port;
      once(seenPorts, port.name, `port name \`${port.name}\``, "name");
      once(
        seenContainerPorts,
        `${container}/${protocol}`,
        `container port ${container}/${protocol}`,
        "container",
      );
      if (preferredHost !== undefined) {
        once(
          seenHostPorts,
          `${preferredHost}/${protocol}`,
          `preferred host port ${preferredHost}/${protocol}`,
          "preferredHost",
        );
      }
    });

    const seenVolumes = new Set<string>();
    service.volumes.forEach((volume, index) => {
      if (seenVolumes.has(volume.name)) {
        add("LAM_E_NAME_DUPLICATE", `duplicate volume name \`${volume.name}\``, [
          ...base,
          "volumes",
          index,
          "name",
        ]);
      }
      seenVolumes.add(volume.name);
    });

    service.files.forEach(({ openapi }, index) => {
      const known = keysIn(raw, ["spec", "parameters"]);
      for (const field of ["document", "validateRequests"] as const) {
        const parameter = openapi?.[field];
        if (parameter === undefined || known.includes(parameter)) continue;
        add(
          "LAM_E_REFERENCE_UNKNOWN",
          `parameter \`${parameter}\` is not declared`,
          [...base, "files", index, "openapi", field],
          suggestionHint(parameter, known, "parameters"),
        );
      }
    });

    service.files.forEach(({ generated }, index) => {
      if (generated === undefined || spec.generator) return;
      add(
        "LAM_E_REFERENCE_UNKNOWN",
        "a generated file needs a generator",
        [...base, "files", index, "generated"],
        "set spec.generator to the module that returns it",
      );
    });

    const { readiness } = service;
    if (service.ports.length > 0 && getIn(raw, [...base, "readiness"]) === undefined) {
      add(
        "LAM_E_PROBE_MISSING",
        `service \`${name}\` exposes ports but has no readiness probe`,
        base,
      );
    }
    const probes: [DataPath, { tcp?: { port: string }; http?: { port: string } }][] = readiness
      ? [
          [[...base, "readiness"], readiness],
          ...(readiness.allOf ?? []).map((probe, index): [DataPath, object] => [
            [...base, "readiness", "allOf", index],
            probe,
          ]),
        ]
      : [];
    for (const [path, { tcp, http }] of probes) {
      if (tcp) checkPort(name, tcp.port, [...path, "tcp", "port"]);
      if (http) checkPort(name, http.port, [...path, "http", "port"]);
    }

    service.dependsOn.forEach((dependency, index) => {
      if (serviceNames.includes(dependency)) return;
      add(
        "LAM_E_REFERENCE_UNKNOWN",
        `service \`${dependency}\` is not declared`,
        [...base, "dependsOn", index],
        suggestionHint(dependency, serviceNames, "services"),
      );
    });
  }

  const dependencies = new Map(
    Object.entries(spec.services).map(([name, service]) => [name, service.dependsOn]),
  );
  for (const cycle of findCycles(dependencies)) {
    add("LAM_E_DEPENDENCY_CYCLE", `services depend on each other: ${cycle.join(" → ")}`, [
      "spec",
      "services",
      cycle[0]!,
      "dependsOn",
    ]);
  }
  for (const cycle of findCycles(outputGraph(spec.outputs))) {
    issues.push(issueFrom(cycleError(cycle), ["spec", "outputs", cycle[0]!]));
  }

  for (const [name, { service }] of Object.entries(spec.exports)) {
    const path = ["spec", "exports", name];
    checkTarget(service, path);
    if (Object.hasOwn(spec.outputs, name)) {
      add("LAM_E_NAME_DUPLICATE", `\`${name}\` is the name of an output already`, path);
    }
  }

  for (const block of ENV_BLOCKS) {
    const seen = new Map<string, string>();
    for (const name of Object.keys(spec.env[block] ?? {})) {
      const other = seen.get(name.toLowerCase());
      if (other !== undefined) {
        add(
          "LAM_E_ENV_COLLISION",
          `variable \`${name}\` differs from \`${other}\` only in case`,
          ["spec", "env", block, name],
          "rename one of the two",
        );
      }
      seen.set(name.toLowerCase(), name);
    }
  }

  if (spec.shell) checkTarget(spec.shell.service, ["spec", "shell"]);
  if (spec.ui) checkTarget(spec.ui.service, ["spec", "ui"], spec.ui.port);
  const { seed, snapshot } = spec.data;
  if (seed) checkActions(seed.run, ["spec", "data", "seed", "run"]);
  for (const part of ["dump", "restore"] as const) {
    const step = snapshot?.[part];
    if (step) checkTarget(step.service, ["spec", "data", "snapshot", part]);
  }
  checkActions(spec.hooks.postStart, ["spec", "hooks", "postStart"]);
  checkActions(spec.hooks.preStop, ["spec", "hooks", "preStop"]);
  return issues;
}

function portsAreBroken(spec: AssetSpec, raw: unknown, service: string): boolean {
  const written = getIn(raw, ["spec", "services", service, "ports"]);
  const count = Array.isArray(written) ? written.length : 0;
  return count !== spec.services[service]?.ports.length;
}
