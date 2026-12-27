'use strict';

const fs = require('node:fs');
const path = require('node:path');
const vscode = require('vscode');
const { isEventForWorkspace, isExpiredSourceEvent, isPendingEvent } = require('./notification');
const { claimReminderMarker, releaseReminderMarker } = require('./notification-claims');
const { showCompletionNotification, showCompletionReminder } = require('./notification-ui');
const { findMatchingTerminal } = require('./terminal-matcher');

const UNMATCHED_FALLBACK_GRACE_MS = 2000;

const dataRoot = process.env.LOCAL_AGENT_COMPLETION_NOTIFIER_DATA_ROOT || path.join(
  process.env.LOCALAPPDATA || path.join(require('node:os').homedir(), 'AppData', 'Local'),
  'LocalAgentCompletionNotifier'
);
const pendingDirectory = path.join(dataRoot, 'pending');

async function activate(context) {
  const output = vscode.window.createOutputChannel('Local Agent Completion Notifier');
  context.subscriptions.push(output);
  await fs.promises.mkdir(pendingDirectory, { recursive: true });

  let scanRunning = false;
  let scanRequested = false;
  let notificationNumber = 0;
  const inFlight = new Set();

  const presentWithoutBlockingScan = (filePath, show, complete, releaseClaimOnError) => {
    void (async () => {
      try {
        await complete(await show());
      } catch (error) {
        if (releaseClaimOnError) {
          await releaseReminderMarker(fs.promises, filePath).catch(() => {});
        }
        if (error && error.code !== 'ENOENT') {
          output.appendLine(`Could not process ${path.basename(filePath)}: ${error.message}`);
        }
      } finally {
        inFlight.delete(filePath);
      }
    })();
  };

  const removeExpiredEvent = async (filePath) => {
    await fs.promises.unlink(filePath);
    await releaseReminderMarker(fs.promises, filePath);
    output.appendLine(`Removed expired terminal event: ${path.basename(filePath)}`);
  };

  const scanPending = async () => {
    if (scanRunning) {
      scanRequested = true;
      return;
    }
    scanRunning = true;
    try {
      do {
        scanRequested = false;
        const names = (await fs.promises.readdir(pendingDirectory))
          .filter((name) => name.endsWith('.json'))
          .sort();
        for (const name of names) {
          const filePath = path.join(pendingDirectory, name);
          if (inFlight.has(filePath)) continue;
          inFlight.add(filePath);
          let presentationStarted = false;
          try {
            const event = JSON.parse(await fs.promises.readFile(filePath, 'utf8'));
            if (!isPendingEvent(event)) {
              output.appendLine(`Ignored invalid event file: ${name}`);
              continue;
            }
            if (isExpiredSourceEvent(event)) {
              await removeExpiredEvent(filePath);
              continue;
            }
            if (!isEventForWorkspace(event, vscode.workspace.workspaceFolders || [])) {
              continue;
            }

            if (event.schemaVersion === 2 || event.schemaVersion === 3) {
              const terminal = await findMatchingTerminal(vscode.window.terminals, event.sourceProcesses);
              if (isExpiredSourceEvent(event)) {
                await removeExpiredEvent(filePath);
                continue;
              }
              if (!terminal) {
                if (Date.now() - Date.parse(event.completedAt) < UNMATCHED_FALLBACK_GRACE_MS) {
                  continue;
                }
                const markerPath = await claimReminderMarker(fs.promises, filePath);
                if (!markerPath) continue;
                presentationStarted = true;
                presentWithoutBlockingScan(filePath, () => showCompletionReminder(vscode, event, ++notificationNumber), async () => {
                  const providerName = event.provider === 'kiro' ? 'Kiro' : 'Codex';
                  output.appendLine(`Displayed a ${providerName} completion reminder without a terminal action because no unique terminal matched.`);
                  if (event.provider !== 'kiro') {
                    await fs.promises.unlink(filePath);
                    await releaseReminderMarker(fs.promises, filePath);
                  }
                }, true);
                continue;
              }
              const markerPath = event.schemaVersion === 2
                ? await claimReminderMarker(fs.promises, filePath) : null;
              if (event.schemaVersion === 2 && !markerPath) continue;
              presentationStarted = true;
              presentWithoutBlockingScan(filePath, () => showCompletionNotification(vscode, event, terminal, ++notificationNumber), async (focused) => {
                await fs.promises.unlink(filePath);
                await releaseReminderMarker(fs.promises, filePath);
                if (focused) {
                  let terminalPid = 'unavailable';
                  try { terminalPid = await terminal.processId; } catch { terminalPid = 'unavailable'; }
                  output.appendLine(`Terminal focus: "${terminal.name}" (PID ${terminalPid}); active=${vscode.window.activeTerminal === terminal}`);
                }
              }, Boolean(markerPath));
            } else {
              presentationStarted = true;
              presentWithoutBlockingScan(filePath, () => showCompletionNotification(vscode, event, undefined, ++notificationNumber), async () => {
                await fs.promises.unlink(filePath);
                await releaseReminderMarker(fs.promises, filePath);
              }, false);
            }
          } catch (error) {
            if (error && error.code !== 'ENOENT') {
              output.appendLine(`Could not process ${name}: ${error.message}`);
            }
          } finally {
            if (!presentationStarted) inFlight.delete(filePath);
          }
        }
      } while (scanRequested);
    } finally {
      scanRunning = false;
    }
  };

  const watcher = fs.watch(pendingDirectory, () => {
    void scanPending();
  });
  context.subscriptions.push({ dispose: () => watcher.close() });
  const poller = setInterval(() => {
    void scanPending();
  }, 2000);
  context.subscriptions.push({ dispose: () => clearInterval(poller) });
  await scanPending();
}

function deactivate() {}

module.exports = { activate, deactivate };
