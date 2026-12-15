import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createIncomePrivacy } from "./incomePrivacy";

const pin = "091825";
const otherPin = "723041";
let values: Map<string, string>;

beforeEach(() => {
  vi.useFakeTimers();
  // Exercise real Web Crypto with a small work factor for the retry loops.
  const derive = crypto.subtle.deriveBits.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, "deriveBits").mockImplementation((params, key, length) =>
    derive({ ...params as Pbkdf2Params, iterations: 5 }, key, length));
  values = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function enabled(scope = "local") {
  const store = createIncomePrivacy(scope);
  store.start("setup");
  await store.submit(pin);
  await store.submit(pin);
  expect(store.snapshot()).toMatchObject({ enabled: true, locked: true, prompt: null });
  return store;
}

it("requires a matching six-digit confirmation and stores only a unique salted verifier and retry state", async () => {
  const local = createIncomePrivacy("local");
  expect(local.isLocked()).toBe(false);
  local.start("setup");
  await local.submit("12345x");
  expect(local.snapshot().prompt?.step).toBe("new");
  await local.submit(pin);
  expect(local.snapshot().prompt?.step).toBe("confirm");
  await local.submit(otherPin);
  expect(local.snapshot().prompt?.step).toBe("new");
  expect(values.size).toBe(0);

  const a = await enabled("https://project.example|alice");
  const b = await enabled("https://project.example|bob");
  expect(crypto.subtle.deriveBits).toHaveBeenCalledWith(
    expect.objectContaining({ name: "PBKDF2", iterations: 600_000, hash: "SHA-256" }),
    expect.anything(), 256,
  );
  const rule = JSON.parse(values.get(a.key)!);
  expect(rule).toEqual({
    version: 1, failures: 0, retryAt: 0,
    salt: expect.stringMatching(/^[0-9a-f]{32}$/), verifier: expect.stringMatching(/^[0-9a-f]{64}$/),
  });
  expect(JSON.parse(values.get(b.key)!).verifier).not.toBe(rule.verifier);
  a.requestUnlock();
  await a.submit(pin);
  expect(a.isLocked()).toBe(false);
  expect(b.isLocked()).toBe(true);
  expect(local.isLocked()).toBe(false);
  expect(createIncomePrivacy("https://project.example|alice").isLocked()).toBe(true);
});

it("relocks at 60 seconds and guards an action synchronously even before a delayed timer fires", async () => {
  const store = await enabled();
  const notify = vi.fn();
  const unsubscribe = store.subscribe(notify);
  store.requestUnlock();
  await store.submit(pin);
  vi.advanceTimersByTime(59_999);
  expect(store.isLocked()).toBe(false);
  notify.mockClear();
  vi.advanceTimersByTime(1);
  expect(store.snapshot().locked).toBe(true);
  expect(notify).toHaveBeenCalledOnce();
  unsubscribe();

  store.requestUnlock();
  await store.submit(pin);
  vi.setSystemTime(Date.now() + 60_000);
  expect(store.isLocked()).toBe(true);
  store.refresh();
  expect(store.snapshot().locked).toBe(true);
});

it("persists failures and enforces a 30-second delay after five errors across all password actions", async () => {
  const store = await enabled();
  store.requestUnlock();
  for (let i = 0; i < 4; i++) await store.submit(otherPin);
  expect(store.snapshot().prompt?.message).toContain("密码错误");
  const reopened = createIncomePrivacy("local");
  reopened.start("disable");
  await reopened.submit(otherPin);
  expect(reopened.snapshot().prompt?.retryAt).toBe(Date.now() + 30_000);
  const retry = createIncomePrivacy("local");
  retry.requestUnlock();
  vi.advanceTimersByTime(29_999);
  await retry.submit(pin);
  expect(retry.isLocked()).toBe(true);
  vi.advanceTimersByTime(1);
  await retry.submit(pin);
  expect(retry.isLocked()).toBe(false);
  expect(JSON.parse(values.get(store.key)!)).toMatchObject({ retryAt: 0, failures: 0 });
});

it("requires the current PIN to change or disable protection and invalidates an old tab's access", async () => {
  const first = await enabled();
  first.requestUnlock();
  await first.submit(pin);
  const second = createIncomePrivacy("local");
  second.start("change");
  await second.submit(otherPin);
  expect(second.snapshot().prompt?.step).toBe("current");
  await second.submit(pin);
  await second.submit(otherPin);
  await second.submit(otherPin);
  expect(second.snapshot()).toMatchObject({ locked: true, prompt: null });
  expect(first.isLocked()).toBe(true);
  first.refresh();
  expect(first.snapshot().locked).toBe(true);
  second.start("disable");
  await second.submit(pin);
  expect(second.snapshot().enabled).toBe(true);
  await second.submit(otherPin);
  expect(values.size).toBe(0);
  first.refresh();
  expect(first.snapshot()).toMatchObject({ enabled: false, locked: false });
});

it("cannot complete a previously authorised PIN change after the time limit", async () => {
  const store = await enabled();
  const original = values.get(store.key);
  store.start("change");
  await store.submit(pin);
  await store.submit(otherPin);
  vi.setSystemTime(Date.now() + 60_001);
  await store.submit(otherPin);
  expect(store.snapshot()).toMatchObject({ locked: true, prompt: null });
  expect(values.get(store.key)).toBe(original);
});

it("discards in-flight verification after cancel, backgrounding or a changed setting", async () => {
  const store = await enabled();
  store.requestUnlock();
  const canceled = store.submit(pin);
  store.cancel();
  store.requestUnlock();
  await canceled;
  expect(store.snapshot()).toMatchObject({ locked: true, prompt: { busy: false } });

  const hidden = store.submit(pin);
  vi.stubGlobal("document", { hidden: true });
  await hidden;
  expect(store.snapshot()).toMatchObject({ locked: true, prompt: null });
  vi.stubGlobal("document", { hidden: false });
  store.start("disable");
  const stale = store.submit(pin);
  values.set(store.key, "corrupt");
  await stale;
  expect(values.get(store.key)).toBe("corrupt");
  expect(store.snapshot()).toMatchObject({ locked: true, prompt: null, problem: expect.stringContaining("损坏") });
});

it("keeps the lock on read, write and Web Crypto failures", async () => {
  const store = await enabled();
  const original = values.get(store.key);
  vi.stubGlobal("localStorage", {
    getItem: () => original,
    removeItem: () => { throw Error("unavailable"); },
  });
  store.start("disable");
  await store.submit(pin);
  expect(store.snapshot().prompt?.message).toContain("未完成");
  expect(store.isLocked()).toBe(true);
  vi.stubGlobal("crypto", undefined);
  expect(createIncomePrivacy("local").snapshot()).toMatchObject({ locked: true, problem: expect.stringContaining("安全连接") });
  vi.stubGlobal("localStorage", undefined);
  expect(createIncomePrivacy("local").snapshot()).toMatchObject({ locked: true, problem: expect.stringContaining("存储") });
});
