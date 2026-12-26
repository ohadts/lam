import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { isRecord, readTextIfExists } from "@lam/core";
import { parse, parseAllDocuments } from "yaml";
import { knownImage } from "./known-images.js";

export type ProjectType = "spring" | "node" | "dotnet";

/** What an existing project says about itself, for `lamctl init --interactive`. */
export interface ProjectHints {
  type?: ProjectType;
  /** Assets the project seems to use, with the file that says so. */
  assets: Map<string, string>;
}

/** Settings of applications, as `key=value` lines. */
const SETTINGS: readonly [asset: string, pattern: RegExp][] = [
  ["postgres", /jdbc:(tc:)?postgresql:|r2dbc:(pool:)?postgresql:|=postgres(ql)?:\/\//],
  ["mysql", /jdbc:(tc:)?(mysql|mariadb):|r2dbc:(pool:)?mysql:/],
  ["mongo", /^spring\.(data\.)?mongodb\.|mongodb(\+srv)?:\/\//],
  ["redis", /^spring\.(data\.)?redis\.|=rediss?:\/\//],
  ["rabbitmq", /^spring\.rabbitmq\.|=amqps?:\/\//],
  ["kafka", /^spring\.kafka\./],
  ["azure-service-bus", /^spring\.cloud\.azure\.servicebus\.|servicebus\.windows\.net/],
  ["azure-event-hubs", /^spring\.cloud\.azure\.eventhubs\./],
  ["azurite", /^spring\.cloud\.azure\.storage\.|blob\.core\.windows\.net/],
  ["azure-cosmos", /^spring\.cloud\.azure\.cosmos\.|documents\.azure\.com/],
  ["mailpit", /^spring\.mail\./],
  ["keycloak", /^spring\.security\.oauth2\..*issuer-uri=/],
  ["minio", /^spring\.cloud\.aws\.s3\./],
];

/** Client libraries, by the name in package.json or in a .csproj file. */
const LIBRARIES: Record<string, readonly string[]> = {
  postgres: ["pg", "postgres", "Npgsql", "Npgsql.EntityFrameworkCore.PostgreSQL"],
  mysql: ["mysql", "mysql2", "MySqlConnector", "MySql.Data"],
  mongo: ["mongodb", "mongoose", "MongoDB.Driver"],
  redis: ["redis", "ioredis", "StackExchange.Redis"],
  rabbitmq: ["amqplib", "RabbitMQ.Client"],
  kafka: ["kafkajs", "@confluentinc/kafka-javascript", "Confluent.Kafka"],
  mailpit: ["nodemailer", "MailKit"],
  minio: ["@aws-sdk/client-s3", "AWSSDK.S3"],
  "azure-service-bus": ["@azure/service-bus", "Azure.Messaging.ServiceBus"],
  "azure-event-hubs": ["@azure/event-hubs", "Azure.Messaging.EventHubs"],
  azurite: ["@azure/storage-blob", "@azure/storage-queue", "Azure.Storage.Blobs"],
  "azure-cosmos": ["@azure/cosmos", "Microsoft.Azure.Cosmos"],
};

const COMPOSE_FILE = /^(docker-)?compose(\.[\w-]+)?\.ya?ml$/;
const SPRING_FILE = /^(application|bootstrap)(-[\w-]+)?\.(ya?ml|properties)$/;
/** Written by lamctl itself. */
const OWN_FILE = /^application-lam\./;
const RESOURCES = "src/main/resources";

/** Read the usual files of a project. What cannot be read or parsed is passed over. */
export async function readHints(dir: string): Promise<ProjectHints> {
  const files = await names(dir);
  const has = (pattern: RegExp): boolean => files.some((name) => pattern.test(name));
  const hints: ProjectHints = { assets: new Map() };
  const note = (asset: string, file: string): void => {
    if (!hints.assets.has(asset)) hints.assets.set(asset, file);
  };

  if (has(/^(pom\.xml|build\.gradle(\.kts)?)$/)) hints.type = "spring";
  else if (has(/\.(csproj|sln|slnx)$/)) hints.type = "dotnet";
  else if (has(/^package\.json$/)) hints.type = "node";

  // The modules of a larger build have settings of their own.
  const folders = await names(dir, true);
  const places = ["", "config", RESOURCES, ...folders.map((name) => `${name}/${RESOURCES}`)];
  for (const place of places) {
    for (const name of await names(join(dir, place))) {
      if (!SPRING_FILE.test(name) || OWN_FILE.test(name)) continue;
      const path = place === "" ? name : `${place}/${name}`;
      const text = (await read(join(dir, path))) ?? "";
      const lines = name.endsWith(".properties") ? propertyLines(text) : yamlLines(text);
      for (const [asset, pattern] of SETTINGS) {
        if (lines.some((line) => pattern.test(line))) note(asset, path);
      }
    }
  }
  for (const name of files.filter((file) => COMPOSE_FILE.test(file))) {
    for (const image of composeImages((await read(join(dir, name))) ?? "")) {
      const known = knownImage(image);
      if (known) note(known.asset, name);
    }
  }
  for (const name of files.filter((file) => /^package\.json$|\.csproj$/.test(file))) {
    const libraries = usedLibraries(name, (await read(join(dir, name))) ?? "");
    for (const [asset, candidates] of Object.entries(LIBRARIES)) {
      if (candidates.some((library) => libraries.has(library))) note(asset, name);
    }
  }
  return hints;
}

async function names(dir: string, folders = false): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  return entries
    .filter((entry) => (folders ? entry.isDirectory() : entry.isFile()))
    .map(({ name }) => name)
    .filter((name) => !folders || !/^(\.|node_modules$|target$|build$|dist$)/.test(name))
    .sort();
}

const read = (path: string): Promise<string | undefined> =>
  readTextIfExists(path).catch(() => undefined);

const propertyLines = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .filter((line) => !/^\s*[#!]/.test(line))
    .map((line) => line.trim().replace(/\s*[=:]\s*/, "="));

function yamlLines(text: string): string[] {
  const lines: string[] = [];
  const collect = (value: unknown, path: string): void => {
    if (Array.isArray(value)) value.forEach((item) => collect(item, path));
    else if (isRecord(value)) {
      for (const [key, item] of Object.entries(value)) {
        collect(item, path === "" ? key : `${path}.${key}`);
      }
    } else lines.push(`${path}=${String(value)}`);
  };
  try {
    for (const document of parseAllDocuments(text)) collect(document.toJS(), "");
  } catch {
    // Such as aliases without an anchor.
  }
  return lines;
}

function composeImages(text: string): string[] {
  try {
    const data: unknown = parse(text);
    const services = isRecord(data) && isRecord(data.services) ? Object.values(data.services) : [];
    return services.flatMap((service) =>
      isRecord(service) && typeof service.image === "string" ? [service.image] : [],
    );
  } catch {
    return [];
  }
}

function usedLibraries(file: string, text: string): Set<string> {
  if (file.endsWith(".csproj")) {
    return new Set(
      [...text.matchAll(/<PackageReference\s+Include="([^"]+)"/g)].map(([, id]) => id!),
    );
  }
  try {
    const data: unknown = JSON.parse(text);
    if (!isRecord(data)) return new Set();
    const lists = [data.dependencies, data.devDependencies];
    return new Set(lists.flatMap((list) => (isRecord(list) ? Object.keys(list) : [])));
  } catch {
    return new Set();
  }
}
