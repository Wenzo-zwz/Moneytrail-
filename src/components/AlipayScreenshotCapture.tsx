import { useEffect, useId, useRef, useState } from "react";
import { ArrowRight, Check, FileText, ScanText } from "lucide-react";
import { formatMoney, type DraftTransaction } from "../lib/ledger";
import type { MerchantRule } from "../lib/merchantClassification";
import { parsePaymentScreenshot, type PaymentScreenshotCandidate } from "../lib/paymentScreenshot";
import { IncomeEye, useIncomePrivacy } from "./IncomePrivacy";

export type ScreenshotIncoming = { id: number; text: string; error?: string };

type Props = {
  incoming?: ScreenshotIncoming | null;
  rules?: MerchantRule[];
  rulesLoading?: boolean;
  onReview: (candidate: PaymentScreenshotCandidate, onSaved: (saved: SavedCapture) => void) => void;
  onSave: (candidate: PaymentScreenshotCandidate) => boolean;
  onConsumeIncoming: (id: number) => void;
};

const MAX_TEXT_LENGTH = 16_000;
const PARTIAL_KEY = "payment-screenshot-partial";
type PaymentSource = PaymentScreenshotCandidate["source"];
// The review editor can change a suggested expense into an income entry.
type SavedCapture = Pick<DraftTransaction, "kind" | "merchant" | "amountCents">;

function paymentSource(value: unknown): PaymentSource {
  return value === "alipay" || value === "wechat" ? value : "manual";
}

export default function AlipayScreenshotCapture({ incoming, rules = [], rulesLoading = false, onReview, onSave, onConsumeIncoming }: Props) {
  const privacy = useIncomePrivacy();
  const [text, setText] = useState("");
  const [result, setResult] = useState<ReturnType<typeof parsePaymentScreenshot> | null>(null);
  const [sourceChoices, setSourceChoices] = useState<Record<string, PaymentSource>>({});
  const [savedCaptures, setSavedCaptures] = useState<Record<string, SavedCapture>>({});
  const [notice, setNotice] = useState("");
  const [waiting, setWaiting] = useState<ScreenshotIncoming[]>([]);
  const [editorOpen, setEditorOpen] = useState(false);
  const textField = useRef<HTMLTextAreaElement>(null);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const lastIncomingId = useRef<number | null>(null);
  const id = useId();

  useEffect(() => {
    if (!incoming || lastIncomingId.current === incoming.id || rulesLoading) return;
    lastIncomingId.current = incoming.id;
    if (incoming.error) {
      setNotice(incoming.error);
      onConsumeIncoming(incoming.id);
      return;
    }
    if (!text.trim() && !result && waiting.length === 0) {
      setText(incoming.text);
      setResult(parsePaymentScreenshot(incoming.text, rules));
      setSourceChoices({});
      setSavedCaptures({});
      setNotice("");
      setEditorOpen(false);
      requestAnimationFrame(() => resultsHeading.current?.focus());
      onConsumeIncoming(incoming.id);
    } else {
      setWaiting(previous => [...previous, incoming]);
    }
  }, [incoming, rules, rulesLoading, text, result, waiting.length, onConsumeIncoming]);

  function useIncoming() {
    const next = waiting[0];
    if (!next || rulesLoading) return;
    setText(next.text);
    setResult(parsePaymentScreenshot(next.text, rules));
    setSourceChoices({});
    setSavedCaptures({});
    setNotice("已使用新截图文字。");
    setEditorOpen(false);
    requestAnimationFrame(() => resultsHeading.current?.focus());
    setWaiting(previous => previous.filter(item => item.id !== next.id));
    onConsumeIncoming(next.id);
  }

  function ignoreIncoming() {
    const next = waiting[0];
    if (!next) return;
    setWaiting(previous => previous.filter(item => item.id !== next.id));
    onConsumeIncoming(next.id);
  }

  function recognize() {
    if (rulesLoading || !text.trim()) return;
    setNotice("");
    setResult(parsePaymentScreenshot(text, rules));
    setSourceChoices({});
    setSavedCaptures({});
    setEditorOpen(false);
    requestAnimationFrame(() => resultsHeading.current?.focus());
  }

  function editText() {
    setEditorOpen(true);
    if (privacy.isLocked()) return privacy.requestUnlock();
    requestAnimationFrame(() => textField.current?.focus());
  }

  function markSaved(key: string, { kind, merchant, amountCents }: SavedCapture) {
    setSavedCaptures(previous => ({ ...previous, [key]: { kind, merchant, amountCents } }));
  }

  function savedCard(key: string) {
    const saved = savedCaptures[key];
    return <article className="screenshot-candidate" key={key}>
      <div className="screenshot-candidate-heading">
        {privacy.locked && saved.kind === "income"
          ? <><h4>收入已隐藏</h4><IncomeEye /></>
          : <><h4>{saved.merchant}</h4><strong>{formatMoney(saved.amountCents)}</strong></>}
      </div>
      <p className="screenshot-saved" role="status">已入账</p>
    </article>;
  }

  const partial = result?.partial;
  const hasCheckTextButton = result?.candidates.length === 0 && !savedCaptures[PARTIAL_KEY];

  return <div className="screenshot-capture">
    {!result && <div className="screenshot-capture-heading">
      <ScanText size={22} aria-hidden="true" />
      <h3>支付截图识别</h3>
    </div>}
    {waiting.length > 0 && <div className="notice warning screenshot-incoming" role="status">
      <div><strong>收到新的截图文字</strong><p>当前文字和识别结果已保留。使用新截图将替换这里的内容。{waiting.length > 1 && `还有 ${waiting.length - 1} 份等待处理。`}</p></div>
      <div className="screenshot-actions"><button type="button" className="button secondary small" disabled={rulesLoading} onClick={useIncoming}>使用新截图</button><button type="button" className="button ghost small" onClick={ignoreIncoming}>忽略新截图</button></div>
    </div>}
    {notice && <p className="notice screenshot-notice" role="status">{notice}</p>}
    {rulesLoading && <p className="help-text" role="status">正在读取个人商户规则，稍后显示识别结果…</p>}
    {result && <div className="screenshot-results" aria-labelledby={`${id}-results`}>
      <h3 ref={resultsHeading} id={`${id}-results`} tabIndex={-1}>截图识别结果</h3>
      {result.error && result.candidates.length > 0 && <p className="notice warning" role="alert">{result.error}</p>}
      {result.warnings.length > 0 && <div className="notice warning screenshot-review-warnings" role="status"><ul>{result.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></div>}
      {partial && result.candidates.length === 0 && (savedCaptures[PARTIAL_KEY] ? savedCard(PARTIAL_KEY) : <div className="screenshot-partial">
        <div className="screenshot-partial-heading"><h4>仅识别到金额</h4><strong>{formatMoney(partial.amountCents)}</strong></div>
        <p>尚未确认交易类型或付款完成状态。请确认这是已完成的消费支出，再补充商户和付款时间。</p>
        {result.error && <p role="alert">{result.error}</p>}
        <div className="screenshot-source-field">
          <label htmlFor={`${id}-partial-source`}>支付来源</label>
          <select id={`${id}-partial-source`} aria-label="支付来源：待确认金额"
            value={sourceChoices[PARTIAL_KEY] ?? paymentSource(partial.source)}
            onChange={event => setSourceChoices(previous => ({ ...previous, [PARTIAL_KEY]: paymentSource(event.target.value) }))}>
            <option value="alipay">支付宝</option>
            <option value="wechat">微信支付</option>
            <option value="manual">其他或未确认</option>
          </select>
        </div>
        <div className="screenshot-actions">
          <button type="button" className="button secondary" onClick={() => onReview({
            key: PARTIAL_KEY, kind: "expense", source: sourceChoices[PARTIAL_KEY] ?? paymentSource(partial.source),
            merchant: "", amountCents: partial.amountCents, category: "待分类",
          }, saved => markSaved(PARTIAL_KEY, saved))}>确认是支出并补全<ArrowRight size={17} /></button>
          <button type="button" className="button ghost small" onClick={editText}>检查识别文字</button>
        </div>
      </div>)}
      {result.candidates.length === 0 && !partial && <div className="screenshot-failure">
        <h4>暂未识别出可核对的账目</h4>
        <p role="alert">{result.error || "请检查付款详情是否完整，或展开识别文字进行补充。"}</p>
        <button type="button" className="button secondary small" onClick={editText}>检查识别文字</button>
      </div>}
      <div className="screenshot-candidates">{result.candidates.map((candidate, index) => {
        if (savedCaptures[candidate.key]) return savedCard(candidate.key);
        const complete = Boolean(candidate.merchant.trim() && candidate.date);
        const source = sourceChoices[candidate.key] ?? paymentSource(candidate.source);
        const draft = { ...candidate, source };
        return <article className="screenshot-candidate" key={candidate.key}>
          <div className="screenshot-candidate-heading">
            <h4 className={candidate.merchant.trim() ? undefined : "screenshot-missing"}>{candidate.merchant.trim() || "商户待填写"}</h4>
            <strong>{formatMoney(candidate.amountCents)}</strong>
          </div>
          <dl>
            <div><dt>交易时间</dt><dd className={candidate.date ? undefined : "screenshot-missing"}>{candidate.date ? candidate.date.replace("T", " ") : "需填写"}</dd></div>
            <div><dt>分类</dt><dd>{candidate.category}{candidate.subcategory && candidate.subcategory !== "未细分" && ` · ${candidate.subcategory}`}</dd></div>
          </dl>
          <div className="screenshot-source-field">
            <label htmlFor={`${id}-source-${index}`}>支付来源</label>
            <select id={`${id}-source-${index}`} aria-label={candidate.merchant.trim() ? `支付来源：${candidate.merchant}` : `支付来源：第 ${index + 1} 笔待核对账目`}
              value={source}
              onChange={event => setSourceChoices(previous => ({ ...previous, [candidate.key]: paymentSource(event.target.value) }))}>
              <option value="alipay">支付宝</option>
              <option value="wechat">微信支付</option>
              <option value="manual">其他或未确认</option>
            </select>
          </div>
          <div className="screenshot-actions">
            {complete && <button type="button" className="button primary" onClick={() => {
              if (onSave(draft)) markSaved(candidate.key, draft);
            }}><Check size={17} />确认保存</button>}
            <button type="button" className={`button ${complete ? "secondary small" : "primary"}`} onClick={() => onReview(draft, saved => markSaved(candidate.key, saved))}>
              {complete ? "修改信息" : "核对并记账"}{!complete && <ArrowRight size={17} />}
            </button>
          </div>
        </article>;
      })}</div>
    </div>}
    {!result && !text && !rulesLoading && <div className="screenshot-empty">
      <p>在付款详情页轻点手机背面两下，或粘贴付款详情中的文字开始识别。</p>
      <button type="button" className="button secondary small" onClick={editText}>粘贴付款详情文字</button>
    </div>}
    {/* OCR can include income and balances even when only a payment was recognized. */}
    {privacy.locked && text && !hasCheckTextButton &&
      <div className="form-actions screenshot-actions">
        <button type="button" className="button ghost small" onClick={editText}>解锁查看识别文字</button>
      </div>}
    {!privacy.locked && <details className="screenshot-text-editor" open={editorOpen} onToggle={event => setEditorOpen(event.currentTarget.open)}>
      <summary>查看或编辑识别文字</summary>
      <div className="form-field">
        <label htmlFor={`${id}-text`}>截图提取的文字</label>
        <textarea ref={textField} id={`${id}-text`} rows={6} maxLength={MAX_TEXT_LENGTH} value={text}
          placeholder="通过 iPhone 快捷指令接收截图文字，或在这里粘贴支付宝、微信支付及其他付款详情中的文字。"
          onPaste={event => {
            const pasted = event.clipboardData.getData("text");
            const target = event.currentTarget;
            if (text.length - (target.selectionEnd - target.selectionStart) + pasted.length > MAX_TEXT_LENGTH) {
              event.preventDefault();
              setNotice("截图文字过长，请只保留一张付款详情的文字后重试。当前内容已保留。");
            }
          }}
          onChange={event => {
            if (event.target.value.length > MAX_TEXT_LENGTH) {
              setNotice("截图文字过长，请只保留一张付款详情的文字后重试。");
              return;
            }
            setText(event.target.value); setResult(null); setSourceChoices({}); setSavedCaptures({}); setNotice("");
          }} />
        <p className="help-text">识别文字的排列可能与原页面不同。手机时钟、“昨天”等不作为交易日期；请核对原付款详情。</p>
      </div>
      <div className="form-actions screenshot-actions">
        <button type="button" className="button primary" disabled={!text.trim() || rulesLoading} onClick={recognize}><FileText size={17} />识别截图文字</button>
        <button type="button" className="button ghost" disabled={!text && !result} onClick={() => { setText(""); setResult(null); setSourceChoices({}); setSavedCaptures({}); setNotice(""); }}>清空截图文字</button>
      </div>
    </details>}
  </div>;
}
