import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitepress";

const docs = fileURLToPath(new URL("../", import.meta.url));
/** `owner/name`, set by GitHub Actions. */
const repository = process.env.GITHUB_REPOSITORY;
const OUTSIDE = /^(?:\.\/)?(?:\.\.\/)+((?:packages|examples|specs|templates)\/.*|SMOKE(?:\.md)?)$/;

const assets = readdirSync(`${docs}assets`)
  .filter((file) => file !== "index.md")
  .map((file) => ({
    text: /^# (.*)/.exec(readFileSync(`${docs}assets/${file}`, "utf8"))?.[1] ?? file,
    link: `/assets/${file.replace(/\.md$/, "")}`,
  }));

export default defineConfig({
  title: "lamctl",
  description: "Everything your project needs, on your own computer",
  base: process.env.DOCS_BASE ?? "/",
  // public/index.html introduces lamctl and is the start of the site; the documentation begins at /docs.
  rewrites: { "README.md": "docs.md" },
  locales: { root: { label: "English", lang: "en", link: "/docs" } },
  cleanUrls: true,
  // Links to files of the repository, for people who read the docs there.
  ignoreDeadLinks: [OUTSIDE],
  markdown: {
    config: (markdown) => {
      // Vue would take {{…}} for one of its own expressions.
      const { text } = markdown.renderer.rules;
      markdown.renderer.rules.text = (...args) => text!(...args).replaceAll("{{", "&#123;&#123;");
      markdown.core.ruler.push("lam", ({ tokens }) => {
        for (const token of tokens.flatMap(({ children }) => children ?? [])) {
          if (token.type === "code_inline") token.attrSet("v-pre", "");
          const [, path] = OUTSIDE.exec(token.attrGet("href") ?? "") ?? [];
          if (path && repository)
            token.attrSet("href", `https://github.com/${repository}/blob/main/${path}`);
        }
      });
    },
  },
  themeConfig: {
    search: { provider: "local" },
    nav: [
      // Outside the documentation, so the browser has to load it.
      { text: "What is lamctl?", link: "/", target: "_self" },
      { text: "Getting started", link: "/getting-started" },
      { text: "Commands", link: "/cli" },
      { text: "Assets", link: "/assets/" },
    ],
    sidebar: [
      {
        text: "Start here",
        items: [
          { text: "Getting started", link: "/getting-started" },
          { text: "Concepts", link: "/concepts" },
          { text: "Troubleshooting", link: "/troubleshooting" },
          { text: "Windows", link: "/windows" },
        ],
      },
      {
        text: "Guides",
        items: [
          { text: "Spring Boot", link: "/spring-boot" },
          { text: "Mocking APIs", link: "/mocks" },
          { text: "Working offline", link: "/offline" },
          { text: "Azure locally", link: "/azure" },
          { text: "Writing assets", link: "/custom-assets" },
        ],
      },
      {
        text: "Reference",
        items: [
          { text: "Command line", link: "/cli" },
          { text: "All commands", link: "/reference/commands" },
          { text: "File formats", link: "/files" },
          { text: "lam.yaml", link: "/reference/lam-yaml" },
          { text: "Asset manifest", link: "/reference/asset-manifest" },
          { text: "Error codes", link: "/errors" },
        ],
      },
      {
        text: "The project",
        items: [
          { text: "Where lamctl runs", link: "/support-matrix" },
          { text: "Roadmap", link: "/roadmap" },
          { text: "Release checklist", link: "/release-checklist" },
        ],
      },
      { text: "Assets", collapsed: true, items: assets },
    ],
  },
});
