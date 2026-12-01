import fs from "fs";
import path from "path";
import type { Compiler, CompilerSettings } from "./Compiler";

/**
 * The API of TypeScript 7.1 and later. Only the parts that are used here are
 * described, so that this package still builds with older compilers.
 */
type NativeDiagnostic = {
  readonly fileName?: string;
  readonly code: number;
  readonly category: number;
  readonly startPosition?: { readonly line: number };
  readonly relatedInformation?: NativeDiagnostic[];
};

type FormatHost = {
  getCurrentDirectory(): string;
  getCanonicalFileName(fileName: string): string;
  getNewLine(): string;
};

type NativeProgram = {
  getGlobalDiagnostics(): readonly NativeDiagnostic[];
  getProgramDiagnostics(): readonly NativeDiagnostic[];
  getSyntacticDiagnostics(file?: string): readonly NativeDiagnostic[];
  getSemanticDiagnostics(file?: string): readonly NativeDiagnostic[];
};

type NativeSnapshot = {
  readonly operation: { readonly createdPrograms: readonly NativeProgram[] };
  dispose(): void;
};

type NativeApi = {
  readConfigFile(file: string): {
    readonly config: unknown;
    readonly error?: NativeDiagnostic;
  };
  parseJsonConfigFileContent(
    json: unknown,
    options: { configDirectory: string }
  ): { readonly options: Record<string, unknown> };
  createSnapshot(params: {
    fileSystem: unknown;
    createPrograms: {
      rootFiles: string[];
      compilerOptions: Record<string, unknown>;
    }[];
  }): NativeSnapshot;
  close(): void;
};

type SyncModule = {
  API: new (options?: { cwd?: string }) => NativeApi & FormatHost;
  formatDiagnostics: (
    diagnostics: readonly NativeDiagnostic[],
    host: FormatHost
  ) => string;
  formatDiagnosticsWithColorAndContext: (
    diagnostics: readonly NativeDiagnostic[],
    host: FormatHost
  ) => string;
};

type FileSystemModule = {
  createFileSystemLayer(
    files: readonly (readonly [fileName: string, content: string])[]
  ): unknown;
};

const ERROR_CATEGORY = 1;

/**
 * A plain string literal would be resolved against the types of the compiler
 * that builds this package, which may predate these entry points.
 */
const importModule = async <T>(specifier: string): Promise<T> =>
  (await import(specifier)) as T;

const loadApi = async () => {
  try {
    return {
      sync: await importModule<SyncModule>("typescript/sync"),
      fileSystem: await importModule<FileSystemModule>("typescript/fs"),
    };
  } catch (error) {
    throw new Error(
      "The installed version of TypeScript does not provide a compiler API. TypeScript 7.0 ships without one: use TypeScript 7.1 or later, or TypeScript 6 or earlier.",
      { cause: error }
    );
  }
};

const findConfigFile = (
  searchPath: string,
  configName = "tsconfig.json"
): string | undefined => {
  let directory = path.resolve(searchPath);
  for (;;) {
    const candidate = path.resolve(directory, configName);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
    const parent = path.dirname(directory);
    if (parent === directory) {
      return undefined;
    }
    directory = parent;
  }
};

const renameFile = (
  diagnostic: NativeDiagnostic,
  fileName: string,
  displayName: string
): NativeDiagnostic => ({
  ...diagnostic,
  fileName:
    diagnostic.fileName === fileName ? displayName : diagnostic.fileName,
  relatedInformation: diagnostic.relatedInformation?.map((related) =>
    renameFile(related, fileName, displayName)
  ),
});

/** Compiles snippets with the API of TypeScript 7.1 and later. */
export const createNativeCompiler = async ({
  workingDirectory,
  packageRoot,
  project,
}: CompilerSettings): Promise<Compiler> => {
  const { sync, fileSystem } = await loadApi();

  const configFile = findConfigFile(packageRoot, project);
  if (!configFile) {
    throw new Error(
      `Unable to find TypeScript configuration file in ${packageRoot}`
    );
  }

  const api = new sync.API({ cwd: workingDirectory });
  let compilerOptions: Record<string, unknown>;

  try {
    const { config, error } = api.readConfigFile(configFile);
    if (error) {
      throw new Error(
        `Error reading tsconfig from ${configFile}: ${sync.formatDiagnostics([error], api)}`
      );
    }
    compilerOptions = api.parseJsonConfigFileContent(config, {
      configDirectory: packageRoot,
    }).options;
  } catch (error) {
    api.close();
    throw error;
  }

  const rootDirectory =
    typeof compilerOptions.rootDir === "string" ? compilerOptions.rootDir : "";

  return {
    compile: ({ code, type, displayName }) => {
      const id = process.hrtime.bigint().toString();
      const fileName = path.resolve(
        workingDirectory,
        rootDirectory,
        `block-${id}.${type}`
      );

      const snapshot = api.createSnapshot({
        fileSystem: fileSystem.createFileSystemLayer([[fileName, code]]),
        createPrograms: [
          {
            rootFiles: [fileName],
            compilerOptions: {
              ...compilerOptions,
              noEmit: true,
              declaration: false,
              sourceMap: false,
              incremental: false,
              composite: false,
              declarationMap: false,
              noUnusedLocals: false,
            },
          },
        ],
      });

      try {
        const program = snapshot.operation.createdPrograms[0];
        /**
         * Like the language service of older versions, only report on the
         * snippet itself and not on the files that it imports.
         */
        const diagnostics = [
          ...program.getGlobalDiagnostics(),
          ...program.getProgramDiagnostics(),
          ...program.getSemanticDiagnostics(fileName),
          ...program.getSyntacticDiagnostics(fileName),
        ];
        const hasError = diagnostics.some(
          ({ category }) => category === ERROR_CATEGORY
        );

        if (!hasError) {
          return {
            hasError,
            diagnostics: [],
            diagnosticText: "",
            linesWithErrors: [],
          };
        }

        const linesWithErrors = new Set<number>();
        diagnostics.forEach((diagnostic) => {
          if (diagnostic.fileName === fileName && diagnostic.startPosition) {
            linesWithErrors.add(diagnostic.startPosition.line + 1);
          }
        });

        const renamedDiagnostics = diagnostics.map((diagnostic) =>
          renameFile(diagnostic, fileName, displayName)
        );

        const formatter = process.stdout.isTTY
          ? sync.formatDiagnosticsWithColorAndContext
          : sync.formatDiagnostics;

        return {
          hasError,
          diagnostics: renamedDiagnostics,
          diagnosticText: formatter(renamedDiagnostics, {
            getCanonicalFileName: (name) => name,
            getCurrentDirectory: () => workingDirectory,
            getNewLine: () => api.getNewLine(),
          }),
          linesWithErrors: [...linesWithErrors],
        };
      } finally {
        snapshot.dispose();
      }
    },
    dispose: () => api.close(),
  };
};
