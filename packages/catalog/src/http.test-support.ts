import { request } from "node:http";

/** Send a request, a POST when there is a body, and parse the JSON answer. */
export function httpJson(
  url: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const method = body === undefined ? "GET" : "POST";
    const call = request(url, { method, headers, timeout: 10_000 }, (response) => {
      let text = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (text += chunk));
      response.on("error", reject);
      response.on("end", () => {
        try {
          resolve({
            status: response.statusCode ?? 0,
            body: text === "" ? undefined : JSON.parse(text),
          });
        } catch {
          reject(new Error(`${url} did not answer with JSON: ${text.slice(0, 200)}`));
        }
      });
    });
    call.on("error", reject);
    call.on("timeout", () => call.destroy(new Error(`${url} did not answer in time`)));
    call.end(body);
  });
}
