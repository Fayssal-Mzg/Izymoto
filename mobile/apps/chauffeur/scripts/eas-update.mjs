// Publie une mise à jour JavaScript (eas update) avec variante, canal et environnement alignés.
// Usage : node scripts/eas-update.mjs <preview|production> [options de eas update, ex. --message "..."]
// Sans dépendance ; fonctionne sous Windows (PowerShell) comme ailleurs (pas de « VAR=x commande »).
import { spawnSync } from "node:child_process";

const TARGETS = {
  preview: { variant: "staging", channel: "preview", environment: "preview" },
  production: { variant: "prod", channel: "production", environment: "production" },
};

const [name, ...extra] = process.argv.slice(2);
const target = TARGETS[name];
if (!target) {
  console.error(`Usage : node scripts/eas-update.mjs <${Object.keys(TARGETS).join("|")}> [options eas update]`);
  process.exit(1);
}
if (extra.some((a) => /^--(channel|branch|environment)(=|$)/.test(a))) {
  console.error("--channel, --branch et --environment sont fixés par le script : ne pas les passer.");
  process.exit(1);
}

const args = ["eas-cli", "update", "--channel", target.channel, "--environment", target.environment, ...extra];
const result = spawnSync("npx", args, {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: { ...process.env, APP_VARIANT: target.variant },
});
process.exit(result.status ?? 1);
