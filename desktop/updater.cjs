/* eslint-disable @typescript-eslint/no-require-imports */
/**
 * Zero-cost GitHub Releases in-app updater for Skydive macOS builds.
 *
 * - Reads `repository` from package.json (or SKYDIVE_UPDATE_REPO env var).
 *   If unset, cleanly disables itself without errors.
 * - Compares `app.getVersion()` against the latest GitHub Release tag.
 * - Downloads the `.zip` asset to /tmp/skydive-update.zip, verifies size > 0,
 *   spawns a detached helper script that waits for the current PID to exit,
 *   unzips to /tmp/skydive-new/, replaces /Applications/Skydive.app, runs
 *   `xattr -cr /Applications/Skydive.app`, cleans /tmp, and relaunches.
 * - Never touches ~/.skydive/ so user .env, Keychain, and owner_voiceprint.json
 *   remain 100% intact across updates.
 */

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const https = require("node:https");
const path = require("node:path");

const UPDATE_ZIP_PATH = "/tmp/skydive-update.zip";
const UPDATE_EXTRACT_DIR = "/tmp/skydive-new";
const TARGET_APP_PATH = "/Applications/Skydive.app";
const DEFAULT_UPDATE_REPO = ""; // Set "owner/repo" or add "repository" to package.json.

function parseRepoSlug(raw) {
  if (!raw) return null;
  const text = typeof raw === "string" ? raw : typeof raw.url === "string" ? raw.url : "";
  const cleaned = text.trim();
  if (!cleaned) return null;
  const ghMatch = cleaned.match(/github\.com[/:]([^/\s]+)\/([^/\s#?]+)/i);
  if (ghMatch) {
    return `${ghMatch[1]}/${ghMatch[2].replace(/\.git$/i, "")}`;
  }
  if (/^[^/\s]+\/[^/\s]+$/.test(cleaned)) {
    return cleaned.replace(/\.git$/i, "");
  }
  return null;
}

function resolveUpdateRepo(appRoot) {
  if (process.env.SKYDIVE_UPDATE_REPO) {
    const slug = parseRepoSlug(process.env.SKYDIVE_UPDATE_REPO);
    if (slug) return slug;
  }
  try {
    const pkgPath = path.join(appRoot, "package.json");
    if (fs.existsSync(pkgPath)) {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      const slug = parseRepoSlug(pkg.repository);
      if (slug) return slug;
    }
  } catch {
    // Ignore parse errors.
  }
  return parseRepoSlug(DEFAULT_UPDATE_REPO);
}

function compareVersions(currentRaw, latestRaw) {
  const parse = (v) =>
    String(v || "0.0.0")
      .trim()
      .replace(/^v/i, "")
      .split("-")[0]
      .split(".")
      .map((n) => {
        const num = Number.parseInt(n, 10);
        return Number.isFinite(num) ? num : 0;
      });
  const a = parse(currentRaw);
  const b = parse(latestRaw);
  const len = Math.max(a.length, b.length, 3);
  for (let i = 0; i < len; i++) {
    const av = a[i] || 0;
    const bv = b[i] || 0;
    if (bv > av) return 1;
    if (bv < av) return -1;
  }
  return 0;
}

function fetchJson(url, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          "User-Agent": "Skydive-Updater",
          Accept: "application/vnd.github+json",
        },
        timeout: timeoutMs,
      },
      (res) => {
        if (
          res.statusCode &&
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location
        ) {
          res.resume();
          fetchJson(res.headers.location, timeoutMs).then(resolve, reject);
          return;
        }
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => {
          if (!res.statusCode || res.statusCode >= 400) {
            reject(new Error(`GitHub API returned HTTP ${res.statusCode || "error"}`));
            return;
          }
          try {
            resolve(JSON.parse(body));
          } catch (err) {
            reject(err);
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(new Error("Update check timed out.")));
    req.on("error", reject);
  });
}

function pickZipAsset(assets) {
  if (!Array.isArray(assets)) return null;
  const zips = assets.filter(
    (a) =>
      a &&
      typeof a.name === "string" &&
      a.name.toLowerCase().endsWith(".zip") &&
      typeof a.browser_download_url === "string",
  );
  if (zips.length === 0) return null;
  const preferred =
    zips.find((a) => /arm64/i.test(a.name) && /mac|darwin|skydive/i.test(a.name)) ||
    zips.find((a) => /skydive/i.test(a.name)) ||
    zips[0];
  return preferred.browser_download_url;
}

async function checkForUpdates(currentVersion, appRoot) {
  const repo = resolveUpdateRepo(appRoot);
  if (!repo) {
    return {
      configured: false,
      currentVersion,
      latestVersion: currentVersion,
      updateAvailable: false,
      downloadUrl: null,
      releaseUrl: null,
      releaseName: null,
    };
  }

  try {
    const apiUrl = `https://api.github.com/repos/${repo}/releases/latest`;
    const release = await fetchJson(apiUrl);
    const latestTag = String(release.tag_name || "").trim();
    const latestVersion = latestTag.replace(/^v/i, "") || currentVersion;
    const downloadUrl = pickZipAsset(release.assets);
    const updateAvailable =
      Boolean(downloadUrl) && compareVersions(currentVersion, latestVersion) > 0;

    return {
      configured: true,
      repo,
      currentVersion,
      latestVersion,
      updateAvailable,
      downloadUrl,
      releaseUrl: typeof release.html_url === "string" ? release.html_url : null,
      releaseName: typeof release.name === "string" ? release.name : latestTag,
    };
  } catch (err) {
    return {
      configured: true,
      repo,
      currentVersion,
      latestVersion: currentVersion,
      updateAvailable: false,
      downloadUrl: null,
      releaseUrl: null,
      releaseName: null,
      error: err instanceof Error ? err.message : "Failed to check for updates.",
    };
  }
}

function downloadFile(url, destPath, onProgress, redirectsLeft = 5) {
  return new Promise((resolve, reject) => {
    if (redirectsLeft <= 0) {
      reject(new Error("Too many redirects downloading update."));
      return;
    }

    const req = https.get(
      url,
      { headers: { "User-Agent": "Skydive-Updater" }, timeout: 60_000 },
      (res) => {
        if (
          res.statusCode &&
          res.statusCode >= 300 &&
          res.statusCode < 400 &&
          res.headers.location
        ) {
          res.resume();
          downloadFile(res.headers.location, destPath, onProgress, redirectsLeft - 1).then(
            resolve,
            reject,
          );
          return;
        }
        if (!res.statusCode || res.statusCode >= 400) {
          res.resume();
          reject(new Error(`Download failed with HTTP ${res.statusCode || "error"}`));
          return;
        }

        const totalBytes = Number(res.headers["content-length"] || 0);
        let received = 0;
        const out = fs.createWriteStream(destPath);

        res.on("data", (chunk) => {
          received += chunk.length;
          if (onProgress && totalBytes > 0) {
            onProgress(Math.min(100, Math.round((received / totalBytes) * 100)));
          }
        });

        res.pipe(out);
        out.on("finish", () => {
          out.close(() => {
            try {
              const stat = fs.statSync(destPath);
              if (stat.size <= 0) {
                reject(new Error("Downloaded update archive is empty."));
                return;
              }
              resolve(stat.size);
            } catch (err) {
              reject(err);
            }
          });
        });
        out.on("error", (err) => {
          try {
            fs.unlinkSync(destPath);
          } catch {
            // Ignore cleanup failure.
          }
          reject(err);
        });
      },
    );

    req.on("timeout", () => req.destroy(new Error("Update download timed out.")));
    req.on("error", reject);
  });
}

async function downloadAndInstallUpdate(downloadUrl, currentPid, onProgress) {
  if (!downloadUrl || typeof downloadUrl !== "string") {
    throw new Error("Missing update download URL.");
  }

  try {
    if (fs.existsSync(UPDATE_ZIP_PATH)) fs.unlinkSync(UPDATE_ZIP_PATH);
  } catch {
    // Ignore stale file cleanup failure.
  }

  const sizeBytes = await downloadFile(downloadUrl, UPDATE_ZIP_PATH, onProgress);
  if (sizeBytes <= 0) {
    throw new Error("Downloaded update zip is empty.");
  }

  // Detached installer helper waits for current PID to exit, swaps /Applications/Skydive.app,
  // clears quarantine attributes, cleans /tmp, and relaunches without touching ~/.skydive/.
  const helperScript = `
set -e
PID="${Number(currentPid)}"
while kill -0 "$PID" 2>/dev/null; do
  sleep 0.25
done
rm -rf "${UPDATE_EXTRACT_DIR}"
mkdir -p "${UPDATE_EXTRACT_DIR}"
ditto -x -k "${UPDATE_ZIP_PATH}" "${UPDATE_EXTRACT_DIR}"
APP_BUNDLE="$(find "${UPDATE_EXTRACT_DIR}" -maxdepth 3 -name "Skydive.app" -type d | head -n 1)"
if [ -n "$APP_BUNDLE" ] && [ -d "$APP_BUNDLE" ]; then
  rm -rf "${TARGET_APP_PATH}"
  mv "$APP_BUNDLE" "${TARGET_APP_PATH}"
  xattr -cr "${TARGET_APP_PATH}" || true
fi
rm -rf "${UPDATE_ZIP_PATH}" "${UPDATE_EXTRACT_DIR}"
open "${TARGET_APP_PATH}"
`;

  const child = spawn("/bin/sh", ["-c", helperScript], {
    detached: true,
    stdio: "ignore",
  });
  child.unref();

  return { started: true, sizeBytes };
}

module.exports = {
  compareVersions,
  parseRepoSlug,
  resolveUpdateRepo,
  checkForUpdates,
  downloadAndInstallUpdate,
};
