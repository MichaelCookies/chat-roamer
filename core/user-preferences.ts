import fs from "node:fs";
import path from "node:path";
import type { CreateWorkspaceMode } from "../shared/types";

export interface UserPreferencesSnapshot {
  onboardingCompleted: boolean;
  lastSeenVersion: string;
  lastSeenNoticeId: string;
  createWorkspaceMode: CreateWorkspaceMode;
  updatedAt: string;
}

export interface UserPreferencesPatch {
  onboardingCompleted?: boolean;
  lastSeenVersion?: string;
  lastSeenNoticeId?: string;
  createWorkspaceMode?: CreateWorkspaceMode;
}

export class UserPreferencesStore {
  private readonly filePath: string;

  constructor(dataDir: string) {
    this.filePath = path.join(path.resolve(dataDir), "preferences.json");
  }

  getSnapshot(): UserPreferencesSnapshot {
    try {
      if (!fs.existsSync(this.filePath)) {
        return {
          onboardingCompleted: false,
          lastSeenVersion: "",
          lastSeenNoticeId: "",
          createWorkspaceMode: "bound",
          updatedAt: "",
        };
      }
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf-8")) as Partial<UserPreferencesSnapshot>;
      return {
        onboardingCompleted: Boolean(raw?.onboardingCompleted),
        lastSeenVersion:
          typeof raw?.lastSeenVersion === "string" ? raw.lastSeenVersion.trim().slice(0, 64) : "",
        lastSeenNoticeId:
          typeof raw?.lastSeenNoticeId === "string" ? raw.lastSeenNoticeId.trim().slice(0, 64) : "",
        createWorkspaceMode: raw?.createWorkspaceMode === "scratch" ? "scratch" : "bound",
        updatedAt: typeof raw?.updatedAt === "string" ? raw.updatedAt : "",
      };
    } catch {
      return {
        onboardingCompleted: false,
        lastSeenVersion: "",
        lastSeenNoticeId: "",
        createWorkspaceMode: "bound",
        updatedAt: "",
      };
    }
  }

  update(patch: UserPreferencesPatch): UserPreferencesSnapshot {
    const prev = this.getSnapshot();
    const next: UserPreferencesSnapshot = {
      onboardingCompleted:
        typeof patch.onboardingCompleted === "boolean"
          ? patch.onboardingCompleted
          : prev.onboardingCompleted,
      lastSeenVersion:
        typeof patch.lastSeenVersion === "string"
          ? patch.lastSeenVersion.trim().slice(0, 64)
          : prev.lastSeenVersion,
      lastSeenNoticeId:
        typeof patch.lastSeenNoticeId === "string"
          ? patch.lastSeenNoticeId.trim().slice(0, 64)
          : prev.lastSeenNoticeId,
      createWorkspaceMode:
        patch.createWorkspaceMode === "bound" || patch.createWorkspaceMode === "scratch"
          ? patch.createWorkspaceMode
          : prev.createWorkspaceMode,
      updatedAt: new Date().toISOString(),
    };
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`, "utf-8");
    fs.renameSync(tmp, this.filePath);
    return next;
  }
}
