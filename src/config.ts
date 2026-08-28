import * as vscode from "vscode";
import { normalizeApiToken, validateApiTokenInput } from "./auth/token";

const TOKEN_KEY = "wanikani.apiToken";

/** Reads user settings under the `wanikani.*` namespace. */
export function getConfig() {
  const cfg = vscode.workspace.getConfiguration("wanikani");
  return {
    practiceMode: cfg.get<boolean>("practiceMode", false),
    refreshIntervalMinutes: cfg.get<number>("refreshInterval", 15),
    notifyOnDue: cfg.get<boolean>("notifyOnDue", true),
    lessonBatchSize: cfg.get<number>("lessonBatchSize", 5),
    lessonOrder: cfg.get<"shuffled" | "level">("lessonOrder", "shuffled"),
  };
}

/** SecretStorage-backed token access. The token never touches settings/disk in plain text. */
export class TokenStore {
  constructor(private readonly secrets: vscode.SecretStorage) {}

  get(): Promise<string | undefined> {
    return Promise.resolve(this.secrets.get(TOKEN_KEY));
  }

  async set(token: string): Promise<void> {
    await this.secrets.store(TOKEN_KEY, normalizeApiToken(token));
  }

  async clear(): Promise<void> {
    await this.secrets.delete(TOKEN_KEY);
  }

  async has(): Promise<boolean> {
    return !!(await this.get());
  }
}

/** Prompt for a token without persisting it, so callers can verify it first. */
export async function promptForTokenCandidate(options?: {
  title?: string;
  prompt?: string;
}): Promise<string | undefined> {
  const token = await vscode.window.showInputBox({
    title: options?.title ?? "WaniKani API Token",
    prompt: options?.prompt ?? "Paste a personal access token from wanikani.com → Settings → API Tokens",
    password: true,
    ignoreFocusOut: true,
    placeHolder: "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx",
    validateInput: validateApiTokenInput,
  });
  return token ? normalizeApiToken(token) : undefined;
}
