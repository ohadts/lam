import { describe, expect, it } from "vitest";
import { dataScope } from "../index.js";
import { renderTemplate } from "./render.js";

const scope = dataScope(
  {
    params: {
      list: ["a", "b", "c"],
      users: [{ name: "ann", key: "k1" }],
      on: true,
      off: false,
      none: null,
      mode: "aof",
      text: "x{{params.mode}}y",
      html: `<a href="x">&</a>`,
      secret: "hunter2",
    },
  },
  ([, name, , field]) => name === "secret" || (name === "users" && field === "key"),
);
const render = (text: string) => renderTemplate(text, scope).value;

describe("AC-02.20: file templates", () => {
  it.each([
    ["{{#each params.list}}{{this}}{{#unless @last}},{{/unless}}{{/each}}", "a,b,c"],
    ["{{#each params.list as |item i|}}{{i}}{{item}}{{/each}}", "0a1b2c"],
    ["{{#each params.users}}{{name}}{{../params.mode}}{{@root.params.mode}}{{/each}}", "annaofaof"],
    ["{{#if params.on}}1{{else}}2{{/if}}{{#if params.off}}1{{else}}2{{/if}}", "12"],
    ["{{#if params.none}}1{{else if (eq params.mode 'aof')}}2{{/if}}", "2"],
    ["{{#unless params.off}}x{{/unless}}", "x"],
    ["{{json params.list}} {{eq params.mode 'rdb'}}", '["a","b","c"] false'],
    ["{{#each params.none}}x{{else}}empty{{/each}}", "empty"],
    ["{{! comment }}ok", "ok"],
  ])("supports the whitelisted helpers: %s", (template, expected) => {
    expect(render(template)).toBe(expected);
  });

  it("evaluates ${} first, also inside a Handlebars expression", () => {
    expect(render("${params.mode | upper}-{{#if (eq '${params.mode}' 'aof')}}y{{/if}}")).toBe(
      "AOF-y",
    );
  });

  it("keeps escaped braces for templates of the software itself", () => {
    expect(render('{"id": "\\{{request.path.[1]}}", "raw": "$${kept}"}')).toBe(
      '{"id": "{{request.path.[1]}}", "raw": "${kept}"}',
    );
  });

  it("never treats a value as template code and does not escape HTML", () => {
    expect(render("${params.text}|{{params.text}}")).toBe("x{{params.mode}}y|x{{params.mode}}y");
    expect(render("${params.html}{{params.html}}")).toBe(`<a href="x">&</a>`.repeat(2));
  });

  it.each([
    ["{{params.missing}}", /params\.missing.*does not exist/],
    ["{{#if params.missing}}{{/if}}", /does not exist/],
    ["{{params.none}}", /has no value/],
    ["{{params.list}}", /use \{\{json/],
    ["{{missing}}", /does not exist/],
    ["{{#with params}}{{/with}}", /not a helper/],
    ["{{lookup params 'mode'}}", /not a helper/],
    ["{{> partial}}", /not supported/],
    ["{{#each params.list}}{{this.constructor}}{{/each}}", /does not exist/],
    ["a\n{{#if params.on}}", /malformed near line 2/],
  ])("rejects %s", (template, message) => {
    expect(() => renderTemplate(template, scope)).toThrow(message);
    expect(() => renderTemplate(template, scope)).toThrow(
      expect.objectContaining({ code: "LAM_E_TEMPLATE_INVALID" }) as Error,
    );
  });

  it("AC-02.19: knows which output contains a secret and never quotes it in errors", () => {
    expect(renderTemplate("{{params.mode}}", scope).secret).toBe(false);
    expect(renderTemplate("{{params.secret}}", scope).secret).toBe(true);
    expect(renderTemplate("${params.secret}", scope).secret).toBe(true);
    expect(renderTemplate("{{#if params.secret}}on{{/if}}", scope).secret).toBe(true);
    expect(renderTemplate("{{#each params.users}}{{name}}{{/each}}", scope).secret).toBe(false);
    expect(renderTemplate("{{#each params.users}}{{key}}{{/each}}", scope).secret).toBe(true);
    let message = "";
    try {
      renderTemplate("{{#if '${params.secret}'}}\n{{/each}}", scope);
    } catch (error) {
      message = String(error);
    }
    expect(message).toContain("malformed");
    expect(message).not.toContain("hunter2");
  });
});
