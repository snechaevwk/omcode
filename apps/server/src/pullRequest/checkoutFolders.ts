// The folders a person listed in Settings, whose checkouts agents may open pull requests from
// without the checkout being a project folder first.
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import { isFilesystemRoot } from "../worktreesDirectory.ts";

/**
 * Whether `checkout` is the root of a Git checkout below one of `folders`. Both sides are compared
 * by where their links lead, so a link inside a folder cannot pass for a repository outside it.
 */
export const isCheckoutInFolders = Effect.fn("checkoutFolders.isCheckoutInFolders")(function* (
  checkout: string,
  folders: ReadonlyArray<string>,
) {
  if (folders.length === 0) return false;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  if (!path.isAbsolute(checkout)) return false;
  const real = (target: string) =>
    fs.realPath(path.resolve(target)).pipe(Effect.orElseSucceed(() => null));
  const candidate = yield* real(checkout);
  if (candidate === null) return false;
  // A checkout's root holds `.git`: a folder in a clone, a file in a linked worktree.
  const isRoot = yield* fs
    .exists(path.join(candidate, ".git"))
    .pipe(Effect.orElseSucceed(() => false));
  if (!isRoot) return false;
  const home = yield* HostProcess.HomeDirectory;
  for (const folder of folders) {
    const expanded = expandHomePath(folder, home);
    if (!path.isAbsolute(expanded)) continue;
    const root = yield* real(expanded);
    if (root === null || isFilesystemRoot(root, path) || root === candidate) continue;
    if (isWithinRoot(path, candidate, root)) return true;
  }
  return false;
});
