import { createContext, useContext, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { Delete, Eye, EyeOff, LockKeyhole, X } from "lucide-react";
import { createIncomePrivacy, type PrivacyAction, type PrivacyState } from "../lib/incomePrivacy";
import "./IncomePrivacy.css";

type Store = ReturnType<typeof createIncomePrivacy>;
type PrivacyControls = Pick<PrivacyState, "enabled" | "locked" | "problem"> &
  Pick<Store, "requestUnlock" | "lock" | "isLocked" | "start"> & { requireUnlock(): boolean };

const PrivacyContext = createContext<PrivacyControls>({
  enabled: false, locked: false, problem: "", requestUnlock() {}, lock() {}, isLocked: () => false,
  requireUnlock: () => false, start() {},
});

export function useIncomePrivacy() {
  return useContext(PrivacyContext);
}

export function IncomePrivacyProvider({ scope, children }: { scope: string; children: ReactNode }) {
  const store = useMemo(() => createIncomePrivacy(scope), [scope]);
  const { enabled, locked, problem, prompt } = useSyncExternalStore(store.subscribe, store.snapshot, store.snapshot);
  const controls = useMemo(() => ({
    enabled, locked, problem, requestUnlock: store.requestUnlock,
    lock: store.lock, isLocked: store.isLocked, start: store.start,
    requireUnlock() {
      if (!store.isLocked()) return false;
      store.requestUnlock();
      return true;
    },
  }), [enabled, locked, problem, store]);

  useLayoutEffect(() => {
    // Redact the current page before it is suspended or cached by the browser.
    function conceal() { flushSync(store.lock); }
    function visibility() { if (document.hidden) conceal(); else store.refresh(); }
    function changed(event: StorageEvent) {
      if (event.key === store.key || event.key === null) store.refresh();
    }
    store.refresh();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", conceal);
    window.addEventListener("pageshow", store.refresh);
    window.addEventListener("focus", store.refresh);
    window.addEventListener("storage", changed);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", conceal);
      window.removeEventListener("pageshow", store.refresh);
      window.removeEventListener("focus", store.refresh);
      window.removeEventListener("storage", changed);
      store.lock();
    };
  }, [store]);

  return <PrivacyContext.Provider value={controls}>
    {children}
    {prompt && <PrivacyDialog key={scope} store={store} prompt={prompt} problem={problem} />}
  </PrivacyContext.Provider>;
}

export function IncomeEye({ allowSetup = false }: { allowSetup?: boolean }) {
  const { enabled, locked, requestUnlock, lock, start } = useIncomePrivacy();
  if (!enabled && !allowSetup) return null;
  const label = !enabled ? "设置收入隐私锁" : locked ? "查看收入" : "隐藏收入";
  const Icon = locked ? EyeOff : Eye;
  return <button type="button" className="income-eye" aria-label={label} title={label}
    aria-haspopup={!enabled || locked ? "dialog" : undefined}
    onClick={!enabled ? () => start("setup") : locked ? requestUnlock : lock}>
    <Icon size={18} aria-hidden="true" />
  </button>;
}

export function IncomePrivacySettings() {
  const { enabled, locked, problem, start } = useIncomePrivacy();
  const title = useId();
  return <section className="setting-card income-privacy-settings" aria-labelledby={title}>
    <div className="privacy-heading">
      <div className="setting-heading"><LockKeyhole aria-hidden="true" /><h2 id={title}>收入隐私锁</h2></div>
      {enabled ? <div className="privacy-status">{locked ? "已隐藏" : "已解锁"}<IncomeEye /></div> :
        <button className="button secondary small" type="button" onClick={() => start("setup")}>开启隐私锁</button>}
    </div>
    {problem ? <p role="alert">{problem}</p> : <>
      <p>开启后隐藏收入和结余。解锁满 60 秒或切到后台后自动隐藏。</p>
      {enabled && <div className="privacy-actions">
        <button className="button secondary small" type="button" onClick={() => start("change")}>更改密码</button>
        <button className="button ghost small" type="button" onClick={() => start("disable")}>关闭隐私锁</button>
      </div>}
      <details className="setting-details">
        <summary>保护范围</summary>
        <p>只影响当前浏览器中这本账的显示。其他设备和浏览器需单独设置，账本数据、导出文件和系统通知不受此锁保护。</p>
        <p>这是独立的 6 位密码，无法通过账户找回。更改或关闭需验证原密码。</p>
      </details>
    </>}
  </section>;
}

const titles: Record<PrivacyAction, string> = {
  setup: "设置收入隐私锁", unlock: "查看收入与结余", change: "更改隐私密码", disable: "关闭收入隐私锁",
};

function PrivacyDialog({ store, prompt, problem }: {
  store: Store; prompt: NonNullable<PrivacyState["prompt"]>; problem: string;
}) {
  const title = useId();
  const description = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const digits = useRef("");
  const [count, setCount] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const { action, step, busy, message, retryAt } = prompt;
  useLayoutEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => { digits.current = ""; node.close(); };
  }, []);
  useLayoutEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    function tick() {
      const remaining = Math.max(0, retryAt - Date.now());
      setSeconds(Math.ceil(remaining / 1000));
      if (remaining) timer = setTimeout(tick, Math.min(remaining, 1000));
    }
    tick();
    return () => clearTimeout(timer);
  }, [retryAt]);

  const hint = step === "new" ? "输入新的 6 位数字密码" : step === "confirm" ? "再次输入新密码"
    : action === "unlock" ? "输入 6 位隐私密码" : "输入原隐私密码";
  const error = seconds ? `连续输错 5 次，请在 ${seconds} 秒后重试。` : message;
  const disabled = busy || seconds > 0;

  function input(key: string) {
    if (disabled || problem || store.snapshot().prompt !== prompt) return;
    digits.current = key === "Backspace" ? digits.current.slice(0, -1) : digits.current + key;
    if (digits.current.length === 6) {
      const pin = digits.current;
      digits.current = "";
      void store.submit(pin);
    }
    setCount(digits.current.length);
  }

  return <dialog className="income-pin" ref={dialog} aria-labelledby={title} aria-describedby={description}
    onCancel={event => { event.preventDefault(); store.cancel(); }}
    onKeyDown={event => {
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "Backspace" || /^\d$/.test(event.key)) {
        event.preventDefault();
        if (!event.repeat) input(event.key);
      }
    }}>
    <div className="privacy-heading">
      <h2 id={title}>{titles[action]}</h2>
      <button className="button icon ghost" type="button" aria-label="取消" onClick={store.cancel}><X size={20} /></button>
    </div>
    {problem ? <p id={description} role="alert">{problem}</p> : <>
      <div className="pin-dots" role="status" aria-label={`已输入 ${count} 位`}>
        {Array.from({ length: 6 }, (_, i) => <i key={i} data-filled={busy || i < count} />)}
      </div>
      <p id={description} aria-live="polite" className={error && !count && !busy ? "pin-error" : ""}>
        {busy ? "正在验证…" : count ? hint : error || hint}
      </p>
      {action === "setup" && <p className="pin-note">仅限本浏览器的当前账本，密码无法找回。</p>}
      {action === "disable" && <p className="pin-note">验证通过后，收入和结余将直接显示。</p>}
      <div className="pin-keys">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"].map(digit =>
          <button type="button" key={digit} aria-disabled={disabled} onClick={() => input(digit)}>{digit}</button>)}
        <button type="button" aria-disabled={disabled} aria-label="退格" onClick={() => input("Backspace")}><Delete size={20} /></button>
      </div>
    </>}
  </dialog>;
}
