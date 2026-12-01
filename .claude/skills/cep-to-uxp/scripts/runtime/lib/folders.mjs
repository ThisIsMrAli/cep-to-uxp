import { execFile } from "node:child_process";
import path from "node:path";

const title = "Choose the new UXP project folder";
const macDialog = `
  ObjC.import("AppKit");
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyAccessory);
  const panel = $.NSOpenPanel.openPanel;
  panel.title = "${title}";
  panel.canChooseFiles = false;
  panel.canChooseDirectories = true;
  panel.canCreateDirectories = true;
  panel.allowsMultipleSelection = false;
  app.activateIgnoringOtherApps(true);
  panel.runModal === $.NSModalResponseOK ? ObjC.unwrap(panel.URL.path) : "";
`;
const windowsDialog = [
  "Add-Type -AssemblyName System.Windows.Forms",
  "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8",
  "$dialog = New-Object System.Windows.Forms.FolderBrowserDialog",
  "$dialog.Description = 'Choose the new UXP project folder'",
  "if ($dialog.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::WriteLine($dialog.SelectedPath) }",
  "$dialog.Dispose()"
].join("; ");

export function chooseFolder() {
  const platform = process.platform;
  const picker = {
    darwin: ["/usr/bin/osascript", ["-l", "JavaScript", "-e", macDialog]],
    win32: ["powershell.exe", ["-NoProfile", "-STA", "-Command", windowsDialog]],
    linux: ["zenity", ["--file-selection", "--directory", "--title", title]]
  }[platform];
  if (!picker) throw new Error("A native folder picker is unavailable here. Enter the destination path.");

  return new Promise((resolve, reject) => {
    execFile(picker[0], picker[1], { encoding: "utf8", windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        const canceled = platform === "linux" && error.code === 1 && !stderr.trim();
        if (canceled) return resolve(null);
        return reject(new Error("Could not open the native folder picker. Enter the destination path."));
      }
      const selected = stdout.replace(/\r?\n$/, "");
      resolve(selected ? path.normalize(selected) : null);
    });
  });
}
