import { paintInstructorCell } from "../extension/src/chip";
import { runContentScript } from "../extension/src/content-script";

const hooks = globalThis as {
  paintInstructorCell?: typeof paintInstructorCell;
  runContentScript?: typeof runContentScript;
};
hooks.paintInstructorCell = paintInstructorCell;
hooks.runContentScript = runContentScript;
