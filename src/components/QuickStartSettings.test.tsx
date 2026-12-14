import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import QuickStartSettings from "./QuickStartSettings";

describe("quick start setup entries", () => {
  const onScreenshotSetup = vi.fn();

  it("offers setup for both methods without repeating their install guides", () => {
    const markup = renderToStaticMarkup(createElement(QuickStartSettings, { onScreenshotSetup, onSmsAutomation: vi.fn() }));
    expect(markup).toContain('aria-label="设置截图记账"');
    expect(markup).toContain('aria-label="开通短信自动记账"');
    expect(markup).toContain('aria-describedby="quick-start-screenshot-title-hint"');
    expect(markup).toContain('aria-describedby="quick-start-sms-title-hint"');
    expect(markup).toContain('id="quick-start-sms-title-hint">用 iPhone 接收银行收支短信');
    expect(markup).toContain("添加到 iPhone 主屏幕");
    expect(markup).not.toMatch(/令牌|签名|icloud\.com|收支新版共享安装链接/);
  });

  it("explains why SMS setup requires an account in local mode", () => {
    const markup = renderToStaticMarkup(createElement(QuickStartSettings, { onScreenshotSetup }));
    expect(markup).toContain("当前为本机模式，连接账户后可用");
    expect(markup).toContain('aria-label="设置截图记账"');
    expect(markup).not.toContain('aria-label="开通短信自动记账"');
  });
});
