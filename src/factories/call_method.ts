import type {
  ApiMethods,
  ApiResponse,
  BotMethodKeys,
  Opts,
  TelegramAPI,
  TgtbConfig,
} from "../types/interface.ts";

const INITIAL_DELAY_MS = 100;
const MAX_DELAY_MS = 10_000;
/** Longer 429 waits are returned to the caller instead of blocking the call */
const MAX_RETRY_AFTER_S = 60;

/**
 * @ignore
 * @internal
 */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve();
    }, ms);
    const abort = () => {
      clearTimeout(timer);
      reject(signal?.reason);
    };
    signal?.addEventListener("abort", abort, { once: true });
  });
}

/**
 * Build a function to call a method
 *
 * @ignore
 * @internal
 * @param bot_token - Telegram bot token
 * @param config - tgtb options
 * @returns a function to call a method
 */
export function buildCallMethod(
  bot_token: string,
  config: Required<TgtbConfig>,
) {
  const { fetch_fn, max_retries } = config;
  return async <M extends BotMethodKeys<F>, F = unknown>(
    method: M,
    params?: Opts<F>[M],
    signal?: AbortSignal,
  ): Promise<ApiResponse<ReturnType<ApiMethods<F>[M]>>> => {
    const url = `${config.base_url}${bot_token}${config.use_test_mode ? "/test/" : "/"}${method}`;
    const entries = Object.entries(params ?? {}).filter(([, value]) => value != null);
    const attachments: Array<[string, Blob]> = [];
    const fields: Array<[string, string | Blob]> = [];
    let hasFiles = false;

    for (const [key, value] of entries) {
      if (value instanceof Blob) {
        hasFiles = true;
        fields.push([key, value]);
      } else if (typeof value === "object") {
        const json = JSON.stringify(value, (_key, item: unknown) => {
          if (!(item instanceof Blob)) return item;
          hasFiles = true;
          const name = `tgtb_${crypto.randomUUID().replaceAll("-", "")}`;
          attachments.push([name, item]);
          return `attach://${name}`;
        });
        fields.push([key, json]);
      } else {
        fields.push([key, String(value)]);
      }
    }

    let body: string | FormData;
    let headers: Record<string, string> | undefined;
    if (hasFiles) {
      body = new FormData();
      for (const [key, value] of [...fields, ...attachments]) body.append(key, value);
    } else {
      body = JSON.stringify(Object.fromEntries(entries));
      headers = { "Content-Type": "application/json" };
    }
    // 429 means the request was not executed, so it is retried for any method
    const max_unknown_retries = /^get/i.test(method) ? max_retries : 0;

    let delay = INITIAL_DELAY_MS;
    const backoff = () => {
      const wait = delay;
      delay = Math.min(MAX_DELAY_MS, delay * 2);
      return sleep(wait, signal);
    };

    let attempt = 0;
    while (true) {
      signal?.throwIfAborted();
      const current_attempt = attempt++;
      const can_retry_unknown = current_attempt < max_unknown_retries;

      let response: Response;
      try {
        response = await fetch_fn(url, {
          method: "POST",
          headers,
          body,
          ...(signal && { signal }),
        });
      } catch (error) {
        if (signal?.aborted || !can_retry_unknown) throw error;
        await backoff();
        continue;
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch (error) {
        if (signal?.aborted) throw error;
      }

      if (payload === null || typeof payload !== "object" || Array.isArray(payload) ||
          !("ok" in payload) ||
          (payload.ok === true ? !("result" in payload) :
            payload.ok !== false || !("error_code" in payload) ||
            typeof payload.error_code !== "number" || !Number.isInteger(payload.error_code) ||
            !("description" in payload) || typeof payload.description !== "string")) {
        if (!can_retry_unknown) {
          throw new Error(
            `tgtb: malformed response for ${method} (HTTP ${response.status})`,
          );
        }
        await backoff();
        continue;
      }

      const result = payload as ApiResponse<ReturnType<ApiMethods<F>[M]>>;
      if (result.ok) return result;

      if (result.error_code === 429) {
        // retry_after description fallback
        const retry_after = result.parameters?.retry_after ??
          Number(/retry after (\d+)/i.exec(result.description)?.[1] ?? 0);

        if (current_attempt >= max_retries || retry_after > MAX_RETRY_AFTER_S) {
          return result;
        }

        if (retry_after > 0) await sleep(retry_after * 1000, signal);
        else await backoff();
        continue;
      }

      // 5xx transient, 4xx terminal
      if (result.error_code >= 500 && can_retry_unknown) {
        await backoff();
        continue;
      }

      return result;
    }
  };
}

/**
 * Build a proxy to call Telegram API methods
 *
 * @ignore
 * @internal
 * @param bot_token - Telegram bot token
 * @param config - tgtb options
 * @returns Proxy object to call Telegram API methods
 */
export default function buildAPICaller<F>(
  bot_token: string,
  config: Required<TgtbConfig>,
): TelegramAPI<F> {
  const callMethod = buildCallMethod(bot_token, config);

  return new Proxy({}, {
    get(_, method) {
      // `then` would make the client a thenable that hangs `await`
      if (typeof method !== "string" || method === "then") return undefined;

      const methodFn = (params?: Opts<F>[keyof ApiMethods<F>]) =>
        callMethod(method as BotMethodKeys<F>, params);

      return Object.defineProperty(methodFn, "url", {
        get: () => `${config.base_url}${bot_token}${config.use_test_mode ? "/test/" : "/"}${method}`,
      });
    },
  }) as TelegramAPI<F>;
}
