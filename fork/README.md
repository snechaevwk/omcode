# fork/

Tooling that belongs to this fork, not to T3 Code upstream.

Everything here is deliberately kept out of `scripts/`, which upstream owns and
wires into `package.json` and `knip.jsonc`. Keeping fork-local files in their
own top-level directory means upstream can never collide with them.

These files live on `work` and must never be committed to `main`, which is a
byte-for-byte mirror of `upstream/main`.

- `sync-fork.sh` is legacy tooling. **Do not run it:** it can push `work`
  directly and force-push `main`.

Upstream syncs fast-forward the remote `main` mirror, then merge upstream into
a separate `sync/upstream-YYYYMMDD` branch based on `origin/work`. Resolve conflicts
without dropping fork behavior, validate with `vp run check:changed upstream/main`,
and open a PR into `work`. Never push `work` directly or merge a sync PR automatically.
