import { closeSharedDomWindow, setupDomTestEnv } from "../support/dom-env";
import assert from "node:assert/strict";
import test, { after } from "node:test";
import { mount } from "@vue/test-utils";
import type { PluginPackageSummary } from "../../shared/types";
import PluginPackageCard from "../../src/components/plugins/PluginPackageCard.vue";

after(closeSharedDomWindow);

test("插件中心：预装和导入包同样可确认卸载，开发链接只解除关联", async t => {
  const env = setupDomTestEnv();
  t.after(() => env.cleanup());
  for (const mode of ["builtin", "copy", "link"] as const) {
    const pkg: PluginPackageSummary = {
      id: "sample", name: "示例", title: "示例", description: "样本", version: "1.0.0",
      kind: "exporter", origin: mode === "builtin" ? "builtin" : "external", installMode: mode,
      enabled: true, permissions: [], grantedPermissions: [], iconUrl: "/api/plugins/sample/icon.svg",
    };
    const card = mount(PluginPackageCard, { props: {
      pkg, dirDraft: "", busy: false, errorText: "", savedHint: false, reloadedHint: false,
      confirmingRemove: false, canPickDirectory: false, canOpenDirectoryPath: false,
    }, global: { stubs: { UiAvatar: true } } });
    t.after(() => card.unmount());
    const button = (name: string) => {
      const found = card.findAll("button").find(b => b.text() === name);
      assert.ok(found, `${mode}: ${name}`);
      return found;
    };
    await button(mode === "link" ? "解除开发链接" : "卸载插件").trigger("click");
    assert.equal(card.emitted("requestRemove")?.length, 1);
    assert.equal(card.emitted("confirmRemove"), undefined);
    await card.setProps({ confirmingRemove: true });
    await button("取消").trigger("click");
    assert.equal(card.emitted("cancelRemove")?.length, 1);
    assert.equal(card.emitted("confirmRemove"), undefined);
    await button(mode === "link" ? "确认解除链接" : "确认卸载").trigger("click");
    assert.equal(card.emitted("confirmRemove")?.length, 1);
  }
});
