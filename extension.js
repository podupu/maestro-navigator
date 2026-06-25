const vscode = require("vscode");
const fs = require("fs");
const path = require("path");
const os = require("os");
const { exec } = require("child_process");

const DEFAULTS = {
  pathKeys: ["runFlow", "runScript", "evalScript", "loadEnv", "file", "image"],
  flowIndicators: ["appId", "runFlow", "runScript", "onFlowStart", "onFlowComplete", "evalScript", "loadEnv"],
  terminalName: "Maestro Test",
  runCurrentFlowTemplate: 'maestro test ${envArgs} "${targetRelative}"',
  runCurrentFlowIosTemplate: 'maestro test ${envArgs} --platform ios "${targetRelative}"',
  runCurrentFlowAndroidTemplate: 'maestro test ${envArgs} --platform android "${targetRelative}"',
  runCurrentFolderTemplate: 'maestro test ${envArgs} "${targetRelative}"',
  runWorkspaceTemplate: "maestro test ${envArgs} .",
  envEnabled: true,
  envFiles: [".env"],
  envFileEncoding: "utf8",
  doctorEnabled: true,
  doctorRunOnFirstRun: true,
  doctorStopRunOnFailure: false,
  doctorChecks: ["maestro", "java", "adb", "xcode", "androidDevice", "iosSimulator"],
  doctorShowOutput: true,
};

const RUN_TEMPLATE_DEFAULTS = {
  currentFlowTemplate: DEFAULTS.runCurrentFlowTemplate,
  currentFlowIosTemplate: DEFAULTS.runCurrentFlowIosTemplate,
  currentFlowAndroidTemplate: DEFAULTS.runCurrentFlowAndroidTemplate,
  currentFolderTemplate: DEFAULTS.runCurrentFolderTemplate,
  workspaceTemplate: DEFAULTS.runWorkspaceTemplate,
};

const output = vscode.window.createOutputChannel("Maestro Navigator");

function activate(context) {
  const diagnostics = vscode.languages.createDiagnosticCollection("maestroNavigator");
  context.subscriptions.push(diagnostics, output);

  const yamlSelector = [{ language: "yaml" }];

  const linkProvider = vscode.languages.registerDocumentLinkProvider(yamlSelector, {
    provideDocumentLinks(document) {
      return getPathReferences(document).map((ref) => {
        const link = new vscode.DocumentLink(ref.range);
        if (fs.existsSync(ref.resolvedPath)) {
          link.target = vscode.Uri.file(ref.resolvedPath);
        }
        return link;
      });
    },
  });

  const definitionProvider = vscode.languages.registerDefinitionProvider(yamlSelector, {
    provideDefinition(document, position) {
      const ref = findPathReferenceAtPosition(document, position);
      if (!ref || !fs.existsSync(ref.resolvedPath)) {
        return null;
      }

      return new vscode.Location(vscode.Uri.file(ref.resolvedPath), new vscode.Position(0, 0));
    },
  });

  const hoverProvider = vscode.languages.registerHoverProvider(yamlSelector, {
    provideHover(document, position) {
      const ref = findPathReferenceAtPosition(document, position);
      if (!ref) {
        return null;
      }

      const exists = fs.existsSync(ref.resolvedPath);
      const md = new vscode.MarkdownString();
      md.appendMarkdown(`**Path:** ${ref.value}\n\n`);
      md.appendMarkdown(`**Resolved:** ${ref.resolvedPath}\n\n`);
      md.appendMarkdown(exists ? "$(check) Exists" : "$(warning) Missing file");

      if (exists && fs.statSync(ref.resolvedPath).isFile()) {
        try {
          const text = fs.readFileSync(ref.resolvedPath, "utf8").split(/\r?\n/).slice(0, 20).join("\n");
          if (text.trim()) {
            md.appendMarkdown("\n\nPreview:\n");
            md.appendCodeblock(text);
          }
        } catch {
          // Ignore preview read errors.
        }
      }

      return new vscode.Hover(md, ref.range);
    },
  });

  const codelensProvider = vscode.languages.registerCodeLensProvider(yamlSelector, {
    provideCodeLenses(document) {
      if (!isLikelyMaestroFlow(document)) {
        return [];
      }

      const top = new vscode.Range(0, 0, 0, 0);
      return [
        new vscode.CodeLens(top, {
          title: "Run Maestro Flow",
          command: "maestroNavigator.runCurrentFlow",
        }),
        new vscode.CodeLens(top, {
          title: "Run iOS",
          command: "maestroNavigator.runCurrentFlowIos",
        }),
        new vscode.CodeLens(top, {
          title: "Run Android",
          command: "maestroNavigator.runCurrentFlowAndroid",
        }),
        new vscode.CodeLens(top, {
          title: "Run Folder",
          command: "maestroNavigator.runCurrentFolder",
        }),
        new vscode.CodeLens(top, {
          title: "Run Workspace Flows",
          command: "maestroNavigator.runWorkspaceFlows",
        }),
        new vscode.CodeLens(top, {
          title: "Doctor",
          command: "maestroNavigator.runDoctor",
        }),
      ];
    },
  });

  context.subscriptions.push(linkProvider, definitionProvider, hoverProvider, codelensProvider);

  const refreshDiagnostics = (doc) => {
    if (doc && doc.languageId !== "yaml") {
      return;
    }

    if (!doc) {
      return;
    }

    const items = [];
    for (const ref of getPathReferences(doc)) {
      if (!fs.existsSync(ref.resolvedPath)) {
        items.push(
          new vscode.Diagnostic(
            ref.range,
            `Path not found: ${ref.value}`,
            vscode.DiagnosticSeverity.Warning
          )
        );
      }
    }
    diagnostics.set(doc.uri, items);
  };

  context.subscriptions.push(
    vscode.workspace.onDidOpenTextDocument(refreshDiagnostics),
    vscode.workspace.onDidChangeTextDocument((e) => refreshDiagnostics(e.document)),
    vscode.workspace.onDidSaveTextDocument(refreshDiagnostics),
    vscode.workspace.onDidCloseTextDocument((doc) => diagnostics.delete(doc.uri)),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("maestroNavigator")) {
        vscode.workspace.textDocuments.forEach(refreshDiagnostics);
      }
    })
  );

  vscode.workspace.textDocuments.forEach(refreshDiagnostics);

  context.subscriptions.push(
    vscode.commands.registerCommand("maestroNavigator.runCurrentFlow", async () => {
      await runFromTemplate(context, "currentFlowTemplate", "currentFlow");
    }),
    vscode.commands.registerCommand("maestroNavigator.runCurrentFlowIos", async () => {
      await runFromTemplate(context, "currentFlowIosTemplate", "currentFlow");
    }),
    vscode.commands.registerCommand("maestroNavigator.runCurrentFlowAndroid", async () => {
      await runFromTemplate(context, "currentFlowAndroidTemplate", "currentFlow");
    }),
    vscode.commands.registerCommand("maestroNavigator.runCurrentFolder", async () => {
      await runFromTemplate(context, "currentFolderTemplate", "currentFolder");
    }),
    vscode.commands.registerCommand("maestroNavigator.runWorkspaceFlows", async () => {
      await runFromTemplate(context, "workspaceTemplate", "workspace");
    }),
    vscode.commands.registerCommand("maestroNavigator.runDoctor", async () => {
      const editor = vscode.window.activeTextEditor;
      const workspaceRoot = editor
        ? getWorkspaceRoot(editor.document.uri)
        : getDefaultWorkspaceRoot();

      if (!workspaceRoot) {
        vscode.window.showWarningMessage("No workspace folder is open.");
        return;
      }

      const result = await runDoctorChecks(workspaceRoot);
      vscode.window.showInformationMessage(
        result.ok ? "Maestro doctor checks passed." : "Maestro doctor checks found issues."
      );
    })
  );
}

function deactivate() {}

function getConfig() {
  return vscode.workspace.getConfiguration("maestroNavigator");
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripYamlValue(raw) {
  if (!raw) {
    return "";
  }

  let value = raw.trim();
  value = value.replace(/\s+#.*$/, "").trim();

  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    value = value.slice(1, -1);
  }

  return value.trim();
}

function resolvePathInfo(document, value) {
  if (path.isAbsolute(value)) {
    return {
      resolvedPath: value,
      triedPaths: [value],
    };
  }

  const docRelative = path.resolve(path.dirname(document.uri.fsPath), value);
  const triedPaths = [docRelative];
  if (fs.existsSync(docRelative)) {
    return {
      resolvedPath: docRelative,
      triedPaths,
    };
  }

  const workspaceRoot = getWorkspaceRoot(document.uri);
  if (workspaceRoot) {
    const workspaceRelative = path.resolve(workspaceRoot, value);
    triedPaths.push(workspaceRelative);
    if (fs.existsSync(workspaceRelative)) {
      return {
        resolvedPath: workspaceRelative,
        triedPaths,
      };
    }
  }

  return {
    resolvedPath: docRelative,
    triedPaths,
  };
}

function getPathReferences(document) {
  const cfg = getConfig();
  const keys = cfg.get("pathKeys", DEFAULTS.pathKeys);
  if (!Array.isArray(keys) || keys.length === 0) {
    return [];
  }

  const keyPattern = keys.map(escapeRegex).join("|");
  const pattern = new RegExp(`^\\s*(?:-\\s*)?(${keyPattern})\\s*:\\s*(.+?)\\s*$`);
  const refs = [];

  for (let i = 0; i < document.lineCount; i += 1) {
    const line = document.lineAt(i);
    const match = line.text.match(pattern);
    if (!match) {
      continue;
    }

    const rawValue = stripYamlValue(match[2]);
    if (!rawValue) {
      continue;
    }

    if (rawValue.startsWith("[") || rawValue.startsWith("{")) {
      continue;
    }

    const valueIndex = line.text.indexOf(match[2]);
    const range = new vscode.Range(i, valueIndex, i, valueIndex + match[2].length);

    const pathInfo = resolvePathInfo(document, rawValue);

    refs.push({
      key: match[1],
      value: rawValue,
      range,
      resolvedPath: pathInfo.resolvedPath,
      triedPaths: pathInfo.triedPaths,
    });
  }

  return refs;
}

function findPathReferenceAtPosition(document, position) {
  return getPathReferences(document).find((ref) => ref.range.contains(position));
}

function isLikelyMaestroFlow(document) {
  const indicators = getConfig().get("flowIndicators", DEFAULTS.flowIndicators);
  if (!Array.isArray(indicators) || indicators.length === 0) {
    return false;
  }

  const text = document.getText();
  return indicators.some((key) => {
    const re = new RegExp(`(^|\\n)\\s*(?:-\\s*)?${escapeRegex(key)}\\s*:`, "m");
    return re.test(text);
  });
}

function getWorkspaceRoot(uri) {
  const folder = vscode.workspace.getWorkspaceFolder(uri);
  if (folder) {
    return folder.uri.fsPath;
  }
  return getDefaultWorkspaceRoot();
}

function getDefaultWorkspaceRoot() {
  const folder = vscode.workspace.workspaceFolders?.[0];
  return folder ? folder.uri.fsPath : null;
}

function shellQuote(value) {
  if (value === "") {
    return "''";
  }
  if (/^[A-Za-z0-9_./:@-]+$/.test(value)) {
    return value;
  }
  return `'${value.replace(/'/g, `'\\''`)}'`;
}

function parseEnvFile(content) {
  const env = {};
  const lines = content.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }

    const match = trimmed.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) {
      continue;
    }

    const key = match[1];
    let value = match[2].trim();
    let wasQuoted = false;

    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
      wasQuoted = true;
    }

    if (!wasQuoted) {
      value = value.replace(/\s+#.*$/, "").trim();
    }

    if (key) {
      env[key] = value;
    }
  }
  return env;
}

function buildEnvArgs(workspaceRoot) {
  const cfg = getConfig();
  if (!cfg.get("env.enabled", DEFAULTS.envEnabled)) {
    return "";
  }

  const files = cfg.get("env.files", DEFAULTS.envFiles);
  const envMap = {};

  for (const file of files) {
    if (typeof file !== "string" || !file.trim()) {
      continue;
    }

    const envPath = path.resolve(workspaceRoot, file);
    if (!fs.existsSync(envPath)) {
      continue;
    }

    try {
      const fileEncoding = cfg.get("env.fileEncoding", DEFAULTS.envFileEncoding);
      const content = fs.readFileSync(envPath, fileEncoding);
      Object.assign(envMap, parseEnvFile(content));
    } catch (err) {
      output.appendLine(`Failed to read env file ${envPath}: ${String(err.message || err)}`);
    }
  }

  return Object.entries(envMap)
    .map(([key, value]) => `-e ${shellQuote(`${key}=${value}`)}`)
    .join(" ");
}

function renderTemplate(template, vars) {
  return template.replace(/\$\{([^}]+)\}/g, (_, key) => {
    if (Object.prototype.hasOwnProperty.call(vars, key)) {
      return vars[key] || "";
    }
    return "";
  });
}

function runCommandInTerminal(command) {
  const terminalName = getConfig().get("terminalName", DEFAULTS.terminalName);
  let terminal = vscode.window.terminals.find((t) => t.name === terminalName);
  if (!terminal) {
    terminal = vscode.window.createTerminal(terminalName);
  }
  terminal.show(true);
  terminal.sendText(command, true);
}

function execCheck(command, cwd) {
  return new Promise((resolve) => {
    exec(command, { cwd, timeout: 15000 }, (error, stdout, stderr) => {
      resolve({
        ok: !error,
        stdout: stdout || "",
        stderr: stderr || "",
        error,
      });
    });
  });
}

async function runSingleDoctorCheck(check, workspaceRoot) {
  if (check === "maestro") {
    const res = await execCheck("maestro --version", workspaceRoot);
    return { name: check, ok: res.ok, details: res.stdout || res.stderr || "no output" };
  }

  if (check === "java") {
    const res = await execCheck("java -version", workspaceRoot);
    return { name: check, ok: res.ok, details: res.stdout || res.stderr || "no output" };
  }

  if (check === "adb") {
    const res = await execCheck("adb version", workspaceRoot);
    return { name: check, ok: res.ok, details: res.stdout || res.stderr || "no output" };
  }

  if (check === "xcode") {
    if (os.platform() !== "darwin") {
      return { name: check, ok: true, details: "skipped on non-macOS" };
    }
    const res = await execCheck("xcodebuild -version", workspaceRoot);
    return { name: check, ok: res.ok, details: res.stdout || res.stderr || "no output" };
  }

  if (check === "androidDevice") {
    const res = await execCheck("adb devices", workspaceRoot);
    const lines = (res.stdout || "").split(/\r?\n/).map((line) => line.trim());
    const hasDevice = lines.some((line) => /\sdevice$/.test(line) && !line.startsWith("List of devices"));
    return {
      name: check,
      ok: res.ok && hasDevice,
      details: res.stdout || res.stderr || "no output",
    };
  }

  if (check === "iosSimulator") {
    if (os.platform() !== "darwin") {
      return { name: check, ok: true, details: "skipped on non-macOS" };
    }
    const res = await execCheck("xcrun simctl list devices booted", workspaceRoot);
    const hasBooted = /\(Booted\)/.test(res.stdout || "");
    return {
      name: check,
      ok: res.ok && hasBooted,
      details: res.stdout || res.stderr || "no output",
    };
  }

  return { name: check, ok: false, details: "unsupported check" };
}

async function runDoctorChecks(workspaceRoot) {
  const cfg = getConfig();
  const enabled = cfg.get("doctor.enabled", DEFAULTS.doctorEnabled);
  const checks = cfg.get("doctor.checks", DEFAULTS.doctorChecks);
  const showOutput = cfg.get("doctor.showOutput", DEFAULTS.doctorShowOutput);

  if (!enabled) {
    return { ok: true, checks: [] };
  }

  output.appendLine("Maestro doctor checks starting...");

  const results = [];
  for (const check of checks) {
    const result = await runSingleDoctorCheck(check, workspaceRoot);
    results.push(result);

    const status = result.ok ? "PASS" : "FAIL";
    output.appendLine(`[${status}] ${check}`);
    if (result.details) {
      output.appendLine(result.details.trim());
    }
  }

  const ok = results.every((r) => r.ok);
  output.appendLine(ok ? "Doctor checks passed." : "Doctor checks failed.");

  if (showOutput) {
    output.show(true);
  }

  return { ok, checks: results };
}

function getTargetInfo(targetKind) {
  const editor = vscode.window.activeTextEditor;
  if (!editor) {
    return null;
  }

  const filePath = editor.document.uri.fsPath;
  const workspaceRoot = getWorkspaceRoot(editor.document.uri);
  if (!workspaceRoot) {
    return null;
  }

  if (targetKind === "currentFlow") {
    return {
      workspaceRoot,
      cwd: path.dirname(filePath),
      target: filePath,
      targetRelative: path.relative(workspaceRoot, filePath) || ".",
      targetDir: path.dirname(filePath),
      targetDirRelative: path.relative(workspaceRoot, path.dirname(filePath)) || ".",
    };
  }

  if (targetKind === "currentFolder") {
    const folder = path.dirname(filePath);
    return {
      workspaceRoot,
      cwd: folder,
      target: folder,
      targetRelative: path.relative(workspaceRoot, folder) || ".",
      targetDir: folder,
      targetDirRelative: path.relative(workspaceRoot, folder) || ".",
    };
  }

  const target = workspaceRoot;
  return {
    workspaceRoot,
    cwd: workspaceRoot,
    target,
    targetRelative: ".",
    targetDir: workspaceRoot,
    targetDirRelative: ".",
  };
}

async function runFromTemplate(context, templateSettingKey, targetKind) {
  const cfg = getConfig();
  const targetInfo = getTargetInfo(targetKind);

  if (!targetInfo) {
    vscode.window.showWarningMessage("Open a YAML flow file in a workspace first.");
    return;
  }

  const doctorEnabled = cfg.get("doctor.enabled", DEFAULTS.doctorEnabled);
  const runOnFirstRun = cfg.get("doctor.runOnFirstRun", DEFAULTS.doctorRunOnFirstRun);
  const stopOnFailure = cfg.get("doctor.stopRunOnFailure", DEFAULTS.doctorStopRunOnFailure);

  if (doctorEnabled && runOnFirstRun) {
    const doctorStateKey = `doctorRan:${targetInfo.workspaceRoot}`;
    const hasRun = context.workspaceState.get(doctorStateKey, false);

    if (!hasRun) {
      const result = await runDoctorChecks(targetInfo.workspaceRoot);
      await context.workspaceState.update(doctorStateKey, true);

      if (!result.ok && stopOnFailure) {
        vscode.window.showErrorMessage("Doctor checks failed. Command not executed.");
        return;
      }
    }
  }

  const fallbackTemplate = RUN_TEMPLATE_DEFAULTS[templateSettingKey] || "";
  const template = cfg.get(`run.${templateSettingKey}`, fallbackTemplate);
  if (!template || typeof template !== "string") {
    vscode.window.showErrorMessage(`Missing run template setting: maestroNavigator.run.${templateSettingKey}`);
    return;
  }

  const envArgs = buildEnvArgs(targetInfo.workspaceRoot);
  const command = renderTemplate(template, {
    workspaceRoot: targetInfo.workspaceRoot,
    cwd: targetInfo.cwd,
    target: targetInfo.target,
    targetRelative: targetInfo.targetRelative,
    targetDir: targetInfo.targetDir,
    targetDirRelative: targetInfo.targetDirRelative,
    envArgs,
  });

  runCommandInTerminal(command);
}

module.exports = {
  activate,
  deactivate,
};
