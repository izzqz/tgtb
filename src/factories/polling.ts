import type {
  PollingOptions,
  PollingTools,
  TgtbConfig,
} from "../types/interface.ts";
import { buildCallMethod, sleep } from "./call_method.ts";

async function untilStopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  let abort!: () => void;
  const stopped = new Promise<never>((_resolve, reject) => {
    abort = () => reject(signal.reason);
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([work, stopped]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/**
 * @ignore
 * @internal
 * @param bot_token
 * @param config
 */
export default function buildPollingTools(
  bot_token: string,
  config: Required<TgtbConfig>,
): PollingTools {
  const api = buildCallMethod(bot_token, config);
  let active: AbortController | undefined;

  return {
    stop() {
      active?.abort();
    },

    async *updates(options: PollingOptions = {}) {
      const {
        timeout = 50,
        limit,
        allowed_updates,
        // webhook blocks getUpdates
        delete_webhook = true,
        backoff_min_ms = 1_000,
        backoff_max_ms = 30_000,
      } = options;

      active?.abort();
      const controller = new AbortController();
      active = controller;
      const { signal } = controller;
      let offset: number | undefined;
      let backoff = backoff_min_ms;

      try {
        if (delete_webhook) {
          let res;
          try {
            res = await untilStopped(api("deleteWebhook", {}, signal), signal);
          } catch (error) {
            if (signal.aborted) return;
            throw error;
          }
          if (signal.aborted) return;
          if (!res.ok) {
            throw new Error(
              `tgtb polling: deleteWebhook failed: ${res.description}`,
            );
          }
        }

        while (!signal.aborted) {
          let res;
          try {
            res = await untilStopped(api("getUpdates", {
              offset,
              timeout,
              limit,
              allowed_updates,
            }, signal), signal);
          } catch {
            if (signal.aborted) return;
          }

          if (signal.aborted) break;
          if (!res || !res.ok) {
            if (res && res.error_code >= 400 && res.error_code < 500 &&
                res.error_code !== 409 && res.error_code !== 429) {
              throw new Error(
                `tgtb polling: getUpdates failed: ${res.description}`,
              );
            }
            try {
              await sleep(backoff, signal);
            } catch (error) {
              if (signal.aborted) return;
              throw error;
            }
            backoff = Math.min(backoff * 2, backoff_max_ms);
            continue;
          }
          backoff = backoff_min_ms;

          for (const update of res.result) {
            if (signal.aborted) break;
            // confirmed on next request
            yield update;
            offset = update.update_id + 1;
          }
        }
      } finally {
        if (active === controller) active = undefined;
      }
    },
  };
}
