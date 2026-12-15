// An on-screen privacy control, scoped to one local or signed-in ledger.
// Only the salted PIN verifier and retry state persist, never an unlocked session.
const ITERATIONS = 600_000;
const UNLOCK_MS = 60_000;
const MAX_ATTEMPTS = 5;
const RETRY_MS = 30_000;

type Rule = { version: 1; salt: string; verifier: string; failures: number; retryAt: number };
export type PrivacyAction = "setup" | "unlock" | "change" | "disable";
type Step = "current" | "new" | "confirm";
type Prompt = { action: PrivacyAction; step: Step; busy: boolean; message: string; retryAt: number };
export type PrivacyState = { enabled: boolean; locked: boolean; problem: string; prompt: Prompt | null };

function read(key: string) {
  try { return globalThis.localStorage.getItem(key); }
  catch { return undefined; }
}

function decode(raw: string | null | undefined): Rule | null {
  if (!raw || raw.length > 512) return null;
  try {
    const value = JSON.parse(raw);
    if (value?.version === 1
      && typeof value.salt === "string" && /^[0-9a-f]{32}$/.test(value.salt)
      && typeof value.verifier === "string" && /^[0-9a-f]{64}$/.test(value.verifier)
      && Number.isInteger(value.failures) && value.failures >= 0 && value.failures < MAX_ATTEMPTS
      && Number.isSafeInteger(value.retryAt) && value.retryAt >= 0) return value;
  } catch { /* A damaged setting must not silently disable the lock. */ }
  return null;
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, "0")).join("");
}

async function derive(pin: string, salt: string) {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", encoder.encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({
    name: "PBKDF2", salt: encoder.encode(salt), iterations: ITERATIONS, hash: "SHA-256",
  }, key, 256);
  return hex(new Uint8Array(bits));
}

function initialState(raw: string | null | undefined): PrivacyState {
  const problem = raw === undefined ? "无法读取隐私设置，请检查浏览器存储权限后重试。"
    : raw !== null && !decode(raw) ? "隐私设置已损坏，收入保持隐藏。请保留本机账本并联系支持。"
    : !globalThis.crypto?.subtle ? "请在支持安全连接的浏览器中打开账本。" : "";
  return { enabled: raw !== null, locked: raw !== null, problem, prompt: null };
}

export function createIncomePrivacy(scope: string) {
  const key = "moneytrail:income-privacy:v1:" + encodeURIComponent(scope);
  let raw = read(key);
  let state = initialState(raw);
  const listeners = new Set<() => void>();
  let confirmation = "";
  let deadline = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function update(patch: Partial<PrivacyState>) {
    state = { ...state, ...patch };
    listeners.forEach(listener => listener());
  }

  function lock() {
    clearTimeout(timer);
    deadline = 0;
    confirmation = "";
    raw = read(key);
    update(initialState(raw));
  }

  // A change of PIN is authorised for one minute too. Keep this deadline
  // active even if income is hidden while the new PIN is being confirmed.
  function stale() {
    return raw !== read(key) || (deadline > 0 && Date.now() >= deadline)
      || ((state.enabled || state.prompt !== null) && Boolean(globalThis.document?.hidden));
  }

  function isLocked() {
    // Synchronous recheck for exports and other handlers, including after a
    // suspended tab resumes before timer or storage events have run.
    return state.locked || stale();
  }

  function start(action: PrivacyAction) {
    if (stale()) lock();
    if (state.prompt || globalThis.document?.hidden) return;
    if (action === "setup" ? state.enabled : !state.enabled) return;
    if (action === "unlock" && !state.locked) return;
    update({ prompt: {
      action, step: action === "setup" ? "new" : "current", busy: false, message: "",
      retryAt: decode(raw)?.retryAt ?? 0,
    } });
  }

  function write(rule: Rule | null) {
    const next = rule === null ? null : JSON.stringify(rule);
    if (next === raw) return;
    if (next === null) globalThis.localStorage.removeItem(key);
    else globalThis.localStorage.setItem(key, next);
    if (read(key) !== next) throw new Error("Privacy setting unavailable");
    raw = next;
  }

  async function submit(pin: string) {
    const prompt = state.prompt;
    if (!prompt || prompt.busy || prompt.retryAt > Date.now() || state.problem || !/^\d{6}$/.test(pin)) return;
    if (stale()) return lock();
    if (prompt.step === "new") {
      confirmation = pin;
      update({ prompt: { ...prompt, step: "confirm", message: "" } });
      return;
    }
    if (prompt.step === "confirm" && confirmation !== pin) {
      confirmation = "";
      update({ prompt: { ...prompt, step: "new", message: "两次密码不一致，请重新设置。" } });
      return;
    }
    confirmation = "";
    const pending = { ...prompt, busy: true, message: "" };
    update({ prompt: pending });
    const rule = decode(raw);
    const creating = prompt.step === "confirm";
    try {
      const salt = creating ? hex(crypto.getRandomValues(new Uint8Array(16))) : rule!.salt;
      const verifier = await derive(pin, salt);
      // Cancellation, account changes, backgrounding and a newer prompt all
      // invalidate this exact operation while Web Crypto is running.
      if (state.prompt !== pending) return;
      if (stale()) return lock();
      if (creating) {
        write({ version: 1, salt, verifier, failures: 0, retryAt: 0 });
        return lock();
      }
      if (!rule) return lock();
      if (rule.verifier !== verifier) {
        const pause = rule.failures + 1 >= MAX_ATTEMPTS;
        const retryAt = pause ? Date.now() + RETRY_MS : 0;
        write({ ...rule, failures: pause ? 0 : rule.failures + 1, retryAt });
        update({ prompt: { ...prompt, retryAt, message: pause ? "" : "密码错误，请重试。" } });
        return;
      }
      if (prompt.action === "disable") {
        write(null);
        return lock();
      }
      write({ ...rule, failures: 0, retryAt: 0 });
      clearTimeout(timer);
      deadline = Date.now() + UNLOCK_MS;
      timer = setTimeout(lock, UNLOCK_MS);
      if (prompt.action === "change") {
        update({ locked: true, prompt: { ...prompt, step: "new", message: "", retryAt: 0 } });
      } else {
        update({ locked: false, prompt: null });
      }
    } catch {
      if (state.prompt !== pending) return;
      if (raw !== read(key)) return lock();
      update({ prompt: { ...prompt, step: creating ? "new" : "current", message: "操作未完成，请检查本机存储权限后重试。" } });
    }
  }

  return {
    key,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    snapshot: () => state,
    lock, isLocked, start, submit,
    requestUnlock: () => start("unlock"),
    cancel() {
      if (state.locked && deadline) return lock();
      confirmation = "";
      update({ prompt: null });
    },
    refresh() { if (stale()) lock(); },
  };
}
