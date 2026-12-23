// UPDATER_V1 — exit codes shared by the server, update-cli.js and EasyMed.cmd.
// EasyMed.cmd tests these numbers literally; keep them in step.
// (On Windows a Node crash by abort() or out-of-memory exits 134, never one of these.)
export const UPDATE_APPLIED_EXIT = 75;   // the server stopped for an update: EasyMed.cmd goes to :boot, which switches
                                         // (also update-cli crashed: it staged a fix for a confirmed version that keeps crashing)
// (Node itself used 3 for an internal bootstrap parse error; with a valid node.exe that never occurs.)
export const PORT_BUSY_EXIT = 3;         // port 9000 taken by someone else or blocked by Windows: never a reason to roll back
export const ALREADY_RUNNING_EXIT = 4;   // update-cli: another EasyMed holds the single-instance lock: EasyMed.cmd says so and exits
export const NOT_CONFIRMED_EXIT = 5;     // the server could not mark started/confirmed: the launcher treats it like a crash
export const DATA_MISSING_EXIT = 6;      // the database is missing, empty or damaged: never roll back, never loop; EasyMed.cmd shows a message and waits
export const INSTALL_BROKEN_EXIT = 7;    // update-cli boot: no usable version can be linked as current: EasyMed.cmd shows a message (run recover.cmd or setup) and waits
export const RECOVER_NOT_DONE_EXIT = 8;  // update-cli recover only: it did not go back (it must wait, or failed): recover.cmd shows why and waits, without "start EasyMed again"
