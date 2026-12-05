/**
 * Telegram API client, validation, polling, and test utilities.
 * @module
 */

import type { Client, TgtbConfig } from "./types/interface.ts";
import buildInitDataTools from "./factories/validate_webapp.ts";
import buildAPICaller from "./factories/call_method.ts";
import buildOAuthTools from "./factories/validate_oauth.ts";
import buildPollingTools from "./factories/polling.ts";

/**
 * Default options for the TgtbClient
 * @internal
 */
export const DEFAULT_CONFIG: Required<TgtbConfig> = Object.freeze({
  fetch_fn: globalThis.fetch,
  base_url: "https://api.telegram.org/bot",
  use_test_mode: false,
  hash_expiration: null,
  ed25519_public_key: null,
  init_data_validation: "auto",
  max_retries: 3,
});

/**
 * Creates a new TgtbClient instance
 *
 * @example call API methods
 * ```ts
 * import tgtb, { TgtbConfig } from "@izzqz/tgtb";
 *
 * const options: TgtbConfig = {
 *   fetch_fn: globalThis.fetch,
 *   base_url: "https://api.telegram.org/bot",
 *   use_test_mode: false
 * };
 *
 * const bot_token = "123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11";
 *
 * const bot = tgtb(bot_token, options);
 *
 * bot; // TgtbClient
 *
 * // call a method
 * const res = await bot.api.sendMessage({
 *   chat_id: 123456,
 *   text: "Hello, world!"
 * });
 *
 * res; // ApiResponse<SendMessage>
 * ```
 *
 * @param bot_token - Telegram bot token
 * @param config - tgtb options
 * @returns A new TgtbClient instance
 */
export default function tgtb(
  bot_token: string,
  config?: TgtbConfig,
): Client {
  const mergedConfig: Required<TgtbConfig> = { ...DEFAULT_CONFIG };
  // explicit undefined falls back to the default instead of erasing it
  for (const [key, value] of Object.entries(config ?? {})) {
    if (value !== undefined) Object.assign(mergedConfig, { [key]: value });
  }
  return {
    api: buildAPICaller(bot_token, mergedConfig),
    init_data: buildInitDataTools(bot_token, mergedConfig),
    oauth: buildOAuthTools(bot_token, mergedConfig),
    polling: buildPollingTools(bot_token, mergedConfig),
  };
}

export type * from "./types/interface.ts";
