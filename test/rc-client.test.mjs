import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";

const manifest = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("RC web profile loads the shared sidebar, locale and session services before Code Nav", () => {
  const sidebar = "dsh-better-sidebar";
  assert.equal(manifest.peerDependencies?.[sidebar], ">=0.36.0");
  assert.equal(manifest.dependencies?.[sidebar], undefined);
  for (const id of [sidebar, "@deepseek-ai/dsh-client-locale", "@deepseek-ai/dsh-api-session-controller"]) {
    assert.ok(manifest.dsh.client.inject.includes(id), id);
  }
});

test("the built client registers and disposes a single sidebar file viewer", () => {
  let registration;
  runInNewContext(readFileSync(new URL("../lib/client.js", import.meta.url), "utf8"), {
    window: { __ModuleLoader__: { load(entry) { registration = entry; } } },
  });
  assert.equal(registration.id, manifest.name);
  const plugin = registration.factory(name => name === "react" ? { memo: component => component } : {});
  const effects = [];
  const viewers = new Set();
  const ctx = {
    effect(fn) { effects.push(fn()); },
    locale: { register: () => () => {} },
    get: name => name === "inputTriggers" ? { registerSource: () => () => {} } : undefined,
    sessions: {},
    betterSidebar: { registerFileViewer(viewer) {
      viewers.add(viewer);
      return () => viewers.delete(viewer);
    } },
  };
  for (const service of ["betterSidebar", "locale", "sessions"]) assert.ok(plugin.inject.includes(service), service);
  plugin.apply(ctx);
  assert.equal(viewers.size, 1);
  const [viewer] = viewers;
  assert.equal(viewer.id, "dsh-code-nav:outline");
  assert.equal(viewer.fetchStrategy, "fsRead");
  assert.ok(viewer.exts.includes("py"));
  for (const dispose of effects.reverse()) dispose?.();
  assert.equal(viewers.size, 0);
});
