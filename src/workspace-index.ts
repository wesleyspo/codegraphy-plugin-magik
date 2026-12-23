export class MagikWorkspaceIndex {
  private readonly symbolFiles = new Map<string, string>();
  private readonly fileModules = new Map<string, string>();

  clear(): void {
    this.symbolFiles.clear();
    this.fileModules.clear();
  }

  rememberSymbol(symbolId: string, filePath: string): void {
    if (!this.symbolFiles.has(symbolId)) {
      this.symbolFiles.set(symbolId, filePath);
    }
  }

  rememberFileModule(filePath: string, moduleName: string): void {
    this.fileModules.set(normalizePath(filePath), moduleName);
  }

  fileForSymbol(symbolId: string): string | undefined {
    return this.symbolFiles.get(symbolId);
  }

  moduleForFile(filePath: string): string | undefined {
    return this.fileModules.get(normalizePath(filePath));
  }
}

export function normalizePath(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

export function directoryName(filePath: string): string {
  const normalized = normalizePath(filePath);
  const parts = normalized.split("/").filter(Boolean);
  if (parts.length >= 2) {
    return parts[parts.length - 2] ?? "";
  }
  return "";
}

export function joinPath(root: string, relativePath: string): string {
  const left = normalizePath(root).replace(/\/$/, "");
  const right = normalizePath(relativePath).replace(/^\.\//, "");
  if (right.startsWith("/") || /^[A-Za-z]:\//.test(right)) {
    return right;
  }
  return `${left}/${right}`;
}
