import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TOKEN = process.argv[2];
const OWNER = 'TheLerin';
const REPO = 'medmesh';
const BRANCH = 'main';

const headers = {
  'Authorization': `token ${TOKEN}`,
  'Accept': 'application/vnd.github+json',
  'User-Agent': 'medmesh-uploader',
  'X-GitHub-Api-Version': '2022-11-28',
  'Content-Type': 'application/json'
};

// Files/dirs to skip
const SKIP = new Set([
  'node_modules', '.git', '.next', '.next-medmesh',
  'push-to-github.mjs', 'medmesh-source.zip', 'tsconfig.tsbuildinfo'
]);

function shouldSkip(filePath) {
  const parts = filePath.replace(/\\/g, '/').split('/');
  for (const part of parts) {
    if (SKIP.has(part)) return true;
  }
  // Skip binary/large files >1MB
  try {
    const stat = fs.statSync(filePath);
    if (stat.size > 1_000_000) return true;
  } catch {}
  return false;
}

function getAllFiles(dir, base = dir) {
  const files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    const relPath = path.relative(base, fullPath).replace(/\\/g, '/');
    if (shouldSkip(fullPath) || shouldSkip(relPath)) continue;
    if (entry.isDirectory()) {
      files.push(...getAllFiles(fullPath, base));
    } else {
      files.push({ fullPath, relPath });
    }
  }
  return files;
}

async function apiRequest(method, endpoint, body = null) {
  const res = await fetch(`https://api.github.com${endpoint}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}: ${JSON.stringify(json.message || json)}`);
  return json;
}

async function uploadFile(relPath, fullPath) {
  const content = fs.readFileSync(fullPath);
  const b64 = content.toString('base64');

  // Check if file already exists
  let sha = undefined;
  try {
    const existing = await apiRequest('GET', `/repos/${OWNER}/${REPO}/contents/${relPath}?ref=${BRANCH}`);
    sha = existing.sha;
  } catch {}

  await apiRequest('PUT', `/repos/${OWNER}/${REPO}/contents/${relPath}`, {
    message: `Upload ${relPath}`,
    content: b64,
    branch: BRANCH,
    ...(sha ? { sha } : {})
  });
}

async function main() {
  console.log('📋 Scanning files...');
  const files = getAllFiles(__dirname);
  console.log(`📁 Found ${files.length} files to upload\n`);

  let done = 0, failed = 0;
  for (const { fullPath, relPath } of files) {
    try {
      process.stdout.write(`[${done+1}/${files.length}] ${relPath}...`);
      await uploadFile(relPath, fullPath);
      process.stdout.write(' ✅\n');
      done++;
    } catch (e) {
      process.stdout.write(` ❌ ${e.message}\n`);
      failed++;
    }
    // Small delay to avoid rate limiting
    await new Promise(r => setTimeout(r, 100));
  }

  console.log(`\n🎉 Done! Uploaded ${done} files (${failed} failed)`);
  console.log(`🔗 https://github.com/${OWNER}/${REPO}`);
}

main().catch(err => {
  console.error('❌ Fatal:', err.message);
  process.exit(1);
});
