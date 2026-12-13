# Image tags and how a release image is published

Image: `ghcr.io/codinglossy/fatcat-ai` (public package, same as the open-source repository; the address follows the repository, so docs use the `FATCAT_AI_IMAGE` variable). Platforms: `linux/amd64` and `linux/arm64`. Workflow: `.github/workflows/release.yml`. Decision record: ADR 0032.

## Nothing is pushed by default

| Trigger                                                        | Builds                                          | Pushes to GHCR                             |
| -------------------------------------------------------------- | ----------------------------------------------- | ------------------------------------------ |
| Pull request that touches `docker/Dockerfile` or the workflow  | yes (each platform, native runner, smoke check) | no                                         |
| Manual run (`workflow_dispatch`) with `push` = false (default) | yes                                             | no                                         |
| Manual run with `push` = true                                  | yes                                             | yes, **only** the tag `sha-<7 characters>` |
| A pushed `v*` tag                                              | yes                                             | yes, the tags below                        |

A manual run never creates `latest` or a version tag. Only a `v*` tag does, and tags are created by the owner after confirming the release.

A `v*` tag is checked first: `node scripts/check-version.mjs "$GITHUB_REF_NAME"` must pass (every package under `apps/` and `packages/` has the root version, and the tag is `v<version>`), otherwise nothing is pushed. After the image is pushed, the `github-release` job creates or updates the **draft** GitHub Release `vX.Y.Z` with the matching `CHANGELOG.md` section (`scripts/release-notes.mjs`). The desktop workflow (`desktop-vX.Y.Z` tag) uploads the installers, `SHA256SUMS` and `SHA256SUMS.cosign.bundle` to the same Release `vX.Y.Z`. The Release stays a draft until the owner publishes it.

## Tag policy for `v1.2.3`

| Image tag     | Meaning                                                                |
| ------------- | ---------------------------------------------------------------------- |
| `1.2.3`       | exactly this release                                                   |
| `1.2`         | latest patch of 1.2                                                    |
| `1`           | latest minor of 1.x (not for `v0.*`)                                   |
| `latest`      | latest stable release (not for pre-release tags such as `v1.0.0-rc.1`) |
| `sha-abc1234` | the commit the image was built from                                    |

Pre-release tags (`v1.0.0-rc.1`) get `1.0.0-rc.1` and `sha-<7>` only. Images carry provenance (`mode=max`) and an SBOM attestation. cosign signing is postponed to 1.0.x (development plan section 16 item 5 concerns the desktop packages).

## Checking that nothing was published

Useful before the first tag of a version (it reports any `v*` tag, so after 1.0.0 it is expected to exit 1).

```bash
node scripts/check-no-release.mjs            # tags on origin, GitHub Releases, GHCR tags; exit 0 = none of the three exists
```

## Publishing a release X.Y.Z (发布 X.Y.Z 的步骤)

Done by the owner after `release/vX.Y.Z` is merged. Replace `X.Y.Z` with the version (for example `1.1.0`).

1. Once only (done for 1.0.0): GitHub repository Settings → Code security → **Private vulnerability reporting** → Enable (`SECURITY.md` points to it).
2. Locally: `git switch main && git pull --ff-only`, then check that `node scripts/check-version.mjs vX.Y.Z` passes.
3. Create and push both tags together:

   ```bash
   git tag -a vX.Y.Z -m "FatCat-AI X.Y.Z"
   git tag -a desktop-vX.Y.Z -m "FatCat-AI desktop X.Y.Z"
   git push origin vX.Y.Z desktop-vX.Y.Z
   ```

4. In Actions, wait until both `Release image` and `Desktop release` succeed (the arm64 image can take more than an hour).
5. Check the image from any machine with `docker pull ghcr.io/codinglossy/fatcat-ai:X.Y.Z`. Only the first push of the package needed a visibility change (GitHub profile → Packages → `fatcat-ai` → Package settings → Change visibility → **Public**, done for 1.0.0).
6. Sign the desktop update on your own computer (since 1.1.0; ADR 0044 "自动更新" supplement). The update-signing private key stays on your machine and is never put in the repository or GitHub Secrets (`pnpm check:workflow-secrets` enforces this):

   ```bash
   gh release download vX.Y.Z --dir release-vX.Y.Z --repo CodingLossy/FatCat-AI
   node apps/desktop/scripts/sign-update.mjs release-vX.Y.Z --key <path to your private key> --tag vX.Y.Z
   gh release upload vX.Y.Z release-vX.Y.Z/*.sig release-vX.Y.Z/latest.json --repo CodingLossy/FatCat-AI
   ```

   On Windows `cmd.exe` (it does not expand `*`; the current key is `%USERPROFILE%\.tauri\fatcat-ai-update-2.key`, key ID `391505764011FB05`):

   ```bat
   gh release download vX.Y.Z --dir release-vX.Y.Z --repo CodingLossy/FatCat-AI
   node apps\desktop\scripts\sign-update.mjs release-vX.Y.Z --key "%USERPROFILE%\.tauri\fatcat-ai-update-2.key" --tag vX.Y.Z
   for %f in (release-vX.Y.Z\*.sig release-vX.Y.Z\latest.json) do gh release upload vX.Y.Z "%f" --repo CodingLossy/FatCat-AI
   ```

   The script signs the Windows NSIS installer (`*-setup.exe`), the AppImage and the macOS `*.app.tar.gz` (it asks for the key password), and writes `latest.json`. Installed desktop apps only read `latest.json` from the latest published (non-draft, non-prerelease) Release, so nothing reaches users before step 7. Do not skip this step: a published Release without `latest.json` leaves installed desktop apps without an update. Before tagging, check that you still know the key password by signing any file once (1.1.0 was published unsigned because the first key's password was lost; see ADR 0044 "更换更新签名密钥"). Lost key: users cannot update automatically any more; generate a new pair, put the new public key in `tauri.conf.json`, and tell users to install that release by hand once.

7. Open the draft Release `vX.Y.Z`: check the notes, the installers for all three systems, `SHA256SUMS`, `SHA256SUMS.cosign.bundle`, the `.sig` files and `latest.json` → **Publish release**.
8. If something goes wrong: while the image has not been pushed yet, delete the tag (`git push origin :refs/tags/vX.Y.Z` and locally `git tag -d vX.Y.Z`), fix it and tag again. **Once the image or the Release is published, do not move the tag**; release the next patch version (X.Y.Z+1) instead.
9. If only the `draft GitHub Release` job failed (the image is already on GHCR), do not re-run it: a re-run uses the workflow and scripts of the tagged commit. Update the notes of the draft from an up-to-date `main` instead: `node scripts/release-notes.mjs X.Y.Z > notes.md && gh release edit vX.Y.Z --notes-file notes.md`. The release notes keep whole `###` subsections of the CHANGELOG section up to about 100,000 bytes (GitHub allows 125,000 characters) and link to the full CHANGELOG for the rest; 1.0.0 contains the whole history, so it is cut.
