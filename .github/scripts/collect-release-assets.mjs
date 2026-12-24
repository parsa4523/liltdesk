import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

const [version, osLabel, arch, makeDirArg, outDirArg] = process.argv.slice(2);

if (!(version && osLabel && arch && makeDirArg && outDirArg)) {
  throw new Error(
    "Usage: node collect-release-assets.mjs <version> <osLabel> <arch> <makeDir> <outDir>"
  );
}

const makeDir = path.resolve(makeDirArg);
const outDir = path.resolve(outDirArg);
mkdirSync(outDir, { recursive: true });

const walkFiles = (dir) => {
  if (!existsSync(dir)) {
    return [];
  }
  const results = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(fullPath));
    } else if (entry.isFile()) {
      results.push(fullPath);
    }
  }
  return results;
};

const resolveAssetFilename = (filePath) => {
  const ext = path.extname(filePath).toLowerCase();
  const prefix = `Liltdesk-${version}-${osLabel}-${arch}`;

  switch (ext) {
    case ".dmg": {
      return `${prefix}.dmg`;
    }
    case ".exe": {
      return `${prefix}-setup.exe`;
    }
    case ".deb": {
      return `${prefix}.deb`;
    }
    case ".rpm": {
      return `${prefix}.rpm`;
    }
    case ".zip": {
      return osLabel === "windows" ? `${prefix}-portable.zip` : `${prefix}.zip`;
    }
    default: {
      return null;
    }
  }
};

const collected = [];
const seenNames = new Set();

for (const filePath of walkFiles(makeDir)) {
  const destName = resolveAssetFilename(filePath);
  if (!destName || seenNames.has(destName)) {
    continue;
  }
  seenNames.add(destName);
  const destPath = path.join(outDir, destName);
  copyFileSync(filePath, destPath);
  collected.push(destName);
}

if (collected.length === 0) {
  throw new Error(`No release artifacts found under ${makeDir}`);
}

process.stdout.write(
  `Collected release assets:\n${collected.map((n) => `  - ${n}`).join("\n")}\n`
);
