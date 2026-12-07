import { type ChildProcess, spawn } from "node:child_process";
import { Duplex } from "node:stream";
import type { Client } from "ssh2";
import { createSshError } from "../../pipe-support";
import type { SshAuthPromptHandler } from "../auth-pty";
import { authenticate } from "./auth";
import { resolveSshHostConfig, type SshHostConfig, type SshTarget } from "./config";

export interface ConnectSsh2Dependencies {
  readonly resolveConfig?: (target: SshTarget) => Promise<SshHostConfig>;
  readonly connectTimeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface Ssh2Connection {
  readonly client: Client;
  readonly config: SshHostConfig;
  end(): void;
}

export async function connectSsh2(
  target: SshTarget,
  promptHandler: SshAuthPromptHandler | null,
  dependencies: ConnectSsh2Dependencies = {},
): Promise<Ssh2Connection> {
  const resolveConfig = dependencies.resolveConfig ?? ((t: SshTarget) => resolveSshHostConfig(t));
  const { signal } = dependencies;
  signal?.throwIfAborted();
  const config = await resolveConfig(target);
  signal?.throwIfAborted();
  const hops: Ssh2Connection[] = [];
  let proxy: ChildProcess | null = null;
  const endAll = (): void => {
    proxy?.kill();
    for (const hop of [...hops].reverse()) hop.end();
  };
  signal?.addEventListener("abort", endAll, { once: true });
  try {
    let sock: Duplex | undefined;
    if (config.proxyJump.length > 0) {
      let via: Ssh2Connection | null = null;
      for (const jump of config.proxyJump) {
        const hop = await connectThrough(parseJumpHost(jump), via, promptHandler, dependencies);
        hops.push(hop);
        signal?.throwIfAborted();
        via = hop;
      }
      sock = await forwardTo(via as Ssh2Connection, config.hostname, config.port, signal);
    } else if (config.proxyCommand !== null) {
      proxy = spawnProxyCommand(config);
      sock = proxySocket(proxy);
    }
    const client = await authenticate(config, sock, promptHandler, dependencies);
    client.on("close", endAll);
    return {
      client,
      config,
      end: () => {
        client.end();
        endAll();
      },
    };
  } catch (error) {
    endAll();
    throw error;
  } finally {
    signal?.removeEventListener("abort", endAll);
  }
}

async function connectThrough(
  target: SshTarget,
  via: Ssh2Connection | null,
  promptHandler: SshAuthPromptHandler | null,
  dependencies: ConnectSsh2Dependencies,
): Promise<Ssh2Connection> {
  if (via === null) return connectSsh2(target, promptHandler, dependencies);
  const resolveConfig = dependencies.resolveConfig ?? ((t: SshTarget) => resolveSshHostConfig(t));
  const config = { ...(await resolveConfig(target)), proxyJump: [], proxyCommand: null };
  const sock = await forwardTo(via, config.hostname, config.port, dependencies.signal);
  const client = await authenticate(config, sock, promptHandler, dependencies);
  return { client, config, end: () => client.end() };
}

export function parseJumpHost(spec: string): SshTarget {
  const at = spec.lastIndexOf("@");
  const user = at >= 0 ? spec.slice(0, at) : undefined;
  let host = at >= 0 ? spec.slice(at + 1) : spec;
  let port: number | undefined;
  const bracketed = /^\[(.+)\]:(\d+)$/.exec(host);
  const plain = /^([^:]+):(\d+)$/.exec(host);
  if (bracketed) {
    host = bracketed[1];
    port = Number(bracketed[2]);
  } else if (plain) {
    host = plain[1];
    port = Number(plain[2]);
  }
  return { host, user: user || undefined, port };
}

function forwardTo(
  via: Ssh2Connection,
  hostname: string,
  port: number,
  signal?: AbortSignal,
): Promise<Duplex> {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const abort = () => reject(signal?.reason);
    signal?.addEventListener("abort", abort, { once: true });
    via.client.forwardOut("127.0.0.1", 0, hostname, port, (error, stream) => {
      signal?.removeEventListener("abort", abort);
      if (error) {
        reject(createSshError("ssh.connect-failed", error));
        return;
      }
      if (signal?.aborted) stream.destroy();
      else resolve(stream);
    });
  });
}

function spawnProxyCommand(config: SshHostConfig): ChildProcess {
  const command = (config.proxyCommand ?? "").replace(/%([%hpnr])/g, (_match, token: string) => {
    switch (token) {
      case "h":
        return config.hostname;
      case "p":
        return String(config.port);
      case "n":
        return config.host;
      case "r":
        return config.user;
      default:
        return "%";
    }
  });
  return spawn(command, { shell: true, stdio: ["pipe", "pipe", "inherit"], windowsHide: true });
}

function proxySocket(proxy: ChildProcess): Duplex {
  const stdin = proxy.stdin;
  const stdout = proxy.stdout;
  if (!stdin || !stdout) throw createSshError("ssh.connect-failed", "proxy command has no stdio");
  const sock = new Duplex({
    read() {
      stdout.resume();
    },
    write(chunk, _encoding, callback) {
      stdin.write(chunk, callback);
    },
    final(callback) {
      stdin.end(callback);
    },
  });
  stdout.on("data", (chunk: Buffer) => {
    if (!sock.push(chunk)) stdout.pause();
  });
  stdout.on("end", () => sock.push(null));
  proxy.on("error", (error) => sock.destroy(error));
  return sock;
}
