import { PackageDefinition } from "./PackageInfo";
import { CodeBlockExtractor } from "./CodeBlockExtractor";
import { LocalImportSubstituter } from "./LocalImportSubstituter";
import { Compiler, createCompiler, SnippetDiagnostic } from "./Compiler";

export type { SnippetDiagnostic } from "./Compiler";

type CodeBlock = {
  readonly file: string;
  readonly index: number;
  readonly snippet: string;
  readonly sanitisedCode: string;
  readonly type: "ts" | "tsx";
};

export type SnippetCompilationResult = {
  readonly file: string;
  readonly index: number;
  readonly snippet: string;
  readonly linesWithErrors: number[];
  readonly error?: CompilationError | Error;
};

export class CompilationError extends Error {
  diagnosticCodes: number[];
  name: string;
  diagnosticText: string;
  diagnostics: SnippetDiagnostic[];

  constructor(diagnosticText: string, diagnostics?: SnippetDiagnostic[]) {
    super(diagnosticText);
    this.name = this.constructor.name;
    this.diagnosticText = diagnosticText;
    this.diagnosticCodes = diagnostics?.map(({ code }) => code) ?? [];
    this.diagnostics = diagnostics ?? [];
  }
}

export class SnippetCompiler {
  constructor(
    private readonly workingDirectory: string,
    private readonly packageDefinition: PackageDefinition,
    private readonly project?: string
  ) {}

  async compileSnippets(
    documentationFiles: string[]
  ): Promise<SnippetCompilationResult[]> {
    const results: SnippetCompilationResult[] = [];
    const compiler = await createCompiler({
      workingDirectory: this.workingDirectory,
      packageRoot: this.packageDefinition.packageRoot,
      project: this.project,
    });

    try {
      const examples = await this.extractAllCodeBlocks(documentationFiles);

      for (const example of examples) {
        const result = this.testCodeCompilation(compiler, example);
        results.push(result);

        // Yield to event loop
        await new Promise((resolve) => setImmediate(resolve));
      }
    } finally {
      compiler.dispose();
    }
    return results;
  }

  private async extractAllCodeBlocks(documentationFiles: string[]) {
    const importSubstituter = new LocalImportSubstituter(
      this.packageDefinition
    );

    const codeBlocks = await Promise.all(
      documentationFiles.map(
        async (file) =>
          await this.extractFileCodeBlocks(file, importSubstituter)
      )
    );
    return codeBlocks.flat();
  }

  private async extractFileCodeBlocks(
    file: string,
    importSubstituter: LocalImportSubstituter
  ): Promise<CodeBlock[]> {
    const blocks = await CodeBlockExtractor.extract(file);
    return blocks.map(({ code, type }, index) => {
      return {
        file,
        type,
        snippet: code,
        index: index + 1,
        sanitisedCode: this.sanitiseCodeBlock(importSubstituter, code),
      };
    });
  }

  private sanitiseCodeBlock(
    importSubstituter: LocalImportSubstituter,
    block: string
  ): string {
    const localisedBlock =
      importSubstituter.substituteLocalPackageImports(block);
    return localisedBlock;
  }

  private testCodeCompilation(
    compiler: Compiler,
    example: CodeBlock
  ): SnippetCompilationResult {
    try {
      const { hasError, diagnostics, diagnosticText, linesWithErrors } =
        compiler.compile({
          code: example.sanitisedCode,
          type: example.type,
          displayName: `${example.file} → Code Block ${example.index}`,
        });

      if (!hasError) {
        return {
          snippet: example.snippet,
          file: example.file,
          index: example.index,
          linesWithErrors: [],
        };
      }

      const error = new CompilationError(
        `⨯ Unable to compile TypeScript:\n${diagnosticText}`,
        diagnostics
      );

      return {
        snippet: example.snippet,
        file: example.file,
        error: error,
        index: example.index,
        linesWithErrors,
      };
    } catch (rawError) {
      const error =
        rawError instanceof Error ? rawError : new Error(String(rawError));

      return {
        snippet: example.snippet,
        error: error,
        linesWithErrors: [],
        file: example.file,
        index: example.index,
      };
    }
  }
}
