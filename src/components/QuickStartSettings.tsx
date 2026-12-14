import { ChevronRight, MessageSquare, ScanText, Smartphone, type LucideIcon } from "lucide-react";
import "./QuickStartSettings.css";

type Props = {
  onSmsAutomation?: () => void;
  onScreenshotSetup: () => void;
};

function SetupRow({ id, Icon, title, hint, label, onClick }: {
  id: string;
  Icon: LucideIcon;
  title: string;
  hint: string;
  label: string;
  onClick?: () => void;
}) {
  return <article className="quick-start-method" aria-labelledby={id}>
    <Icon size={20} aria-hidden="true" />
    <div>
      <h3 id={id}>{title}</h3>
      <p id={`${id}-hint`}>{hint}</p>
    </div>
    {onClick && <button type="button" aria-label={label} aria-describedby={`${id}-hint`} onClick={onClick}>
      <ChevronRight size={17} aria-hidden="true" />
    </button>}
  </article>;
}

export default function QuickStartSettings({ onSmsAutomation, onScreenshotSetup }: Props) {
  return <section className="setting-card quick-start-card" aria-labelledby="quick-start-title">
    <div className="setting-heading"><Smartphone size={23} aria-hidden="true" /><h2 id="quick-start-title">快速上手</h2></div>
    <div className="quick-start-methods">
      <SetupRow id="quick-start-screenshot-title" Icon={ScanText} title="截图记账"
        hint="轻点背面，识别付款截图" label="设置截图记账" onClick={onScreenshotSetup} />
      <SetupRow id="quick-start-sms-title" Icon={MessageSquare} title="短信自动记账"
        hint={onSmsAutomation ? "用 iPhone 接收银行收支短信" : "当前为本机模式，连接账户后可用"}
        label="开通短信自动记账" onClick={onSmsAutomation} />
    </div>
    <details className="setting-details">
      <summary>添加到 iPhone 主屏幕<ChevronRight size={17} aria-hidden="true" /></summary>
      <p>用 Safari 打开 MoneyTrail，点「分享 → 添加到主屏幕」。首次联网打开后可离线记账。</p>
    </details>
  </section>;
}
