/** Images of other setups that a built-in asset replaces. */
export interface KnownImage {
  asset: string;
  /** Matches the name of the image without tag. */
  image: RegExp;
  /** The tag can choose a version of the asset. */
  versioned?: boolean;
  /** Parameters of the asset by environment variable of the image. */
  env?: Record<string, { param: string; list?: boolean }>;
}

export const KNOWN_IMAGES: readonly KnownImage[] = [
  {
    asset: "postgres",
    image: /(^|\/)(postgres|postgresql)$/,
    versioned: true,
    env: {
      POSTGRES_USER: { param: "user" },
      POSTGRES_PASSWORD: { param: "password" },
      POSTGRES_DB: { param: "databases", list: true },
      POSTGRESQL_USERNAME: { param: "user" },
      POSTGRESQL_PASSWORD: { param: "password" },
      POSTGRESQL_DATABASE: { param: "databases", list: true },
    },
  },
  {
    asset: "mysql",
    image: /(^|\/)mysql(-server)?$/,
    versioned: true,
    env: {
      MYSQL_USER: { param: "user" },
      MYSQL_PASSWORD: { param: "password" },
      MYSQL_DATABASE: { param: "databases", list: true },
    },
  },
  {
    asset: "mongo",
    image: /(^|\/)(mongo|mongodb|mongodb-community-server)$/,
    versioned: true,
    env: {
      MONGO_INITDB_ROOT_USERNAME: { param: "user" },
      MONGO_INITDB_ROOT_PASSWORD: { param: "password" },
      MONGO_INITDB_DATABASE: { param: "database" },
    },
  },
  {
    asset: "redis",
    image: /(^|\/)(redis|redis-stack-server|valkey)$/,
    versioned: true,
    env: { REDIS_PASSWORD: { param: "password" } },
  },
  {
    asset: "rabbitmq",
    image: /(^|\/)rabbitmq$/,
    env: {
      RABBITMQ_DEFAULT_USER: { param: "user" },
      RABBITMQ_DEFAULT_PASS: { param: "password" },
      RABBITMQ_DEFAULT_VHOST: { param: "vhost" },
    },
  },
  { asset: "kafka", image: /(^|\/)(kafka|cp-kafka|kafka-native)$/ },
  { asset: "mailpit", image: /(^|\/)(mailpit|mailhog)$/ },
  {
    asset: "minio",
    image: /(^|\/)minio$/,
    env: { MINIO_ROOT_USER: { param: "accessKey" }, MINIO_ROOT_PASSWORD: { param: "secretKey" } },
  },
  {
    asset: "keycloak",
    image: /(^|\/)keycloak$/,
    env: {
      KEYCLOAK_ADMIN: { param: "adminUser" },
      KEYCLOAK_ADMIN_PASSWORD: { param: "adminPassword" },
      KC_BOOTSTRAP_ADMIN_USERNAME: { param: "adminUser" },
      KC_BOOTSTRAP_ADMIN_PASSWORD: { param: "adminPassword" },
    },
  },
  { asset: "azurite", image: /(^|\/)azurite$/ },
  { asset: "azure-service-bus", image: /(^|\/)servicebus-emulator$/ },
  { asset: "azure-event-hubs", image: /(^|\/)eventhubs-emulator$/ },
  { asset: "azure-cosmos", image: /(^|\/)azure-cosmos-emulator$/ },
];

/** Split an image reference into its name and tag. A digest is dropped. */
export function splitImage(reference: string): { name: string; tag?: string } {
  const [plain = ""] = reference.split("@");
  const [, name = plain, tag] = /^(.*?)(?::([^:/]+))?$/.exec(plain) ?? [];
  return tag === undefined ? { name } : { name, tag };
}

export const knownImage = (reference: string): KnownImage | undefined => {
  const { name } = splitImage(reference);
  return KNOWN_IMAGES.find(({ image }) => image.test(name));
};
