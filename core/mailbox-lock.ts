import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";

const STALE_MS = 120_000;

export function transientIO(error: unknown) {
  return ["EBUSY", "EPERM", "EACCES", "EAGAIN"].includes((error as NodeJS.ErrnoException)?.code ?? "");
}

// 空文件可能是另一个进程刚打开、尚未写完的锁。读取失败也不能当作空锁。
async function inspect(file: string) {
  const handle = await fs.open(file, "r");
  try {
    const stat = await handle.stat({ bigint: true });
    const token = await handle.readFile("utf8");
    const age = Date.now() - Number(stat.mtimeMs);
    const pid = Number(token.split(":")[0]);
    let stale = age > STALE_MS;
    if (!stale && Number.isSafeInteger(pid) && pid > 0) {
      try { process.kill(pid, 0); }
      catch (err) { stale = (err as NodeJS.ErrnoException).code === "ESRCH"; }
    }
    return { stale, identity: `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${token}` };
  } finally { await handle.close(); }
}

async function removeOwned(file: string, stillOwned: () => Promise<boolean>) {
  for (let attempt = 0; ; attempt++) {
    try {
      if (await stillOwned()) await fs.unlink(file);
      return;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
      if (!transientIO(err) || attempt >= 5) throw err;
      await wait(8 * 2 ** attempt);
    }
  }
}

async function createLock(file: string) {
  const token = `${process.pid}:${randomUUID()}`;
  const handle = await fs.open(file, "wx", 0o600);
  try {
    await handle.writeFile(token);
  } catch (err) {
    // 创建成功但写 PID 时失败，此时文件可能为空。仅清理由本句柄创建的文件。
    const created = await handle.stat({ bigint: true }).catch(() => null);
    if (created) await removeOwned(file, async () => {
      const current = await fs.stat(file, { bigint: true });
      return current.dev === created.dev && current.ino === created.ino && current.birthtimeNs === created.birthtimeNs;
    }).catch(() => undefined);
    throw err;
  } finally { await handle.close(); }
  const owns = async () => await fs.readFile(file, "utf8") === token;
  return {
    async verify() {
      if (!(await owns())) throw new Error("信箱锁已更换，请重试");
    },
    async release() {
      // 已完成的原子替换不能因解锁失败被报告成提交失败，避免调用方重复投递。
      await removeOwned(file, owns).catch((err: NodeJS.ErrnoException) => {
        console.warn("[mailbox] 解锁失败，将由后续事务恢复", err.code);
      });
    },
  };
}

async function recover(file: string) {
  const old = await inspect(file);
  if (!old.stale) return;
  const recovery = `${file}.recovery`;
  let guard;
  try { guard = await createLock(recovery); }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
    const orphan = await inspect(recovery);
    if (orphan.stale) await removeOwned(recovery, async () => (await inspect(recovery)).identity === orphan.identity);
    return;
  }
  try {
    await removeOwned(file, async () => {
      await guard.verify();
      return (await inspect(file)).identity === old.identity;
    });
  } finally { await guard.release(); }
}

export async function acquireMailboxLock(file: string) {
  for (let attempt = 0; attempt <= 50; attempt++) {
    try { return await createLock(file); }
    catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST" && !transientIO(err)) throw err;
      if (attempt % 8 === 3) {
        try { await recover(file); }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT" && !transientIO(error)) throw error;
        }
      }
      await wait(8);
    }
  }
  throw new Error("信箱繁忙，请重试或检查 mailbox.json.lock 的进程是否仍在运行");
}
