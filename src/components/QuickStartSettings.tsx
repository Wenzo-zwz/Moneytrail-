import { ChevronRight, MessageSquare, ScanText, Smartphone } from "lucide-react";

type Props = {
  onSmsAutomation?: () => void;
  onScreenshotSetup: () => void;
};

export default function QuickStartSettings({ onSmsAutomation, onScreenshotSetup }: Props) {
  return <section className="setting-card quick-start-card" aria-labelledby="quick-start-title">
    <div className="setting-heading"><Smartphone size={23} aria-hidden="true" /><h2 id="quick-start-title">快速上手</h2></div>
    <div className="quick-start-methods">
      <article className="quick-start-method" aria-labelledby="quick-start-screenshot-title">
        <ScanText size={20} aria-hidden="true" />
        <div><h3 id="quick-start-screenshot-title">截图记账</h3><p>轻点 iPhone 背面，识别付款详情</p></div>
        <button type="button" className="button ghost small" aria-label="设置截图记账" onClick={onScreenshotSetup}>设置 <ChevronRight size={15} aria-hidden="true" /></button>
      </article>
      <article className="quick-start-method" aria-labelledby="quick-start-sms-title">
        <MessageSquare size={20} aria-hidden="true" />
        <div><h3 id="quick-start-sms-title">短信自动记账</h3><p>{onSmsAutomation ? "用 iPhone 接收新银行收支短信" : "当前为本机模式，连接账户后可用"}</p></div>
        {onSmsAutomation && <button type="button" className="button ghost small" aria-label="开通短信自动记账" onClick={onSmsAutomation}>设置 <ChevronRight size={15} aria-hidden="true" /></button>}
      </article>
    </div>
    <details className="setting-details">
      <summary>添加到 iPhone 主屏幕</summary>
      <p>用 Safari 打开 MoneyTrail，点「分享 → 添加到主屏幕」。首次联网打开后可离线记账。</p>
    </details>
  </section>;
}
