# tgtb

A typed Telegram Bot API client with polling and data validation. Unlike grammY, tgtb has no middleware, context objects, or router.

## Runtimes

The core client uses Web APIs: `fetch`, Web Crypto, `Blob`, and `FormData`. It targets [Cloudflare Workers](https://developers.cloudflare.com/workers/runtime-apis/), [AWS Lambda](https://docs.aws.amazon.com/lambda/latest/dg/lambda-nodejs.html), and other runtimes, including Node.js, Deno, and Bun.

Typed methods use Telegram’s names and parameters and return Telegram’s response unchanged.

```sh
npm install @izzqz/tgtb
```

## API

```ts
import { readFile } from "node:fs/promises";
import tgtb from "@izzqz/tgtb";

const bot = tgtb(process.env.BOT_TOKEN!);

const me = await bot.api.getMe();
if (me.ok) console.log(me.result.username);
else console.error(me.error_code, me.description);

await bot.api.sendMessage({ chat_id: 123, text: "hello" });

// blob and file values use multipart, including inside media arrays
const imageBytes = await readFile("photo.jpg");
await bot.api.sendPhoto({ chat_id: 123, photo: new Blob([imageBytes]) });

// method URLs contain the bot token
const url = bot.api.getMe.url;
```

Methods return Telegram’s response, including `ok` and `result` or an error. Network errors and invalid responses can throw. Requests without files use JSON. Types come from `@grammyjs/types` and are also available from `@izzqz/tgtb/types`.

## Polling

```ts
for await (const update of bot.polling.updates({
  timeout: 50,             // seconds
  limit: 100,
  allowed_updates: ["message"],
  delete_webhook: true,    // default
  backoff_min_ms: 1000,
  backoff_max_ms: 30_000,
})) {
  if (update.message?.text) console.log(update.message.text);
}
```

Polling deletes the webhook by default; if deletion fails, startup throws. During polling, network errors, invalid responses, 5xx, 409, and 429 are retried with increasing delays; other 4xx errors throw. Starting another loop stops the previous one.

## Webhooks

Webhook registration uses the same typed API as other Telegram methods:

```ts
import tgtb from "@izzqz/tgtb";

const bot = tgtb(process.env.BOT_TOKEN!);
// webhook registration
const registration = await bot.api.setWebhook({
  url: "https://example.com/telegram",
  secret_token: process.env.WEBHOOK_SECRET!,
});
if (!registration.ok) throw new Error(registration.description);
```

The corresponding Cloudflare Worker receives updates and calls the API:

```ts
import tgtb from "@izzqz/tgtb";
import type { Update } from "@izzqz/tgtb/types";

export default {
  async fetch(request: Request, env: { BOT_TOKEN: string; WEBHOOK_SECRET: string }): Promise<Response> {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/telegram") {
      return new Response(null, { status: 404 });
    }
    const secret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    if (!secret || secret !== env.WEBHOOK_SECRET) {
      return new Response("Unauthorized", { status: 401 });
    }

    try {
      const update = await request.json() as Update;
      if (update.message?.text) {
        const response = await tgtb(env.BOT_TOKEN).api.sendMessage({
          chat_id: update.message.chat.id,
          text: update.message.text,
        });
        if (!response.ok) return new Response(null, { status: 500 });
      }
      return new Response(null, { status: 200 });
    } catch {
      return new Response(null, { status: 500 });
    }
  },
};
```

The type assertion does not validate the request body at runtime. Telegram retries unsuccessful webhook deliveries, which can result in duplicate updates and side effects.

## Validation

```ts
import tgtb from "@izzqz/tgtb";
import type { TelegramOAuthUser } from "@izzqz/tgtb/types";

const bot = tgtb(process.env.BOT_TOKEN!, {
  hash_expiration: 3600, // seconds; disabled by default
});

// validate data received from a mini app
async function validateMiniApp(initData: string) {
  await bot.init_data.validate(initData);
}

// validate data received from the login widget
async function validateLogin(loginUser: TelegramOAuthUser) {
  await bot.oauth.validate(loginUser);
}
```

Both validators also provide an async `isValid` method, which returns a boolean instead of throwing. The optional `hash_expiration` limits the age of accepted data and rejects timestamps in the future; validation depends on the server clock.

Third-party Mini App validation uses the bot ID and Telegram’s Ed25519 public key:

```ts
import { TELEGRAM_ED25519_PUBLIC_KEY } from "@izzqz/tgtb/constants";

const verifier = tgtb("123456", {
  init_data_validation: "signature",
  ed25519_public_key: TELEGRAM_ED25519_PUBLIC_KEY,
  hash_expiration: 3600,
});

async function validateSignature(initData: string) {
  await verifier.init_data.validate(initData);
}
```

In the default `auto` mode, tgtb checks the hash against the bot token if a hash is present. It also checks the signature if a signature is present and a public key is configured. Signature-only mode requires a signature and ignores the hash.

## Retries and rate limits

```ts
const bot = tgtb(process.env.BOT_TOKEN!, {
  max_retries: 3, // default; 0 disables retries
});
```

- **429:** all methods retry up to `max_retries`, using the `retry_after` delay or backoff if no delay is provided. If the delay is over 60 seconds, tgtb returns the response instead
- **Network errors, invalid responses, and 5xx:** only `get*` methods retry, with increasing delays. Retrying a write could send it twice
- **Other API errors:** tgtb returns the response without retrying

Retries happen after an error; tgtb does not limit request rates in advance. Polling has its own retry delays after API request retries are exhausted.

## Testing

```ts
import { signInitData, signOAuthUser } from "@izzqz/tgtb/utils";

const token = "123456:test-token";
const bot = tgtb(token);
const auth_date = Math.floor(Date.now() / 1000);

const initData = await signInitData(token, {
  user: { id: 1, first_name: "Ada" },
  query_id: "test",
  auth_date,
});
const loginUser = await signOAuthUser(token, {
  id: 1, first_name: "Ada", auth_date,
});

await bot.init_data.validate(initData);
await bot.oauth.validate(loginUser);
```

`@izzqz/tgtb/utils` also provides random bot data, signed test data, Ed25519 keys, and crypto helpers. Random data functions require the optional `@faker-js/faker` package. A custom `fetch_fn` allows API tests without a network.

## Configuration

```ts
const bot = tgtb(process.env.BOT_TOKEN!, {
  fetch_fn: globalThis.fetch,
  base_url: "https://api.telegram.org/bot",
  use_test_mode: false,
  hash_expiration: null,
  ed25519_public_key: null,
  init_data_validation: "auto",
  max_retries: 3,
});
```

The runtime must provide `fetch`, Web Crypto, `Blob`, and `FormData`; signature validation also requires Web Crypto support for Ed25519.

## Notes

- `bot.polling.stop()` stops waiting for active requests and cancels retry delays. A custom `fetch_fn` that ignores the abort signal may continue its request in the background and conflict with a new polling loop
- Telegram confirms updates when a later `getUpdates` request carries a higher offset. Stopping or breaking the loop sends no final confirmation request, so already handled updates can be delivered again

