import ts from "typescript";
import { createLegacyCompiler } from "./LegacyCompiler";
import { createNativeCompiler } from "./NativeCompiler";

/**
 * The parts of a compiler diagnostic that are the same in every supported
 * TypeScript version.
 */
export type SnippetDiagnostic = {
  readonly code: number;
  readonly category: number;
};

export type CompilationOutcome = {
  readonly hasError: boolean;
  readonly diagnostics: SnippetDiagnostic[];
  readonly diagnosticText: string;
  readonly linesWithErrors: number[];
};

export type CompilationRequest = {
  readonly code: string;
  readonly type: "ts" | "tsx";
  /** The name that is shown in place of the temporary snippet file. */
  readonly displayName: string;
};

export type Compiler = {
  readonly compile: (request: CompilationRequest) => CompilationOutcome;
  readonly dispose: () => void;
};

export type CompilerSettings = {
  readonly workingDirectory: string;
  readonly packageRoot: string;
  readonly project?: string;
};

/**
 * TypeScript 7 replaced the compiler API. Its main entry point only exports
 * the version, and the new API lives in separate entry points.
 */
const hasLegacyApi = () =>
  typeof (ts as Partial<typeof ts>).createLanguageService === "function";

export const createCompiler = async (
  settings: CompilerSettings
): Promise<Compiler> => {
  if (hasLegacyApi()) {
    return createLegacyCompiler(settings);
  }
  return await createNativeCompiler(settings);
};
