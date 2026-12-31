/**
 * Boot. Configuration is validated here, before the socket opens, so a missing
 * variable is a startup failure with a message naming it rather than a 500 on the
 * first request.
 */
import { createApp } from "./app";
import { loadConfig, type Config } from "./config";
import { createProductionDeps } from "./deps";
import { loadRootEnvFile } from "./env-file";
import { log } from "./log";
import { autoDraftBroadcasts } from "./broadcast-drafts";
import { createEmailStore } from "./broadcasts";
import { syncAudience } from "./email-sync";

// Before the config is read, so `npm run dev` sees the same .env the frontend does.
// On Render there is no file and the panel's variables are already in the environment.
const envFile = loadRootEnvFile();

function loadConfigOrExit(): Config {
  try {
    return loadConfig();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

const config = loadConfigOrExit();

const deps = createProductionDeps(config);
const app = createApp(deps);

// The startup draft pass: sync the contacts once, then create or update a Resend
// broadcast draft for each email with Draft: true. Its failures are logged and never
// stop the server from starting.
const contacts = deps.contacts;
const sync =
  contacts !== null && config.EMAIL_SYNC_SECRET !== undefined
    ? () => syncAudience({ store: deps.emailSync, contacts })
    : null;
void autoDraftBroadcasts({
  emails: deps.broadcastEmails ?? createEmailStore(),
  broadcasts: deps.broadcasts ?? null,
  drafts: deps.broadcastDrafts ?? null,
  sync,
}).catch((error: unknown) => {
  log("error", "startup broadcast draft pass failed", {
    reason: error instanceof Error ? error.message : "unknown",
  });
});

const server = app.listen(config.PORT, () => {
  log("info", "parse-meal listening", {
    port: config.PORT,
    env: config.NODE_ENV,
    allowedOrigins: config.ALLOWED_ORIGINS.join(","),
    envFile: envFile ?? "(none; using the ambient environment)",
  });
});

/** Render sends SIGTERM on deploy; finish in-flight requests rather than dropping them. */
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => {
    log("info", "shutting down", { signal });
    server.close(() => process.exit(0));
  });
}
