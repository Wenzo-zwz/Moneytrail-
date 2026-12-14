import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { appUpdater } from "../lib/appUpdate";
import AppUpdateSettings from "./AppUpdateSettings";

afterEach(() => { vi.restoreAllMocks(); });

it("shows the installed build separately from online update status", () => {
  const getState = vi.spyOn(appUpdater, "getState");
  getState.mockReturnValue({ phase: "idle", version: 0, available: false, message: "可主动检查网页新版本。" });
  const idle = renderToStaticMarkup(<AppUpdateSettings />);
  expect(idle).toContain("当前版本 <code>开发版</code>");
  expect(idle).toContain("检查更新");
  expect(idle).not.toContain("可主动检查网页新版本。");

  getState.mockReturnValue({ phase: "error", version: 3, available: true, message: "当前离线" });
  const offline = renderToStaticMarkup(<AppUpdateSettings />);
  expect(offline).toContain("当前版本 <code>开发版</code>");
  expect(offline).toContain('role="alert">当前离线');
  expect(offline).toContain("更新并重新打开");
});
