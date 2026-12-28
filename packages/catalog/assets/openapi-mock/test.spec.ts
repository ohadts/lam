import { expect } from "vitest";
import { describeAsset } from "../../src/conformance.test-support.js";
import { httpJson } from "../../src/http.test-support.js";

const PETSTORE = `openapi: 3.0.3
info: { title: Petstore, version: 1.0.0 }
paths:
  /pets:
    get:
      parameters:
        - { name: limit, in: query, schema: { type: integer, maximum: 100 } }
      responses:
        "200":
          description: All pets
          content:
            application/json:
              schema: { type: array, items: { $ref: "./schemas/pet.yaml#/Pet" } }
              example: [{ id: 1, name: Rex }]
`;
const PET = `Pet:
  type: object
  required: [id, name]
  properties:
    id: { type: integer }
    name: { type: string }
`;

describeAsset(import.meta.url, {
  required: {
    params: { spec: "./api/petstore.yaml" },
    files: { "api/petstore.yaml": PETSTORE, "api/schemas/pet.yaml": PET },
  },
  seed: { inapplicable: "it answers from the description" },
  data: { inapplicable: "it remembers nothing" },
  async use({ outputs }) {
    const { status, body } = await httpJson(`${outputs.baseUrl}/pets`);
    expect({ status, body }).toEqual({ status: 200, body: [{ id: 1, name: "Rex" }] });
  },
  checks: {
    "AC-07.13: a request outside the description is refused": async ({ outputs }) => {
      expect((await httpJson(`${outputs.baseUrl}/pets?limit=many`)).status).toBe(422);
      expect((await httpJson(`${outputs.baseUrl}/cats`)).status).toBe(404);
    },
  },
});
