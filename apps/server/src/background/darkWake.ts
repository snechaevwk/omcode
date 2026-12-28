import * as Effect from "effect/Effect";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type * as ProcessRunner from "../processRunner.ts";

/** `pmset -g systemstate` lists Graphics only in a full wake. */
const isDarkWakeSystemState = (systemState: string): boolean => {
  const capabilities = /Current System Capabilities are:(.*)/.exec(systemState)?.[1];
  return capabilities !== undefined && !capabilities.includes("Graphics");
};

/**
 * A sleeping Mac (lid closed or idle) still wakes for a few seconds at a time without graphics.
 * Work started then stalls when it sleeps again. False when unknown or not macOS.
 */
export const hostInDarkWake = Effect.fn("background.hostInDarkWake")(function* (
  runner: ProcessRunner.ProcessRunner["Service"],
) {
  if ((yield* HostProcess.Platform) !== "darwin") return false;
  const systemState = yield* runner
    .run({ command: "/usr/bin/pmset", args: ["-g", "systemstate"], timeout: "2 seconds" })
    .pipe(
      Effect.map(({ code, stdout }) => (code === 0 ? stdout : "")),
      Effect.orElseSucceed(() => ""),
    );
  return isDarkWakeSystemState(systemState);
});
