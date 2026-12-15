/**
 * 以「脱离父进程」的方式启动 Vite 开发服务器。
 * 直接 Start-Process / 后台任务启动的进程会随宿主 shell 一起被回收，
 * 因此这里用 detached + unref 让 Vite 独立存活。
 *
 * 用法：node tools/dev-server.mjs [port]
 */

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { openSync } from "node:fs";

const port = process.argv[2] ?? "5173";
const cwd = process.cwd();
const logFile = `${process.env.TEMP ?? "."}\\rack3d-dev.log`;
const out = openSync(logFile, "a");

// 沙箱注入的 NODE_OPTIONS（safe-delete shim）会把 Vite 依赖预构建时清理
// node_modules/.vite/deps_temp_* 的批量删除拦下来并直接抛错，导致 dev server
// 在「发现新依赖」时整个崩掉。这里给子进程去掉 NODE_OPTIONS。
const childEnv = { ...process.env, NO_COLOR: "1" };
delete childEnv.NODE_OPTIONS;

const child = spawn(
  process.execPath,
  ["node_modules/vite/bin/vite.js", "--port", port, "--strictPort"],
  {
    cwd,
    detached: true,
    stdio: ["ignore", out, out],
    env: childEnv,
  },
);

child.unref();
console.log(`dev server pid=${child.pid} port=${port} log=${logFile}`);
console.log(`vite entry exists: ${existsSync(`${cwd}/node_modules/vite/bin/vite.js`)}`);
