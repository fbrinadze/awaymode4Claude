// Milliseconds since the last keyboard or mouse input, or null when unknown (unsupported OS or any error).
import { spawnSync } from "node:child_process";

type Win = { GetLastInputInfo(p: unknown): number; GetTickCount(): number; ptr: (b: ArrayBufferLike) => unknown };
let win: Win | undefined;

/** bun:ffi is loaded only here, once, so other platforms and tests never touch it. */
function windows(): number {
  if (!win) {
    const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi");
    const u = dlopen("user32.dll", { GetLastInputInfo: { args: [FFIType.ptr], returns: FFIType.i32 } }).symbols;
    const k = dlopen("kernel32.dll", { GetTickCount: { args: [], returns: FFIType.u32 } }).symbols;
    win = { GetLastInputInfo: (p) => u.GetLastInputInfo(p as never), GetTickCount: () => k.GetTickCount(), ptr: (b) => ptr(b as ArrayBuffer) };
  }
  const buf = new DataView(new ArrayBuffer(8)); // LASTINPUTINFO: cbSize (u32), dwTime (u32)
  buf.setUint32(0, 8, true);
  if (win.GetLastInputInfo(win.ptr(buf.buffer)) === 0) throw new Error("GetLastInputInfo failed");
  return (win.GetTickCount() - buf.getUint32(4, true)) >>> 0; // wraps every 49 days; >>> 0 handles it
}

function mac(): number {
  const out = String(spawnSync("ioreg", ["-c", "IOHIDSystem"], { timeout: 3000 }).stdout);
  const ns = /"HIDIdleTime"\s*=\s*(\d+)/.exec(out)?.[1];
  if (!ns) throw new Error("no HIDIdleTime");
  return Number(ns) / 1e6;
}

export function idleMs(platform: string = process.platform): number | null {
  try {
    if (platform === "win32") return windows();
    if (platform === "darwin") return mac();
    return null; // Linux has no standard idle reading
  } catch {
    return null;
  }
}
