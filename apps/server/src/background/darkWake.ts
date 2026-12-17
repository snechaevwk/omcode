import * as Effect from "effect/Effect";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as HostProcess from "@t3tools/shared/HostProcess";

/** `pmset -g systemstate` lists Graphics only in a full wake. */
export const isDarkWakeSystemState = (systemState: string): boolean => {
  const capabilities = /Current System Capabilities are:(.*)/.exec(systemState)?.[1];
  return capabilities !== undefined && !capabilities.includes("Graphics");
};

/**
 * A sleeping Mac (lid closed or idle) still wakes for a few seconds at a time without graphics.
 * Work started then stalls when it sleeps again. False when unknown or not macOS.
 */
export const hostInDarkWake = Effect.fn("background.hostInDarkWake")(function* (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
) {
  if ((yield* HostProcess.Platform) !== "darwin") return false;
  const systemState = yield* spawner
    .string(
      ChildProcess.make("/usr/bin/pmset", ["-g", "systemstate"], {
        stdin: "ignore",
        stderr: "ignore",
      }),
    )
    .pipe(
      Effect.timeout("2 seconds"),
      Effect.orElseSucceed(() => ""),
    );
  return isDarkWakeSystemState(systemState);
});
