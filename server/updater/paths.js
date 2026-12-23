import path from 'node:path';

// UPDATER_V1 — every path of an installed Chilla folder, from its root:
//   EasyMed.cmd  recover.cmd  runtime\node.exe  versions\<v>\  current -> versions\<v>
//   update-tmp\ (downloads in flight)  data\ (shared by every version)
export function layout(root) {
  const r = path.resolve(root);
  const dataDir = path.join(r, 'data');
  return {
    root: r,
    versionsDir: path.join(r, 'versions'),
    current: path.join(r, 'current'),
    tmpDir: path.join(r, 'update-tmp'),
    dataDir,
    dbFile: path.join(dataDir, 'easymed.db'),
    backupsDir: path.join(dataDir, 'backups'),
    stateFile: path.join(dataDir, 'update-state.json'),
    logFile: path.join(dataDir, 'update.log'),
    configFile: path.join(dataDir, 'update.json'),
    // best-effort bookkeeping (message dedupe, crash and retry counts, switch back-off):
    // losing it costs at most a repeated message; update-state.json keeps what matters
    memoFile: path.join(dataDir, 'update-memo.json'),
  };
}
