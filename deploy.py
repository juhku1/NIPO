
import subprocess
import shutil
import os
import sys

ESP32_DIR = os.path.join(os.path.dirname(__file__), "esp32")
CLOUDFLARE_DIR = os.path.join(os.path.dirname(__file__), "cloudflare-worker")
WEBUI_DIR = os.path.join(os.path.dirname(__file__), "web-ui")

def find_wrangler_path():
    # Try to find wrangler in common npm global bin locations
    import shutil
    wrangler = shutil.which("wrangler")
    if wrangler:
        return wrangler
    # Try Windows default npm global bin
    userprofile = os.environ.get("USERPROFILE")
    if userprofile:
        candidate = os.path.join(userprofile, "AppData", "Roaming", "npm", "wrangler.cmd")
        if os.path.exists(candidate):
            return candidate
    # Try system-wide npm
    for path in [r"C:\Program Files\nodejs\wrangler.cmd", r"C:\Program Files (x86)\nodejs\wrangler.cmd"]:
        if os.path.exists(path):
            return path
    return "wrangler"  # fallback, may still fail


def run(cmd, cwd=None):
    print(f"$ {' '.join(cmd)}")
    result = subprocess.run(cmd, cwd=cwd, shell=False)
    if result.returncode != 0:
        sys.exit(result.returncode)

def git_commit_and_push(path, message):
    # Add all changes, commit and push
    run(["git", "add", "."], cwd=path)
    # Commit only if there are changes
    result = subprocess.run(["git", "status", "--porcelain"], cwd=path, capture_output=True, text=True)
    if result.stdout.strip():
        run(["git", "commit", "-m", message], cwd=path)
        run(["git", "push"], cwd=path)
    else:
        print(f"No changes to commit in {path}")

# Ensure wrangler is found in PATH for subprocesses
wrangler_path = find_wrangler_path()
os.environ["PATH"] += os.pathsep + os.path.dirname(wrangler_path)


print("[1/5] Kommitoidaan ja pusketaan kaikki projektin muutokset GitHubiin...")
PROJECT_ROOT = os.path.dirname(__file__)
git_commit_and_push(PROJECT_ROOT, "Auto deploy: kaikki muutokset")

print("[4/5] Uploading ESP32 firmware and filesystem...")
run(["pio", "run", "-t", "upload"], cwd=ESP32_DIR)
run(["pio", "run", "-t", "uploadfs"], cwd=ESP32_DIR)

print("[5/5] Syncing web UI to Cloudflare Worker static assets...")
shutil.rmtree(os.path.join(CLOUDFLARE_DIR, "static"), ignore_errors=True)
shutil.copytree(os.path.join(WEBUI_DIR), os.path.join(CLOUDFLARE_DIR, "static"))

print("[6/6] Deploying Cloudflare Worker...")
run([wrangler_path, "deploy"], cwd=CLOUDFLARE_DIR)
if os.path.exists(STATIC_DIR):
    shutil.rmtree(STATIC_DIR)
os.makedirs(STATIC_DIR, exist_ok=True)
for item in os.listdir(WEBUI_DIR):
    s = os.path.join(WEBUI_DIR, item)
    d = os.path.join(STATIC_DIR, item)
    if os.path.isdir(s):
        shutil.copytree(s, d)
    else:
        shutil.copy2(s, d)

# 3. Deploy Cloudflare Worker
print("[3/3] Deploying Cloudflare Worker...")
run(["wrangler", "publish"], cwd=CLOUDFLARE_DIR)

print("\n✓ Deployment complete. Web UI is now identical on ESP32 and Cloudflare.")
