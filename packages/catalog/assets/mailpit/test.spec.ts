import { createTransport } from "nodemailer";
import { expect } from "vitest";
import { describeAsset } from "../../src/conformance.test-support.js";
import { httpJson } from "../../src/http.test-support.js";

describeAsset(import.meta.url, {
  seed: { inapplicable: "it only shows the mail the application sends" },
  data: { inapplicable: "it keeps mail in memory" },
  async use({ outputs }) {
    const transport = createTransport({
      host: outputs.smtpHost,
      port: Number(outputs.smtpPort),
      auth: { user: "any", pass: "thing" },
    });
    await transport.sendMail({
      from: "shop@example.com",
      to: "ann@example.com",
      subject: "Your order",
      text: "It is on its way.",
    });
    const { status, body } = await httpJson(`${outputs.uiUrl}/api/v1/messages`);
    expect(status).toBe(200);
    expect(body).toMatchObject({ messages: [{ Subject: "Your order" }] });
  },
});
