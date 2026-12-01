import fs from "fs";
import ts from "typescript";
import { compile } from "./CodeCompiler";
import type { Compiler, CompilerSettings } from "./Compiler";

const loadTypeScriptConfig = (
  packageRoot: string,
  project?: string
): ts.ParsedCommandLine => {
  const configFile = ts.findConfigFile(
    packageRoot,
    (...args) => ts.sys.fileExists(...args),
    project
  );

  if (!configFile) {
    throw new Error(
      `Unable to find TypeScript configuration file in ${packageRoot}`
    );
  }

  const fileContents = fs.readFileSync(configFile, "utf-8");
  const result = ts.parseConfigFileTextToJson(configFile, fileContents);

  if (result.error) {
    throw new Error(
      `Error reading tsconfig from ${configFile}: ${ts.flattenDiagnosticMessageText(result.error.messageText, ts.sys.newLine)}`
    );
  }

  return ts.parseJsonConfigFileContent(
    result.config,
    {
      fileExists: (...args) => ts.sys.fileExists(...args),
      readDirectory: (...args) => ts.sys.readDirectory(...args),
      readFile: (...args) => ts.sys.readFile(...args),
      useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
    },
    packageRoot
  );
};

/** Compiles snippets with the language service of TypeScript 4.7 to 6. */
export const createLegacyCompiler = ({
  workingDirectory,
  packageRoot,
  project,
}: CompilerSettings): Compiler => {
  const compilerOptions = loadTypeScriptConfig(packageRoot, project).options;

  return {
    compile: ({ code, type, displayName }) => {
      const { hasError, diagnostics } = compile({
        compilerOptions,
        workingDirectory,
        code,
        type,
      });

      if (!hasError) {
        return {
          hasError,
          diagnostics: [],
          diagnosticText: "",
          linesWithErrors: [],
        };
      }

      const linesWithErrors = new Set<number>();

      const enrichedDiagnostics = diagnostics.map((diagnostic) => {
        if (typeof diagnostic.start !== "undefined") {
          const startLine =
            [...code.substring(0, diagnostic.start)].filter(
              (char) => char === ts.sys.newLine
            ).length + 1;
          linesWithErrors.add(startLine);
        }

        return {
          ...diagnostic,
          file: diagnostic.file
            ? {
                ...diagnostic.file,
                fileName: displayName,
              }
            : undefined,
        };
      });

      const formatter = process.stdout.isTTY
        ? ts.formatDiagnosticsWithColorAndContext
        : ts.formatDiagnostics;

      const diagnosticText = formatter(enrichedDiagnostics, {
        getCanonicalFileName: (fileName) => fileName,
        getCurrentDirectory: () => workingDirectory,
        getNewLine: () => ts.sys.newLine,
      });

      return {
        hasError,
        diagnostics: enrichedDiagnostics,
        diagnosticText,
        linesWithErrors: [...linesWithErrors],
      };
    },
    dispose: () => {},
  };
};
