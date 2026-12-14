// The plugin typechecks without @types/node; declare only the Node APIs the server uses.
declare module "node:child_process" {
  interface ChildProcess {
    on(event: "error", listener: (error: Error) => void): this;
    unref(): void;
  }
  export function spawn(
    command: string,
    args: readonly string[],
    options: { detached: boolean; stdio: "ignore"; windowsVerbatimArguments?: boolean },
  ): ChildProcess;
  export function execFileSync(
    file: string,
    args: readonly string[],
    options: { encoding: "utf8"; windowsVerbatimArguments?: boolean } | { stdio: "ignore"; windowsHide?: boolean },
  ): string;
}

declare module "node:fs/promises" {
  export function readFile(path: string, encoding: "utf8"): Promise<string>;
  export function stat(path: string): Promise<{ isFile(): boolean }>;
  export function readdir(
    path: string,
    options: { withFileTypes: true },
  ): Promise<{ name: string; isFile(): boolean; isDirectory(): boolean }[]>;
  export function readdir(path: string): Promise<string[]>;
  export function mkdir(path: string, options: { recursive: true }): Promise<unknown>;
  export function writeFile(path: string, data: string): Promise<void>;
  export function rename(from: string, to: string): Promise<void>;
}

declare module "node:fs" {
  export function existsSync(path: string): boolean;
}

declare module "node:path" {
  export const sep: string;
  export function resolve(...paths: string[]): string;
  export function relative(from: string, to: string): string;
  export function dirname(path: string): string;
  export function join(...paths: string[]): string;
  export function isAbsolute(path: string): boolean;
}

declare module "node:os" {
  export function homedir(): string;
  export function tmpdir(): string;
}

declare const process: { platform: string; execPath: string; env: Record<string, string | undefined> };
