import * as vscode from "vscode";
import { WaniKaniClient, WaniKaniError } from "./api/wanikaniClient";
import { WANIKANI_TOKEN_SETTINGS_URL } from "./auth/token";
import { SubjectStore } from "./cache/subjectStore";
import { getConfig, promptForTokenCandidate, TokenStore } from "./config";
import { StudyPanel, type StudyItem } from "./ui/studyPanel";
import { StatusBar } from "./ui/statusBar";
import { DashboardTree } from "./ui/treeView";
import { DashboardPanel } from "./ui/dashboardPanel";
import type { Assignment, Subject, Summary, SubjectType } from "./types";

export function activate(context: vscode.ExtensionContext): void {
  const tokens = new TokenStore(context.secrets);
  const client = new WaniKaniClient(() => tokens.get());
  const subjects = new SubjectStore(context, client);
  const statusBar = new StatusBar();
  const tree = new DashboardTree();
  const treeView = vscode.window.createTreeView("wanikani.dashboard", { treeDataProvider: tree });

  context.subscriptions.push(statusBar, treeView);

  const setBadge = (available: number): void => {
    treeView.badge =
      available > 0
        ? { value: available, tooltip: `${available} review${available === 1 ? "" : "s"} available` }
        : undefined;
  };

  let lastAvailableReviews = 0;
  let refreshTimer: NodeJS.Timeout | undefined;

  const countAvailableReviews = (summary: Summary): number => {
    const now = Date.now();
    return summary.reviews
      .filter((s) => (s.available_at ? Date.parse(s.available_at) : 0) <= now)
      .reduce((n, s) => n + s.subject_ids.length, 0);
  };

  async function refresh(showErrors = true): Promise<void> {
    if (!(await tokens.has())) {
      statusBar.showNeedsToken();
      tree.update(null);
      setBadge(0);
      return;
    }
    statusBar.showLoading();
    try {
      const summary = await client.getSummary();
      statusBar.render(summary);
      tree.update(summary);
      void DashboardPanel.current?.reload();

      // Best-effort background enrichment (subjects cache + SRS distribution).
      void subjects.sync().catch(() => undefined);
      void client
        .getSrsDistribution()
        .then((dist) => tree.update(summary, dist))
        .catch(() => undefined);

      const available = countAvailableReviews(summary);
      setBadge(available);
      if (getConfig().notifyOnDue && available > lastAvailableReviews && lastAvailableReviews > 0) {
        const pick = await vscode.window.showInformationMessage(
          `WaniKani: ${available} reviews available.`,
          "Start Reviews",
        );
        if (pick === "Start Reviews") void vscode.commands.executeCommand("wanikani.startReviews");
      }
      lastAvailableReviews = available;
    } catch (err) {
      const message = err instanceof WaniKaniError ? err.message : String(err);
      statusBar.showError(message);
      if (showErrors) vscode.window.showErrorMessage(`WaniKani: ${message}`);
    }
  }

  function scheduleRefresh(): void {
    if (refreshTimer) clearInterval(refreshTimer);
    const minutes = Math.max(1, getConfig().refreshIntervalMinutes);
    refreshTimer = setInterval(() => void refresh(false), minutes * 60_000);
    context.subscriptions.push({ dispose: () => refreshTimer && clearInterval(refreshTimer) });
  }

  async function ensureReady(): Promise<boolean> {
    if (await tokens.has()) return true;
    await vscode.commands.executeCommand("wanikani.connect");
    return tokens.has();
  }

  async function validateAndStoreToken(token: string): Promise<string> {
    const validationClient = new WaniKaniClient(async () => token);
    const user = await vscode.window.withProgress(
      { location: vscode.ProgressLocation.Notification, title: "Connecting WaniCode…" },
      () => validationClient.getUser(),
    );
    await tokens.set(token);
    lastAvailableReviews = 0;
    await refresh();
    return user.username;
  }

  async function promptValidateAndStore(options?: {
    title?: string;
    prompt?: string;
  }): Promise<void> {
    const token = await promptForTokenCandidate(options);
    if (!token) return;
    try {
      const username = await validateAndStoreToken(token);
      vscode.window.showInformationMessage(`WaniCode connected to ${username}.`);
    } catch (err) {
      const message = err instanceof WaniKaniError ? err.message : String(err);
      vscode.window.showErrorMessage(`WaniCode could not connect: ${message}`);
    }
  }

  // ---- Commands -----------------------------------------------------------

  context.subscriptions.push(
    vscode.commands.registerCommand("wanikani.connect", async () => {
      const pick = await vscode.window.showInformationMessage(
        "Connect WaniCode with a WaniKani personal access token.",
        {
          modal: true,
          detail:
            "Create a token named WaniCode and allow it to start assignments and create reviews. " +
            "WaniCode never asks for or stores your WaniKani password.",
        },
        "Open API Token Settings",
      );
      if (pick !== "Open API Token Settings") return;

      const opened = await vscode.env.openExternal(vscode.Uri.parse(WANIKANI_TOKEN_SETTINGS_URL));
      if (!opened) {
        vscode.window.showErrorMessage("WaniCode could not open the WaniKani API token settings.");
        return;
      }

      await promptValidateAndStore({
        title: "Connect WaniKani",
        prompt: "Create the token in your browser, then paste it here. It is verified before being stored.",
      });
    }),

    vscode.commands.registerCommand("wanikani.setToken", async () => {
      await promptValidateAndStore();
    }),

    vscode.commands.registerCommand("wanikani.clearToken", async () => {
      await tokens.clear();
      statusBar.showNeedsToken();
      tree.update(null);
      setBadge(0);
      vscode.window.showInformationMessage("WaniKani token cleared.");
    }),

    vscode.commands.registerCommand("wanikani.refresh", () => refresh()),

    vscode.commands.registerCommand("wanikani.showDashboard", async () => {
      await vscode.commands.executeCommand("workbench.view.extension.wanikani");
    }),

    vscode.commands.registerCommand("wanikani.openDashboard", async () => {
      if (!(await ensureReady())) return;
      DashboardPanel.show(context, client, subjects);
    }),

    vscode.commands.registerCommand("wanikani.startReviews", async () => {
      if (!(await ensureReady())) return;
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "WaniKani" },
        async (progress) => {
          progress.report({ message: "Loading review queue…" });
          await subjects.sync(progress);
          const items = buildItems(await client.getReviewAssignments(), subjects);
          if (items.length === 0) {
            vscode.window.showInformationMessage("WaniKani: no reviews available right now. 🎉");
            return;
          }
          // Reviews run as a single batch covering the whole queue.
          StudyPanel.show(context, client, "review", items, getConfig().practiceMode, () => void refresh(false), items.length);
        },
      );
    }),

    vscode.commands.registerCommand("wanikani.startLessons", async () => {
      if (!(await ensureReady())) return;
      await vscode.window.withProgress(
        { location: vscode.ProgressLocation.Notification, title: "WaniKani" },
        async (progress) => {
          progress.report({ message: "Loading lessons…" });
          await subjects.sync(progress);
          const all = buildItems(await client.getLessonAssignments(), subjects);
          if (all.length === 0) {
            vscode.window.showInformationMessage("WaniKani: no lessons available right now.");
            return;
          }
          const cfg = getConfig();
          // Order the whole pool once; the panel serves it one batch at a time.
          const ordered = cfg.lessonOrder === "level" ? sortLessons(all) : shuffle(all);
          StudyPanel.show(
            context,
            client,
            "lesson",
            ordered,
            cfg.practiceMode,
            () => void refresh(false),
            Math.max(1, cfg.lessonBatchSize),
          );
        },
      );
    }),
  );

  // ---- Startup ------------------------------------------------------------

  context.subscriptions.push(
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("wanikani.refreshInterval")) scheduleRefresh();
    }),
  );

  scheduleRefresh();
  void refresh(false);
}

export function deactivate(): void {
  // Disposables handle teardown.
}

/** Map assignments to study items, dropping any whose subject isn't cached yet. */
function buildItems(assignments: Assignment[], store: SubjectStore): StudyItem[] {
  const items: StudyItem[] = [];
  for (const a of assignments) {
    const subject = store.get(a.subject_id);
    if (subject) items.push({ assignmentId: a.id, subject });
  }
  return items;
}

const TYPE_ORDER: Record<SubjectType, number> = { radical: 0, kanji: 1, vocabulary: 2, kana_vocabulary: 3 };

/** Fisher–Yates shuffle (non-mutating), for WaniKani's default "shuffled" lesson order. */
function shuffle<T>(items: T[]): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

/** Teach lessons in WaniKani's natural order: by level, then radical → kanji → vocab. */
function sortLessons(items: StudyItem[]): StudyItem[] {
  return [...items].sort((a, b) => {
    const s = a.subject as Subject;
    const t = b.subject as Subject;
    return s.level - t.level || TYPE_ORDER[s.type] - TYPE_ORDER[t.type];
  });
}
