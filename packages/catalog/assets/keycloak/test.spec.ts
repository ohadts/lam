import { expect } from "vitest";
import { type Started, describeAsset } from "../../src/conformance.test-support.js";
import { httpJson } from "../../src/http.test-support.js";

const REALM = {
  realm: "shop",
  enabled: true,
  sslRequired: "none",
  clients: [{ clientId: "web", publicClient: true, directAccessGrantsEnabled: true }],
};

/** Sign in as the administrator and return what the admin API needs. */
async function signIn({ outputs }: Started): Promise<{ api: string; authorization: string }> {
  const { adminUser, adminPassword, host, port } = outputs;
  const base = `http://${host}:${port}`;
  const { status, body } = await httpJson(
    `${base}/realms/master/protocol/openid-connect/token`,
    { "content-type": "application/x-www-form-urlencoded" },
    new URLSearchParams({
      grant_type: "password",
      client_id: "admin-cli",
      username: adminUser!,
      password: adminPassword!,
    }).toString(),
  );
  expect(status).toBe(200);
  const { access_token } = body as { access_token: string };
  return { api: `${base}/admin/realms/shop/users`, authorization: `Bearer ${access_token}` };
}

async function expectUser(started: Started): Promise<void> {
  const { api, authorization } = await signIn(started);
  const { body } = await httpJson(`${api}?username=ann`, { authorization });
  expect(body).toMatchObject([{ username: "ann" }]);
}

describeAsset(import.meta.url, {
  params: { adminPassword: "p@ss w&rd", realmImport: "config/realm.json", realm: "shop" },
  files: { "config/realm.json": JSON.stringify(REALM) },
  readyWithinMs: 180_000,
  async use(started) {
    const { issuerUrl, jwksUrl } = started.outputs;
    const discovery = await httpJson(`${issuerUrl}/.well-known/openid-configuration`);
    expect(discovery.body).toMatchObject({ issuer: issuerUrl, jwks_uri: jwksUrl });
    expect((await httpJson(jwksUrl!)).status).toBe(200);

    const { api, authorization } = await signIn(started);
    const created = await httpJson(
      api,
      { authorization, "content-type": "application/json" },
      JSON.stringify({ username: "ann", enabled: true }),
    );
    expect(created.status).toBe(201);
    await expectUser(started);
  },
  seed: { inapplicable: "a realm is imported through the parameter realmImport" },
  data: {
    persists: expectUser,
    async destroy(started) {
      const { api, authorization } = await signIn(started);
      const { body } = await httpJson(`${api}?username=ann`, { authorization });
      const [{ id }] = body as [{ id: string }];
      const { status } = await httpJson(`${api}/${id}`, { authorization }, undefined, "DELETE");
      expect(status).toBe(204);
    },
  },
});
