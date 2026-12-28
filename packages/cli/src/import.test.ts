import { describe, expect, it } from "vitest";
import type { ChoiceOption } from "./context.js";
import { Sandbox } from "./sandbox.test-support.js";

const SPRING = `spring:
  datasource:
    url: jdbc:postgresql://db.example.com:5432/orders
  data:
    redis:
      host: cache.example.com
---
spring:
  config.activate.on-profile: cloud
  cloud:
    azure:
      servicebus:
        connection-string: \${SERVICE_BUS}
`;

/** Answers the list of assets and remembers what was offered. */
function chooser(box: Sandbox, answer: (options: readonly ChoiceOption[]) => string[] | undefined) {
  const offered: ChoiceOption[] = [];
  box.services.choose = (_message, options) => {
    offered.push(...options);
    return Promise.resolve(answer(options));
  };
  return offered;
}
const preselected = (options: readonly ChoiceOption[]): string[] =>
  options.filter(({ selected }) => selected).map(({ value }) => value);

describe("lamctl init --interactive", () => {
  it("AC-11.1: selects what a Spring project uses", async () => {
    const box = await Sandbox.create("Orders");
    await box.write("pom.xml", "<project/>");
    await box.write("src/main/resources/application.yml", SPRING);
    const offered = chooser(box, preselected);
    await box.ok("init", "--interactive");
    expect(preselected(offered).sort()).toEqual(["azure-service-bus", "postgres", "redis"]);
    expect(offered[0]!.hint).toBe("used in src/main/resources/application.yml");
    expect(offered.map(({ value }) => value)).toContain("kafka");
    const yaml = await box.read("lam.yaml");
    expect(yaml).toContain("postgres:\n    use: postgres");
    expect(yaml).toContain(
      "format: spring-yaml\n      path: src/main/resources/application-lam.yml",
    );
    expect(yaml).toContain("SPRING_PROFILES_ACTIVE: lam");
  });

  it.each([
    ["package.json", '{ "dependencies": { "pg": "8", "ioredis": "5" } }', ["postgres", "redis"]],
    ["Shop.csproj", '<PackageReference Include="Confluent.Kafka" Version="2" />', ["kafka"]],
    [
      "docker-compose.yml",
      "services: { q: { image: rabbitmq:3 }, x: { image: my/app } }",
      ["rabbitmq"],
    ],
    [
      "application.properties",
      "# spring.kafka.x=1\nspring.data.mongodb.uri = mongodb://x\n",
      ["mongo"],
    ],
    ["compose.yaml", "services: [this: is, not a: compose file", []],
  ])("reads %s", async (file, text, assets) => {
    const box = await Sandbox.create();
    await box.write(file, text);
    const offered = chooser(box, () => []);
    await box.ok("init", "-i");
    expect(preselected(offered).sort()).toEqual(assets);
    expect(await box.read("lam.yaml")).not.toContain("assets:");
  });

  it("writes nothing when cancelled or without a terminal", async () => {
    const box = await Sandbox.create();
    expect(await box.lam(["init", "-i"])).toMatchObject({ code: 2 });
    chooser(box, () => undefined);
    await box.ok("init", "-i");
    await expect(box.read("lam.yaml")).rejects.toThrow("ENOENT");
  });
});

const COMPOSE = `name: Web Shop
services:
  db:
    image: postgres:16.4-alpine
    environment:
      POSTGRES_USER: shop
      POSTGRES_PASSWORD: \${DB_PASSWORD:-secret}
      POSTGRES_DB: orders
      PGDATA: /data
    ports: ["5433:5432"]
    volumes: ["pg:/var/lib/postgresql/data", "./init:/docker-entrypoint-initdb.d"]
  cache:
    image: redis:7
    ports:
      - { target: 6379, published: "6380" }
  Tax_Service:
    image: registry.example.com/acme/tax:2.3
    command: serve --name "a b" --price $$5
    environment:
      - DATABASE_URL=postgres://shop@db:5432/orders
      - API_KEY
      - PATTERN=$\${id}
    ports: ["127.0.0.1:8085:8080", "9229"]
    volumes: ["rules:/var/rules", "./tax:/etc/tax:ro", "/etc/hosts:/x"]
    healthcheck: { test: ["CMD-SHELL", "wget -q localhost:8080 || exit 1"], interval: 5s }
    depends_on: [db]
    cap_add: [NET_ADMIN]
  web: { build: . }
volumes: { pg: {}, rules: {} }
`;

describe("lamctl import compose", () => {
  it("AC-11.2: turns known images into assets of the catalog and others into files", async () => {
    const box = await Sandbox.create();
    await box.write("docker-compose.yml", COMPOSE);
    const { stderr, stdout } = await box.ok("import", "compose", "docker-compose.yml", "-y");
    expect(stdout).toContain("imported 3 instances");
    const yaml = await box.read("lam.yaml");
    expect(yaml).toContain("name: web-shop");
    expect(yaml).toMatch(/db:\n +use: postgres@16\n +with:\n +user: shop\n +password: secret/);
    expect(yaml).toContain("databases: [orders]");
    expect(yaml).toMatch(/ports:\n +postgres: 5433/);
    expect(yaml).toMatch(/cache:\n +use: redis@7\n +ports:\n +redis: 6380/);
    expect(yaml).toContain("use: ./lam/assets/tax-service.lam.yaml");
    await box.ok("asset", "validate", "lam/assets/tax-service.lam.yaml");

    const manifest = await box.read("lam/assets/tax-service.lam.yaml");
    expect(manifest).toMatch(/command:\n +- serve\n +- --name\n +- a b\n +- --price\n +- \$5\n/);
    expect(manifest).toContain("PATTERN: $${id}");
    expect(manifest).toMatch(/name: http\n +container: 8080\n +preferredHost: 8085/);
    expect(manifest).toMatch(/name: tcp-9229\n +container: 9229\n/);
    expect(manifest).toMatch(/volumes:\n +- name: rules\n +path: \/var\/rules/);
    expect(manifest).toMatch(/mounts:\n +- source: \.\/tax\n +target: \/etc\/tax/);
    expect(manifest).toContain("interval: 5s");
    for (const text of [
      "Tax_Service: called tax-service in lamctl",
      "db: variables without a parameter in postgres: PGDATA",
      "db: use seed: in lam.yaml for ./init",
      "tax-service: no value for API_KEY",
      "tax-service: DATABASE_URL names the service db",
      "tax-service: /etc/hosts is not mounted",
      "tax-service: not carried over: cap_add",
      "web: left out, because it has no image",
    ]) {
      expect(stderr).toContain(text);
    }
    await box.ok("up", "db");
  });

  it("shows everything before it asks, and adds to an existing project", async () => {
    const box = await Sandbox.project("assets: { mail: { use: mailpit } } # keep\n");
    await box.write(
      "c.yml",
      "services: { q: { image: 'bitnami/rabbitmq:4' }, w: { image: my/x } }\n",
    );
    const before = await box.snapshot();
    const refused = await box.lam(["import", "compose", "c.yml"]);
    expect(refused).toMatchObject({ code: 2 });
    expect(refused.stderr).toContain("./lam/assets/w.lam.yaml");
    expect(await box.snapshot()).toEqual(before);
    await box.ok("import", "compose", "c.yml", "-y");
    expect(await box.read("lam.yaml")).toMatch(/mail: \{ use: mailpit \}.*q: .*rabbitmq/s);
    // The names exist now.
    expect((await box.lam(["import", "compose", "c.yml", "-y"])).code).toBe(7);
  });

  it("names the version when the catalog has another one", async () => {
    const box = await Sandbox.create();
    await box.write(
      "c.yml",
      "services: { db: { image: 'postgres:11' }, d: { image: 'mongo:7' } }\n",
    );
    const { stderr } = await box.ok("import", "compose", "c.yml", "-y");
    expect(stderr).toContain("postgres:11 becomes version 16 (offered: 14, 15, 16, 17)");
    expect(await box.read("lam.yaml")).toContain("use: mongo@7.0");
  });

  it("explains files it cannot use", async () => {
    const box = await Sandbox.create();
    await box.write("a.yml", "a: [");
    await box.write("b.yml", "services: {}\n");
    await box.write("self.yml", "services: &a\n  db: { image: 'postgres:16', x-all: *a }\n");
    const self = await box.lam(["import", "compose", "self.yml"]);
    expect(self.stderr).toContain("LAM_E_YAML_SYNTAX");
    expect(self.stderr).toContain("*a stands inside &a");
    expect((await box.lam(["import", "compose", "a.yml"])).stderr).toContain("LAM_E_YAML_SYNTAX");
    expect((await box.lam(["import", "compose", "b.yml"])).code).toBe(2);
    const missing = await box.lam(["import", "compose", "missing.yml"]);
    expect(missing.stderr).toContain("LAM_E_FILE_UNREADABLE");
  });
});
